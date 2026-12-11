import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pieces, readSession } from '../src/session.ts';
import type { Message } from '../src/messages.ts';

const lineAt = (body: string, offset: number) => body.slice(0, offset).split('\n').length;

test('pieces tile the text, stay under the size and name their lines', () => {
  const bodies = [
    Array.from({ length: 400 }, (_, n) => `line ${n} ${'x'.repeat(n % 90)}`).join('\n'),
    'short',
    'a'.repeat(5000) + '\nend\n',
    Array.from({ length: 50 }, (_, n) => `${n}\n`).join('') + 'z'.repeat(3100),
  ];
  for (const body of bodies) {
    const cut = pieces(body, 1000);
    assert.equal(cut[0].from, 0);
    assert.equal(cut.at(-1)!.to, body.length);
    cut.forEach((p, n) => {
      if (n) assert.equal(p.from, cut[n - 1].to);
      if (cut.length > 1) assert.ok(p.to - p.from <= 1000, `piece of ${p.to - p.from}`);
      assert.equal(p.lines[0], lineAt(body, p.from));
      assert.equal(p.lines[1], lineAt(body, Math.max(p.from, p.to - 1)));
    });
    assert.equal(cut.map((p) => body.slice(p.from, p.to)).join(''), body);
  }
});

test('a session numbers a call and its output alike and archives every line', () => {
  const messages: Message[] = [
    { role: 'user', text: 'fix it', own: true },
    { role: 'assistant', text: 'reading', calls: [{ id: 'x1', name: 'read', args: { path: 'a.ts' } }] },
    { role: 'tool', callId: 'x1', name: 'read', text: 'one\ntwo\nthree', error: false },
  ];
  const s = readSession(messages);
  assert.deepEqual(s.items.map((i) => `${i.kind}:${i.id}`), ['user:u1', 'text:a1', 'call:t1', 'result:t1']);
  const lines = s.archive.split('\n');
  const out = s.byId.get('t1')!;
  assert.equal(lines[out.archive[0] - 1], '[output t1]');
  assert.deepEqual(lines.slice(out.parts[0].archive[0] - 1, out.parts[0].archive[1]), ['one', 'two', 'three']);
});

test('statements are the paragraphs of an assistant text, each under its own id', () => {
  const s = readSession([{ role: 'assistant', text: 'First.\nStill first.\n\n\nSecond.\n \nThird.', calls: [] }], Infinity, true);
  const a = s.byId.get('a1')!;
  assert.deepEqual(a.parts.map((p) => a.body.slice(p.from, p.to)), ['First.\nStill first.', 'Second.', 'Third.']);
  assert.deepEqual(a.parts.map((p) => p.lines), [[1, 2], [5, 5], [7, 7]]);
  assert.ok(s.archive.includes('[says a1.2]\nSecond.'));
});

test('a data URL in the state is set apart, so Drex does not take the state for media', async () => {
  const { readable } = await import('../src/drex.ts');
  assert.equal(readable('<img src="data:image/png;base64,iVBOR">'), '<img src="data :image/png;base64,iVBOR">');
  assert.equal(readable('data:application/pdf;base64,JVBERi0 and data:image/...;base64,<bytes>'), 'data :application/pdf;base64,JVBERi0 and data :image/...;base64,<bytes>');
  assert.equal(readable('metadata: image/png; the data: 5'), 'metadata: image/png; the data: 5');
});
