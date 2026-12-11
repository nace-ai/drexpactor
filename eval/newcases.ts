/** Cases from the sessions of the coding agents on this machine (Claude Code, pi, Codex), cut by one rule
 * and given questions by a model. `node eval/newcases.ts [--want 15] [--only text] [--dry]`: `--want` is
 * per agent, `--only` keeps the sessions whose project or file path holds the text, and `--dry` lists the sessions
 * it would take without sending anything. The cases stay under .bench, out of git. */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { rendered, tokens, type Message, type ToolCall } from '../src/messages.ts';
import { fromCodex } from '../src/hosts/codex.ts';
import { BENCH, Model, PROMPTS, QUESTIONS, fill, parts, pool, spent, writeJson } from './lib.ts';

// The rule's constants, the same our Intern cases were cut by.
const CUT = [40_000, 180_000], AIM = 100_000, FILL = 0.75, OVERHEAD = 3_500, FUTURE_CHARS = 60_000;
const IMAGE_CHARS = 4_500; // an image counted as 1,500 tokens
const MIN_BYTES = 250_000;

const blocks = (content: unknown): any[] => (typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : []);
const textOf = (content: unknown): string => blocks(content).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
const images = (content: unknown): number => blocks(content).filter((b) => b.type === 'image').length * IMAGE_CHARS;
const lines = (path: string): any[] =>
  readFileSync(path, 'utf8').split('\n').flatMap((l) => {
    try {
      return l.trim() ? [JSON.parse(l)] : [];
    } catch {
      return [];
    }
  });

/** The entries from the last one back through its parents, oldest first, stopping where the session was first
 * compacted: what came before that is the only history nobody has summarised. */
function path(entries: any[], id: string, parent: string, compacted: (e: any) => boolean): any[] {
  const first = entries.findIndex(compacted);
  const live = first < 0 ? entries : entries.slice(0, first);
  const byId = new Map(live.filter((e) => e[id]).map((e) => [e[id], e]));
  const out: any[] = [];
  for (let e = live.findLast((x) => x[id] && x.message); e; e = byId.get(e[parent])) out.push(e);
  return out.reverse();
}

