import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, mock, test } from 'node:test';
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui';
import { Browser } from '../pi/browse.ts';
import { judge, shape, shapeOf, type Judgement } from '../pi/judgement.ts';
import { card, columns, frame, watch, type Paint, type Scene } from '../pi/view.ts';
import { CHUNK, compact, writeArchive } from '../src/compact.ts';
import { Drex } from '../src/drex.ts';
import type { Message } from '../src/messages.ts';
import { readSession } from '../src/session.ts';
import { fakeDrex } from './fake.ts';

const big = (tag: string) => Array.from({ length: 60 }, (_, n) => `${tag} line ${n} ${'.'.repeat(40)}`).join('\n');
const session: Message[] = [
  { role: 'user', text: 'Fix the failing test.', own: true },
  { role: 'assistant', text: '', calls: [{ id: 'x1', name: 'read', args: { path: 'src/a/very/deep/folder/that/goes/on/and/on/and/on/and/on/dead.ts' } }] },
  { role: 'tool', callId: 'x1', name: 'read', text: big('DEAD'), error: false },
  { role: 'assistant', text: 'That file is unrelated.', calls: [{ id: 'x2', name: 'bash', args: { command: `cd /repo && npm test ${'x'.repeat(400)}` } }] },
  { role: 'tool', callId: 'x2', name: 'bash', text: big('LIVE'), error: true },
  { role: 'assistant', text: 'The bug is in live.ts.', calls: [] },
  { role: 'user', text: 'Now fix it.', own: true },
  { role: 'assistant', text: 'On it.', calls: [] },
];
const TAIL = 6;

/** Plain text, so widths are what they look like; and one with colours, so they are not. */
const plain: Paint = { fg: (_c, text) => text, bold: (text) => text };
const colours: Paint = { fg: (c, text) => `\x1b[38;5;${c.length}m${text}\x1b[39m`, bold: (text) => `\x1b[1m${text}\x1b[22m` };

let drex: Awaited<ReturnType<typeof fakeDrex>>;
let j: Judgement;

before(async () => {
  drex = await fakeDrex();
  process.env.DREXPACTOR_HOME = mkdtempSync(join(tmpdir(), 'drexpactor-view-'));
  const r = await compact(session, new Drex({ apiKey: 'k', baseUrl: drex.url }), { budget: 1200, tailFrom: TAIL });
  j = judge(readSession(session, CHUNK), TAIL, r, undefined, writeArchive('view-test', session));
});
after(() => drex.close());

test('a judgement lays the session out as it was cut, every character in its place', () => {
  const pieces = j.pieces.map((p) => `${p.input ? 'input of ' : ''}${p.label}: ${p.verdict}`);
  // A path keeps its end, a command its start, without the `cd` it begins with.
  const read = 'read …/deep/folder/that/goes/on/and/on/and/on/and/on/dead.ts';
  const bash = `bash npm test ${'x'.repeat(45)}…`;
  assert.deepEqual(pieces, [`${read} (1/2): cut`, `${read} (2/2): cut`, `input of ${bash}: kept`, `${bash} · failed (1/2): kept`, `${bash} · failed (2/2): excerpt`]);
  assert.deepEqual(shapeOf(j), shape(readSession(session, CHUNK), TAIL));
  assert.equal(j.gaps.length, j.pieces.length + 1);
  assert.ok(j.tokens.after < j.tokens.before);
  assert.ok(j.pieces[3].needed > 0.8 && j.pieces[0].needed < 0.1);
});

test('a piece cut at an earlier compaction is drawn as cut before', async () => {
  const prior = { 't1.1': [0.02, 0.08], 't1.2': [0.02, 0.08] } as Record<string, [number, number]>;
  const r = await compact(session, new Drex({ apiKey: 'k', baseUrl: drex.url }), { budget: 1200, tailFrom: TAIL, prior });
  const again = judge(readSession(session, CHUNK), TAIL, r, prior, j.archive);
  assert.deepEqual(again.pieces.map((p) => p.verdict), ['before', 'before', 'kept', 'kept', 'excerpt']);
});

test('columns follow the session: each piece in the column of its middle, oldest first', () => {
  const { columns: cols, at } = columns(j, 40);
  assert.equal(cols.length, 40);
  assert.deepEqual(at, [...at].sort((a, b) => a - b));
  for (const [i, c] of at.entries()) assert.equal(cols[c].kind, j.pieces[i].verdict);
  // The piece Drex thought most needed is full height, the rest in proportion.
  assert.equal(Math.max(...cols.map((c) => c.height)), 1);
  assert.ok(cols[at[0]].height < 0.2);
});

const scenes = (t: number): [string, Scene][] => [
  ['reading', { kind: 'reading', since: 0, shape: shapeOf(j) }],
  ['reveal', { kind: 'reveal', since: 0, j }],
  ['done', { kind: 'done', j, mark: 2 }],
].map(([name, s]) => [`${name} at ${t}ms`, s as Scene]);

test('every frame fits its width, whatever the width and the moment', () => {
  for (const paint of [plain, colours]) {
    for (let width = 1; width <= 160; width += 7) {
      for (const t of [0, 300, 700, 1100, 5000]) {
        for (const [name, scene] of scenes(t)) {
          const lines = frame(scene, t, width, paint);
          assert.equal(lines.length, 4, name);
          for (const line of lines) assert.ok(visibleWidth(line) <= width, `${name}, width ${width}: ${JSON.stringify(line)}`);
        }
      }
      for (const expanded of [false, true]) for (const line of card(j, expanded, width, paint, 'ctrl+o to expand')) assert.ok(visibleWidth(line) <= width);
    }
  }
});

