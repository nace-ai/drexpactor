import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import extension from '../pi/index.ts';

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const big = (tag: string) => Array.from({ length: 60 }, (_, n) => `${tag} line ${n} ${'.'.repeat(40)}`).join('\n');
const said = (id: string, role: string, content: unknown, more = {}) => ({ type: 'message', id, message: { role, content, ...more } });
const entries = [
  said('e1', 'user', 'Fix the failing test.'),
  said('e2', 'assistant', [{ type: 'toolCall', id: 'x1', name: 'read', arguments: { path: 'dead.ts' } }]),
  said('e3', 'toolResult', [{ type: 'text', text: big('DEAD') }], { toolCallId: 'x1', toolName: 'read' }),
  said('e4', 'assistant', [{ type: 'text', text: 'That file is unrelated.' }, { type: 'toolCall', id: 'x2', name: 'edit', arguments: { path: 'live.ts' } }]),
  said('e5', 'toolResult', [{ type: 'text', text: big('LIVE') }], { toolCallId: 'x2', toolName: 'edit' }),
  said('e6', 'assistant', [{ type: 'text', text: 'The bug is in live.ts.' }]),
  said('e7', 'user', 'Now fix it.'),
  said('e8', 'assistant', [{ type: 'text', text: 'On it.' }]),
];

/** A Drex that needs a piece when its text says LIVE, and says a piece answers the first question when it says DEAD. */
const seen: { headers: Record<string, string | string[] | undefined>; ids: string[]; state: string }[] = [];
const server = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const { state, questions } = JSON.parse(body);
    seen.push({ headers: req.headers, ids: Object.keys(questions), state });
    const answers = Object.fromEntries(
      Object.entries(questions).map(([id, q]: [string, any]) => {
        const text = (state.split(`[part ${id}]\n`)[1] ?? state.split(`[output ${id.split('.')[0]}]\n`)[1] ?? '').split('\n[')[0];
        const probabilities = q.criteria.q1 ? (text.includes('DEAD') ? { q1: 0.9, none: 0.1 } : { q1: 0.01, none: 0.99 }) : text.includes('LIVE') ? { needed: 0.9, gist: 0.05, dead: 0.05 } : { needed: 0.02, gist: 0.08, dead: 0.9 };
        return [id, { type: 'choice', choice: 'x', probabilities }];
      }),
    );
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ answers, usage: { input_tokens: 1000 } }));
  });
});

const handlers: Record<string, (event: any, ctx: any) => Promise<any>> = {};
let tool: any;
const context = (tokens: number, branch = entries, held = branch) => ({
  hasUI: false,
  model: { contextWindow: 4000 },
  getContextUsage: () => ({ tokens, contextWindow: 4000, percent: 0 }),
  sessionManager: { getSessionId: () => 'test/session', getBranch: () => branch, buildContextEntries: () => held },
});

before(async () => {
  await new Promise<void>((go) => server.listen(0, '127.0.0.1', go));
  process.env.DREX_API_KEY = 'test-key';
  process.env.DREX_BASE_URL = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  process.env.DREX_COMPACT_HOME = mkdtempSync(join(tmpdir(), 'drex-compact-'));
  extension({ on: (name: string, handler: any) => (handlers[name] = handler), registerTool: (t: any) => (tool = t) } as never);
});
after(() => server.close());

test('pi compacts: the cut session is the summary, the tail is the one pi keeps, and Drex is told who asks', async () => {
  const r = await handlers.session_before_compact({ branchEntries: entries, preparation: { firstKeptEntryId: 'e7', tokensBefore: 3000 }, signal: { aborted: false } }, context(3000));
  const { summary, firstKeptEntryId, details } = r.compaction;
  assert.equal(firstKeptEntryId, 'e7');
  assert.match(summary, /LIVE line 59/);
  assert.doesNotMatch(summary, /DEAD line/);
  assert.match(summary, /omitted .*archive L\d+/);
  assert.doesNotMatch(summary, /Now fix it/); // the tail is not said twice
  assert.match(summary, /<modified-files>\nlive\.ts\n<\/modified-files>/);
  assert.match(readFileSync(details.drexCompact.archive, 'utf8'), /DEAD line 59/);
  assert.ok(Object.keys(details.drexCompact.cut).some((id) => id.startsWith('t1.')));
  const h = seen.at(-1)!.headers;
  assert.equal(h['x-nace-client'], `${manifest.name}/${manifest.version}`);
  assert.equal(h['user-agent'], `${manifest.name}/${manifest.version}`);
  assert.equal(h['x-nace-agent'], 'pi');
});

