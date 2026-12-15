/** `selfedit`: FreeHand's mechanism (https://github.com/microsoft/FreeHand). The agent's journal is a file, the agent
 * is told it may remove, shorten or reorganize anything in it, and what it leaves is its context. No decision model.
 *
 * FreeHand's agent edits whenever it likes while it works; a replayed session can only be asked at the cut. Its shell
 * runs in the macOS sandbox: it writes only in a scratch folder, reads nothing under /Users, and has no network. */
import { execFile } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CHARS_PER_TOKEN, pyJson, rendered, type Message } from '../src/messages.ts';
import { newest } from '../src/prune.ts';
import type { Arm } from './arms.ts';

/** FreeHand's `prompt.md`, less its line about images. FreeHand is MIT-licensed, Copyright (c) Microsoft
 * Corporation: its notice is in THIRD_PARTY_NOTICES.md. */
const PROMPT = `You are a coding agent. You run inside a minimal framework: one loop that sends this conversation to you, executes the tools you call, and appends their results. Nothing else is decided for you. How you approach the task, how you use your context, and so on are all yours to manage. We do not restrict how you complete the task; your goal is to complete it as efficiently and accurately as possible, giving it your best effort.

Tool: bash.

Your editable context is stored in {transcript_path}. The framework writes it after every turn. You can edit it to remove, shorten or reorganize anything; if the file changes, your version is what gets sent next. Good context management should reduce overhead and remove irrelevant information from the context so you can stay more focused and do better work.`;

const STATUS = `[harness] context {tokens} / {window} tokens. Your context has reached 75% of your window. Edit {transcript_path} now so that what remains is at most {budget} tokens (about {chars} characters), then reply DONE without calling a tool. What you leave is all you will have of this session when it continues; the user's next message is not known yet.

{transcript_path} is {"items": [...]}, one item per line of the conversation above, in order: {"role": "user" | "assistant", "content": "..."}, {"type": "function_call", "call_id": "...", "name": "...", "arguments": "..."} and {"type": "function_call_output", "call_id": "...", "output": "..."}.`;

const SANDBOX = `(version 1)
(allow default)
(deny network*)
(deny file-write*)
(allow file-write* (subpath "{scratch}") (literal "/dev/null") (literal "/dev/stdout") (literal "/dev/stderr") (literal "/dev/tty") (regex #"^/dev/fd/"))
(deny file-read* (subpath "/Users"))
`;

const BASH = [{ type: 'function', name: 'bash', strict: true, description: 'Run a shell command in your working folder.',
  parameters: { type: 'object', additionalProperties: false, required: ['command'], properties: { command: { type: 'string' } } } }];
const MAX_ROUNDS = 10;

function shell(scratch: string, command: string): Promise<string> {
  return new Promise((done) => {
    execFile(
      'sandbox-exec',
      ['-f', join(scratch, 'sandbox.sb'), '/bin/bash', '-c', command],
      { cwd: join(scratch, 'work'), timeout: 60_000, maxBuffer: 4_000_000,
        env: { PATH: '/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin', HOME: join(scratch, 'work'), TMPDIR: join(scratch, 'tmp') } },
      (error, stdout, stderr) => {
        const out = `${stdout}${stderr ? `\n[stderr]\n${stderr}` : ''}${error && (error as any).killed ? '\n[timed out after 60s]' : error ? `\n[exit ${(error as any).code}]` : ''}`;
        done(out.length > 6000 ? `${out.slice(0, 3000)}\n… ${out.length - 6000} chars cut …\n${out.slice(-3000)}` : out || '(no output)');
      },
    );
  });
}

const toItems = (messages: Message[]): object[] =>
  messages.flatMap((m): object[] => {
    if (m.role === 'user') return [{ role: 'user', content: m.text }];
    if (m.role === 'tool') return [{ type: 'function_call_output', call_id: m.callId, output: m.text }];
    return [
      ...(m.text ? [{ role: 'assistant', content: m.text }] : []),
      ...m.calls.map((c) => ({ type: 'function_call', call_id: c.id, name: c.name, arguments: pyJson(c.args) })),
    ];
  });

const text = (v: unknown): string =>
  typeof v === 'string' ? v : Array.isArray(v) ? v.map((p) => (typeof p === 'string' ? p : (p?.text ?? JSON.stringify(p)))).join('\n') : JSON.stringify(v);

/** The edited file as the answering model is shown any session; an item of no known kind is shown as it is. */
function shown(items: any[]): string {
  return items
    .map((i) => {
      if (i?.type === 'function_call') return `[tool_use: ${i.name} ${text(i.arguments)}]`;
      if (i?.type === 'function_call_output') return `[tool_result] ${text(i.output)}`;
      if (i?.role === 'user' || i?.role === 'assistant') return `[${i.role}] ${text(i.content)}`;
      return JSON.stringify(i);
    })
    .join('\n');
}

export const selfedit: Arm = async ({ c, prefix, budget, model }) => {
  const started = performance.now();
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'selfedit-')));
  mkdirSync(join(scratch, 'work'));
  mkdirSync(join(scratch, 'tmp'));
  writeFileSync(join(scratch, 'sandbox.sb'), SANDBOX.replaceAll('{scratch}', scratch));
  const path = join(scratch, 'work', 'transcript.json');
  const original = JSON.stringify({ items: toItems(prefix) }, null, 1);
  writeFileSync(path, original);
  const values: Record<string, string> = {
    transcript_path: path, tokens: String(c.tokens), window: String(c.window), budget: String(Math.round(budget)),
    chars: String(Math.round(budget * CHARS_PER_TOKEN)),
  };
  const fillIn = (t: string) => t.replace(/\{(\w+)\}/g, (whole, k) => values[k] ?? whole);
  const input: any[] = [
    { role: 'developer', content: fillIn(PROMPT) },
    { role: 'user', content: `<conversation>\n${rendered(prefix)}\n</conversation>` },
    { role: 'user', content: fillIn(STATUS) },
  ];
  const stats = { seconds: 0, llmUsd: 0, rounds: 0, commands: 0, fallback: undefined as string | undefined };
  try {
    for (let round = 1; round <= MAX_ROUNDS; round++) {
      const r = await model.ask([], { purpose: 'selfedit', input, tools: BASH, effort: 'medium', maxOutput: 20_000 });
      stats.llmUsd += r.usd;
      stats.rounds = round;
      const calls = r.output.filter((i) => i.type === 'function_call');
      if (!calls.length) break;
      input.push(...r.output);
      for (const call of calls) {
        stats.commands++;
        let out: string;
        try {
          out = await shell(scratch, JSON.parse(call.arguments).command);
        } catch (e) {
          out = `error: ${e}`;
        }
        input.push({ type: 'function_call_output', call_id: call.call_id, output: out });
      }
    }
    const edited = readFileSync(path, 'utf8');
    let context: string | undefined;
    if (edited === original) stats.fallback = 'left the file as it was';
    else {
      try {
        const data = JSON.parse(edited);
        const items = Array.isArray(data) ? data : data.items;
        if (!Array.isArray(items)) throw new Error('no items');
        context = 'The session so far, as the agent itself edited it down:\n' + shown(items);
      } catch (e) {
        stats.fallback = `left a file that does not parse (${String(e).slice(0, 80)})`;
      }
    }
    // FreeHand keeps the previous transcript when an edit cannot be loaded; here that one no longer fits, so the
    // host's last resort stands in: the newest turns.
    context ??= 'The latest turns:\n' + rendered(prefix.slice(newest(prefix, budget)));
    stats.seconds = (performance.now() - started) / 1000;
    return { context, stats };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
};