/** What Claude Code and its hooks put in the user's turn that the user did not write. */
const injected = (text: string): boolean =>
  /^\s*(<(task-notification|command-|local-command|bash-|system-reminder|user-prompt-submit-hook)|\[Request interrupted|Caveat:|This session is being continued)/.test(text);

function fromClaude(file: string): Message[] {
  const all = lines(file).filter((e) => !e.isSidechain);
  const compacted = (e: any) => e.isCompactSummary || e.subtype === 'compact_boundary';
  // Calls made together each get their result as a child of their own entry, so all but the last result are off the
  // path from the last entry back: they are put back in, in the order the file has them.
  const on = new Set(path(all, 'uuid', 'parentUuid', compacted).map((e) => e.uuid));
  const first = all.findIndex(compacted);
  const entries = (first < 0 ? all : all.slice(0, first)).filter(
    (e) => on.has(e.uuid) || (e.type === 'user' && on.has(e.parentUuid) && blocks(e.message?.content).some((b) => b.type === 'tool_result')),
  );
  const out: Message[] = [];
  const names = new Map<string, string>();
  for (const e of entries) {
    if (e.type === 'assistant') {
      let last = out.at(-1);
      if (last?.role !== 'assistant') out.push((last = { role: 'assistant', text: '', calls: [] }));
      for (const b of blocks(e.message.content)) {
        if (b.type === 'text' && b.text.trim()) last.text += (last.text ? '\n\n' : '') + b.text;
        if (b.type === 'tool_use') {
          names.set(b.id, b.name);
          last.calls.push({ id: b.id, name: b.name, args: b.input });
        }
      }
    } else if (e.type === 'user') {
      const content = blocks(e.message.content);
      for (const b of content.filter((b) => b.type === 'tool_result')) {
        out.push({ role: 'tool', callId: b.tool_use_id, name: names.get(b.tool_use_id) ?? '', text: textOf(b.content), error: Boolean(b.is_error), imageChars: images(b.content) });
      }
      const text = textOf(content);
      if (text.trim()) out.push({ role: 'user', text, own: !e.isMeta && !injected(text), imageChars: images(content) });
    }
  }
  return out;
}

function fromPi(file: string): Message[] {
  const entries = path(lines(file), 'id', 'parentId', (e) => e.type === 'compaction');
  // `path` follows only entries that carry a message; a note the harness added to the context has none.
  const out: Message[] = [];
  for (const e of entries) {
    const m = e.message;
    if (e.type !== 'message' || !m) continue;
    if (m.role === 'user') {
      const text = textOf(m.content);
      if (text.trim()) out.push({ role: 'user', text, own: !injected(text), imageChars: images(m.content) });
    } else if (m.role === 'assistant') {
      const calls: ToolCall[] = blocks(m.content).filter((b) => b.type === 'toolCall').map((b) => ({ id: b.id, name: b.name, args: b.arguments }));
      const text = textOf(m.content);
      if (text.trim() || calls.length) out.push({ role: 'assistant', text, calls });
    } else if (m.role === 'toolResult') {
      out.push({ role: 'tool', callId: m.toolCallId, name: m.toolName ?? '', text: textOf(m.content), error: Boolean(m.isError), imageChars: images(m.content) });
    }
  }
  return out;
}

/** A Codex rollout up to its first compaction, and the folder it ran in. */
function codex(file: string): { messages: Message[]; project: string } {
  const records = lines(file);
  const first = records.findIndex((r) => r.type === 'compacted');
  const project = records.find((r) => r.type === 'session_meta')?.payload?.cwd ?? '';
  return { messages: fromCodex(first < 0 ? records : records.slice(0, first)).messages, project };
}

/** Where a session may be cut: before a message of the user's own, with enough history before and work after. */
function cuts(messages: Message[]): { at: number; size: number }[] {
  const found: { at: number; size: number }[] = [];
  let total = 0;
  messages.forEach((m, i) => {
    const later = messages.slice(i + 1, i + 6);
    const own = m.role === 'user' && m.own && m.text.split(/\s+/).filter(Boolean).length >= 3;
    if (own && CUT[0] <= total && total <= CUT[1] && later.filter((x) => x.role === 'assistant').length >= 2) found.push({ at: i, size: total });
    total += tokens(m);
  });
  return found;
}

/** `rendered` with long outputs showing only their two ends, to show the questions' writer what came next. */
const shortened = (messages: Message[], shown: number): Message[] =>
  messages.map((m) => (m.role === 'tool' && m.text.length > shown ? { ...m, text: `${m.text.slice(0, shown / 2)}\n…\n${m.text.slice(-shown / 2)}` } : m));

const sha = (s: string): string => createHash('sha1').update(s).digest('hex');

type Source = 'claude' | 'pi' | 'codex';
const ROOT: Record<Source, string> = { claude: '.claude/projects', pi: '.pi/agent/sessions', codex: '.codex/sessions' };

interface Found {
  source: Source;
  file: string;
  project: string;
  messages: Message[];
  at: number;
  size: number;
}

function sessions(source: Source): Found[] {
  const root = join(homedir(), ROOT[source]);
  if (!existsSync(root)) return [];
  // Claude Code and pi keep a folder a project; Codex files its sessions by day and names the project inside.
  const files =
    source === 'codex'
      ? (readdirSync(root, { recursive: true }) as string[]).map((f) => ({ file: join(root, f), project: '' }))
      : readdirSync(root).flatMap((project) => (statSync(join(root, project)).isDirectory() ? readdirSync(join(root, project)).map((name) => ({ file: join(root, project, name), project })) : []));
  const out: Found[] = [];
  for (const { file, project } of files) {
    if (!file.endsWith('.jsonl')) continue;
    const { size, mtimeMs } = statSync(file);
    // A session written in the last hour may be the one running the eval: its history holds the cases' answers.
    if (size < MIN_BYTES || file === process.env.PI_SESSION_FILE || Date.now() - mtimeMs < 3_600_000) continue;
    let read: { messages: Message[]; project: string };
    try {
      read = source === 'codex' ? codex(file) : { messages: (source === 'claude' ? fromClaude : fromPi)(file), project };
    } catch {
      continue;
    }
    const cut = cuts(read.messages).sort((a, b) => Math.abs(a.size - AIM) - Math.abs(b.size - AIM))[0];
    if (cut) out.push({ source, file, ...read, ...cut });
  }
  return out;
}

/** One cut a session, and the projects taken in turn (each one's first session, then each one's second…), so that
 * no project fills the set. The order within a project and among projects is by hash: fixed, and not by choice. */
function chosen(found: Found[], want: number): Found[] {
  const byProject = new Map<string, Found[]>();
  for (const f of [...found].sort((a, b) => sha(a.file).localeCompare(sha(b.file)))) byProject.set(f.project, [...(byProject.get(f.project) ?? []), f]);
  const out: Found[] = [];
  for (let round = 0; out.length < want && round < 50; round++) {
    for (const list of byProject.values()) if (list[round] && out.length < want) out.push(list[round]);
  }
  return out;
}

const arg = (name: string, fallback: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? fallback : process.argv[i + 1];
};
const want = Number(arg('want', '15'));
const only = arg('only', '');
const picked = (Object.keys(ROOT) as Source[]).flatMap((source) => {
  const found = sessions(source).filter((f) => f.project.includes(only) || f.file.includes(only));
  const took = chosen(found, want);
  console.log(`${source}: ${found.length} sessions with a cut, in ${new Set(found.map((f) => f.project)).size} projects; taking ${took.length}`);
  return took;
});

if (process.argv.includes('--dry')) {
  for (const p of picked) console.log(`${p.source} ${basename(p.project).slice(0, 40)} cut ${p.at} of ${p.messages.length}, ${Math.round(p.size / 1000)}K: ${p.messages[p.at].text.slice(0, 80).replace(/\n/g, ' ')}`);
} else {
  const model = new Model(4);
  await pool(
    picked,
    4,
    async (p) => {
      const stem = basename(p.file, '.jsonl');
      // The session's own id is the end of a pi file name and of a Codex one, and the whole of a Claude Code one.
      const session = p.source === 'pi' ? stem.split('_').at(-1)! : p.source === 'codex' ? stem.slice(-36) : stem;
      const id = `${{ claude: 'cc', pi: 'pi', codex: 'cx' }[p.source]}-${session.slice(0, 8)}-${p.at}`;
      const dir = join(BENCH, 'cases', id);
      if (existsSync(join(dir, 'case.json'))) return;
      const prefix = p.messages.slice(0, p.at);
      const message = p.messages[p.at].text;
      let future = rendered(shortened(p.messages.slice(p.at + 1), 2_000));
      if (future.length > FUTURE_CHARS) future = future.slice(0, FUTURE_CHARS) + '\n…';
      const r = await model.ask([['user', fill(PROMPTS.ASK, { prefix: parts(prefix), message, future })]], { purpose: 'new case', schema: QUESTIONS, effort: 'high' });
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'prefix.jsonl'), prefix.map((m) => JSON.stringify(m) + '\n').join(''));
      writeJson(join(dir, 'case.json'), {
        source: p.source, session: basename(p.file), cut: p.at, tokens: Math.round(p.size),
        window: Math.ceil(Math.floor((p.size + OVERHEAD) / FILL) / 1024) * 1024,
        message, future, questions: r.json.questions.slice(0, 5), cost_usd: r.usd,
      });
      console.log(`case ${id}: ${Math.round(p.size / 1000)}K, $${r.usd.toFixed(3)}`);
    },
    (p) => p.file,
  );
  console.log(`spent $${spent().toFixed(2)} so far`);
}
