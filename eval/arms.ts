/** The arms: each turns the history before a case's cut into the context the answering model continues from. */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { JevClient, compact as fjcCompact, type JevAsker, type Message as FjcMessage } from 'fast-jev-compaction';
import { Drex } from '../src/drex.ts';
import { rendered, type Message } from '../src/messages.ts';
import { newest, prune } from '../src/prune.ts';
import { REPLAY, allCases, env, loadPrefix, readJson, sleep, type Case, type Model } from './lib.ts';
import { pointer } from './pointer.ts';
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

/** Keeps the newest messages that fit and nothing for the rest. */
const truncate: Arm = async ({ prefix, budget }) => ({
  context: 'The latest turns:\n' + rendered(prefix.slice(newest(prefix, budget))),
  stats: { seconds: 0 },
});

/** Drex's cut, what drex-compact does in pi: tool outputs judged in 2,000-character pieces, the budget spent on them
 * by rank, and calls Drex finds dead dropped with their outputs. */
const cut: Arm = async ({ prefix, budget }) => {
  const r = await prune(prefix, drex(), { budget, chunkChars: 2000, traces: 'drex' });
  return { context: r.context, messages: r.messages, archive: r.archive, stats: r.stats as ArmOutput['stats'], decisions: r.decisions };
};

/** Intern's own LLM summary of the same history, as Intern's own run left it (`REPLAY_DIR`): Intern cases only. */
const imported =
  (arm: string): Arm =>
  async ({ c }) => {
    const path = join(REPLAY, 'out', arm, `${c.id}.compaction.json`);
    if (!existsSync(path)) throw new Error(`no stored summary for ${c.id}: this arm exists for Intern cases only`);
    const old = readJson(path);
    return { context: old.summary, stats: { seconds: 0, llmUsd: old.cost_usd, fallback: old.fallback || undefined } };
  };

/** Jev's own client gives up at the first error: a busy server gets the retries Drex's client makes. */
const patient = (asker: JevAsker, used: { tokens: number; requests: number }): JevAsker => ({
  async ask(state, questions) {
    for (let attempt = 0; ; attempt++) {
      try {
        const r = await asker.ask(state, questions);
        used.requests++;
        used.tokens += r.usage?.input_tokens ?? 0;
        return r;
      } catch (e) {
        if (attempt >= 4 || !/\((408|429|5\d\d)\)|fetch failed/.test(String(e))) throw e;
        await sleep(1000 * 2 ** attempt);
      }
    }
  },
});

/** fast-jev-compaction's published code, unchanged. `on=jev` asks Jev, the model it was written for (`JEV_API_KEY`);
 * without it Drex answers in Jev's place. Like its Claude Code hook, it falls back to the host's own compaction
 * (Intern's stored summary for an Intern case, else the newest turns) when it fails or removes less than a
 * quarter. */
const fjc =
  ({ on, ...o }: Options): Arm =>
  async (input) => {
    const jev = { tokens: 0, requests: 0 };
    const d = on === 'jev' ? undefined : drex();
    const asker: JevAsker = d
      ? { ask: async (state, questions) => ({ answers: (await d.ask(state, questions as never)) as never }) }
      : patient(new JevClient({ apiKey: env('JEV_API_KEY') }), jev);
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
      result = await fjcCompact(transcript, asker, o);
      const ratio = 1 - result.stats.charsAfter / result.stats.charsBefore;
      if (ratio < 0.25) fallback = `removed ${(ratio * 100).toFixed(0)}%, under its 25% minimum`;
    } catch (e) {
      fallback = String((e as Error).message ?? e).slice(0, 200);
    }
    const asked = d ? { drexUsd: d.usage.usd, drexTokens: d.usage.inputTokens, drexRequests: d.usage.requests } : { jevTokens: jev.tokens, jevRequests: jev.requests };
    const stats = { seconds: (performance.now() - started) / 1000, ...asked, ...result?.stats };
    if (fallback || !result) {
      // The host's own compaction: Intern's stored summary for an Intern case, else the newest turns that fit.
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

/** Compacting twice: `twice:of=cut` compacts the session at its earlier cut with that arm, carries on to this cut
 * with what was left, and compacts again. It needs a session cut in two places, which only our Intern cases have.
 * In `of`, `~` stands for `:` and `^` for `+`. */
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

export const ARMS: Record<string, (o: Options) => Arm> = {
  full: () => full,
  truncate: () => truncate,
  cut: () => cut,
  fjc,
  selfedit: () => selfedit,
  pointer: () => pointer,
  'intern-main': () => imported('main'),
  'intern-main15': () => imported('main15'),
  twice,
};

/** `fjc:on=jev` is the arm `fjc` with that option; `cut@15` is the arm `cut` allowed 15% of the window (35% if not
 * given). */
export function parseArm(spec: string): { name: string; share: number; arm: Arm; like?: string } {
  const [named, pct] = spec.split('@');
  const [name, opts] = named.split(':');
  if (!ARMS[name]) throw new Error(`no arm ${name}; there are ${Object.keys(ARMS).join(', ')}`);
  const o: Options = Object.fromEntries(
    (opts ?? '').split('+').filter(Boolean).map((kv) => {
      // Only the first `=` divides: a value may name another arm with options of its own (`of=fjc~on=jev`).
      const k = kv.slice(0, kv.indexOf('='));
      const v = kv.slice(kv.indexOf('=') + 1);
      return [k, v === 'Infinity' || !Number.isNaN(Number(v)) ? Number(v) : v];
    }),
  );
  // `cut:like=fjc~on=jev` gives the arm, case by case, the size that other arm's context came to: equal size.
  const like = o.like === undefined ? undefined : String(o.like).replaceAll('~', ':').replaceAll('/', '@');
  delete o.like;
  return { name, share: pct ? Number(pct) / 100 : 0.35, arm: ARMS[name](o), like };
}
