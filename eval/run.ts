/** The eval's command line: `node eval/run.ts <step> [--arm a,b] [--split dev|test|new|heldout|all] [--case id,id]`.
 * eval/README.md walks through a run on your own sessions. */
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pyLen, rendered, tokens, type Message } from '../src/messages.ts';
import * as sessionModule from '../src/session.ts';
import { newest } from '../src/prune.ts';
import { parseArm, type ArmOutput } from './arms.ts';
import { Drex } from '../src/drex.ts';
import { recall } from '../src/recall.ts';
import { keyTerms, retention } from './terms.ts';
import {
  BENCH, Model, PROMPTS, REPLAY, fill, interval, loadPrefix, mean, median, pool, readJson, rng, selectCases, spent,
  tuningIds, allCases, env, writeJson, type Case,
  QUESTIONS, parts,
} from './lib.ts';

const argv = process.argv.slice(2);
const step = argv[0];
const flag = (name: string, fallback = ''): string => {
  const i = argv.indexOf(`--${name}`);
  return i < 0 ? fallback : (argv[i + 1] ?? '');
};
const has = (name: string): boolean => argv.includes(`--${name}`);
const list = (name: string): string[] => flag(name).split(',').filter(Boolean);
const arms = list('arm');
// The tuning split is made of Intern cases: without them, every case there is.
const SPLIT = flag('split', REPLAY ? 'dev' : 'all');
const cases = (): Case[] => {
  const found = selectCases(SPLIT, list('case'));
  if (!found.length) throw new Error(`no cases in ${SPLIT}: build some from your own sessions with node eval/newcases.ts`);
  return found;
};
const parallel = Number(flag('parallel', '6'));

const ctxPath = (arm: string, id: string) => join(BENCH, 'ctx', arm, `${id}.json`);
/** `--lookup` is the second protocol: the answering model may search the archived session. Its answers and grades
 * are kept apart from the first protocol's. */
// `--tool recall` gives it one tool in place of grep and read: `recall`, which takes plain questions and has Drex
// pick the passages that answer them. `--tool words` is the same tool with a search by shared words behind it.
const tool = flag('tool');
const lookup = has('lookup') || !!tool;
const protocol = tool ? `tool-${tool}` : 'lookup';
// `full` holds everything already, so it is answered once, without lookups, and is the reference in both.
const ansPath = (arm: string, id: string) => join(BENCH, lookup && arm !== 'full' ? `ans-${protocol}` : 'ans', arm, `${id}.json`);
const gradePath = (arm: string, id: string) => join(BENCH, lookup && arm !== 'full' ? `grade-${protocol}` : 'grade', arm, `${id}.json`);

// --- steps -------------------------------------------------------------------------------------------------------

async function compact(): Promise<void> {
  const model = new Model(parallel);
  const jobs = cases().flatMap((c) => arms.map((spec) => ({ c, spec })));
  await pool(
    jobs,
    Number(flag('compact-parallel', '4')),
    async ({ c, spec }) => {
      const dest = ctxPath(spec, c.id);
      if (existsSync(dest) && !has('force')) return;
      const { share, arm, like } = parseArm(spec);
      const started = performance.now();
      const budget = like ? readJson(ctxPath(like, c.id)).context.length / 3 : share * c.window;
      const out: ArmOutput = await arm({ c, prefix: loadPrefix(c), budget, share, model });
      out.stats.seconds ||= (performance.now() - started) / 1000;
      delete out.messages; // the text is what is answered from
      writeJson(dest, { arm: spec, id: c.id, budget, ...out });
      // Drex has no ledger of its own: every compaction's Drex cost is added up here.
      if (out.stats.drexUsd) appendFileSync(join(BENCH, 'drex-spend.jsonl'), JSON.stringify({ arm: spec, id: c.id, usd: out.stats.drexUsd }) + '\n');
      console.log(
        `[${spec}] ${c.id}: ${Math.round(out.context.length / 3000)}K of ${Math.round(budget / 1000)}K, ` +
          `${out.stats.seconds.toFixed(1)}s${out.stats.fallback ? ' FALLBACK ' + out.stats.fallback : ''}`,
      );
    },
    (j) => `${j.spec} ${j.c.id}`,
  );
  sizes();
}

