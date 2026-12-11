/** The arms: each turns the history before a case's cut into the context the answering model continues from. */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { compact as fjcCompact, type Message as FjcMessage } from 'fast-jev-compaction';
import { Drex } from '../src/drex.ts';
import { CHARS_PER_TOKEN, rendered, type Message } from '../src/messages.ts';
import { newest, prune, type PruneOptions } from '../src/prune.ts';
import { brief, fresh } from '../src/brief.ts';
import { recall } from '../src/recall.ts';
import { BENCH, REPLAY, allCases, env, loadPrefix, readJson, writeJson, type Case, type Model } from './lib.ts';
import { selfedit } from './selfedit.ts';

export interface ArmInput {
  c: Case;
  prefix: Message[];
  /** What the arm may keep, in the meter's tokens: its share of the case's window. */
  budget: number;
  share: number;
  model: Model;
}

export interface ArmOutput {
  context: string;
  /** The context as messages, where the arm keeps the session's shape: what a second compaction starts from. */
  messages?: Message[];
  /** The old session as a text file the answering model may search in the lookup protocol. */
  archive?: string;
  /** Whatever the arm decided per unit, kept for diagnosis. */
  decisions?: unknown;
  stats: {
    seconds: number;
    drexUsd?: number;
    drexTokens?: number;
    drexRequests?: number;
    llmUsd?: number;
    fallback?: string;
    [more: string]: unknown;
  };
}

export type Arm = (input: ArmInput) => Promise<ArmOutput>;

type Options = Record<string, string | number>;
const drex = () => new Drex({ apiKey: env('DREX_API_KEY') });

const full: Arm = async ({ prefix }) => ({ context: 'The session so far:\n' + rendered(prefix), stats: { seconds: 0 } });

/** Keeps the newest messages that fit and nothing for the rest: the replay bench's `truncate`. */
const truncate: Arm = async ({ prefix, budget }) => ({
  context: 'The latest turns:\n' + rendered(prefix.slice(newest(prefix, budget))),
  stats: { seconds: 0 },
});

/** C1 `prune` judges each output whole; C2 `spans` judges it in pieces. Options tune either: `prune:tailShare=0.1`. */
const pruned =
  (base: Partial<PruneOptions>) =>
  (o: Options): Arm =>
  async ({ prefix, budget, c }) => {
    // `asked=1`: the compaction runs with the user's next message waiting, as it does when a turn starts over the limit.
    const r = await prune(prefix, drex(), { budget, ...base, ...(o as Partial<PruneOptions>), asked: o.asked ? c.message : undefined });
    return { context: r.context, messages: r.messages, archive: r.archive, stats: r.stats as ArmOutput['stats'], decisions: r.decisions };
  };

/** An arm of the earlier replay run, as that run left it: the context Intern's own compaction produced. */
const imported =
  (arm: string): Arm =>
  async ({ c }) => {
    const path = join(REPLAY, 'out', arm, `${c.id}.compaction.json`);
    if (!existsSync(path)) throw new Error(`the replay run has no ${arm} for ${c.id}`);
    const old = readJson(path);
    return { context: old.summary, stats: { seconds: 0, llmUsd: old.cost_usd, fallback: old.fallback || undefined } };
  };

/** C0, the control: fast-jev-compaction's published code, unchanged, asking Drex in Jev's place. Like its Claude Code
 * hook, it falls back to the host's own summary (here Intern's, from the replay run) when it fails or removes less
 * than a quarter. */
const fjc =
  (o: Options): Arm =>
  async (input) => {
    const d = drex();
    const transcript: FjcMessage[] = [];
    for (const m of input.prefix) {
      if (m.role === 'user') transcript.push({ role: 'user', text: m.text, toolUses: [] });
      else if (m.role === 'assistant') {
        transcript.push({ role: 'assistant', text: m.text, toolUses: m.calls.map((c) => ({ tool_use_id: c.id, tool: c.name, input: c.args as Record<string, unknown> })) });
      } else {
        const last = transcript.at(-1);
        const result = { tool_use_id: m.callId, text: m.text, isError: m.error };
        if (last?.role === 'user' && last.toolResults?.length) last.toolResults.push(result);
        else transcript.push({ role: 'user', text: '', toolUses: [], toolResults: [result] });
      }
    }
    const started = performance.now();
    let fallback: string | undefined;
    let result: Awaited<ReturnType<typeof fjcCompact>> | undefined;
    try {
      result = await fjcCompact(transcript, { ask: async (state, questions) => ({ answers: (await d.ask(state, questions as never)) as never }) }, o);
      const ratio = 1 - result.stats.charsAfter / result.stats.charsBefore;
      if (ratio < 0.25) fallback = `removed ${(ratio * 100).toFixed(0)}%, under its 25% minimum`;
    } catch (e) {
      fallback = String((e as Error).message ?? e).slice(0, 200);
    }
    const stats = { seconds: (performance.now() - started) / 1000, drexUsd: d.usage.usd, drexTokens: d.usage.inputTokens, drexRequests: d.usage.requests, ...result?.stats };
    if (fallback || !result) {
      // The host's own compaction: Intern's summary where the replay run has one, else the newest turns that fit.
      const summary = await (input.c.source === 'intern' ? imported('main') : truncate)(input);
      return { context: summary.context, stats: { ...stats, llmUsd: summary.stats.llmUsd, fallback } };
    }
    const back: Message[] = result.messages.flatMap((m): Message[] => {
      if (m.role === 'assistant') return [{ role: 'assistant', text: m.text, calls: m.toolUses.map((t) => ({ id: t.tool_use_id, name: t.tool, args: t.input })) }];
      const results: Message[] = (m.toolResults ?? []).map((r) => ({ role: 'tool', callId: r.tool_use_id, name: '', text: r.text, error: !!r.isError }));
      return m.text || !results.length ? [{ role: 'user', text: m.text, own: true }, ...results] : results;
    });
    return {
      context: 'The session so far, compacted: tool calls and outputs no longer needed were removed or cut short.\n' + rendered(back),
      decisions: result.decisions,
      stats,
    };
  };

