/** The compaction every host adapter runs: Drex's cut with the settings the held-out runs used, the uncut session
 * written to an archive file, and what was decided kept for the next compaction. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Drex } from './drex.ts';
import type { Message } from './messages.ts';
import { MAX_REQUEST_TOKENS, drexTokens } from './drex.ts';
import { prune, type Pruned } from './prune.ts';
import { candidates, shown } from './recall.ts';
import { readSession } from './session.ts';

/** Outputs are judged in pieces of about this many characters. Piece ids depend on it, so it does not vary. */
export const CHUNK = 2000;
/** The share of the budget a host with no tail of its own keeps as the newest messages. */
export const TAIL_SHARE = 0.25;

/** The pieces a compaction cut, each with the chances Drex gave it then: `[needed, gist]`. */
export type Cut = Record<string, [number, number]>;

export interface Compacted {
  /** The session before the kept tail, cut: the session's own text with a note at each cut. */
  head: string;
  /** What to hand the next compaction of the same session as `prior`. */
  cut: Cut;
  stats: Pruned['stats'];
}

/** Where drex-compact keeps a session's archive and state, whatever the agent. */
export const home = (): string => process.env.DREX_COMPACT_HOME || join(homedir(), '.drex-compact');
export const archivePath = (session: string): string => join(home(), 'archives', `${session.replace(/[^\w.-]/g, '_')}.txt`);

/** The whole session, uncut, as the file the notes point into; returns its path. */
export function writeArchive(session: string, messages: Message[]): string {
  const path = archivePath(session);
  mkdirSync(join(home(), 'archives'), { recursive: true });
  writeFileSync(path, readSession(messages, CHUNK).archive + '\n');
  return path;
}

export function drexFromEnv(agent: string): Drex | undefined {
  const apiKey = process.env.DREX_API_KEY;
  return apiKey ? new Drex({ apiKey, baseUrl: process.env.DREX_BASE_URL, agent, attempts: 3 }) : undefined;
}

/** For a host that writes its own summary and takes only a short note beside it: the pieces of the session Drex
 * would keep word for word, the most needed first, as far as `chars` go. A session too long for one Drex request is
 * judged from `since` on, the part the host is about to summarise. */
export async function evidence(messages: Message[], drex: Drex, o: { chars: number; since?: number }): Promise<{ text: string; pieces: number; stats: Pruned['stats'] }> {
  const fits = drexTokens(readSession(messages, CHUNK).archive.length) < MAX_REQUEST_TOKENS * 0.6;
  const read = fits ? messages : messages.slice(o.since ?? 0);
  // A budget nothing reaches: every piece is judged and none is cut, and only the judgements are used.
  const r = await prune(read, drex, { budget: Number.MAX_SAFE_INTEGER / 4, chunkChars: CHUNK, tailShare: 0 });
  const ranked = candidates(readSession(read, CHUNK), CHUNK, '').pieces.filter((p) => r.decisions[p.id]).sort((a, b) => r.decisions[b.id].needed - r.decisions[a.id].needed);
  const picked: typeof ranked = [];
  let room = o.chars;
  for (const p of ranked) {
    const cost = p.text.length + p.label.length + 40;
    if (cost > room) continue;
    picked.push(p);
    room -= cost;
  }
  return { text: shown(picked), pieces: picked.length, stats: r.stats };
}

/** `budget` is everything the agent keeps, the tail from `tailFrom` on included, in tokens of three characters. */
export async function compact(messages: Message[], drex: Drex, o: { budget: number; tailFrom?: number; prior?: Cut }): Promise<Compacted> {
  const prior = o.prior && Object.fromEntries(Object.entries(o.prior).map(([id, [needed, gist]]) => [id, { needed, gist, level: 'cut', size: 0, msg: 0 }]));
  const r = await prune(messages, drex, { budget: o.budget, chunkChars: CHUNK, traces: 'drex', tailShare: TAIL_SHARE, tailFrom: o.tailFrom, prior });
  const round = (x: number) => Math.round(x * 1000) / 1000;
  const cut: Cut = Object.fromEntries(Object.entries(r.decisions).filter(([, d]) => d.level === 'cut').map(([id, d]) => [id, [round(d.needed), round(d.gist)]]));
  return { head: r.head, cut, stats: r.stats };
}

/** What a host tells its agent above the cut session. */
export const preface = (archive: string, how: string): string =>
  'What follows is not a summary. It is the session before this point in its own words, cut to size by Drex ' +
  '(drex-compact): tool outputs and long tool inputs the work no longer needs were taken out. A note in square ' +
  'brackets marks each cut and gives its lines in the session archive, where the full text still is.\n' +
  `To get something back: ${how} The archive is the file ${archive}, readable by line number.`;
