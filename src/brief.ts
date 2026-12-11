/** Two ways to start over instead of filtering the history.
 *
 * `brief` follows "You don't need long context" (arXiv 2611.05306): the context becomes a brief for the work ahead:
 * the task in the user's words, what the agent established, where things are, and the latest turns. The brief is
 * made of the session's own statements, picked by Drex, or of lines a model wrote, each checked by Drex.
 *
 * `fresh` keeps nothing but the user's words, the latest turns and an index of the old session, which stays whole
 * on disk for the agent to search ("MemoryTax", arXiv 2610.29823). Drex marks what in the index to look at first. */
import type { ChoiceAnswer, Drex, NoulAnswer, Question } from './drex.ts';
import { CHARS_PER_TOKEN, rendered, type Message } from './messages.ts';
import { newest } from './prune.ts';
import { readSession, type Item, type Session } from './session.ts';

export interface BriefOptions {
  budget: number;
  /** The share of the budget for the newest messages, word for word. */
  tailShare?: number;
  /** Lines a model wrote for the brief (`- fact`, under `## ` headings): Drex drops those the session does not
   * support. Without them, Drex picks the agent's own statements. */
  written?: string;
}

export interface Fresh {
  context: string;
  archive: string;
  stats: Record<string, number>;
}

const LEAD = "A coding agent's context is being replaced by a brief for the work ahead. Its whole session is above, oldest first.";
const STATEMENT: Record<string, string> = {
  keep: 'It states something the rest of the work relies on: a decision or its reason, a constraint, a finding or its cause, an exact name or value, the plan, or what is done and what is left.',
  drop: 'It narrates a step being taken, repeats something, is a pleasantry, or a later statement replaces it.',
};

const usersWords = (s: Session, before: number): string =>
  s.messages.flatMap((m, n) => (m.role === 'user' && m.own && n < before ? [`[user] ${m.text}`] : [])).join('\n');

/** The files the session's calls named, with how often, and where the last one is in the archive. */
function filesTouched(s: Session, before: number): string[] {
  const seen = new Map<string, { ops: Map<string, number>; at: number }>();
  for (const item of s.items) {
    if (item.kind !== 'call' || item.msg >= before || typeof item.call!.args !== 'object' || !item.call!.args) continue;
    for (const [key, value] of Object.entries(item.call!.args)) {
      if (!/path|file/i.test(key) || typeof value !== 'string' || !value || value.length > 200) continue;
      const entry = seen.get(value) ?? { ops: new Map(), at: 0 };
      entry.ops.set(item.call!.name, (entry.ops.get(item.call!.name) ?? 0) + 1);
      entry.at = item.archive[0];
      seen.set(value, entry);
    }
  }
  return [...seen].map(([path, e]) => `- ${path}: ${[...e.ops].map(([op, n]) => (n > 1 ? `${op} ×${n}` : op)).join(', ')} (last at archive L${e.at})`);
}

const tailOf = (s: Session, from: number): string => rendered(s.messages.slice(from));

/** Builds with the tail it is given, then once more with the tail grown by whatever room was left over. */
function filled(messages: Message[], budget: number, share: number, build: (tail: number) => string): string {
  const room = budget * CHARS_PER_TOKEN;
  const context = build(newest(messages, share * budget));
  const spare = room - context.length;
  if (spare <= room * 0.05) return context;
  for (const part of [1, 0.85, 0.7]) {
    const grown = build(newest(messages, share * budget + (part * spare) / CHARS_PER_TOKEN));
    if (grown.length <= room) return grown;
  }
  return context;
}