/** One call to the answering model over the whole context, as the agent itself would be asked just before a
 * compaction. Kept per case, so every budget of an arm uses the same reply and pays for it once. */
async function asked(kind: string, prompt: string, { c, prefix, model }: ArmInput): Promise<{ text: string; usd: number }> {
  const path = join(BENCH, 'llm', kind, `${c.id}.json`);
  if (existsSync(path)) return readJson(path);
  const r = await model.ask(
    [
      ['developer', 'You are a coding agent in the middle of a working session with a user. Your context so far is below.'],
      ['user', `<context>\n${rendered(prefix)}\n</context>`],
      ['user', prompt],
    ],
    { purpose: kind, effort: 'low', maxOutput: 6000 },
  );
  const out = { text: r.text, usd: r.usd };
  writeJson(path, out);
  return out;
}

const INTENT =
  'Your context is about to be compacted: older tool outputs and inputs are cut unless the work still needs them. ' +
  'In at most 150 words, say what you are doing now and what you do next, then name what from earlier in the ' +
  'session you still need word for word: files, outputs, values, errors, instructions. Be specific. Write nothing else.';

/** C3: the agent says what it does next and still needs, and Drex cuts against that (FreeHand and billion-context
 * leave the choice to the agent; here it states the intent and Drex carries it out). */
const intent =
  (o: Options): Arm =>
  async (input) => {
    const said = await asked('intent', INTENT, input);
    const r = await prune(input.prefix, drex(), { budget: input.budget, chunkChars: 2000, traces: 'drex', intent: said.text, ...(o as Partial<PruneOptions>) });
    return { context: r.context, messages: r.messages, archive: r.archive, decisions: r.decisions, stats: { ...r.stats, llmUsd: said.usd } as ArmOutput['stats'] };
  };

const BRIEF =
  'Your context is about to be replaced by a brief. Write the brief a fresh copy of you needs to carry on this work: ' +
  'not a narrative of what happened, but the facts the remaining work depends on. The user\'s own messages are kept ' +
  'word for word beside it, so do not repeat them. Use these sections: `## Now and next` (what you are doing, your ' +
  'intentions and planned next steps), `## Plan` (the task decomposed, each step with its status), `## Done when` ' +
  '(what must hold for the task to count as complete), `## Artifacts and facts` (files, functions, commands, ' +
  'branches, exact names and values, errors and their causes, decisions and why, approaches ruled out, the ' +
  'user\'s constraints, each with where it is). One fact per line, each starting with "- ". Copy names, paths, ' +
  'numbers and values exactly. At most 900 words.';

/** C4: a brief for the work ahead in place of the history. `brief` is made of the agent's own statements, picked by
 * Drex; `briefv` is written by the model, and Drex drops the lines the session does not support. */
const briefed =
  (written: boolean) =>
  (o: Options): Arm =>
  async (input) => {
    const said = written ? await asked('brief', BRIEF, input) : undefined;
    const r = await brief(input.prefix, drex(), { budget: input.budget, written: said?.text, ...o });
    return { context: r.context, archive: r.archive, stats: { ...r.stats, llmUsd: said?.usd } as ArmOutput['stats'] };
  };

/** C5: no compaction. The new context is the user's words, the latest turns and an index of the old session;
 * `pointer` is the same with no Drex marking what to look at first. */
const restarted =
  (marked: boolean) =>
  (o: Options): Arm =>
  async ({ prefix, budget }) => {
    const r = await fresh(prefix, marked ? drex() : undefined, { budget, ...o });
    return { context: r.context, archive: r.archive, stats: r.stats as ArmOutput['stats'] };
  };

