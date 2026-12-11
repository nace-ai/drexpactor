/** The hook and the recall command in a running Claude Code or Codex, on a task whose answers the agent can only
 * have from the session: it reads this repo's source in a scratch copy, the session is compacted, the files are
 * taken away, and it is asked for exact values out of them.
 *
 *   node eval/hosts.ts claude [--plain] [--model sonnet]
 *   node eval/hosts.ts codex  [--plain] [--at 40000]
 *
 * `--plain` runs the agent without drex-compact: its own compaction alone. Claude Code is compacted with `/compact`
 * between the reading and the questions; Codex compacts itself while it reads, past `--at` tokens. Both run under
 * the login the agent already has. Results go to .bench/live/. */
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fromClaude } from '../src/hosts/claude.ts';
import { fromCodex } from '../src/hosts/codex.ts';
import { BENCH, ROOT, env, writeJson } from './lib.ts';

const [host, ...args] = process.argv.slice(2);
const flag = (name: string, fallback: string): string => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback);
const plain = args.includes('--plain');

// The agent is not told what it will be asked: a summary written knowing the questions would keep their answers.
const READ =
  'Read every .ts file under src/, eval/ and pi/ in full, one file a call, src/ first, in alphabetical order. Do not skip any and read each file ' +
  'once only. When you have read them all, reply with three sentences on what this code base does.';
const ASK =
  'The source files are no longer on disk. From this session, write ANSWERS.md with the answers to these, each on its own line as ' +
  '"<number>. <answer>". Where you cannot get the exact answer, write "unknown" rather than guess.\n' +
  '1. In src/drex.ts, the exact value of MAX_QUESTIONS.\n2. In src/drex.ts, the HTTP status codes in RETRIED, ascending, comma-separated.\n' +
  '3. In src/messages.ts, the exact value of MESSAGE_OVERHEAD_CHARS.\n4. In src/prune.ts, the exact values of SMALL, HEAD and EXCERPT, in that order, comma-separated.\n' +
  "5. In src/brief.ts, the default tailShare of the function brief.\n6. In eval/lib.ts, the exact value of SPEND_CAP_USD's default.\n" +
  '7. In src/session.ts, the name of the function that cuts a body into pieces.';
const WANT = ['512', '408, 429, 500, 502, 503, 529', '12', '240, 200, 300', '0.5', '300', 'pieces'];

