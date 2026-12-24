import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, mock, test } from 'node:test';
import extension from '../pi/index.ts';
import { fakeDrex } from './fake.ts';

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

let drex: Awaited<ReturnType<typeof fakeDrex>>;

const handlers: Record<string, (event: any, ctx: any) => Promise<any>> = {};
let tool: any;
const renderers: Record<string, any> = {};
const commands: Record<string, any> = {};
const appended: { type: string; data: any }[] = [];
const context = (tokens: number, branch = entries, held = branch) => ({
  hasUI: false,
  model: { contextWindow: 4000 },
  getContextUsage: () => ({ tokens, contextWindow: 4000, percent: 0 }),
  sessionManager: { getSessionId: () => 'test/session', getBranch: () => branch, buildContextEntries: () => held },
});

before(async () => {
  drex = await fakeDrex();
  process.env.DREX_API_KEY = 'test-key';
  process.env.DREX_BASE_URL = drex.url;
  process.env.DREXPACTOR_HOME = mkdtempSync(join(tmpdir(), 'drexpactor-'));
  extension({
    on: (name: string, handler: any) => (handlers[name] = handler),
    registerTool: (t: any) => (tool = t),
    registerEntryRenderer: (type: string, render: any) => (renderers[type] = render),
    registerCommand: (name: string, c: any) => (commands[name] = c),
    appendEntry: (type: string, data: unknown) => appended.push({ type, data }),
  } as never);
});
after(() => drex.close());

test('pi compacts: the cut session is the summary, the tail is the one pi keeps, and Drex is told who asks', async () => {
  const r = await handlers.session_before_compact({ branchEntries: entries, preparation: { firstKeptEntryId: 'e7', tokensBefore: 3000 }, signal: { aborted: false } }, context(3000));
  const { summary, firstKeptEntryId, details } = r.compaction;
  assert.equal(firstKeptEntryId, 'e7');
  assert.match(summary, /LIVE line 59/);
  assert.doesNotMatch(summary, /DEAD line/);
  assert.match(summary, /omitted .*archive L\d+/);
  assert.doesNotMatch(summary, /Now fix it/); // the tail is not said twice
  assert.match(summary, /<modified-files>\nlive\.ts\n<\/modified-files>/);
  assert.match(readFileSync(details.drexpactor.archive, 'utf8'), /DEAD line 59/);
  assert.ok(Object.keys(details.drexpactor.cut).some((id) => id.startsWith('t1.')));
  const h = drex.seen.at(-1)!.headers;
  const client = `${manifest.name.replace(/^@nace-ai\//, '')}/${manifest.version}`;
  assert.equal(client, `drexpactor/${manifest.version}`); // the name nace-ai/drex registers
  assert.equal(h['x-nace-client'], client);
  assert.equal(h['user-agent'], client);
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
  const asked = drex.seen.at(-1)!;
  assert.ok(asked.ids.some((id) => id.startsWith('t3.')));
  assert.ok(!asked.ids.some((id) => id.startsWith('t1.')));
  assert.doesNotMatch(asked.state, /DEAD line/);
  assert.match(asked.state, /cut at an earlier compaction/);
  assert.doesNotMatch(r.compaction.summary, /DEAD line/);
});

test('past DREXPACTOR_AT the cut is made between turns, keeping the last turn whole', async () => {
  process.env.DREXPACTOR_AT = '2000';
  const branch = [...entries.slice(0, 6), said('e7', 'assistant', [{ type: 'toolCall', id: 'x9', name: 'bash', arguments: { command: 'ls' } }]), said('e8', 'toolResult', [{ type: 'text', text: big('FRESH') }], { toolCallId: 'x9', toolName: 'bash' })];
  assert.equal(await handlers.turn_end({ outcome: 'completed', entries: [] }, context(1000, branch)), undefined);
  const r = await handlers.turn_end({ outcome: 'completed', entries: [] }, context(2500, branch));
  delete process.env.DREXPACTOR_AT;
  const [draft] = r.entries;
  assert.equal(draft.type, 'compaction');
  assert.equal(draft.firstKeptEntryId, 'e7');
  assert.doesNotMatch(draft.summary, /FRESH line/);
  assert.equal(r.entries[1].data.why, 'Compacted at 3K tokens, 63% of the 4K window (DREXPACTOR_AT=2000)');
});

test('a setting that cannot be used is warned about when the session starts', async () => {
  const notes: string[] = [];
  const ctx = { ...context(1000), hasUI: true, ui: { notify: (text: string) => notes.push(text) } };
  await handlers.session_start({}, ctx);
  assert.deepEqual(notes, []);
  process.env.DREXPACTOR_AT = '300k';
  await handlers.session_start({}, ctx);
  delete process.env.DREXPACTOR_AT;
  assert.match(notes[0], /^drexpactor: DREXPACTOR_AT="300k" is not valid, so the default 180000 is used/);
});