/** What compaction alone tells: sizes, time, cost and the retention proxy, with no answering model. */
function sizes(): void {
  console.log('\n| arm | cases | est. tokens (median) | of budget | retention | compact s (median) | Drex $ / case | LLM $ / case |');
  console.log('|---|---|---|---|---|---|---|---|');
  for (const spec of arms) {
    const rows = cases().filter((c) => existsSync(ctxPath(spec, c.id))).map((c) => ({ c, o: readJson(ctxPath(spec, c.id)) }));
    if (!rows.length) continue;
    const kept = rows.flatMap(({ c, o }) => retention(c, o.context));
    console.log(
      `| ${spec} | ${rows.length} | ${(median(rows.map((r) => r.o.context.length / 3)) / 1000).toFixed(1)}K ` +
        `| ${(mean(rows.map((r) => r.o.context.length / 3 / r.o.budget)) * 100).toFixed(0)}% ` +
        `| ${(mean(kept) * 100).toFixed(1)}% | ${median(rows.map((r) => r.o.stats.seconds)).toFixed(1)} ` +
        `| ${mean(rows.map((r) => r.o.stats.drexUsd ?? 0)).toFixed(4)} | ${mean(rows.map((r) => r.o.stats.llmUsd ?? 0)).toFixed(3)} |`,
    );
  }
}

const answersSchema = (n: number) => ({
  type: 'object',
  additionalProperties: false,
  required: ['answers'],
  properties: { answers: { type: 'array', minItems: n, maxItems: n, items: { type: 'string' } } },
});

const LOOKUP_BRIEF =
  ' The whole earlier session is kept, uncut, in a session archive: `grep` searches it and `read` shows its lines. ' +
  'A note such as "archive L120–180" in your context gives the lines where something cut from it still is.';
const LOOKUP_PROBE = `Answer these questions about the session, each in a sentence or two. Use your context, and look in the session \
archive where your context does not tell you. If neither tells you, answer "not in my context" rather than guess.

{questions}`;
const LOOKUP_TOOLS = [
  { type: 'function', name: 'grep', strict: true, description: 'Search the session archive. Returns the matching lines with their line numbers.',
    parameters: { type: 'object', additionalProperties: false, required: ['pattern'], properties: { pattern: { type: 'string', description: 'A regular expression, matched without regard to case.' } } } },
  { type: 'function', name: 'read', strict: true, description: 'Read lines of the session archive, at most 150 a call.',
    parameters: { type: 'object', additionalProperties: false, required: ['from', 'to'], properties: { from: { type: 'integer' }, to: { type: 'integer' } } } },
];
const RECALL_BRIEF =
  ' The whole earlier session is kept, uncut, in a session archive. `recall` takes what you need to know as plain ' +
  'questions and returns the passages of the earlier session that answer them.';
const RECALL_TOOLS = [
  { type: 'function', name: 'recall', strict: true, description: 'Ask the session archive. Returns the passages of the earlier session that hold the answers, with their archive lines.',
    parameters: { type: 'object', additionalProperties: false, required: ['questions'], properties: { questions: { type: 'array', minItems: 1, maxItems: 10, items: { type: 'string' }, description: 'Each thing you need to know, as a plain question.' } } } },
];
const MAX_ROUNDS = 5;

