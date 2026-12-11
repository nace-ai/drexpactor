import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Drex, Question } from '../src/drex.ts';
import { rendered, type Message } from '../src/messages.ts';
import { prune } from '../src/prune.ts';

const big = (tag: string) => Array.from({ length: 60 }, (_, n) => `${tag} line ${n} ${'.'.repeat(40)}`).join('\n');
const session: Message[] = [
  { role: 'user', text: 'Fix the failing test. Never edit src/generated.', own: true },
  { role: 'assistant', text: '', calls: [{ id: 'x1', name: 'read', args: { path: 'dead.ts' } }] },
  { role: 'tool', callId: 'x1', name: 'read', text: big('DEAD'), error: false },
  { role: 'assistant', text: 'That file is unrelated.', calls: [{ id: 'x2', name: 'read', args: { path: 'live.ts' } }] },
  { role: 'tool', callId: 'x2', name: 'read', text: big('LIVE'), error: false },
  { role: 'assistant', text: 'The bug is in live.ts.', calls: [] },
];

/** A Drex that calls an output needed when its text says LIVE. */
const fake = (asked: string[] = []): Drex =>
  ({
    usage: { requests: 0, inputTokens: 0, usd: 0, seconds: 0 },
    async ask(state: string, questions: Record<string, Question>) {
      asked.push(...Object.keys(questions));
      return Object.fromEntries(
        Object.keys(questions).map((id) => {
          const live = state.split(`[output ${id.split('.')[0]}]`)[1]?.split('\n[')[0].includes('LIVE');
          return [id, { type: 'choice', choice: live ? 'needed' : 'dead', probabilities: live ? { needed: 0.9, gist: 0.05, dead: 0.05 } : { needed: 0.02, gist: 0.08, dead: 0.9 } }];
        }),
      );
    },
  }) as unknown as Drex;

test('what Drex needs stays word for word, the rest leaves a note, and the budget holds', async () => {
  const asked: string[] = [];
  const r = await prune(session, fake(asked), { budget: 1500, tailShare: 0 });
  assert.deepEqual(asked, ['t1.1', 't2.1']);
  assert.ok(r.context.length / 3 <= 1500);
  assert.ok(r.context.includes(big('LIVE')));
  assert.ok(!r.context.includes('DEAD line 5'));
  assert.match(r.context, /\[… lines 1–60 omitted \(\d+ chars\); archive L\d+–\d+ …\]/);
  assert.ok(r.context.includes('Never edit src/generated.') && r.context.includes('That file is unrelated.'));
  assert.ok(r.archive.includes('DEAD line 5'));
});

test('a dead call leaves only a count when traces are Drex\'s', async () => {
  const r = await prune(session, fake(), { budget: 1500, tailShare: 0, traces: 'drex' });
  assert.match(r.context, /\[… 1 tool call omitted \(read\); archive L\d+–\d+ …\]/);
  assert.ok(!r.context.includes('dead.ts'));
  assert.ok(r.context.includes('live.ts'));
});

test('with no room for every trace the least kept calls go first, and user text never does', async () => {
  const r = await prune(session, fake(), { budget: 120, tailShare: 0 });
  assert.ok(r.context.includes('Never edit src/generated.'));
  assert.equal(r.stats.gone, 2);
});

test('ranked by recency it asks Drex nothing', async () => {
  const asked: string[] = [];
  const r = await prune(session, fake(asked), { budget: 1500, tailShare: 0, rank: 'recency' });
  assert.deepEqual(asked, []);
  assert.ok(r.context.includes(big('LIVE')));
});

test('the compacted messages read the same as the compacted text, and can be compacted again', async () => {
  const r = await prune(session, fake(), { budget: 1500, tailShare: 0, traces: 'drex' });
  assert.ok(rendered(r.messages).replace('[user] […', '[…') === r.context.slice(r.context.indexOf('\n') + 1)); // a note is a user turn there
  const again = await prune(r.messages, fake(), { budget: 1500, tailShare: 0, traces: 'drex' });
  assert.ok(again.context.includes(big('LIVE')) && again.context.includes('Never edit src/generated.'));
});

test('with texts judged, a paragraph Drex would drop gives its room up and leaves a note', async () => {
  const narrated: Message[] = [
    session[0],
    { role: 'assistant', text: `Let me look around first, ${'narrating '.repeat(40)}\n\nThe bug is the off-by-one in live.ts line 7, ${'a finding '.repeat(8)}`, calls: [] },
    ...session.slice(1),
  ];
  const drex = {
    usage: { requests: 0, inputTokens: 0, usd: 0, seconds: 0 },
    async ask(state: string, questions: Record<string, Question>) {
      return Object.fromEntries(Object.keys(questions).map((id) => {
        const keep = id.startsWith('a') ? state.split(`[says ${id}]`)[1].split('\n[')[0].includes('finding') : false;
        return [id, { type: 'choice', probabilities: id.startsWith('a') ? { keep: keep ? 0.9 : 0.1, drop: keep ? 0.1 : 0.9 } : { needed: 0.02, gist: 0.08, dead: 0.9 } }];
      }));
    },
  } as unknown as Drex;
  const r = await prune(narrated, drex, { budget: 260, tailShare: 0, texts: 'drex' });
  assert.ok(r.context.includes('off-by-one in live.ts line 7') && !r.context.includes('Let me look around'));
  assert.match(r.context, /\[assistant\] \[… cut; archive L\d+–\d+ …\]\n\nThe bug is/);
});
