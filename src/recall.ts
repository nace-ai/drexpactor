/** What was cut comes back when it is asked for. Compaction decides without knowing what comes next; here Drex
 * reads the whole session together with what the agent is asked now, and picks the cut pieces that hold the
 * answer. The agent makes no search of its own, and what it already has stays as it is: the pieces are appended. */
import { MAX_REQUEST_TOKENS, type Drex, type ChoiceAnswer, type Question } from './drex.ts';
import { CHARS_PER_TOKEN, type Message } from './messages.ts';
import { stateFor } from './prune.ts';
import { readSession, type Item } from './session.ts';

export interface RecallOptions {
  /** Room for everything recalled, in the meter's tokens. */
  budget: number;
  /** The context the agent already has: nothing in it is recalled again. */
  have: string;
  /** Outputs are judged in pieces of about this many characters. */
  chunkChars?: number;
  /** At most this many pieces for one thing asked. */
  per?: number;
  /** A piece comes back only when Drex gives it at least this chance of holding the answer. */
  floor?: number;
}

export interface Recalled {
  /** What is appended to the agent's context; empty when nothing is recalled. */
  text: string;
  picked: { id: string; query: number; score: number; archive: [number, number] }[];
  stats: { seconds: number; candidates: number; held: number; recalled: number; recalledTokens: number; drexUsd?: number; drexTokens?: number; drexRequests?: number };
}

interface Piece {
  id: string;
  /** How a question names it to Drex. */
  what: string;
  /** How the agent is told what it is. */
  label: string;
  text: string;
  archive: [number, number];
  scores: number[];
}

const SMALL = 240;
const head = (text: string, n: number) => (text.length > n ? text.slice(0, n) + '…' : text);
const words = (text: string): string[] => text.toLowerCase().match(/[a-z0-9_]{2,}/g) ?? [];

/** Okapi BM25 of every piece against every query: the ranking a search by shared words would give. */
function byWords(pieces: Piece[], queries: string[]): void {
  const docs = pieces.map((p) => words(p.text));
  const length = docs.reduce((n, d) => n + d.length, 0) / Math.max(1, docs.length);
  const inDocs = new Map<string, number>();
  for (const d of docs) for (const w of new Set(d)) inDocs.set(w, (inDocs.get(w) ?? 0) + 1);
  const counts = docs.map((d) => d.reduce((m, w) => m.set(w, (m.get(w) ?? 0) + 1), new Map<string, number>()));
  queries.forEach((q, j) => {
    const terms = [...new Set(words(q))];
    pieces.forEach((p, i) => {
      p.scores[j] = terms.reduce((sum, w) => {
        const f = counts[i].get(w) ?? 0;
        if (!f) return sum;
        const idf = Math.log(1 + (docs.length - inDocs.get(w)! + 0.5) / (inDocs.get(w)! + 0.5));
        return sum + (idf * f * 2.2) / (f + 1.2 * (0.25 + (0.75 * docs[i].length) / length));
      }, 0);
    });
  });
}

/** `queries` are what the agent is asked now: the user's new message, or several things at once. Without `drex`
 * the pieces are ranked by the words they share with each query, as a search would. */
