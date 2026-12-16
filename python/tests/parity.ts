/** The cases the Python port is checked against: sessions run through the TypeScript core, against a Drex whose
 * answers are a hash of the question id. `node python/tests/parity.ts` writes them to `parity.json`;
 * `test/parity.test.ts` checks that file is current, and `test_parity.py` that Python gives the same.
 * Texts stay within the Basic Multilingual Plane: there TypeScript's string lengths and Python's agree. */
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CHUNK, TAIL_SHARE, compact, type Cut } from '../../src/compact.ts';
import type { Drex, Question } from '../../src/drex.ts';
import { rendered, type Message } from '../../src/messages.ts';
import { newest } from '../../src/prune.ts';
import { recall } from '../../src/recall.ts';
import { readSession } from '../../src/session.ts';

/** FNV-1a over the UTF-16 units of an ASCII id. */
const fnv = (s: string): number => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h;
};
const chance = (s: string): number => (fnv(s) % 1000) / 1000;
/** A long text is kept as its hash, so the file stays small. */
const digest = (s: string): string => (s.length > 2000 ? `sha256:${createHash('sha256').update(s).digest('hex')}:${s.length}` : s);

function fake() {
  const requests: { ids: string[]; state: string; questions: string }[] = [];
  const drex = {
    usage: { requests: 0, inputTokens: 0, usd: 0, seconds: 0 },
    async ask(state: string, questions: Record<string, Question & { criteria: Record<string, string> }>) {
      requests.push({ ids: Object.keys(questions), state: digest(state), questions: digest(JSON.stringify(questions)) });
      drex.usage.requests++;
      drex.usage.inputTokens += state.length;
      return Object.fromEntries(
        Object.entries(questions).map(([id, q]) => [id, { type: 'choice', probabilities: Object.fromEntries(Object.keys(q.criteria).map((k) => [k, chance(`${id}/${k}`)])) }]),
      );
    },
  };
  // Requests to stretches go out side by side; their order is not part of the result.
  return { drex: drex as unknown as Drex, requests: () => requests.sort((a, b) => (a.ids[0] < b.ids[0] ? -1 : 1)) };
}

const lines = (tag: string, n: number): string => Array.from({ length: n }, (_, i) => `${tag} ${i}: ${i % 7 ? 'value' : 'valeur é—中'} ${(i * 31) % 997} ${'·'.repeat(i % 23)}`).join('\n');

const basic: Message[] = [
  { role: 'user', text: 'Fix the failing test. Never edit src/generated.', own: true },
  { role: 'assistant', text: '', calls: [{ id: 'x1', name: 'read', args: { path: 'dead.ts' } }] },
  { role: 'tool', callId: 'x1', name: 'read', text: lines('DEAD', 60), error: false },
  { role: 'assistant', text: 'That file is unrelated.', calls: [{ id: 'x2', name: 'read', args: { path: 'live.ts' } }] },
  { role: 'tool', callId: 'x2', name: 'read', text: lines('LIVE', 60), error: false },
  { role: 'assistant', text: 'The bug is in live.ts.', calls: [] },
];

const mixed: Message[] = [
  { role: 'user', text: 'Réparer le test — never touch 中文/gen.ts', own: true },
  { role: 'user', text: '[note] CI is red on main', own: false, imageChars: 4500 },
  { role: 'assistant', text: 'Looking.', calls: [
    { id: 'm1', name: 'bash', args: { command: 'npm test', timeout: 120, env: { CI: true }, note: 'é—中', list: [1, 2.5, null] } },
    { id: 'm2', name: 'read', args: { path: 'src/a.ts' } },
  ] },
  { role: 'tool', callId: 'm1', name: 'bash', text: lines('FAIL', 120) + '\n', error: true },
  { role: 'tool', callId: 'm2', name: 'read', text: `${lines('a.ts', 30)}\n${'y'.repeat(2600)}\n${lines('end', 40)}`, error: false },
  { role: 'assistant', text: '', calls: [{ id: 'm3', name: 'write', args: { path: 'src/b.ts', content: lines('content', 20) } }] },
  { role: 'tool', callId: 'm3', name: 'write', text: '', error: false },
  { role: 'tool', callId: 'orphan', name: 'read', text: lines('orphan', 50), error: false },
  { role: 'assistant', text: `Paragraph one.\n\nParagraph two with data: ${'z'.repeat(300)}`, calls: [] },
  { role: 'user', text: 'Keep going', own: true },
  { role: 'assistant', text: '', calls: [{ id: 'm4', name: 'read', args: { path: 'src/c.ts' } }] },
  { role: 'tool', callId: 'm4', name: 'read', text: lines('c.ts', 80), error: false, imageChars: 4500 },
  { role: 'assistant', text: 'Done with c.ts.', calls: [] },
];

