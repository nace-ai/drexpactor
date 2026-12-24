import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import plugin from '../opencode/index.ts';
import { fakeDrex } from './fake.ts';

const big = (tag: string) => Array.from({ length: 60 }, (_, n) => `${tag} line ${n} ${'.'.repeat(40)}`).join('\n');
const user = (id: string, text: string) => ({ id, role: 'user', content: [{ type: 'text', text }] });
const calls = (id: string, text: string, callId?: string, name = 'read', input: object = {}) => ({
  id,
  role: 'assistant',
  content: [...(text ? [{ type: 'text', text }] : []), ...(callId ? [{ type: 'tool-call', id: callId, name, input }] : [])],
});
const result = (callId: string, name: string, value: string) => ({ role: 'tool', content: [{ type: 'tool-result', id: callId, name, result: { type: 'text', value } }] });
/** A session as OpenCode 2's hooks see it: a tool's results are a `tool` message of their own, without an id. */
const session = () =>
  structuredClone([
    user('msg_01', 'Fix the failing test.'),
    calls('msg_02', '', 'x1', 'read', { path: 'dead.ts' }),
    result('x1', 'read', big('DEAD')),
    calls('msg_03', 'That file is unrelated.', 'x2', 'edit', { path: 'live.ts' }),
    result('x2', 'edit', big('LIVE')),
    calls('msg_04', 'The bug is in live.ts.'),
    user('msg_05', 'Now fix it.'),
  ]);

/** OpenCode 2's plugin context, as far as Drexpactor uses it. */
function host() {
  const hooks: Record<string, (e: any) => unknown> = {};
  const tools: Record<string, any> = {};
  const ctx = {
    session: { hook: async (name: string, fn: (e: any) => unknown) => void (hooks[name] = fn) },
    tool: { transform: async (fn: (editor: any) => void) => fn({ add: (t: any) => void (tools[t.name] = t) }) },
    model: { list: async () => [{ providerID: 'p', id: 'm', limit: { context: 4000 } }] },
  };
  return { ctx, hooks, tools };
}
const compaction = (messages: object[]) => ({ sessionID: 'ses_1', model: { providerID: 'p', id: 'm' }, system: [], messages, options: {}, agent: 'build', tools: {} });
/** The checkpoint OpenCode opens later requests with: the compaction, then the messages it kept, as text. */
const checkpoint = (summary: string) =>
  user('msg_c1', `<conversation-checkpoint>\nThe following is a summary.\n\n<summary>\n${summary}\n</summary>\n<recent-context>\nThe bug is in live.ts.\nNow fix it.\n</recent-context>\n</conversation-checkpoint>`);

let drex: Awaited<ReturnType<typeof fakeDrex>>;
before(async () => {
  drex = await fakeDrex();
  process.env.DREX_API_KEY = 'test-key';
  process.env.DREX_BASE_URL = drex.url;
  process.env.DREXPACTOR_HOME = mkdtempSync(join(tmpdir(), 'drexpactor-'));
});
after(() => drex.close());

test('OpenCode 2: one plugin holds both shapes, `server` for OpenCode 1 and `setup` for OpenCode 2', () => {
  assert.equal(plugin.id, 'drexpactor');
  assert.equal(typeof plugin.server, 'function');
  assert.equal(typeof plugin.setup, 'function');
});

test('OpenCode 2: the compaction is the cut, OpenCode keeps the newest turns, and a second one starts from the first', async () => {
  const { ctx, hooks, tools } = host();
  await plugin.setup(ctx);
  const e: any = compaction(session());
  await hooks.compaction(e);
  assert.equal(e.result.metadata.keepID, 'msg_04'); // the last reply stays whole, beside the cut
  const cut = e.result.summary;
  assert.match(cut, /LIVE line 59/);
  assert.doesNotMatch(cut, /DEAD line/);
  assert.match(cut, /omitted .*archive L\d+/);
  assert.match(readFileSync(join(process.env.DREXPACTOR_HOME!, 'archives', 'ses_1.txt'), 'utf8'), /DEAD line 59/);
  assert.equal(drex.seen.at(-1)!.headers['x-nace-agent'], 'opencode');

  // Later requests open with the checkpoint; recall still finds what the cut took out.
  const later = [checkpoint(cut), calls('msg_06', 'Fixing.', 'x3', 'read', { path: 'more.ts' }), result('x3', 'read', big('LIVE more')), calls('msg_07', 'Done.'), user('msg_08', 'Go on.')];
  hooks.context({ sessionID: 'ses_1', messages: later });
  assert.equal(tools.recall.options.codemode, false);
  const r = await tools.recall.execute({ questions: ['What did dead.ts contain?'] }, { sessionID: 'ses_1' });
  assert.match(r.content, /DEAD line 0/);

  // The next compaction cuts the whole session, the one the checkpoint stands for and what came after it.
  const again: any = compaction(later);
  await hooks.compaction(again);
  assert.equal(again.result.metadata.keepID, 'msg_07');
  assert.match(again.result.summary, /Fix the failing test/);
  assert.match(again.result.summary, /LIVE more line 59/);
  assert.match(readFileSync(join(process.env.DREXPACTOR_HOME!, 'archives', 'ses_1.txt'), 'utf8'), /DEAD line 59[\s\S]*LIVE more line 0/);
});

test('OpenCode 2: right after a turn of large outputs, nothing is kept beside the cut, which holds them', async () => {
  process.env.DREXPACTOR_HOME = mkdtempSync(join(tmpdir(), 'drexpactor-'));
  const { ctx, hooks } = host();
  await plugin.setup(ctx);
  const e: any = compaction(session().slice(0, 5)); // the session ends with the edit's output, not yet read
  await hooks.compaction(e);
  assert.ok('keepID' in e.result.metadata);
  assert.equal(e.result.metadata.keepID, undefined);
  assert.match(e.result.summary, /LIVE line 59/);
});

test('OpenCode 2: a session that fits as it is is left to OpenCode, which would otherwise compact again at once', async () => {
  process.env.DREXPACTOR_HOME = mkdtempSync(join(tmpdir(), 'drexpactor-'));
  const { ctx, hooks } = host();
  await plugin.setup(ctx);
  const e: any = compaction([user('msg_01', 'Fix the failing test.'), calls('msg_02', 'Which one?'), user('msg_03', 'The parser one.')]);
  await hooks.compaction(e);
  assert.equal(e.result, undefined);
});

test('OpenCode 2: before any cut, recall says so; without a key OpenCode writes its own summary', async () => {
  process.env.DREXPACTOR_HOME = mkdtempSync(join(tmpdir(), 'drexpactor-'));
  const { ctx, hooks, tools } = host();
  await plugin.setup(ctx);
  hooks.context({ sessionID: 'ses_1', messages: session() });
  assert.match((await tools.recall.execute({ questions: ['Anything?'] }, { sessionID: 'ses_1' })).content, /Nothing of this session has been cut/);

  const key = process.env.DREX_API_KEY;
  delete process.env.DREX_API_KEY;
  const e: any = compaction(session());
  await hooks.compaction(e);
  assert.equal(e.result, undefined);
  process.env.DREX_API_KEY = key;
});
