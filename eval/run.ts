/** The eval's command line: `node eval/run.ts <step> [--arm a,b] [--split dev|test|new|heldout|all] [--case id,id]`.
 * eval/README.md walks through a run on your own sessions. */
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { rendered } from '../src/messages.ts';
import { readSession } from '../src/session.ts';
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

/** The second protocol: the questions, with the archive to search. */
async function answerLookingUp(model: Model, c: Case, spec: string): Promise<void> {
  const dest = ansPath(spec, c.id);
  const out = existsSync(dest) ? readJson(dest) : { arm: spec, usd: 0 };
  const ctx = readJson(ctxPath(spec, c.id));
  const archive: string[] = (ctx.archive ?? readSession(loadPrefix(c)).archive).split('\n');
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
  if (out.answers?.length !== c.questions.length) {
    const listed = c.questions.map((q, n) => `${n + 1}. ${q.question}`).join('\n');
    const r = await looking(model, look, [...head, { role: 'user', content: fill(LOOKUP_PROBE, { questions: listed }) }], {
      purpose: `lookup ${spec}`, schema: answersSchema(c.questions.length), effort: 'low',
    });
    Object.assign(out, { usd: out.usd + r.usd, rounds: r.rounds, lookups: r.lookups, tokens_all_rounds: r.tokens, probe_tokens: r.first, answers: r.json.answers, drex_usd: drexUsd });
    if (drexUsd) appendFileSync(join(BENCH, 'drex-spend.jsonl'), JSON.stringify({ arm: `${protocol} ${spec}`, id: c.id, usd: drexUsd }) + '\n');
    console.log(`[${spec}] ${c.id}: ${r.lookups} lookups in ${r.rounds} rounds, $${r.usd.toFixed(3)}`);
  }
  writeJson(dest, out);
}

async function answer(): Promise<void> {
  const model = new Model(parallel);
  const jobs = cases().flatMap((c) => arms.map((spec) => ({ c, spec })));
  await pool(
    jobs,
    parallel,
    async ({ c, spec }) => {
      if (!existsSync(ctxPath(spec, c.id))) throw new Error('not compacted yet');
      if (lookup) return answerLookingUp(model, c, spec);
      const dest = ansPath(spec, c.id);
      const out = { arm: spec, usd: 0, ...(existsSync(dest) ? readJson(dest) : {}) };
      if (out.answers?.length === c.questions.length) return;
      const { context } = readJson(ctxPath(spec, c.id));
      const listed = c.questions.map((q, n) => `${n + 1}. ${q.question}`).join('\n');
      const r = await model.ask(
        [['developer', PROMPTS.BRIEF], ['user', `<context>\n${context}\n</context>`], ['user', fill(PROMPTS.PROBE, { questions: listed })]],
        { purpose: `probe ${spec}`, cacheKey: createHash('sha1').update(`${c.id}/${spec}`).digest('hex').slice(0, 16), schema: answersSchema(c.questions.length), effort: 'low' },
      );
      writeJson(dest, { ...out, context_chars: context.length, answers: r.json.answers, probe_tokens: r.usage.input_tokens, usd: out.usd + r.usd });
      console.log(`[${spec}] ${c.id}: ${Math.round(r.usage.input_tokens / 1000)}K context`);
    },
    (j) => `${j.spec} ${j.c.id}`,
  );
  console.log(`spent $${spent().toFixed(2)} so far`);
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
        (lookup && arm !== 'full' ? ` ${mean(ans.map((a) => a.lookups)).toFixed(1)} lookups in ${mean(ans.map((a) => a.rounds)).toFixed(1)} rounds, ${(mean(ans.map((a) => a.tokens_all_rounds)) / 1000).toFixed(1)}K tokens over all rounds, $${mean(ans.map((a) => a.usd + (a.drex_usd ?? 0))).toFixed(3)} a case |` : ''),
    );
  }
  const drex = join(BENCH, 'drex-spend.jsonl');
  const onDrex = existsSync(drex) ? readFileSync(drex, 'utf8').split('\n').reduce((n, l) => n + (l ? JSON.parse(l).usd : 0), 0) : 0;
  console.log(`\nspent $${spent().toFixed(2)} so far on the model, $${onDrex.toFixed(2)} on Drex`);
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

function split(): void {
  const all = allCases();
  const tune = tuningIds(all);
  console.log(`${all.length} cases: ${tune.size} tuning, ${all.length - tune.size} held out`);
  console.log([...tune].join(' '));
}

const steps: Record<string, () => unknown> = { compact, answer, grade, report, patterns, questions, split, sizes };
if (!steps[step]) {
  console.log(`steps: ${Object.keys(steps).join(', ')}`);
  process.exit(1);
}
await steps[step]();
