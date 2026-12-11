/** The pi extension in a running pi, over RPC, with no other extension loaded.
 *
 *   node eval/live.ts replay [--case id,id] [--n 6] [--keep 0.35]
 *       Real pi sessions of the held-out cases, cut where the case cuts them, opened in pi, compacted with
 *       `/compact`, then asked the case's questions with `recall` as the only tool. Graded as the eval grades.
 *   node eval/live.ts task [--at 30000]
 *       A fresh task in a scratch copy of this repo that makes the agent read far more than `--at` tokens, so the
 *       extension compacts between turns, several times, while the agent works. The answers are checked against
 *       the files.
 *
 * Results go to .bench/live/. The model is the eval's, through pi's openai provider. */
import { spawn, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { BENCH, MODEL, Model, PROMPTS, ROOT, charge, env, fill, readJson, selectCases, spent, writeJson, type Case } from './lib.ts';

const args = process.argv.slice(3);
const flag = (name: string, fallback: string): string => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback);
const OUT = join(BENCH, 'live');

/** pi in RPC mode: commands in, responses and events out, one JSON record a line. */
class Pi {
  private proc: ChildProcess;
  private buffer = '';
  private next = 0;
  private waiting = new Map<string, (r: any) => void>();
  private watchers = new Set<(e: any) => void>();
  events: any[] = [];
  stderr = '';

  constructor(cwd: string, more: string[], vars: Record<string, string>) {
    const base = ['--mode', 'rpc', '-ne', '-ns', '-np', '-nc', '--no-mcp', '-e', join(ROOT, 'pi/index.ts'), '--model', `openai/${MODEL}`, '--thinking', 'low'];
    this.proc = spawn('pi', [...base, ...more], { cwd, env: { ...process.env, OPENAI_API_KEY: env('OPENAI_API_KEY'), DREX_API_KEY: env('DREX_API_KEY'), ...vars }, stdio: ['pipe', 'pipe', 'pipe'] });
    this.proc.stderr!.on('data', (d) => (this.stderr += d));
    this.proc.stdout!.on('data', (d) => {
      this.buffer += d;
      for (let at = this.buffer.indexOf('\n'); at >= 0; at = this.buffer.indexOf('\n')) {
        const line = this.buffer.slice(0, at).trim();
        this.buffer = this.buffer.slice(at + 1);
        if (!line) continue;
        const record = JSON.parse(line);
        if (record.type === 'response' && this.waiting.has(record.id)) this.waiting.get(record.id)!(record);
        else {
          this.events.push(record);
          for (const w of this.watchers) w(record);
        }
      }
    });
  }

  send(command: Record<string, unknown>): Promise<any> {
    const id = `c${++this.next}`;
    return new Promise((done, fail) => {
      this.waiting.set(id, (r) => (r.success ? done(r.data) : fail(new Error(`${command.type}: ${r.error}`))));
      this.proc.once('exit', (code) => fail(new Error(`pi exited (${code}): ${this.stderr.slice(-600)}`)));
      this.proc.stdin!.write(JSON.stringify({ id, ...command }) + '\n');
    });
  }

  /** Sends a prompt and waits until pi will not go on by itself. */
  async prompt(message: string): Promise<void> {
    const settled = new Promise<void>((done) => {
      const w = (e: any) => e.type === 'agent_settled' && (this.watchers.delete(w), done());
      this.watchers.add(w);
    });
    await this.send({ type: 'prompt', message });
    await settled;
  }

  close(): Promise<void> {
    return new Promise((done) => {
      if (this.proc.exitCode !== null) return done();
      this.proc.once('exit', () => done());
      this.proc.stdin!.end();
    });
  }
}