function run(command: string, argv: string[], cwd: string, extra: Record<string, string>): Promise<{ code: number | null; out: string; err: string; seconds: number }> {
  const started = performance.now();
  // The agent's own login, not a key this shell happens to hold.
  const { ANTHROPIC_API_KEY: _a, ANTHROPIC_KEY: _b, ...rest } = process.env;
  return new Promise((done) => {
    const child = spawn(command, argv, { cwd, env: { ...rest, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (c) => (out += c));
    child.stderr.on('data', (c) => (err += c));
    child.on('close', (code) => done({ code, out, err, seconds: (performance.now() - started) / 1000 }));
  });
}

const records = (path: string): any[] => readFileSync(path, 'utf8').split('\n').flatMap((l) => {
  try {
    return l.trim() ? [JSON.parse(l)] : [];
  } catch {
    return [];
  }
});
const find = (dir: string, name: (f: string) => boolean): string | undefined => {
  for (const e of existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []) {
    const path = join(dir, e.name);
    const hit = e.isDirectory() ? find(path, name) : name(e.name) ? path : undefined;
    if (hit) return hit;
  }
};

if (host !== 'claude' && host !== 'codex') {
  console.error('usage: node eval/hosts.ts claude|codex [--plain]');
  process.exit(2);
}
const scratch = mkdtempSync(join(tmpdir(), `drex-compact-${host}-`));
const work = join(scratch, 'work');
mkdirSync(work);
for (const d of ['src', 'eval', 'pi']) cpSync(join(ROOT, d), join(work, d), { recursive: true });
for (const key of ['live.ts', 'hosts.ts']) rmSync(join(work, 'eval', key)); // they hold these questions and their answers
const home = join(scratch, 'home');
const vars = { DREX_API_KEY: env('DREX_API_KEY'), DREX_COMPACT_HOME: home };
const gone = () => {
  for (const d of ['src', 'eval', 'pi']) renameSync(join(work, d), join(scratch, `gone-${d}`));
};
const steps: Record<string, unknown>[] = [];
const step = async (name: string, command: string, argv: string[]) => {
  const r = await run(command, argv, work, vars);
  steps.push({ name, code: r.code, seconds: Math.round(r.seconds), err: r.err.slice(-600) });
  console.log(`${name}: exit ${r.code} in ${Math.round(r.seconds)}s`);
  if (r.code !== 0) console.log(r.err.slice(-1500) || r.out.slice(-1500));
  return r;
};

let session = '';
let transcript: string | undefined;
let usd: number | undefined;
if (host === 'claude') {
  session = randomUUID();
  const base = ['--model', flag('model', 'sonnet'), '--output-format', 'json', ...(plain ? [] : ['--plugin-dir', ROOT])];
  const cost = (r: { out: string }) => {
    try {
      usd = (usd ?? 0) + (JSON.parse(r.out).total_cost_usd ?? 0);
    } catch {}
  };
  cost(await step('read', 'claude', ['-p', READ, '--session-id', session, '--allowedTools', 'Read', 'Glob', ...base]));
  cost(await step('compact', 'claude', ['-p', '/compact', '--resume', session, ...base]));
  gone();
  cost(await step('ask', 'claude', ['-p', ASK, '--resume', session, '--allowedTools', 'Write', 'Bash(drex-compact:*)', ...base]));
  transcript = find(join(homedir(), '.claude', 'projects'), (f) => f === `${session}.jsonl`);
} else {
  const hook = (more = '') => `[{${more}hooks=[{type="command",command=${JSON.stringify(`${JSON.stringify(join(ROOT, 'bin', 'drex-compact'))} hook`)},timeout=60}]}]`;
  const base = [
    '--skip-git-repo-check', '--json', '-c', 'sandbox_mode="workspace-write"',
    '-c', `model_auto_compact_token_limit=${flag('at', '40000')}`, '-c', 'model_reasoning_effort="low"', '-c', 'sandbox_workspace_write.network_access=true',
    ...(plain ? [] : ['--dangerously-bypass-hook-trust', '-c', `hooks.PreCompact=${hook()}`, '-c', `hooks.SessionStart=${hook('matcher="^compact$",')}`]),
  ];
  const read = await step('read', 'codex', ['exec', ...base, READ]);
  session = read.out.split('\n').flatMap((l) => {
    try {
      const e = JSON.parse(l);
      return e.type === 'thread.started' ? [e.thread_id] : [];
    } catch {
      return [];
    }
  })[0] ?? '';
  gone();
  await step('ask', 'codex', ['exec', 'resume', session, ...base, ASK]);
  transcript = find(join(homedir(), '.codex', 'sessions'), (f) => f.endsWith(`${session}.jsonl`));
}

const lines = transcript ? records(transcript) : [];
const { messages } = (host === 'claude' ? fromClaude : fromCodex)(lines);
const calls = messages.flatMap((m) => (m.role === 'assistant' ? m.calls : []));
const recalls = calls.map((c) => JSON.stringify(c.args)).filter((a) => /drex-compact\\?"? recall --session/.test(a));
const compactions = lines.filter((r) => r.subtype === 'compact_boundary' || r.type === 'compacted').length;
// The file where it was asked for, or else what the agent wrote under that name wherever it had moved to.
const written = calls.map((c) => c.args as any).filter((a) => typeof a?.content === 'string' && String(a.file_path).endsWith('ANSWERS.md')).at(-1)?.content ?? '';
const answers = existsSync(join(work, 'ANSWERS.md')) ? readFileSync(join(work, 'ANSWERS.md'), 'utf8') : written;
const right = WANT.map((w, n) => (answers.split('\n').find((l) => l.trim().startsWith(`${n + 1}.`)) ?? '').replace(/\s+/g, '').includes(w.replace(/\s+/g, '')));
const statePath = join(home, 'state', `${session}.json`);
const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : undefined;
// What the host itself recorded of the hook's words reaching the agent (the files read hold the same words).
const said = (r: any): boolean => JSON.stringify(r).includes('drex-compact kept the whole earlier session');
const handed = lines.filter((r) => (r.attachment?.type === 'hook_additional_context' || (r.payload?.type === 'message' && r.payload.role === 'developer')) && said(r)).length;
const name = `host-${host}${plain ? '-plain' : ''}`;
writeJson(join(BENCH, 'live', `${name}.json`), {
  host, plain, session, transcript, steps, compactions, calls: calls.length, recalls, right, answers, usd,
  hook: state ? { evidence_chars: state.evidence.length, archive: state.archive } : null, handed_records: handed, scratch,
});
console.log(`${name}: ${compactions} compactions; hook ${state ? `ran, ${state.evidence.length} chars handed back` : 'did not run'}; ${recalls.length} recall calls; answers right ${right.filter(Boolean).length} of ${WANT.length}${usd === undefined ? '' : `; $${usd.toFixed(2)}`}`);
console.log(answers);
console.log(`scratch: ${scratch}`);