/** The drift check: `twice:of=spans~traces=drex` compacts the session at its earlier cut with that arm, carries on
 * to this cut with what was left, and compacts again. In `of`, `~` stands for `:` and `^` for `+`. */
const twice =
  (o: Options): Arm =>
  async (input) => {
    const inner = parseArm(String(o.of).replaceAll('~', ':').replaceAll('^', '+')).arm;
    const earlier = allCases().filter((c) => c.session === input.c.session && c.cut < input.c.cut).sort((a, b) => b.cut - a.cut)[0];
    if (!earlier) throw new Error(`${input.c.id} has no earlier cut in its session`);
    const before = loadPrefix(earlier);
    if (rendered(before) !== rendered(input.prefix.slice(0, before.length))) throw new Error(`${earlier.id} is not the start of ${input.c.id}`);
    const one = await inner({ ...input, c: earlier, prefix: before, budget: input.share * earlier.window });
    const carried: Message[] = one.messages ?? [{ role: 'user', own: false, text: one.context }];
    const two = await inner({ ...input, prefix: [...carried, ...input.prefix.slice(before.length)] });
    return { ...two, stats: { ...two.stats, firstCut: earlier.id, firstTokens: one.context.length / 3, llmUsd: ((one.stats.llmUsd as number) ?? 0) + ((two.stats.llmUsd as number) ?? 0) || undefined } };
  };

/** Always on: the session is compacted again each time it has grown by `step` of the window past its budget, each
 * compaction starting from the last one's output, so by the cut it has been through several. What does that cost
 * against compacting once, at the cut? */
const rolling =
  (o: Options): Arm =>
  async (input) => {
    const inner = parseArm(String(o.of).replaceAll('~', ':').replaceAll('^', '+')).arm;
    const step = Number(o.step ?? 0.1) * input.c.window;
    const size = (ms: Message[]) => rendered(ms).length / CHARS_PER_TOKEN;
    let carried: Message[] = [];
    let held = 0, added = 0, times = 0, usd = 0, since = 0;
    for (let i = 0; i < input.prefix.length; i++) {
      added += size([input.prefix[i]]);
      const next = input.prefix[i + 1];
      // Only where a turn ends: never between a tool call and its output, and not at the cut itself.
      if (!next || next.role === 'tool' || held + added <= input.budget + step) continue;
      const one = await inner({ ...input, prefix: [...carried, ...input.prefix.slice(since, i + 1)] });
      if (!one.messages) throw new Error('the arm keeps no messages to compact again');
      carried = one.messages;
      held = size(carried);
      since = i + 1;
      added = 0;
      times++;
      usd += (one.stats.drexUsd as number) ?? 0;
    }
    const last = await inner({ ...input, prefix: [...carried, ...input.prefix.slice(since)] });
    return { ...last, stats: { ...last.stats, times: times + 1, drexUsd: usd + ((last.stats.drexUsd as number) ?? 0) } };
  };

/** Second round: notes the agent itself wrote (the `selfedit` arm's context, at most half the budget) on top of
 * Drex's cut of the session, which gets the rest. Do written notes and kept evidence add up? */
const hybrid =
  (o: Options): Arm =>
  async (input) => {
    // `notes=brief` takes the brief the `briefv` arm had the model write, in place of the self-edited journal.
    const from = String(o.notes ?? 'selfedit/35').replaceAll('/', '@').replaceAll('~', ':');
    const path = from === 'brief' ? join(BENCH, 'llm', 'brief', `${input.c.id}.json`) : join(BENCH, 'ctx', from, `${input.c.id}.json`);
    if (!existsSync(path)) throw new Error(`no ${from} notes for ${input.c.id}`);
    const made = from === 'brief' ? { context: '\n' + readJson(path).text, stats: { llmUsd: readJson(path).usd } } : readJson(path);
    return joined(input, made);
  };

/** The same, with the writer made cheap: the model writes its brief from Drex's 35% cut of the session, not from
 * the whole of it, so it reads about a third as much. Drex's 15% cut then fills what room the brief leaves. */
const distilled =
  (o: Options): Arm =>
  async (input) => {
    const from = String(o.from ?? 'spans~traces=drex/35').replaceAll('/', '@').replaceAll('~', ':');
    const kept = join(BENCH, 'ctx', from, `${input.c.id}.json`);
    if (!existsSync(kept)) throw new Error(`no ${from} context for ${input.c.id}`);
    const path = join(BENCH, 'llm', 'brief35', `${input.c.id}.json`);
    if (!existsSync(path)) {
      const r = await input.model.ask(
        [
          ['developer', 'You are a coding agent in the middle of a working session with a user. Your context so far is below.'],
          ['user', `<context>\n${readJson(kept).context}\n</context>`],
          ['user', BRIEF],
        ],
        { purpose: 'brief35', effort: 'low', maxOutput: 6000 },
      );
      writeJson(path, { text: r.text, usd: r.usd });
    }
    return joined(input, { context: '\n' + readJson(path).text, stats: { llmUsd: readJson(path).usd } });
  };

