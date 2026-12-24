/** What Drex decided at one compaction, laid out in the session's order: what the pi view draws and the chat keeps. */
import type { Compacted, Cut } from '../src/compact.ts';
import { CHARS_PER_TOKEN } from '../src/messages.ts';
import type { Item, Session } from '../src/session.ts';

/** `before`: cut at an earlier compaction and not shown to Drex again. */
export type Verdict = 'kept' | 'excerpt' | 'cut' | 'before';

export interface Piece {
  /** The call it belongs to, as the agent made it: `read src/drex.ts`, `bash npm test (2/3)`. */
  label: string;
  /** What the agent sent with the call, rather than what came back. */
  input: boolean;
  chars: number;
  /** Drex's chances that the work ahead needs its exact text, and only its gist. */
  needed: number;
  gist: number;
  verdict: Verdict;
  /** Its lines in the session archive. */
  lines: [number, number];
}

export interface Judgement {
  /** Oldest first. */
  pieces: Piece[];
  /** Characters kept whatever Drex says (user messages, the agent's text, call heads, short outputs): `gaps[i]` comes
   * just before `pieces[i]`, and the last entry after the last piece. */
  gaps: number[];
  /** Characters of the newest turns, which the compaction keeps as they are. */
  tail: number;
  /** Tokens of the session before those turns, and what the cut leaves of them. */
  tokens: { before: number; after: number };
  seconds: number;
  usd: number;
  archive: string;
  /** What set the compaction off, as a line to show; cards from before 0.5.0 have none. */
  why?: string;
}

/** The session in characters: before its newest turns, and those turns. */
export interface Shape {
  earlier: number;
  tail: number;
}

export function shape(s: Session, tailFrom: number): Shape {
  const out = { earlier: 0, tail: 0 };
  for (const item of s.items) out[item.msg >= tailFrom ? 'tail' : 'earlier'] += item.body.length;
  return out;
}

/** A judgement in the shape it was drawn from. */
export const shapeOf = (j: Judgement): Shape => ({ earlier: j.gaps.reduce((n, g) => n + g, 0) + j.pieces.reduce((n, p) => n + p.chars, 0), tail: j.tail });

/** Whether a session entry holds a judgement this version can draw. */
export const isJudgement = (data: unknown): data is Judgement =>
  typeof data === 'object' && data !== null && Array.isArray((data as Judgement).pieces) && Array.isArray((data as Judgement).gaps) && typeof (data as Judgement).tokens?.before === 'number';

const LABEL_CHARS = 60;
/** The argument that says what a call is about: a path keeps its end, anything else its start. */
const PATHS = ['path', 'file_path'];
const OTHERS = ['command', 'pattern', 'url', 'query'];

function label(call: Item | undefined): string {
  if (!call?.call) return 'tool output';
  const args = (call.call.args ?? {}) as Record<string, unknown>;
  const pick = (keys: string[]) => keys.map((k) => args[k]).find((v): v is string => typeof v === 'string');
  const path = pick(PATHS);
  // Agents start most commands by changing directory, which says nothing about the call.
  const arg = [...(path ?? pick(OTHERS)?.replace(/\s+/g, ' ').replace(/^cd \S+ && /, '') ?? '')];
  const room = LABEL_CHARS - call.call.name.length - 1;
  const shown = arg.length <= room ? arg.join('') : path ? '…' + arg.slice(1 - room).join('') : arg.slice(0, room - 1).join('') + '…';
  return `${call.call.name} ${shown}`.trim();
}

const round = (p: number) => Math.round(p * 100) / 100;

/** `s` is the session `r` was cut from, read in pieces of `CHUNK` characters as the compaction read it. */
export function judge(s: Session, tailFrom: number, r: Compacted, prior: Cut | undefined, archive: string): Judgement {
  const calls = new Map(s.items.filter((i) => i.kind === 'call').map((i) => [i.id, i]));
  const pieces: Piece[] = [];
  const gaps = [0];
  let tail = 0;
  let before = 0;
  const keep = (chars: number) => (gaps[gaps.length - 1] += chars);
  /** The piece `id`, if Drex was asked about it, after what is kept of `chars` around it; else all of `chars`. */
  const judged = (id: string, chars: number, name: string, lines: [number, number]) => {
    const d = r.decisions[id];
    keep(chars - (d?.size ?? 0));
    if (!d) return;
    const verdict: Verdict = d.level === 'whole' ? 'kept' : d.level === 'excerpt' ? 'excerpt' : prior?.[id] ? 'before' : 'cut';
    pieces.push({ label: name, input: id.startsWith('c'), chars: d.size, needed: round(d.needed), gist: round(d.gist), verdict, lines });
    gaps.push(0);
  };
  for (const item of s.items) {
    if (item.msg >= tailFrom) {
      tail += item.body.length;
      continue;
    }
    before += item.body.length;
    if (item.kind === 'call') {
      // A long input is judged without its head, which stays in the context.
      judged('c' + item.id.slice(1), item.body.length, label(item), item.archive);
    } else if (item.kind === 'result') {
      const name = label(calls.get(item.id)) + ((s.messages[item.msg] as { error?: boolean }).error ? ' · failed' : '');
      for (const [n, part] of item.parts.entries()) {
        judged(part.id, part.to - part.from, item.parts.length > 1 ? `${name} (${n + 1}/${item.parts.length})` : name, part.archive);
      }
    } else keep(item.body.length);
  }
  return {
    pieces,
    gaps,
    tail,
    tokens: { before: Math.round(before / CHARS_PER_TOKEN), after: Math.round(r.head.length / CHARS_PER_TOKEN) },
    seconds: r.stats.seconds,
    usd: r.stats.drexUsd,
    archive,
  };
}