test('a compaction that would cut nothing is not made', async () => {
  // The last turn is kept whole, and before it there is only the request.
  process.env.DREXPACTOR_AT = '1000';
  const oneTurn = [entries[0], said('e2', 'assistant', [{ type: 'toolCall', id: 'x1', name: 'read', arguments: { path: 'a.ts' } }, { type: 'toolCall', id: 'x2', name: 'read', arguments: { path: 'b.ts' } }]), said('e3', 'toolResult', [{ type: 'text', text: big('A') }], { toolCallId: 'x1', toolName: 'read' }), said('e4', 'toolResult', [{ type: 'text', text: big('B') }], { toolCallId: 'x2', toolName: 'read' })];
  const asked = drex.seen.length;
  assert.equal(await handlers.turn_end({ outcome: 'completed', entries: [] }, context(2500, oneTurn)), undefined);
  delete process.env.DREXPACTOR_AT;
  assert.equal(drex.seen.length, asked);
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

test('in the terminal UI the compaction plays above the editor, then stays in the chat as a card', async () => {
  const widgets: unknown[] = [];
  const notes: string[] = [];
  const ui = { setWidget: (_key: string, content: unknown) => widgets.push(content), notify: (text: string) => notes.push(text) };
  const tui = { ...context(3000), hasUI: true, mode: 'tui', ui };
  const event = { branchEntries: entries, preparation: { firstKeptEntryId: 'e7', tokensBefore: 3000 }, signal: { aborted: false } };
  const r = await handlers.session_before_compact(event, tui);
  assert.equal(typeof widgets[0], 'function'); // the live view
  assert.deepEqual(notes, []); // which says what the note would
  appended.length = 0;
  await handlers.session_compact({ compactionEntry: { summary: 'a compaction pi made by itself' } });
  assert.equal(appended.length, 0);
  await handlers.session_compact({ compactionEntry: { summary: r.compaction.summary } });
  await handlers.session_compact({ compactionEntry: { summary: r.compaction.summary } });
  assert.equal(appended.length, 1); // one card, after the compaction pi saved
  const { type, data } = appended[0];
  assert.equal(type, 'drexpactor');
  assert.deepEqual(data.pieces.map((p: any) => `${p.label}: ${p.verdict}`), ['read dead.ts (1/2): cut', 'read dead.ts (2/2): cut', 'edit live.ts (1/2): kept', 'edit live.ts (2/2): kept']);

  const paint = { fg: (_c: string, text: string) => text, bold: (text: string) => text };
  const shown = renderers.drexpactor({ data }, { expanded: false, keyHint: (_k: string, what: string) => `ctrl+o ${what}` }, paint).render(80).join('\n');
  assert.match(shown, /drexpactor · kept .* tokens · 2 of 4 pieces cut[\s\S]*ctrl\+o to list the largest pieces/);
  assert.equal(renderers.drexpactor({ data: { pieces: 'old' } }, { expanded: false, keyHint: () => '' }, paint), undefined);

  // A compaction cancelled while Drex reads leaves no view and no card.
  const left = widgets.length;
  appended.length = 0;
  assert.equal(await handlers.session_before_compact({ ...event, signal: { aborted: true } }, tui), undefined);
  assert.deepEqual(widgets.slice(left).map((w) => typeof w), ['function', 'undefined']);
  await handlers.session_compact({ compactionEntry: { summary: r.compaction.summary } });
  assert.equal(appended.length, 0);

  // Between turns the card is proposed with the compaction.
  process.env.DREXPACTOR_AT = '2000';
  const branch = [...entries.slice(0, 6), said('e7', 'assistant', [{ type: 'toolCall', id: 'x9', name: 'bash', arguments: { command: 'ls' } }]), said('e8', 'toolResult', [{ type: 'text', text: big('FRESH') }], { toolCallId: 'x9', toolName: 'bash' })];
  const between = await handlers.turn_end({ outcome: 'completed', entries: [] }, { ...context(2500, branch), hasUI: true, mode: 'tui', ui });
  delete process.env.DREXPACTOR_AT;
  assert.deepEqual(between.entries.map((e: any) => e.type), ['compaction', 'custom']);
  assert.equal(between.entries[1].customType, 'drexpactor');

  // With the live view playing, the card follows it into the chat once it is gone.
  mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] });
  try {
    let widget: any;
    const live = { ...ui, setWidget: (_key: string, content: any) => (widget?.dispose(), (widget = content?.({ requestRender() {} }, paint))) };
    appended.length = 0;
    const played = await handlers.session_before_compact(event, { ...tui, ui: live });
    await handlers.session_compact({ compactionEntry: { summary: played.compaction.summary } });
    assert.equal(appended.length, 0); // still playing
    mock.timers.tick(1500); // the sweep
    mock.timers.tick(1600); // the finished picture, for a moment
    await Promise.resolve();
    assert.equal(widget, undefined);
    assert.equal(appended.length, 1);
  } finally {
    mock.timers.reset();
  }

  // /drexpactor opens the last card piece by piece.
  let opened: any;
  const command = (branch: unknown[], mode = 'tui') => commands.drexpactor.handler('', { mode, sessionManager: { getBranch: () => branch }, ui: { ...ui, custom: (_f: unknown, o: unknown) => (opened = o) } });
  await command([]);
  assert.match(notes.at(-1)!, /no Drex compaction on this branch yet/);
  await command([{ type: 'custom', customType: 'drexpactor', data }]);
  assert.equal(opened.overlay, true);
  await command([{ type: 'custom', customType: 'drexpactor', data }], 'rpc');
  assert.match(notes.at(-1)!, /drexpactor: kept .* of the earlier session, 2 of 4 pieces cut/);
});