export async function brief(messages: Message[], drex: Drex, o: BriefOptions): Promise<Fresh> {
  const started = performance.now();
  const s = readSession(messages, Infinity, true);
  const share = o.tailShare ?? 0.5;
  const room = o.budget * CHARS_PER_TOKEN;
  let asked = 0, kept = 0;
  let written: string | undefined;
  const units = s.items
    .filter((i) => i.kind === 'text' && i.msg < newest(messages, share * o.budget))
    .flatMap((item) => item.parts.map((part) => ({ item, part, keep: 0 })));

  if (o.written !== undefined) {
    // A model wrote the brief: every fact line stays only if Drex finds the session supports it.
    const lines = o.written.split('\n');
    const facts = lines.flatMap((line, n) => (/^\s*[-*] /.test(line) ? [n] : []));
    const questions: Record<string, Question> = Object.fromEntries(
      facts.map((n) => [`f${n}`, { type: 'noul', instructions: `The session above supports this statement about it: ${lines[n].replace(/^\s*[-*] /, '')}` }]),
    );
    const answers = facts.length ? await drex.ask(s.archive, questions) : {};
    const dropped = new Set(facts.filter((n) => (answers[`f${n}`] as NoulAnswer).noul < 0.5));
    asked = facts.length;
    kept = facts.length - dropped.size;
    written = lines.filter((_, n) => !dropped.has(n)).join('\n').trim();
  } else {
    // Drex picks the agent's own statements: the most relied on first, until the budget is spent.
    const questions: Record<string, Question> = Object.fromEntries(
      units.map((u) => [u.part.id, { type: 'choice', instructions: `${LEAD} Judge statement ${u.part.id} of the agent (after "[says ${u.part.id}]"): does the brief need it?`, criteria: STATEMENT }]),
    );
    const answers = units.length ? await drex.ask(s.archive, questions) : {};
    for (const u of units) u.keep = (answers[u.part.id] as ChoiceAnswer).probabilities?.keep ?? 0;
    asked = units.length;
  }

  const context = filled(messages, o.budget, share, (tail) => {
    const head =
      'A brief of the session so far, in place of its history, which is whole in the session archive (lines given as L…).\n\n' +
      `## What the user asked, in their words\n${usersWords(s, tail)}\n\n`;
    const files = filesTouched(s, tail).join('\n');
    const foot = `\n\n## The latest turns, word for word\n${tailOf(s, tail)}`;
    let body = written ?? '';
    if (written === undefined) {
      let size = head.length + foot.length + files.length + 120;
      const chosen = new Set<string>();
      for (const u of [...units].sort((a, b) => b.keep - a.keep)) {
        const cost = u.part.to - u.part.from + 3;
        if (u.item.msg >= tail || u.keep < 0.5 || size + cost > room) continue;
        chosen.add(u.part.id);
        size += cost;
      }
      kept = chosen.size;
      body =
        '## What the agent established, oldest first\n' +
        units.filter((u) => chosen.has(u.part.id)).map((u) => `- ${u.item.body.slice(u.part.from, u.part.to)}`).join('\n');
    }
    const whole = `${head}${body}\n\n## Files the session touched\n${files}${foot}`;
    return whole.length > room ? `${head}${body}${foot}` : whole; // the list of files is the first thing to give up
  });
  return {
    context,
    archive: s.archive,
    stats: { seconds: (performance.now() - started) / 1000, drexUsd: drex.usage.usd, drexTokens: drex.usage.inputTokens, drexRequests: drex.usage.requests, asked, kept, overBudget: Number(context.length > room) },
  };
}

const line = (item: Item, result: Item | undefined): string => {
  const size = result ? `${result.parts.at(-1)!.lines[1]} lines, ${result.body.length} chars` : 'no output';
  return `L${item.archive[0]}–${(result ?? item).archive[1]} ${item.call!.name} ${item.body.slice(0, 120)}${item.body.length > 120 ? '…' : ''} → ${size}`;
};

export async function fresh(messages: Message[], drex: Drex | undefined, o: { budget: number; tailShare?: number }): Promise<Fresh> {
  const started = performance.now();
  const s = readSession(messages);
  const share = o.tailShare ?? 0.5;
  const room = o.budget * CHARS_PER_TOKEN;
  const first = newest(messages, share * o.budget);
  const calls = s.items.filter((i) => i.kind === 'call' && i.msg < first).map((item) => ({ item, result: s.byId.get(item.id), needed: 0 }));
  if (drex && calls.length) {
    const criteria = {
      needed: 'Its output holds code, data, names, values or an error the remaining work will have to look at again.',
      done: 'Its output has served its purpose: a dead end, routine, superseded, or restated by the agent since.',
    };
    const answers = await drex.ask(
      s.archive,
      Object.fromEntries(calls.map((c) => [c.item.id, { type: 'choice', instructions: `A coding agent is restarting its session with an index of the old one, which is above, oldest first. Judge tool call ${c.item.id} and its output: will the agent need to look it up again?`, criteria } as Question])),
    );
    for (const c of calls) c.needed = (answers[c.item.id] as ChoiceAnswer).probabilities?.needed ?? 0;
  }
  // Every call gets its line while there is room; past that the starred ones stay and the rest become a count.
  const starred = new Set([...calls].sort((a, b) => b.needed - a.needed).slice(0, Math.ceil(calls.length / 5)).filter((c) => c.needed >= 0.5).map((c) => c.item.id));
  const context = filled(messages, o.budget, share, (tail) => {
    const head =
      'This session was restarted to free its context. Nothing was summarised: the whole earlier session is in the session archive, ' +
      'which can be searched and read by line (L…).\n\n' +
      `## What the user asked, in their words\n${usersWords(s, tail)}\n\n` +
      `## Where things are in the archive${drex ? ' (★: likely needed again)' : ''}\n`;
    const foot = `\n\n## The latest turns, word for word\n${tailOf(s, tail)}`;
    const index = (all: boolean): string => {
      const out: string[] = [];
      let skipped = 0;
      const flush = () => {
        if (skipped) out.push(`  … ${skipped} more call${skipped > 1 ? 's' : ''} …`);
        skipped = 0;
      };
      for (const c of calls) {
        if (c.item.msg >= tail) continue;
        if (!all && !starred.has(c.item.id)) {
          skipped++;
          continue;
        }
        flush();
        out.push(`${starred.has(c.item.id) ? '★' : ' '} ${line(c.item, c.result)}`);
      }
      flush();
      return out.join('\n');
    };
    const whole = head + index(true) + foot;
    return whole.length > room ? head + index(false) + foot : whole;
  });
  return {
    context,
    archive: s.archive,
    stats: { seconds: (performance.now() - started) / 1000, drexUsd: drex?.usage.usd ?? 0, drexTokens: drex?.usage.inputTokens ?? 0, drexRequests: drex?.usage.requests ?? 0, calls: calls.length, starred: starred.size, overBudget: Number(context.length > room) },
  };
}