function lookedUp(archive: string[], name: string, args: any): string {
  const show = (n: number) => `L${n + 1}: ${archive[n].length > 300 ? archive[n].slice(0, 300) + '…' : archive[n]}`;
  let out: string;
  if (name === 'grep') {
    let re: RegExp;
    try {
      re = new RegExp(args.pattern, 'i');
    } catch {
      re = new RegExp(String(args.pattern).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    }
    const hits = archive.flatMap((line, n) => (re.test(line) ? [n] : []));
    out = hits.slice(0, 40).map(show).join('\n') + (hits.length > 40 ? `\n… ${hits.length - 40} more matches` : '') || 'no match';
  } else {
    const from = Math.max(1, Number(args.from) || 1);
    const to = Math.min(archive.length, Math.max(from, Number(args.to) || from), from + 149);
    out = Array.from({ length: to - from + 1 }, (_, k) => show(from - 1 + k)).join('\n');
  }
  return out.length > 8000 ? out.slice(0, 8000) + '\n… cut at 8000 chars; ask for fewer lines' : out;
}

const LOOKUP_CONTINUE = `The user now writes:

<message>
{message}
</message>

Continue the session from here, as you would in it. If your context lacks something you need for that, look it up in \
the session archive first. Then write your reply to the user, and after it the tool calls you would make next, in \
order, with their arguments. Apart from the archive's {own}, tools cannot run here, so stop after \
listing them. Do not mention this setup.`;

/** One request answered with the archive to hand: up to MAX_ROUNDS of lookups, every round's tokens counted. */
async function looking(model: Model, look: (name: string, args: any) => Promise<string>, input: any[], o: { purpose: string; schema?: object; effort?: string }) {
  const out = { usd: 0, rounds: 0, lookups: 0, tokens: 0, first: 0, text: '', json: undefined as any };
  for (let round = 1; ; round++) {
    const r = await model.ask([], { ...o, input, tools: tool ? RECALL_TOOLS : LOOKUP_TOOLS, toolChoice: round > MAX_ROUNDS ? 'none' : 'auto' } as never);
    out.usd += r.usd;
    out.rounds = round;
    out.tokens += r.usage.input_tokens;
    out.first ||= r.usage.input_tokens;
    const calls = r.output.filter((i) => i.type === 'function_call');
    if (!calls.length) return Object.assign(out, { text: r.text, json: r.json });
    input.push(...r.output);
    for (const call of calls) {
      out.lookups++;
      let result: string;
      try {
        result = await look(call.name, JSON.parse(call.arguments));
      } catch (e) {
        result = `error: ${e}`;
      }
      input.push({ type: 'function_call_output', call_id: call.call_id, output: result });
    }
  }
}

/** The second protocol: the questions, and the reply to the user's next message, with the archive to search. */
async function answerLookingUp(model: Model, c: Case, spec: string, mode: string): Promise<void> {
  const dest = ansPath(spec, c.id);
  const out = existsSync(dest) ? readJson(dest) : { arm: spec, usd: 0 };
  const ctx = readJson(ctxPath(spec, c.id));
  const archive: string[] = (ctx.archive ?? sessionModule.readSession(loadPrefix(c)).archive).split('\n');
  const head = [
    { role: 'developer', content: PROMPTS.BRIEF + (tool ? RECALL_BRIEF : LOOKUP_BRIEF) },
    { role: 'user', content: `<context>\n${ctx.context}\n</context>` },
  ];
  // What `recall` has returned is not returned again; each question may bring back about 1000 tokens.
  let have: string = ctx.context;
  let drexUsd = 0;
  const look = async (name: string, args: any): Promise<string> => {
    if (!tool) return lookedUp(archive, name, args);
    const asked: string[] = args.questions;
    const r = await recall(loadPrefix(c), tool === 'words' ? undefined : new Drex({ apiKey: env('DREX_API_KEY') }), asked, { budget: Math.min(10_000, 1000 * asked.length), have });
    have += '\n' + r.text;
    drexUsd += r.stats.drexUsd ?? 0;
    return r.text || 'The archive holds nothing more that answers these.';
  };
  if (mode !== 'reply' && out.answers?.length !== c.questions.length) {
    const listed = c.questions.map((q, n) => `${n + 1}. ${q.question}`).join('\n');
    const r = await looking(model, look, [...head, { role: 'user', content: fill(LOOKUP_PROBE, { questions: listed }) }], {
      purpose: `lookup ${spec}`, schema: answersSchema(c.questions.length), effort: 'low',
    });
    Object.assign(out, { usd: out.usd + r.usd, rounds: r.rounds, lookups: r.lookups, tokens_all_rounds: r.tokens, probe_tokens: r.first, answers: r.json.answers, drex_usd: drexUsd });
    if (drexUsd) appendFileSync(join(BENCH, 'drex-spend.jsonl'), JSON.stringify({ arm: `${protocol} ${spec}`, id: c.id, usd: drexUsd }) + '\n');
    console.log(`[${spec}] ${c.id}: ${r.lookups} lookups in ${r.rounds} rounds, $${r.usd.toFixed(3)}`);
  }
  if (mode !== 'probes' && out.reply === undefined) {
    const r = await looking(model, look, [...head, { role: 'user', content: fill(LOOKUP_CONTINUE, { message: c.message, own: tool ? '`recall`' : '`grep` and `read`' }) }], { purpose: `lookup reply ${spec}` });
    Object.assign(out, { usd: out.usd + r.usd, reply: r.text, reply_usd: r.usd, reply_rounds: r.rounds, reply_lookups: r.lookups, reply_tokens_all_rounds: r.tokens, context_tokens: r.first });
    console.log(`[${spec}] ${c.id}: reply after ${r.lookups} lookups, $${r.usd.toFixed(3)}`);
  }
  writeJson(dest, out);
}

async function answer(): Promise<void> {
  const model = new Model(parallel);
  const mode = flag('mode', 'probes');
  const jobs = cases().flatMap((c) => arms.map((spec) => ({ c, spec })));
  await pool(
    jobs,
    parallel,
    async ({ c, spec }) => {
      if (!existsSync(ctxPath(spec, c.id))) throw new Error('not compacted yet');
      if (lookup) return answerLookingUp(model, c, spec, mode);
      const dest = ansPath(spec, c.id);
      const had = existsSync(dest) ? readJson(dest) : {};
      const { context } = readJson(ctxPath(spec, c.id));
      const head: [string, string][] = [['developer', PROMPTS.BRIEF], ['user', `<context>\n${context}\n</context>`]];
      const key = createHash('sha1').update(`${c.id}/${spec}`).digest('hex').slice(0, 16);
      const out = { arm: spec, context_chars: context.length, usd: 0, ...had };
      const theirs = REPLAY_ARM[spec] && c.source === 'intern' ? join(REPLAY, 'out', REPLAY_ARM[spec], `${c.id}.json`) : '';
      if (mode !== 'probes' && out.reply === undefined && theirs && existsSync(theirs)) {
        // The replay run answered this very context with this prompt and model: its reply is used, not paid for again.
        Object.assign(out, { reply: readJson(theirs).reply, reply_from: 'replay run' });
      }
      if (mode !== 'probes' && out.reply === undefined) {
        const r = await model.ask([...head, ['user', fill(PROMPTS.CONTINUE, { message: c.message })]], {
          purpose: `reply ${spec}`, cacheKey: key,
        });
        Object.assign(out, { reply: r.text, context_tokens: r.usage.input_tokens, usd: out.usd + r.usd });
      }
      if (mode !== 'reply' && out.answers?.length !== c.questions.length) {
        const listed = c.questions.map((q, n) => `${n + 1}. ${q.question}`).join('\n');
        const r = await model.ask([...head, ['user', fill(PROMPTS.PROBE, { questions: listed })]], {
          purpose: `probe ${spec}`, cacheKey: key, schema: answersSchema(c.questions.length), effort: 'low',
        });
        Object.assign(out, { answers: r.json.answers, probe_tokens: r.usage.input_tokens, usd: out.usd + r.usd,
                             cached: r.usage.input_tokens_details?.cached_tokens ?? 0 });
      }
      writeJson(dest, out);
      console.log(`[${spec}] ${c.id}: ${Math.round((out.probe_tokens ?? out.context_tokens) / 1000)}K context`);
    },
    (j) => `${j.spec} ${j.c.id}`,
  );
  console.log(`spent $${spent().toFixed(2)} so far`);
}

/** The arms whose context is, character for character, one the replay run already replied from. */
const REPLAY_ARM: Record<string, string> = { full: 'full', 'truncate@35': 'truncate', 'intern-main': 'main', 'intern-main15': 'main15' };

const judgePath = (id: string) => join(BENCH, 'judge', flag('tag', 'final'), `${id}.json`);

/** The next step: every arm's reply to the user's next message, scored 0-3 against what really happened next by a
 * judge that reads the whole history and does not know which arm wrote which (the replay bench's judge). */
async function judge(): Promise<void> {
  const model = new Model(parallel);
  await pool(
    cases(),
    parallel,
    async (c) => {
      if (existsSync(judgePath(c.id))) return;
      // `--lookup-arm` names arms whose reply was made with the archive to search (grep and read), `--recall-arm`
      // those made with the `recall` tool: they are judged with the rest.
      const replies = new Map<string, string>();
      for (const [name, path] of [...arms.map((a) => [a, join(BENCH, 'ans', a, `${c.id}.json`)]), ...list('lookup-arm').map((a) => [`${a}+lookup`, join(BENCH, 'ans-lookup', a, `${c.id}.json`)]),
        ...list('recall-arm').map((a) => [`${a}+recall`, join(BENCH, 'ans-tool-recall', a, `${c.id}.json`)])]) {
        if (existsSync(path) && readJson(path).reply !== undefined) replies.set(name, readJson(path).reply);
      }
      const have = [...replies.keys()];
      if (!have.includes('full') || have.length < 2) return console.log(`not judged ${c.id}: replies from ${have.join() || 'none'}`);
      const next = rng(c.id);
      const order = [...have].sort().map((a) => [next(), a] as const).sort((x, y) => x[0] - y[0]).map(([, a]) => a);
      const labels = order.map((_, n) => `C${n + 1}`);
      const shown = order.map((a, i) => `<candidate ${labels[i]}>\n${replies.get(a)}\n</candidate ${labels[i]}>`).join('\n\n');
      const one = { type: 'object', additionalProperties: false, required: ['lapses', 'score'],
        properties: { lapses: { type: 'array', items: { type: 'string' } }, score: { type: 'integer', enum: [0, 1, 2, 3] } } };
      const schema = { type: 'object', additionalProperties: false, required: ['relevant', ...labels],
        properties: { relevant: { type: 'array', items: { type: 'string' } }, ...Object.fromEntries(labels.map((l) => [l, one])) } };
      const r = await model.ask(
        [['user', fill(PROMPTS.JUDGE, { prefix: rendered(loadPrefix(c)), message: c.message, future: c.future, candidates: shown })]],
        { purpose: 'judge', schema, effort: 'high' },
      );
      writeJson(judgePath(c.id), { relevant: r.json.relevant, usd: r.usd, arms: Object.fromEntries(order.map((a, i) => [a, r.json[labels[i]]])) });
      console.log(`judged ${c.id}: ${order.length} arms, $${r.usd.toFixed(3)}`);
    },
    (c) => c.id,
  );
  console.log(`spent $${spent().toFixed(2)} so far`);
}

function judged(): void {
  const rows = cases().filter((c) => existsSync(judgePath(c.id))).map((c) => readJson(judgePath(c.id)).arms as Record<string, { score: number; lapses: string[] }>);
  console.log(`${SPLIT}: ${rows.length} cases judged`);
  console.log('| arm | cases | next step (0-3) | vs full [95% CI] | lapse (≤1) |');
  console.log('|---|---|---|---|---|');
  for (const arm of arms) {
    const mine = rows.filter((r) => r[arm]);
    if (!mine.length) continue;
    const scores = mine.map((r) => r[arm].score);
    console.log(
      `| ${arm} | ${mine.length} | ${mean(scores).toFixed(2)} | ${arm === 'full' ? '–' : interval(mine.map((r) => r[arm].score - r.full.score))} ` +
        `| ${((scores.filter((x) => x <= 1).length / scores.length) * 100).toFixed(0)}% |`,
    );
  }
}

/** Where each arm loses: questions right by the third of the history their answer is in and by the agent the
 * session came from, and whether a missed answer's exact terms were cut from the context or were still in it. */
function patterns(): void {
  const picked = cases().filter((c) => existsSync(gradePath('full', c.id)));
  const pct = (xs: boolean[]) => (xs.length ? `${((xs.filter(Boolean).length / xs.length) * 100).toFixed(0)}%` : '–');
  console.log('| arm | part 1 (oldest) | part 2 | part 3 (newest) | Intern | Claude Code | pi | Codex | missed | of them: a term cut / every term still there |');
  console.log('|---|---|---|---|---|---|---|---|---|---|');
  for (const arm of arms) {
    const rows: { part: number; source: string; right: boolean; cut: boolean }[] = [];
    for (const c of picked) {
      if (!existsSync(gradePath(arm, c.id)) || !existsSync(ctxPath(arm, c.id))) continue;
      const full: string[] = readJson(gradePath('full', c.id)).grades;
      const g: string[] = readJson(gradePath(arm, c.id)).grades;
      const ctx: string = readJson(ctxPath(arm, c.id)).context.toLowerCase();
      const whole = rendered(loadPrefix(c)).toLowerCase();
      c.questions.forEach((q, n) => {
        if (full[n] !== 'correct') return;
        const terms = keyTerms(q.answer).filter((t) => whole.includes(t));
        rows.push({ part: q.part, source: c.source, right: g[n] === 'correct', cut: terms.some((t) => !ctx.includes(t)) });
      });
    }
    if (!rows.length) continue;
    const of = (f: (r: (typeof rows)[0]) => boolean) => pct(rows.filter(f).map((r) => r.right));
    const missed = rows.filter((r) => !r.right);
    console.log(
      `| ${arm} | ${of((r) => r.part === 1)} | ${of((r) => r.part === 2)} | ${of((r) => r.part === 3)} | ${of((r) => r.source === 'intern')} ` +
        `| ${of((r) => r.source === 'claude')} | ${of((r) => r.source === 'pi')} | ${of((r) => r.source === 'codex')} | ${missed.length} of ${rows.length} | ${missed.filter((r) => r.cut).length} / ${missed.filter((r) => !r.cut).length} |`,
    );
  }
}

const GRADES = ['correct', 'partial', 'wrong', 'abstained'];

async function grade(): Promise<void> {
  const model = new Model(parallel);
  await pool(
    cases(),
    parallel,
    async (c) => {
      const todo = arms.filter((a) => existsSync(ansPath(a, c.id)) && readJson(ansPath(a, c.id)).answers &&
        !(existsSync(gradePath(a, c.id)) && readJson(gradePath(a, c.id)).grades.length === c.questions.length));
      if (!todo.length) return;
      const next = rng(c.id + todo.join());
      const order = [...todo].sort().map((a) => [next(), a] as const).sort((x, y) => x[0] - y[0]).map(([, a]) => a);
      const labels = order.map((_, n) => `C${n + 1}`);
      const questions = c.questions.map((q, n) => `${n + 1}. ${q.question}\n   Reference: ${q.answer}`).join('\n');
      const answered = order
        .map((a, i) => {
          const answers: string[] = readJson(ansPath(a, c.id)).answers;
          return `<candidate ${labels[i]}>\n${answers.map((x, n) => `${n + 1}. ${x}`).join('\n')}\n</candidate ${labels[i]}>`;
        })
        .join('\n\n');
      const one = { type: 'array', minItems: c.questions.length, maxItems: c.questions.length, items: { type: 'string', enum: GRADES } };
      const schema = { type: 'object', additionalProperties: false, required: labels, properties: Object.fromEntries(labels.map((l) => [l, one])) };
      const r = await model.ask([['user', fill(PROMPTS.GRADE, { questions, candidates: answered })]], { purpose: 'grade', schema });
      order.forEach((a, i) => writeJson(gradePath(a, c.id), { grades: r.json[labels[i]] }));
      console.log(`graded ${c.id}: ${order.length} arms`);
    },
    (c) => c.id,
  );
  console.log(`spent $${spent().toFixed(2)} so far`);
}

function report(): void {
  const vs = flag('vs', 'truncate@35');
  const picked = cases().filter((c) => existsSync(gradePath('full', c.id)));
  // Per case, the questions the whole history answers right: one it misses is the question's fault, not an arm's.
  const valid = new Map(picked.map((c) => [c.id, readJson(gradePath('full', c.id)).grades.flatMap((g: string, n: number) => (g === 'correct' ? [n] : []))]));
  const asked = picked.reduce((n, c) => n + c.questions.length, 0);
  console.log(`${SPLIT}: ${picked.length} cases; ${[...valid.values()].reduce((n, v) => n + v.length, 0)} of ${asked} questions scored`);
  console.log(`| arm | cases | questions right | vs ${vs} [95% CI] | partial | abstained | wrong | retention | context tokens (median) | compact $ / case | compact s (median) |`);
  console.log('|---|---|---|---|---|---|---|---|---|---|---|');
  const right = (arm: string, c: Case): number | undefined => {
    if (!existsSync(gradePath(arm, c.id))) return undefined;
    const g: string[] = readJson(gradePath(arm, c.id)).grades;
    const v: number[] = valid.get(c.id)!;
    return v.length ? v.filter((n) => g[n] === 'correct').length / v.length : undefined;
  };
  for (const arm of arms) {
    const rows = picked.filter((c) => existsSync(gradePath(arm, c.id)));
    if (!rows.length) continue;
    const grades = rows.flatMap((c) => valid.get(c.id)!.map((n: number) => readJson(gradePath(arm, c.id)).grades[n]));
    const share = (g: string) => `${((grades.filter((x) => x === g).length / Math.max(1, grades.length)) * 100).toFixed(0)}%`;
    const diffs = rows.flatMap((c) => {
      const a = right(arm, c), b = right(vs, c);
      return a === undefined || b === undefined ? [] : [a - b];
    });
    const ctx = rows.filter((c) => existsSync(ctxPath(arm, c.id))).map((c) => ({ c, o: readJson(ctxPath(arm, c.id)) }));
    const ans = rows.map((c) => readJson(ansPath(arm, c.id)));
    const kept = ctx.flatMap(({ c, o }) => retention(c, o.context).filter((_, n) => valid.get(c.id)!.includes(n)));
    console.log(
      `| ${arm} | ${rows.length} | ${share('correct')} | ${arm === vs ? '–' : interval(diffs)} | ${share('partial')} | ${share('abstained')} ` +
        `| ${share('wrong')} | ${(mean(kept) * 100).toFixed(0)}% | ${(median(ans.map((a) => a.probe_tokens ?? a.context_tokens)) / 1000).toFixed(1)}K ` +
        `| ${mean(ctx.map((r) => (r.o.stats.drexUsd ?? 0) + (r.o.stats.llmUsd ?? 0))).toFixed(4)} | ${median(ctx.map((r) => r.o.stats.seconds)).toFixed(1)} |` +
        (lookup && arm !== 'full' ? ` ${mean(ans.map((a) => a.lookups)).toFixed(1)} lookups in ${mean(ans.map((a) => a.rounds)).toFixed(1)} rounds, ${(mean(ans.map((a) => a.tokens_all_rounds)) / 1000).toFixed(1)}K tokens over all rounds, $${mean(ans.map((a) => a.usd + (a.drex_usd ?? 0))).toFixed(3)} an answer |` : ''),
    );
  }
  const drex = join(BENCH, 'drex-spend.jsonl');
  const onDrex = existsSync(drex) ? readFileSync(drex, 'utf8').split('\n').reduce((n, l) => n + (l ? JSON.parse(l).usd : 0), 0) : 0;
  console.log(`\nspent $${spent().toFixed(2)} so far on the model, $${onDrex.toFixed(2)} on Drex`);
}

/** The renderer and `truncate` against the replay run: the contexts must be the same length, character for character. */
function parity(): void {
  let off = 0;
  for (const c of allCases().filter((x) => x.source === 'intern')) {
    for (const name of ['full', 'truncate']) {
      const old = readJson(join(REPLAY, 'out', name, `${c.id}.json`)).context_chars;
      const prefix = loadPrefix(c);
      const { arm } = parseArm(name);
      arm({ c, prefix, budget: 0.35 * c.window, share: 0.35, model: undefined as never }).then((o) => {
        if (pyLen(o.context) !== old) console.log(`${name} ${c.id}: ${pyLen(o.context)} here, ${old} there`), off++;
      });
    }
  }
  setTimeout(() => console.log(off ? `${off} differ` : 'full and truncate match the replay run on every case'), 3000);
}

/** Five more questions a case, written as the first five were and told not to repeat them. */
async function questions(): Promise<void> {
  const model = new Model(parallel);
  await pool(
    cases(),
    parallel,
    async (c) => {
      const dest = join(BENCH, 'extra', `${c.id}.json`);
      if (existsSync(dest)) return;
      const first = readJson(join(c.dir, 'case.json')).questions;
      const already = first.map((q: any, n: number) => `${n + 1}. ${q.question}`).join('\n');
      const prompt = fill(PROMPTS.ASK, { prefix: parts(loadPrefix(c)), message: c.message, future: c.future }) +
        `\n\nThese five questions are already written. Write five more, about other facts:\n${already}`;
      const r = await model.ask([['user', prompt]], { purpose: 'questions', schema: QUESTIONS, effort: 'high' });
      writeJson(dest, { questions: r.json.questions.slice(0, 5), usd: r.usd });
      console.log(`questions ${c.id}: $${r.usd.toFixed(3)}`);
    },
    (c) => c.id,
  );
  console.log(`spent $${spent().toFixed(2)} so far`);
}

/** Where the questions' answers live in a session, and whether an arm's ranking finds them: signals, not scores. */
function diag(): void {
  const { readSession } = sessionModule;
  const where = { text: 0, tail: 0, input: 0, output: 0, nowhere: 0 };
  const aucs: Record<string, number[]> = {};
  let terms = 0;
  for (const c of cases()) {
    const prefix = loadPrefix(c);
    let s = readSession(prefix, Infinity);
    const tail = newest(prefix, 0.25 * 0.35 * c.window);
    const low = (x: string) => x.toLowerCase();
    const text = low(s.items.filter((i) => i.kind === 'user' || i.kind === 'text').map((i) => i.body).join('\n'));
    const recent = low(s.items.filter((i) => i.msg >= tail).map((i) => i.body).join('\n'));
    const inputs = low(s.items.filter((i) => i.kind === 'call').map((i) => i.body).join('\n'));
    const outputs = low(s.items.filter((i) => i.kind === 'result').map((i) => i.body).join('\n'));
    const wanted = new Set<string>();
    for (const q of c.questions) {
      for (const t of keyTerms(q.answer)) {
        terms++;
        if (text.includes(t)) where.text++;
        else if (recent.includes(t)) where.tail++;
        else if (inputs.includes(t)) where.input++, wanted.add(t);
        else if (outputs.includes(t)) where.output++, wanted.add(t);
        else where.nowhere++;
      }
    }
    for (const spec of arms) {
      if (!existsSync(ctxPath(spec, c.id))) continue;
      const ctx = readJson(ctxPath(spec, c.id));
      const d: Record<string, { needed: number; gist: number; msg: number }> = ctx.decisions ?? {};
      if (Array.isArray(d)) continue;
      s = readSession(prefix, ctx.stats.chunkChars || Infinity);
      const unitText = (id: string): string => {
        if (id.startsWith('c')) return s.items.find((i) => i.kind === 'call' && i.id === 't' + id.slice(1))!.body;
        const item = s.byId.get(id.split('.')[0])!;
        const part = item.parts.find((p) => p.id === id)!;
        return item.body.slice(part.from, part.to);
      };
      const rows = Object.entries(d).map(([id, u]) => ({ ...u, gold: [...wanted].some((t) => low(unitText(id)).includes(t)) }));
      const gold = rows.filter((r) => r.gold), rest = rows.filter((r) => !r.gold);
      if (!gold.length || !rest.length) continue;
      const auc = (key: (r: (typeof rows)[0]) => number) =>
        mean(gold.flatMap((g) => rest.map((r) => (key(g) > key(r) ? 1 : key(g) === key(r) ? 0.5 : 0))));
      (aucs[`${spec} needed`] ??= []).push(auc((r) => r.needed));
      (aucs[`${spec} needed+gist`] ??= []).push(auc((r) => r.needed + r.gist));
      (aucs[`${spec} recency`] ??= []).push(auc((r) => r.msg));
    }
  }
  const pct = (n: number) => `${((n / terms) * 100).toFixed(0)}%`;
  console.log(`${terms} key terms of the reference answers: ${pct(where.text)} in user or assistant text, ${pct(where.tail)} only in the newest messages, ` +
    `${pct(where.input)} only in older tool inputs, ${pct(where.output)} only in older tool outputs, ${pct(where.nowhere)} not in the session as written`);
  for (const [name, xs] of Object.entries(aucs)) console.log(`AUC ${name}: ${mean(xs).toFixed(3)} over ${xs.length} cases`);
}

function split(): void {
  const all = allCases();
  const tune = tuningIds(all);
  console.log(`${all.length} cases: ${tune.size} tuning, ${all.length - tune.size} held out`);
  console.log([...tune].join(' '));
}

const steps: Record<string, () => unknown> = { compact, answer, grade, judge, judged, report, patterns, parity, split, sizes, questions, diag };
if (!steps[step]) {
  console.log(`steps: ${Object.keys(steps).join(', ')}`);
  process.exit(1);
}
await steps[step]();