const lines = (path: string): any[] => readFileSync(path, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
const blocks = (content: unknown): any[] => (typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : []);
const textOf = (content: unknown): string => blocks(content).filter((b) => b.type === 'text').map((b) => b.text).join('\n');

/** The case's session file up to its cut, as a session pi can open: the header and the entries on the path the
 * case was read from (newcases.ts), stopping before the message the user is about to write. */
function sessionUpToCut(c: Case, into: string): string {
  const name = (c as any).session as string;
  const root = join(homedir(), '.pi/agent/sessions');
  const dir = readdirSync(root).find((d) => existsSync(join(root, d, name)));
  if (!dir) throw new Error(`no session file ${name}`);
  const all = lines(join(root, dir, name));
  const first = all.findIndex((e) => e.type === 'compaction');
  const live = first < 0 ? all : all.slice(0, first);
  const byId = new Map(live.filter((e) => e.id).map((e) => [e.id, e]));
  const chain: any[] = [];
  for (let e = live.findLast((x) => x.id && x.message); e; e = byId.get(e.parentId)) chain.push(e);
  chain.reverse();
  let n = 0, end = -1;
  for (const [i, e] of chain.entries()) {
    const m = e.message;
    if (e.type !== 'message' || !m) continue;
    const counts = m.role === 'toolResult' || (m.role === 'user' && textOf(m.content).trim()) || (m.role === 'assistant' && (textOf(m.content).trim() || blocks(m.content).some((b) => b.type === 'toolCall')));
    if (!counts) continue;
    if (n === (c as any).cut) {
      if (textOf(m.content) !== (c as any).message) throw new Error(`${c.id}: the entry at the cut is not the case's message`);
      end = i;
      break;
    }
    n++;
  }
  if (end < 0) throw new Error(`${c.id}: cut not found`);
  const file = join(into, `${c.id}.jsonl`);
  // The copy lives in the scratch folder, and so does its working directory: no tool can reach the real project.
  writeFileSync(file, [{ ...all[0], cwd: into }, ...chain.slice(0, end)].map((e) => JSON.stringify(e)).join('\n') + '\n');
  return file;
}

const GRADES = ['correct', 'partial', 'wrong', 'abstained'];

async function replay(): Promise<void> {
  const only = flag('case', '').split(',').filter(Boolean);
  const cases = selectCases('new', only).filter((c) => c.id.startsWith('pi-')).sort((a, b) => (b as any).tokens - (a as any).tokens).slice(0, only.length || Number(flag('n', '6')));
  const keep = flag('keep', '0.35');
  const model = new Model(4);
  mkdirSync(OUT, { recursive: true });
  for (const c of cases) {
    const out = join(OUT, `replay-${c.id}@${keep}.json`);
    if (existsSync(out)) continue;
    const scratch = mkdtempSync(join(tmpdir(), 'drex-compact-live-'));
    const file = sessionUpToCut(c, scratch);
    // The case's window stands in for the model's: the budget is then the eval's, `keep` of that window.
    const pi = new Pi(scratch, ['--session', file, '--no-builtin-tools'], { DREX_COMPACT_AT: String((c as any).window), DREX_COMPACT_KEEP: keep, DREX_COMPACT_HOME: join(scratch, 'home') });
    try {
      // The stored session carries what its own turns cost: only what is added here is this run's.
      const before = (await pi.send({ type: 'get_session_stats' })).cost ?? 0;
      const started = performance.now();
      const compacted = await pi.send({ type: 'compact' });
      const seconds = (performance.now() - started) / 1000;
      if (!compacted.details?.drexCompact) throw new Error(`${c.id}: pi compacted by itself: ${JSON.stringify(pi.events.filter((e) => e.type === 'extension_ui_request').slice(-2))}`);
      const listed = c.questions.map((q, n) => `${n + 1}. ${q.question}`).join('\n');
      await pi.prompt(
        `Answer these questions about the session, each in a sentence or two. Use your context, and recall what your context does not tell you. If neither tells you, answer "not in my context" rather than guess.\n\n${listed}\n\n` +
          `Reply with a JSON array of ${c.questions.length} strings and nothing else.`,
      );
      const text: string = (await pi.send({ type: 'get_last_assistant_text' })).text ?? '';
      const stats = await pi.send({ type: 'get_session_stats' });
      const answers: string[] = JSON.parse(text.slice(text.indexOf('['), text.lastIndexOf(']') + 1));
      if (answers.length !== c.questions.length) throw new Error(`${c.id}: ${answers.length} answers`);
      const recalls = pi.events.filter((e) => e.type === 'tool_execution_start' && e.toolName === 'recall');
      const questions = c.questions.map((q, n) => `${n + 1}. ${q.question}\n   Reference: ${q.answer}`).join('\n');
      const candidates = `<candidate C1>\n${answers.map((x, n) => `${n + 1}. ${x}`).join('\n')}\n</candidate C1>`;
      const one = { type: 'array', minItems: answers.length, maxItems: answers.length, items: { type: 'string', enum: GRADES } };
      const graded = await model.ask([['user', fill(PROMPTS.GRADE, { questions, candidates })]], { purpose: 'grade live', schema: { type: 'object', additionalProperties: false, required: ['C1'], properties: { C1: one } } });
      const usd = (stats.cost ?? 0) - before;
      charge('live replay', usd);
      writeJson(out, {
        id: c.id, session_tokens: (c as any).tokens, window: (c as any).window, keep: Number(keep), compact_seconds: seconds, tokens_before: compacted.tokensBefore, tokens_after: compacted.estimatedTokensAfter,
        drex: compacted.details.drexCompact.stats, recalls: recalls.length, recall_questions: recalls.map((e) => e.args?.questions), answers, grades: graded.json.C1, pi_usd: usd,
      });
      console.log(`${c.id}: ${compacted.tokensBefore} -> ${compacted.estimatedTokensAfter} tokens in ${seconds.toFixed(1)}s, ${recalls.length} recall calls, grades ${graded.json.C1.join(' ')}`);
    } catch (e) {
      console.log(`FAILED ${c.id}: ${e instanceof Error ? e.message : e}\n${pi.stderr.slice(-400)}`);
    } finally {
      await pi.close();
    }
  }
  // Only the questions the full session answers right count, as in the report.
  let right = 0, scored = 0, calls = 0, n = 0;
  const pct = Math.round(Number(keep) * 100);
  const cut: Record<string, [number, number]> = { [`spans:traces=drex@${pct}`]: [0, 0], [`truncate@${pct}`]: [0, 0] };
  for (const c of cases) {
    const out = join(OUT, `replay-${c.id}@${keep}.json`);
    if (!existsSync(out)) continue;
    const r = readJson(out);
    const full: string[] = readJson(join(BENCH, 'grade/full', `${c.id}.json`)).grades;
    full.forEach((g, i) => g === 'correct' && (scored++, (right += Number(r.grades[i] === 'correct'))));
    for (const arm of Object.keys(cut)) {
      const g: string[] = readJson(join(BENCH, 'grade', arm, `${c.id}.json`)).grades;
      full.forEach((f, i) => f === 'correct' && (cut[arm][1]++, (cut[arm][0] += Number(g[i] === 'correct'))));
    }
    calls += r.recalls;
    n++;
  }
  console.log(`\nlive in pi, ${n} cases: ${right} of ${scored} questions right (${((100 * right) / scored).toFixed(0)}%), ${(calls / n).toFixed(1)} recall calls a case`);
  for (const [arm, [a, b]] of Object.entries(cut)) console.log(`  the eval on the same cases, context alone, ${arm}: ${a} of ${b} (${((100 * a) / b).toFixed(0)}%)`);
  console.log(`spent $${spent().toFixed(2)} so far`);
}

async function task(): Promise<void> {
  const at = flag('at', '30000');
  const scratch = mkdtempSync(join(tmpdir(), 'drex-compact-task-'));
  for (const d of ['src', 'eval', 'test', 'pi']) cpSync(join(ROOT, d), join(scratch, d), { recursive: true });
  cpSync(join(ROOT, 'package.json'), join(scratch, 'package.json'));
  for (const key of ['live.ts', 'hosts.ts']) rmSync(join(scratch, 'eval', key)); // they hold these questions and their answers
  const pi = new Pi(scratch, ['--session-dir', join(scratch, '.sessions'), '--tools', 'read,bash,write,recall'], { DREX_COMPACT_AT: at, DREX_COMPACT_HOME: join(scratch, 'home') });
  const ask = `Read every .ts file under src/, eval/ and pi/ in full with the read tool, one file a call, src/ first, in alphabetical order. Do not use bash to read them, do not skip any, and read each file once only: for anything in a file you have already read, use your context or recall. ` +
    `Only when you have read them all, write ANSWERS.md with the answers to these, each on its own line as "<number>. <answer>":\n` +
    `1. In src/drex.ts, the exact value of MAX_QUESTIONS.\n2. In src/drex.ts, the HTTP status codes in RETRIED, ascending, comma-separated.\n` +
    `3. In src/messages.ts, the exact value of MESSAGE_OVERHEAD_CHARS.\n4. In src/prune.ts, the exact values of SMALL, HEAD and EXCERPT, in that order, comma-separated.\n` +
    `5. In src/brief.ts, the default tailShare of the function brief.\n6. In eval/lib.ts, the exact value of SPEND_CAP_USD's default.\n7. In src/session.ts, the name of the function that cuts a body into pieces.`;
  try {
    const started = performance.now();
    await pi.prompt(ask);
    const stats = await pi.send({ type: 'get_session_stats' });
    const compactions = pi.events.filter((e) => e.type === 'compaction_end' || (e.type === 'turn_end' && false));
    const entries: any[] = (await pi.send({ type: 'get_entries' })).entries ?? [];
    const made = entries.filter((e) => e.type === 'compaction');
    const recalls = pi.events.filter((e) => e.type === 'tool_execution_start' && e.toolName === 'recall');
    const reads = pi.events.filter((e) => e.type === 'tool_execution_start' && e.toolName === 'read');
    const answers = existsSync(join(scratch, 'ANSWERS.md')) ? readFileSync(join(scratch, 'ANSWERS.md'), 'utf8') : '';
    const want = ['512', '408, 429, 500, 502, 503, 529', '12', '240, 200, 300', '0.5', '300', 'pieces'];
    const got = want.map((w, n) => {
      const line = answers.split('\n').find((l) => l.trim().startsWith(`${n + 1}.`)) ?? '';
      return line.replace(/\s+/g, '').includes(w.replace(/\s+/g, ''));
    });
    charge('live task', stats.cost ?? 0);
    mkdirSync(OUT, { recursive: true });
    writeJson(join(OUT, `task@${at}.json`), {
      at: Number(at), seconds: (performance.now() - started) / 1000, turns: pi.events.filter((e) => e.type === 'turn_end').length, reads: reads.length,
      compactions: made.map((e) => ({ by_drex: Boolean(e.details?.drexCompact), first_kept: e.firstKeptEntryId, summary_tokens: Math.round(e.summary.length / 3), stats: e.details?.drexCompact?.stats })),
      compaction_events: compactions.length, recalls: recalls.map((e) => e.args?.questions), answers, right: got, context_now: stats.contextUsage, pi_usd: stats.cost,
      notices: pi.events.filter((e) => e.type === 'extension_ui_request' && e.method === 'notify').map((e) => e.message),
    });
    console.log(`task: ${reads.length} files read in ${pi.events.filter((e) => e.type === 'turn_end').length} turns; ${made.length} compactions (${made.filter((e) => e.details?.drexCompact).length} by Drex); ${recalls.length} recall calls; answers right ${got.filter(Boolean).length} of ${want.length}; $${(stats.cost ?? 0).toFixed(2)}`);
    console.log(answers);
  } catch (e) {
    console.log(`FAILED task: ${e instanceof Error ? e.message : e}\n${pi.stderr.slice(-800)}`);
  } finally {
    await pi.close();
  }
  console.log(`scratch: ${scratch}\nspent $${spent().toFixed(2)} so far`);
}

await ({ replay, task } as Record<string, () => Promise<void>>)[process.argv[2] ?? '']?.();
