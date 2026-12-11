import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { fakeDrex } from './fake.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const big = (tag: string) => Array.from({ length: 60 }, (_, n) => `${tag} line ${n} ${'.'.repeat(40)}`).join('\n');
const lines = (records: unknown[]) => records.map((r) => JSON.stringify(r)).join('\n') + '\n';

const claude = [
  { type: 'user', message: { role: 'user', content: 'Fix the failing test.' } },
  { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'x1', name: 'Read', input: { file_path: 'dead.ts' } }] } },
  { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x1', content: big('DEAD') }] } },
  { type: 'assistant', isSidechain: true, message: { role: 'assistant', content: [{ type: 'text', text: 'SUBAGENT' }] } },
  { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'That file is unrelated.' }, { type: 'tool_use', id: 'x2', name: 'Edit', input: { file_path: 'live.ts' } }] } },
  { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x2', content: [{ type: 'text', text: big('LIVE') }] }] } },
  { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'The bug is in live.ts.' }] } },
];
const claudeCompacted = [
  { type: 'system', subtype: 'compact_boundary' },
  { type: 'user', isCompactSummary: true, message: { role: 'user', content: 'This session is being continued. HOST SUMMARY' } },
];
const item = (payload: unknown) => ({ type: 'response_item', payload });
const codex = [
  { type: 'session_meta', payload: { id: 's' } },
  item({ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Fix the failing test.' }] }),
  item({ type: 'reasoning', encrypted_content: 'zzz' }),
  item({ type: 'function_call', name: 'shell', arguments: '{"cmd":"cat dead.ts"}', call_id: 'x1' }),
  item({ type: 'function_call_output', call_id: 'x1', output: big('DEAD') }),
  item({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'That file is unrelated.' }] }),
  item({ type: 'custom_tool_call', name: 'exec', input: 'cat live.ts', call_id: 'x2' }),
  item({ type: 'custom_tool_call_output', call_id: 'x2', output: [{ type: 'input_text', text: big('LIVE') }] }),
  item({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'The bug is in live.ts.' }] }),
];
const codexCompacted = [{ type: 'compacted', payload: { message: '', replacement_history: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'HOST SUMMARY' }] }] } }];

let drex: Awaited<ReturnType<typeof fakeDrex>>;
let home: string;
before(async () => {
  drex = await fakeDrex();
  home = mkdtempSync(join(tmpdir(), 'drex-compact-'));
});
after(() => drex.close());

/** The command as a host runs it: its own process, the hook's JSON on stdin. */
function run(args: string[], input = '', env: Record<string, string> = {}): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((done) => {
    const child = spawn(join(root, 'bin', 'drex-compact'), args, { env: { PATH: process.env.PATH, DREX_API_KEY: 'test-key', DREX_BASE_URL: drex.url, DREX_COMPACT_HOME: home, ...env } });
    let out = '';
    let err = '';
    child.stdout.on('data', (c) => (out += c));
    child.stderr.on('data', (c) => (err += c));
    child.on('close', (code) => done({ code, out, err }));
    child.stdin.end(input);
  });
}

