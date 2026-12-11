/** Start fresh with a pointer to the old session: no compaction at all. The new context is what the user asked in
 * their own words, an index of every tool call with its lines in the session archive, and the newest turns word
 * for word. The whole session stays on disk for the agent to search, after "MemoryTax: The Bitter Lesson of Agent
 * Memory" (https://zedongpeng.com/memorytax/): keep the raw history and let the model search it. No Drex. */
import { CHARS_PER_TOKEN, rendered, type Message } from '../src/messages.ts';
import { newest } from '../src/prune.ts';
import { readSession, type Item } from '../src/session.ts';
import type { Arm } from './arms.ts';

const TAIL_SHARE = 0.5;

/** Builds with the tail it is given, then once more with the tail grown by whatever room was left over. */
function filled(messages: Message[], budget: number, build: (tail: number) => string): string {
  const room = budget * CHARS_PER_TOKEN;
  const context = build(newest(messages, TAIL_SHARE * budget));
  const spare = room - context.length;
  if (spare <= room * 0.05) return context;
  for (const part of [1, 0.85, 0.7]) {
    const grown = build(newest(messages, TAIL_SHARE * budget + (part * spare) / CHARS_PER_TOKEN));
    if (grown.length <= room) return grown;
  }
  return context;
}

const line = (item: Item, result: Item | undefined): string => {
  const size = result ? `${result.parts.at(-1)!.lines[1]} lines, ${result.body.length} chars` : 'no output';
  return `L${item.archive[0]}–${(result ?? item).archive[1]} ${item.call!.name} ${item.body.slice(0, 120)}${item.body.length > 120 ? '…' : ''} → ${size}`;
};

export const pointer: Arm = async ({ prefix, budget }) => {
  const started = performance.now();
  const s = readSession(prefix);
  const room = budget * CHARS_PER_TOKEN;
  const first = newest(prefix, TAIL_SHARE * budget);
  const calls = s.items.filter((i) => i.kind === 'call' && i.msg < first);
  const context = filled(prefix, budget, (tail) => {
    const asked = s.messages.flatMap((m, n) => (m.role === 'user' && m.own && n < tail ? [`[user] ${m.text}`] : [])).join('\n');
    const head =
      'This session was restarted to free its context. Nothing was summarised: the whole earlier session is in the session archive, ' +
      'which can be searched and read by line (L…).\n\n' +
      `## What the user asked, in their words\n${asked}\n\n` +
      '## Where things are in the archive\n';
    const foot = `\n\n## The latest turns, word for word\n${rendered(s.messages.slice(tail))}`;
    const listed = calls.filter((c) => c.msg < tail);
    const whole = head + listed.map((c) => `  ${line(c, s.byId.get(c.id))}`).join('\n') + foot;
    // Past the room, the index is a count: the archive is still there to search.
    return whole.length > room && listed.length ? `${head}  … ${listed.length} more call${listed.length > 1 ? 's' : ''} …${foot}` : whole;
  });
  return { context, archive: s.archive, stats: { seconds: (performance.now() - started) / 1000, calls: calls.length, overBudget: Number(context.length > room) } };
};