const joined = async (input: ArmInput, made: { context: string; stats: { llmUsd?: number } }): Promise<ArmOutput> => {
  {
    const body: string = made.context.slice(made.context.indexOf('\n') + 1);
    const cap = (input.budget * CHARS_PER_TOKEN) / 2;
    const notes = 'Notes the agent itself kept of the session so far:\n' + (body.length > cap ? body.slice(0, cap) + '\n[… the notes are cut here …]' : body);
    const r = await prune(input.prefix, drex(), { budget: input.budget - notes.length / CHARS_PER_TOKEN, chunkChars: 2000, traces: 'drex' });
    return { context: `${notes}\n\n${r.context}`, archive: r.archive, decisions: r.decisions, stats: { ...r.stats, llmUsd: made.stats.llmUsd, notesTokens: notes.length / CHARS_PER_TOKEN } as ArmOutput['stats'] };
  }
};

/** What is asked now decides what comes back: another arm's context (`on=`), with the pieces Drex recalls for the
 * case's questions appended, or with `for=message` for the user's next message. The share after `@` is the room
 * for what is recalled. `by=words` ranks by shared words in place of Drex: the same thing done by search.
 * It sees the questions (never their answers), so it is compared with the lookup protocol, not with context alone. */
const recalling =
  (o: Options): Arm =>
  async (input) => {
    const on = String(o.on ?? 'spans~traces=drex/15').replaceAll('~', ':').replaceAll('/', '@').replaceAll('^', '+');
    const path = join(BENCH, 'ctx', on, `${input.c.id}.json`);
    if (!existsSync(path)) throw new Error(`no ${on} context for ${input.c.id}`);
    const base = readJson(path);
    // `for=asks` needs nothing from the future: what is asked is what the user asked in the session itself.
    const asks = input.prefix.filter((m) => m.role === 'user' && m.own !== false && m.text.trim().split(/\s+/).length >= 3).slice(-10).map((m) => m.text.slice(0, 600));
    const queries = o.for === 'message' ? [input.c.message] : o.for === 'asks' ? asks : input.c.questions.map((q) => q.question);
    const r = await recall(input.prefix, o.by === 'words' ? undefined : drex(), queries, {
      budget: input.budget, have: base.context, per: o.per as number | undefined, floor: o.floor as number | undefined,
    });
    return {
      context: r.text ? `${base.context}\n\n${r.text}` : base.context,
      archive: base.archive,
      decisions: r.picked,
      stats: { ...r.stats, baseTokens: base.context.length / CHARS_PER_TOKEN, baseUsd: (base.stats.drexUsd ?? 0) + (base.stats.llmUsd ?? 0) },
    };
  };

export const ARMS: Record<string, (o: Options) => Arm> = {
  twice,
  rolling,
  hybrid,
  distilled,
  recall: recalling,
  fjc,
  intent,
  brief: briefed(false),
  briefv: briefed(true),
  fresh: restarted(true),
  pointer: restarted(false),
  selfedit: () => selfedit,
  full: () => full,
  truncate: () => truncate,
  'intern-main': () => imported('main'),
  'intern-main15': () => imported('main15'),
  'intern-A': () => imported('A'),
  'intern-P': () => imported('P'),
  prune: pruned({}),
  spans: pruned({ chunkChars: 2000 }),
  // No Drex: every user and assistant text and a one-line trace of every call, then the newest outputs that fit.
  skeleton: pruned({ rank: 'recency', tailShare: 0 }),
};

/** `prune:tailShare=0.1+rank=density@35` is the arm `prune`, with those options, allowed 35% of the window (the
 * replay bench's share, and the default). */
export function parseArm(spec: string): { name: string; share: number; arm: Arm; like?: string } {
  const [named, pct] = spec.split('@');
  const [name, opts] = named.split(':');
  if (!ARMS[name]) throw new Error(`no arm ${name}; there are ${Object.keys(ARMS).join(', ')}`);
  const o: Options = Object.fromEntries(
    (opts ?? '').split('+').filter(Boolean).map((kv) => {
      const [k, v] = kv.split('=');
      return [k, v === 'Infinity' || !Number.isNaN(Number(v)) ? Number(v) : v];
    }),
  );
  // `like=fjc` gives the arm, case by case, the size that other arm's context came to: a comparison at equal size.
  const like = o.like === undefined ? undefined : String(o.like).replaceAll('~', ':').replaceAll('/', '@');
  delete o.like;
  return { name, share: pct ? Number(pct) / 100 : 0.35, arm: ARMS[name](o), like };
}