test('a second compaction does not show Drex, or ask it about, what the first one cut', async () => {
  const first = await handlers.session_before_compact({ branchEntries: entries, preparation: { firstKeptEntryId: 'e7', tokensBefore: 3000 }, signal: { aborted: false } }, context(3000));
  const later = [
    ...entries,
    { type: 'compaction', id: 'c1', summary: first.compaction.summary, firstKeptEntryId: 'e7', details: first.compaction.details },
    said('e9', 'assistant', [{ type: 'toolCall', id: 'x3', name: 'read', arguments: { path: 'more.ts' } }]),
    said('e10', 'toolResult', [{ type: 'text', text: big('LIVE more') }], { toolCallId: 'x3', toolName: 'read' }),
    said('e11', 'assistant', [{ type: 'text', text: 'Read it.' }]),
    said('e12', 'user', 'Go on.'),
  ];
  const r = await handlers.session_before_compact({ branchEntries: later, preparation: { firstKeptEntryId: 'e12', tokensBefore: 3000 }, signal: { aborted: false } }, context(3000, later));
  const asked = seen.at(-1)!;
  assert.ok(asked.ids.some((id) => id.startsWith('t3.')));
  assert.ok(!asked.ids.some((id) => id.startsWith('t1.')));
  assert.doesNotMatch(asked.state, /DEAD line/);
  assert.match(asked.state, /cut at an earlier compaction/);
  assert.doesNotMatch(r.compaction.summary, /DEAD line/);
});

test('past DREX_COMPACT_AT the cut is made between turns, keeping the last turn whole', async () => {
  process.env.DREX_COMPACT_AT = '2000';
  const branch = [...entries.slice(0, 6), said('e7', 'assistant', [{ type: 'toolCall', id: 'x9', name: 'bash', arguments: { command: 'ls' } }]), said('e8', 'toolResult', [{ type: 'text', text: big('FRESH') }], { toolCallId: 'x9', toolName: 'bash' })];
  assert.equal(await handlers.turn_end({ outcome: 'completed', entries: [] }, context(1000, branch)), undefined);
  const r = await handlers.turn_end({ outcome: 'completed', entries: [] }, context(2500, branch));
  delete process.env.DREX_COMPACT_AT;
  const [draft] = r.entries;
  assert.equal(draft.type, 'compaction');
  assert.equal(draft.firstKeptEntryId, 'e7');
  assert.doesNotMatch(draft.summary, /FRESH line/);
});

test('recall returns the cut passage that answers, and nothing the context already holds', async () => {
  const held = [{ type: 'compaction', summary: 'cut session' }, ...entries.slice(6)];
  const r = await tool.execute('id', { questions: ['What did dead.ts contain?'] }, undefined, undefined, context(3000, entries, held));
  assert.match(r.content[0].text, /DEAD line 0/);
  assert.doesNotMatch(r.content[0].text, /LIVE line/);
  const again = await tool.execute('id', { questions: ['What did dead.ts contain?'] }, undefined, undefined, context(3000, entries, entries));
  assert.match(again.content[0].text, /already in your context/);
});

test('without a key pi is left to compact by itself', async () => {
  const key = process.env.DREX_API_KEY;
  delete process.env.DREX_API_KEY;
  assert.equal(await handlers.session_before_compact({ branchEntries: entries, preparation: { firstKeptEntryId: 'e7', tokensBefore: 3000 }, signal: { aborted: false } }, context(3000)), undefined);
  process.env.DREX_API_KEY = key;
});