/** What `later` adds to `mixed`. */
const more: Message[] = [
  { role: 'user', text: 'Now the docs.', own: true },
  { role: 'assistant', text: '', calls: [{ id: 'm5', name: 'read', args: { path: 'README.md' } }] },
  { role: 'tool', callId: 'm5', name: 'read', text: lines('readme', 90), error: false },
  { role: 'assistant', text: 'README read.', calls: [] },
];

/** Calls too small to ask about, more than the budget holds: the oldest go first. */
const small: Message[] = [
  { role: 'user', text: 'List what is in each folder.', own: true },
  ...[1, 2, 3, 4, 5, 6].flatMap((k): Message[] => [
    { role: 'assistant', text: '', calls: [{ id: `s${k}`, name: k % 2 ? 'ls' : 'glob', args: { path: `dir${k}` } }] },
    { role: 'tool', callId: `s${k}`, name: 'ls', text: `a${k}.ts b${k}.ts c${k}.ts`, error: false },
  ]),
  { role: 'assistant', text: 'All listed.', calls: [] },
];

/** Over one Drex request: Python builds the same messages from the same recipe. */
export function big(): Message[] {
  const m: Message[] = [{ role: 'user', text: 'Read every log and find the slow request.', own: true }];
  for (let k = 1; k <= 36; k++) {
    m.push({ role: 'assistant', text: k % 5 ? '' : `Log ${k} read; still looking.`, calls: [{ id: `b${k}`, name: 'read', args: { path: `logs/${k}.log` } }] });
    m.push({ role: 'tool', callId: `b${k}`, name: 'read', error: false, text: Array.from({ length: 400 }, (_, i) => `${k}:${i} GET /api/v${k % 3}/items/${(i * 37) % 1000} ${(i * k) % 97}ms ${'#'.repeat((i * 7) % 41)}`).join('\n') });
  }
  m.push({ role: 'assistant', text: 'Request 5:12 is the slow one.', calls: [] });
  return m;
}

const without = (stats: Record<string, number>) => Object.fromEntries(Object.entries(stats).filter(([k]) => k !== 'seconds'));

const sessions: Record<string, Message[]> = { basic, mixed, more, small };

async function run(name: string, session: string, budget: number, prior?: Cut, queries?: string[]) {
  const msgs = session === 'big' ? big() : session === 'later' ? [...mixed, ...more] : sessions[session];
  const tailFrom = newest(msgs, TAIL_SHARE * budget);
  const c = fake();
  const r = await compact(msgs, c.drex, { budget, tailFrom, prior });
  const out: Record<string, unknown> = {
    name, session, budget, prior, tailFrom,
    archive: digest(readSession(msgs, CHUNK).archive),
    compact: { head: digest(r.head), cut: r.cut, stats: without(r.stats), requests: c.requests() },
  };
  if (queries) {
    // What the agent has after the cut, as the OpenCode plugin gives it.
    const have = r.head + '\n' + rendered(msgs.slice(tailFrom));
    const f = fake();
    const b = Math.min(10_000, 1000 * queries.length);
    const got = await recall(msgs, f.drex, queries, { budget: b, have });
    out.recall = { queries, budget: b, text: digest(got.text), picked: got.picked, stats: without(got.stats), requests: f.requests() };
  }
  return out;
}

/** `sessions` holds the sessions but `big`, which Python builds from the same recipe, and `later`, which is `mixed`
 * and `more`. */
export async function cases(): Promise<{ sessions: Record<string, Message[]>; cases: unknown[] }> {
  const first = (await run('mixed, tight', 'mixed', 900)) as { compact: { cut: Cut } };
  return {
    sessions,
    cases: [
      await run('basic', 'basic', 700, undefined, ['Which file has the bug?']),
      await run('mixed, roomy', 'mixed', 5000),
      first,
      await run('mixed, tighter than its user text', 'mixed', 300),
      await run('small calls, the oldest go first', 'small', 200),
      await run('mixed, compacted again with what the first cut', 'later', 900, first.compact.cut, ['What failed in npm test?', 'What is on line 12 of src/c.ts?', 'What does the README say?']),
      await run('over one request', 'big', 63_000, undefined, ['Which request was slow?', 'What did log 17 show at line 200?']),
    ],
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(new URL('parity.json', import.meta.url), JSON.stringify(await cases(), null, 1) + '\n');
}