export async function recall(messages: Message[], drex: Drex | undefined, queries: string[], o: RecallOptions): Promise<Recalled> {
  const started = performance.now();
  const size = o.chunkChars ?? 2000;
  const s = readSession(messages, size);
  const callOf = new Map<string, Item>(s.items.filter((i) => i.kind === 'call').map((i) => [i.id, i]));
  const held = (text: string): boolean => {
    const t = text.trim();
    return t.length < 40 || (o.have.includes(t.slice(0, 100)) && o.have.includes(t.slice(-100)));
  };

  const pieces: Piece[] = [];
  let have = 0;
  const offer = (p: Omit<Piece, 'scores'>) => (held(p.text) ? void have++ : void pieces.push({ ...p, scores: queries.map(() => 0) }));
  for (const item of s.items) {
    if (item.kind === 'result') {
      const call = callOf.get(item.id)?.call;
      const of = call ? ` of ${call.name} ${head(callOf.get(item.id)!.body, 160)}` : '';
      for (const part of item.parts) {
        const one = item.parts.length === 1;
        offer({
          id: part.id, text: item.body.slice(part.from, part.to), archive: part.archive,
          what: one ? `tool output ${item.id}` : `part ${part.id} of tool output ${item.id}`,
          label: `output ${one ? item.id : part.id}${of}${one ? '' : `, its lines ${part.lines[0]}–${part.lines[1]}`}`,
        });
      }
    } else if (item.kind === 'call') {
      if (item.body.length <= SMALL) continue;
      offer({
        id: 'c' + item.id.slice(1), text: head(item.body, size), archive: item.archive,
        what: `the input of tool call ${item.id} (the text after "[call ${item.id}]")`, label: `input of tool call ${item.id}, ${item.call!.name}`,
      });
    } else {
      const who = item.kind === 'user' ? 'user' : 'assistant';
      offer({ id: item.id, text: head(item.body, size), archive: item.archive, what: `the ${who}'s message ${item.id}`, label: `the ${who}'s message ${item.id}` });
    }
  }

  const before = drex ? { ...drex.usage } : undefined;
  if (!drex) byWords(pieces, queries);
  else if (pieces.length) {
    const asked = queries.map((q, j) => `Q${j + 1}. ${head(q.trim(), 2000)}`).join('\n');
    const top = `<what the agent is asked now>\n${asked}\n</what the agent is asked now>\n\n`;
    const criteria = Object.fromEntries([
      ...queries.map((q, j) => [`q${j + 1}`, `It holds what the answer to Q${j + 1} rests on, an exact name, value, piece of code, error or reason: ${head(q.trim(), 200)}`]),
      ['none', 'It holds nothing that any of them needs.'],
    ]);
    const questions: Record<string, Question> = Object.fromEntries(
      pieces.map((p) => [p.id, {
        type: 'choice',
        instructions: `A coding agent's session is above, oldest first, and at the top what the agent is asked now. Parts of the session were cut from the agent's context. Judge ${p.what}: which of the things asked now does it hold the answer to?`,
        criteria,
      }]),
    );
    // The questions carry what is asked, so they are long: at most 30% of a request is left to them, and they go
    // out in as many requests as that takes.
    const reserved = Math.min(JSON.stringify(questions).length, MAX_REQUEST_TOKENS * 0.3 * 3);
    const answers = await drex.ask(top + stateFor(s, undefined, reserved + top.length), questions);
    for (const p of pieces) {
      const probabilities = (answers[p.id] as ChoiceAnswer).probabilities ?? {};
      p.scores = queries.map((_, j) => probabilities[`q${j + 1}`] ?? 0);
    }
  }

  // The best piece of each thing asked first, then each one's second best: no question takes all the room.
  const floor = drex ? (o.floor ?? 0.2) : 1e-9;
  const order = queries.map((_, j) => pieces.filter((p) => p.scores[j] >= floor).sort((a, b) => b.scores[j] - a.scores[j]).slice(0, o.per ?? 3));
  const taken = new Map<Piece, { query: number; score: number }>();
  let room = o.budget * CHARS_PER_TOKEN;
  for (let rank = 0; rank < (o.per ?? 3); rank++) {
    for (let j = 0; j < queries.length; j++) {
      const p = order[j][rank];
      const cost = p ? p.text.length + p.label.length + 40 : 0;
      if (!p || taken.has(p) || cost > room) continue;
      taken.set(p, { query: j, score: p.scores[j] });
      room -= cost;
    }
  }

  const picked = [...taken.keys()].sort((a, b) => a.archive[0] - b.archive[0]);
  const text = picked.length
    ? 'Recalled from the session archive for what is asked now, oldest first:\n\n' +
      picked.map((p) => `[${p.label}; archive L${p.archive[0]}–${p.archive[1]}]\n${p.text.replace(/\n$/, '')}`).join('\n\n')
    : '';
  return {
    text,
    picked: picked.map((p) => ({ id: p.id, ...taken.get(p)!, archive: p.archive })),
    stats: {
      seconds: (performance.now() - started) / 1000, candidates: pieces.length, held: have, recalled: picked.length, recalledTokens: text.length / CHARS_PER_TOKEN,
      ...(drex && before ? { drexUsd: drex.usage.usd - before.usd, drexTokens: drex.usage.inputTokens - before.inputTokens, drexRequests: drex.usage.requests - before.requests } : {}),
    },
  };
}