for (const [agent, before, compacted] of [['claude-code', claude, claudeCompacted], ['codex', codex, codexCompacted]] as const) {
  test(`${agent}: the hook archives the session, hands back what Drex needs, and recall returns what was dropped`, async () => {
    const transcript = join(home, `${agent}.jsonl`);
    writeFileSync(transcript, lines(before));
    const session = `${agent}/s1`;

    const pre = await run(['hook'], JSON.stringify({ session_id: session, hook_event_name: 'PreCompact', trigger: 'auto', transcript_path: transcript }));
    assert.deepEqual([pre.code, pre.out, pre.err], [0, '', '']); // nothing said: Claude Code reads a PreCompact hook's words as instructions
    const h = drex.seen.at(-1)!.headers;
    assert.equal(h['x-nace-client'], `${manifest.name}/${manifest.version}`);
    assert.equal(h['user-agent'], `${manifest.name}/${manifest.version}`);
    assert.equal(h['x-nace-agent'], agent);
    assert.doesNotMatch(drex.seen.at(-1)!.state, /SUBAGENT|zzz/);

    // Another session's start, or this one's start for another reason, says nothing.
    assert.equal((await run(['hook'], JSON.stringify({ session_id: session, hook_event_name: 'SessionStart', source: 'startup' }))).out, '');
    const start = await run(['hook'], JSON.stringify({ session_id: session, hook_event_name: 'SessionStart', source: 'compact' }));
    const context: string = JSON.parse(start.out).hookSpecificOutput.additionalContext;
    assert.ok(Buffer.byteLength(context) < 10_000);
    assert.match(context, /LIVE line 59/);
    assert.doesNotMatch(context, /DEAD line/);
    const command = context.match(/run: (.+) "your question"/)![1];
    assert.match(command, /bin\/drex-compact" recall --session /);
    const archive = context.match(/archive: (\S+)/)![1];
    assert.match(readFileSync(archive, 'utf8'), /DEAD line 59/);
    assert.equal(statSync(archive).mode & 0o777, 0o600); // the session's second copy is its owner's only

    appendFileSync(transcript, lines(compacted));
    const asked = drex.seen.length;
    const back = await run(['recall', '--session', session, 'What did dead.ts hold?']);
    assert.equal(back.code, 0, back.err);
    assert.match(back.out, /DEAD line 5/);
    assert.doesNotMatch(back.out, /LIVE line|HOST SUMMARY/); // the agent holds the first, and the second is not the session
    assert.equal(drex.seen.length, asked + 1);
    assert.equal(drex.seen.at(-1)!.headers['x-nace-agent'], agent);

    // A second compaction judges only what came since the first, and files it under the whole session's lines.
    appendFileSync(transcript, lines(before.slice(1).map((r) => JSON.parse(JSON.stringify(r).replaceAll('LIVE', 'LIVE AGAIN')))));
    await run(['hook'], JSON.stringify({ session_id: session, hook_event_name: 'PreCompact', trigger: 'auto', transcript_path: transcript }));
    assert.doesNotMatch(drex.seen.at(-1)!.state, /LIVE line/);
    const again: string = JSON.parse((await run(['hook'], JSON.stringify({ session_id: session, hook_event_name: 'SessionStart', source: 'compact' }))).out).hookSpecificOutput.additionalContext;
    const [, from, to] = again.match(/archive L(\d+)–(\d+)\]\nLIVE AGAIN line 0 /)!;
    const filed = readFileSync(again.match(/archive: (\S+)/)![1], 'utf8').split('\n').slice(Number(from) - 1, Number(to));
    assert.match(filed[0], /^LIVE AGAIN line 0 /);
    assert.ok(again.includes(filed.join('\n')));

    // Compacted again with nothing new since: nothing to judge, and the agent is still told of recall.
    appendFileSync(transcript, lines(compacted));
    const third = await run(['hook'], JSON.stringify({ session_id: session, hook_event_name: 'PreCompact', trigger: 'manual', transcript_path: transcript }));
    assert.deepEqual([third.code, third.err], [0, '']);
    const bare: string = JSON.parse((await run(['hook'], JSON.stringify({ session_id: session, hook_event_name: 'SessionStart', source: 'compact' }))).out).hookSpecificOutput.additionalContext;
    assert.match(bare, /recall --session /);
    assert.doesNotMatch(bare, /LIVE/);
  });
}

test('with no key the hook leaves the host to its own compaction, and recall says where the archive is', async () => {
  const transcript = join(home, 'nokey.jsonl');
  writeFileSync(transcript, lines(claude));
  const asked = drex.seen.length;
  const pre = await run(['hook'], JSON.stringify({ session_id: 'nokey', hook_event_name: 'PreCompact', transcript_path: transcript }), { DREX_API_KEY: '' });
  assert.deepEqual([pre.code, pre.out], [0, '']);
  assert.equal((await run(['hook'], JSON.stringify({ session_id: 'nokey', hook_event_name: 'SessionStart', source: 'compact' }), { DREX_API_KEY: '' })).out, '');
  assert.equal(drex.seen.length, asked);
  assert.equal((await run(['hook'], 'not json')).code, 0); // a hook that fails must not fail the compaction
  // Installed as a Claude Code plugin, the command is on the agent's PATH and is named bare.
  await run(['hook'], JSON.stringify({ session_id: 'plugin', hook_event_name: 'PreCompact', transcript_path: transcript }), { CLAUDE_PLUGIN_ROOT: root });
  assert.match((await run(['hook'], JSON.stringify({ session_id: 'plugin', hook_event_name: 'SessionStart', source: 'compact' }))).out, /run: drex-compact recall --session plugin /);
  const none = await run(['recall', '--session', 'never-compacted', 'anything']);
  assert.equal(none.code, 1);
  assert.match(none.err, /nothing was cut/);
});

test('every manifest names the same version, and both hosts load the same hook', () => {
  for (const path of ['.claude-plugin/plugin.json', '.codex-plugin/plugin.json']) {
    const plugin = JSON.parse(readFileSync(join(root, path), 'utf8'));
    assert.deepEqual([plugin.name, plugin.version], [manifest.name, manifest.version], path);
  }
  const { hooks } = JSON.parse(readFileSync(join(root, 'hooks/hooks.json'), 'utf8'));
  assert.deepEqual(Object.keys(hooks), ['PreCompact', 'SessionStart']);
  assert.equal(hooks.SessionStart[0].matcher, 'compact');
});