test('the reveal sweeps from the unread session to the finished picture, counting as it goes', () => {
  const at = (t: number) => frame({ kind: 'reveal', since: 0, j }, t, 80, plain);
  const before = `${(j.tokens.before / 1000).toFixed(1)}K`;
  assert.match(at(0)[0], new RegExp(`kept ${before} of ${before} tokens · 0 of 5 pieces cut`));
  assert.equal(at(0)[1].trim().replace(/[█▕]/g, ''), '');
  const counted = [...Array(25).keys()].map((n) => /kept ([\d.]+)(K?) of .* · (\d) of/.exec(at(n * 50)[0])!.slice(1));
  const kept = counted.map(([n, k]) => Number(n) * (k ? 1000 : 1));
  assert.deepEqual(kept, [...kept].sort((a, b) => b - a)); // the tokens kept count down
  assert.deepEqual(counted.map((c) => c[2]), [...counted.map((c) => c[2])].sort()); // and the pieces cut up
  assert.ok([300, 450, 600, 750].some((t) => /[▓▒░]/.test(at(t)[1])), 'what Drex cut crumbles as the sweep passes');
  assert.deepEqual(at(2000), frame({ kind: 'done', j }, 0, 80, plain));
  assert.match(at(2000)[0], new RegExp(`kept ${(j.tokens.after / 1000).toFixed(1)}K of ${before} tokens · 2 of 5 pieces cut`));
  assert.match(at(2000)[3], /█ 2 kept {2}█ 1 excerpted {2}█ 2 cut {2}█ newest turns, as they are/);
  // While Drex reads, a beam crosses the session.
  const reading = (t: number) => frame({ kind: 'reading', since: 0, shape: shapeOf(j) }, t, 80, colours)[1];
  assert.notEqual(reading(200), reading(900));
  assert.match(frame({ kind: 'reading', since: 0, shape: shapeOf(j) }, 1500, 80, plain)[0], /Drex is reading .* tokens of the session +1\.5s/);
});

test('the card is the finished picture; expanded, it names the largest pieces kept and cut', () => {
  const collapsed = card(j, false, 100, plain, 'ctrl+o to list the largest pieces');
  assert.equal(collapsed.length, 5);
  assert.equal(card({ ...j, why: 'Compacted by /compact' }, false, 100, plain, 'x')[1], ' Compacted by /compact');
  assert.match(collapsed.at(-1)!, /ctrl\+o to list the largest pieces/);
  const expanded = stripTerminalSequences(card(j, true, 100, plain, 'unused').join('\n'));
  assert.match(expanded, /Kept, largest first\n +needs +tokens +piece\n +90% +663 +bash npm test x+… · failed .* L\d+–\d+\n.*input of bash/);
  assert.match(expanded, /Cut, largest first\n.*\n +2% +663 +read …\/deep/);
  assert.match(expanded, /\/drexpactor shows every piece/);
});

test('the browser moves through every piece and shows its text from the archive', () => {
  const keys = { matches: (data: string, id: string) => data === id };
  let closed = false;
  let renders = 0;
  const tui = { terminal: { rows: 40 }, requestRender: () => renders++ };
  // It opens on the largest cut, wherever that is.
  const other = structuredClone(j);
  other.pieces[1].chars = 9000;
  assert.match(stripTerminalSequences(new Browser(tui as never, plain, keys as never, other, () => {}).render(100).join('\n')), /▶ cut +2% +3.0K +read …\/deep/);
  const b = new Browser(tui as never, plain, keys as never, j, () => (closed = true));
  const view = (width = 100) => stripTerminalSequences(b.render(width).join('\n'));
  assert.match(view(), /▶ cut +2% +663 +read …\/deep\/folder/); // it opens on the largest cut
  assert.doesNotMatch(view(), /DEAD line/);
  b.handleInput('tui.select.confirm');
  assert.match(view(), /archive L\d+–\d+[\s\S]*DEAD line 0/);
  for (let n = 0; n < 9; n++) b.handleInput('tui.select.down');
  assert.match(view(), /▶ excerpt +90% +414 +bash npm test/);
  assert.match(view(), /LIVE line/);
  for (let width = 10; width <= 160; width += 9) for (const line of b.render(width)) assert.ok(visibleWidth(line) <= width, `width ${width}`);
  b.handleInput('x');
  assert.equal(renders, 10);
  b.handleInput('tui.select.cancel');
  assert.ok(closed);
});

test('the live view plays in the terminal UI only, and leaves once it has been seen', async () => {
  const set: unknown[] = [];
  const ui = { setWidget: (_key: string, content: unknown) => set.push(content) };
  watch({ mode: 'rpc', ui } as never, shapeOf(j)).judged(j);
  assert.equal(set.length, 0);

  mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] });
  try {
    let renders = 0;
    let widget: any;
    const ctx = { mode: 'tui', ui: { setWidget: (_key: string, content: any) => (set.push(content), (widget = content && content({ requestRender: () => renders++ }, plain))) } };
    const live = watch(ctx as never, shapeOf(j));
    const view = widget;
    assert.match(view.render(80)[0], /Drex is reading/);
    mock.timers.tick(500);
    assert.ok(renders > 10);
    let played = false;
    void live.judged(j)!.then(() => (played = true));
    mock.timers.tick(600);
    assert.match(widget.render(80)[0], /kept .* of .* tokens/);
    mock.timers.tick(600);
    assert.deepEqual(widget.render(80), frame({ kind: 'done', j }, 0, 80, plain));
    const quiet = renders;
    mock.timers.tick(1000);
    assert.equal(renders, quiet); // the finished picture does not redraw
    assert.equal(set.length, 1);
    mock.timers.tick(600);
    assert.equal(set.at(-1), undefined); // gone
    view.dispose(); // as pi does once it is gone
    await Promise.resolve();
    assert.ok(played);
  } finally {
    mock.timers.reset();
  }
});
