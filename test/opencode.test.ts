import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { server } from '../opencode/server.ts';
import { fakeDrex } from './fake.ts';

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const big = (tag: string) => Array.from({ length: 60 }, (_, n) => `${tag} line ${n} ${'.'.repeat(40)}`).join('\n');
const done = (callID: string, tool: string, input: object, output: string) => ({ type: 'tool', callID, tool, state: { status: 'completed', input, output, time: { start: 1, end: 2 } } });
const user = (id: string, text: string) => ({ info: { id, sessionID: 'ses_1', role: 'user', agent: 'build' }, parts: [{ id: `p${id}`, type: 'text', text }] });
const reply = (id: string, parts: object[], input = 0) => ({ info: { id, sessionID: 'ses_1', role: 'assistant', tokens: { input, output: 0, cache: { read: 0, write: 0 } } }, parts });
/** A fresh copy each call, as OpenCode reads the session again before every model call. */
const session = () =>
  structuredClone([
    user('msg_01', 'Fix the failing test.'),
    reply('msg_02', [done('x1', 'read', { filePath: 'dead.ts' }, big('DEAD'))]),
    reply('msg_03', [{ type: 'text', text: 'That file is unrelated.' }, done('x2', 'edit', { filePath: 'live.ts' }, big('LIVE'))]),
    reply('msg_04', [{ type: 'text', text: 'The bug is in live.ts.' }], 3000),
    user('msg_05', 'Now fix it.'),
  ]);
// OpenCode's `tool()` returns what it is given; its `schema` is zod, of which only this chain is used.
const chain: any = new Proxy(() => chain, { get: () => () => chain });
const tool = Object.assign((t: object) => t, { schema: chain });
const plugin = () => {
  const hooks = server({}, tool) as any;
  void hooks['chat.params']({ sessionID: 'ses_1', model: { limit: { context: 4000 } } });
  return hooks;
};

let drex: Awaited<ReturnType<typeof fakeDrex>>;
before(async () => {
  drex = await fakeDrex();
  process.env.DREX_API_KEY = 'test-key';
  process.env.DREX_BASE_URL = drex.url;
  process.env.DREXPACTOR_HOME = mkdtempSync(join(tmpdir(), 'drexpactor-'));
});
after(() => drex.close());

test('OpenCode: past the limit the cut is sent in place of the old messages, and Drex is told who asks', async () => {
  const hooks = plugin();
  const small = session().slice(0, 1);
  await hooks['experimental.chat.messages.transform']({}, { messages: small });
  assert.equal(small.length, 1); // under the limit nothing is cut
  assert.equal(drex.seen.length, 0);

  const msgs = session();
  await hooks['experimental.chat.messages.transform']({}, { messages: msgs });
  assert.deepEqual(msgs.map((m) => m.info.id), ['drexpactor', 'msg_04', 'msg_05']); // the last reply stays whole
  const cut = msgs[0].parts[0].text;
  assert.match(cut, /LIVE line 59/);
  assert.doesNotMatch(cut, /DEAD line/);
  assert.match(cut, /omitted .*archive L\d+/);
  assert.match(readFileSync(join(process.env.DREXPACTOR_HOME!, 'archives', 'ses_1.txt'), 'utf8'), /DEAD line 59/);
  const h = drex.seen.at(-1)!.headers;
  const client = `${manifest.name.replace(/^@nace-ai\//, '')}/${manifest.version}`;
  assert.equal(h['x-nace-client'], client);
  assert.equal(h['user-agent'], client);
  assert.equal(h['x-nace-agent'], 'opencode');

  // The next call, before a new reply, sends the same cut without asking Drex again; so does a restarted OpenCode.
  const asked = drex.seen.length;
  for (const hooks2 of [hooks, plugin()]) {
    const again = session();
    await hooks2['experimental.chat.messages.transform']({}, { messages: again });
    assert.equal(again[0].parts[0].text, cut);
    assert.equal(again.length, 3);
  }
  assert.equal(drex.seen.length, asked);

  // Still over the limit, a short new turn does not set off another cut; an output of a quarter of the budget does.
  const more = [...session(), reply('msg_06', [{ type: 'text', text: 'Fixing.' }], 3500), user('msg_07', 'Go on.')];
  await hooks['experimental.chat.messages.transform']({}, { messages: more });
  assert.equal(drex.seen.length, asked);
  const grown = [...session(), reply('msg_06', [done('x3', 'read', { filePath: 'more.ts' }, big('LIVE more'))], 3500), user('msg_07', 'Go on.')];
  await hooks['experimental.chat.messages.transform']({}, { messages: grown });
  assert.ok(drex.seen.length > asked);
  assert.equal(grown[0].info.id, 'drexpactor');
});

test('OpenCode: recall returns the cut passage, and a cut OpenCode has compacted away no longer applies', async () => {
  process.env.DREXPACTOR_HOME = mkdtempSync(join(tmpdir(), 'drexpactor-'));
  const hooks = plugin();
  await hooks['experimental.chat.messages.transform']({}, { messages: session() });
  const r = await hooks.tool.recall.execute({ questions: ['What did dead.ts contain?'] }, { sessionID: 'ses_1' });
  assert.match(r, /DEAD line 0/);
  assert.doesNotMatch(r, /LIVE line/);

  const compacted = session().slice(3);
  await hooks['experimental.chat.messages.transform']({}, { messages: compacted });
  assert.deepEqual(compacted.map((m) => m.info.id), ['msg_04', 'msg_05']);
});

test('OpenCode: without a key the messages are left as they are', async () => {
  const key = process.env.DREX_API_KEY;
  delete process.env.DREX_API_KEY;
  const msgs = session();
  await plugin()['experimental.chat.messages.transform']({}, { messages: msgs });
  assert.equal(msgs.length, 5);
  process.env.DREX_API_KEY = key;
});
