/** The compaction every host adapter runs: Drex's cut with the settings the held-out runs used, the uncut session
 * written to an archive file, and what was decided kept for the next compaction. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { Drex } from './drex.ts';
import type { Message } from './messages.ts';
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

/** A file under `home()`, for its owner only: a session can hold secrets, and this is a second copy of it. */
export function keep(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, text, { mode: 0o600 });
}

/** The whole session, uncut, as the file the notes point into; returns its path. */
export function writeArchive(session: string, messages: Message[]): string {
  const path = archivePath(session);
  keep(path, readSession(messages, CHUNK).archive + '\n');
  return path;
}

export function drexFromEnv(agent: string): Drex | undefined {
  const apiKey = process.env.DREX_API_KEY;
  return apiKey ? new Drex({ apiKey, baseUrl: process.env.DREX_BASE_URL, agent, attempts: 3 }) : undefined;
}

/** For a host that writes its own summary and takes only a short note beside it: the pieces Drex would keep word for
 * word out of what the host is about to summarise (the session from `since` on), the most needed first, as far as
 * `chars` (counted in bytes) go. */
export async function evidence(messages: Message[], drex: Drex, o: { chars: number; since?: number }): Promise<{ text: string; pieces: number; stats: Pruned['stats'] }> {
  const part = messages.slice(o.since ?? 0);
  // A budget nothing reaches: every piece is judged and none is cut, and only the judgements are used.
  const r = await prune(part, drex, { budget: Number.MAX_SAFE_INTEGER / 4, chunkChars: CHUNK, tailShare: 0 });
  const judged = candidates(readSession(part, CHUNK), CHUNK, '').pieces;
  // The same pieces under the ids and line numbers of the whole session, which is what the archive file holds.
  const all = o.since ? candidates(readSession(messages, CHUNK), CHUNK, '').pieces : judged;
  const filed = all.slice(all.length - judged.length);
  if (filed.some((p, n) => p.text !== judged[n].text)) throw new Error('the pieces judged are not the pieces filed');
  // A piece Drex's likeliest answer for is "dead" is not handed back, however much room is left.
  const ranked = filed
    .map((p, n) => ({ p, d: r.decisions[judged[n].id] }))
    .filter(({ d }) => d && Math.max(d.needed, d.gist) >= 1 - d.needed - d.gist)
    .sort((a, b) => b.d.needed - a.d.needed);
  const picked: typeof filed = [];
  let room = o.chars;
  for (const { p } of ranked) {
    const cost = Buffer.byteLength(p.text) + p.label.length + 40; // bytes: Codex meters a hook's context by them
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
