/** What a Drex compaction looks like in pi. The session before its newest turns is drawn as a skyline, oldest on the
 * left: each piece Drex judged is as tall as its chance that the work still needs it, and coloured by what became of
 * it. It plays above the editor while Drex reads the session, stays in the chat as a card, and `/drexpactor` opens it
 * piece by piece (`browse.ts`). */
import type { ExtensionContext, Theme, ThemeColor } from '@earendil-works/pi-coding-agent';
import { truncateToWidth, visibleWidth, wrapTextWithAnsi, type Component, type TUI } from '@earendil-works/pi-tui';
import { CHARS_PER_TOKEN } from '../src/messages.ts';
import { shapeOf, type Judgement, type Piece, type Shape, type Verdict } from './judgement.ts';

export type Paint = Pick<Theme, 'fg' | 'bold'>;

export type Scene =
  | { kind: 'reading'; since: number; shape: Shape }
  | { kind: 'reveal'; since: number; j: Judgement }
  /** `mark`: a piece to pick out in the accent colour. */
  | { kind: 'done'; j: Judgement; mark?: number };

export const COLOR: Record<Verdict | 'gap', ThemeColor> = { kept: 'success', excerpt: 'warning', cut: 'dim', before: 'borderMuted', gap: 'muted' };
const BARS = ' ▁▂▃▄▅▆▇█';
const CRUMBS = ['▓', '▒', '░'];
/** One pass of the beam across the session while Drex reads it, and the sweep that shows what it decided. */
const BEAM_MS = 1400;
const REVEAL_MS = 1100;
const FRAME_MS = 33;
/** How long the finished picture stays above the editor before it moves into the chat as a card. */
const HOLD_MS = 1500;
const KEY = 'drexpactor';

export const tokens = (n: number): string => (n < 1000 ? String(n) : `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}K`);

/** A skyline `width` columns wide: how many go to the session before its newest turns, and how many to those turns,
 * after a one-column rule. The newest turns get their share of the session, but never more than a quarter. */
export function split(s: Shape, width: number): { cols: number; tail: number } {
  const inner = Math.max(0, width - 2);
  if (!s.tail || inner < 8) return { cols: inner, tail: 0 };
  const tail = Math.min(Math.max(2, Math.floor(inner / 4)), Math.max(2, Math.round((inner * s.tail) / (s.earlier + s.tail))));
  return { cols: Math.max(0, inner - 1 - tail), tail };
}

export interface Column {
  kind: Verdict | 'gap';
  height: number;
}

/** The session before its newest turns in `cols` columns of equal length. A column shows what most of it holds, as
 * tall as the tallest piece of that kind in it. The piece Drex thought most needed is drawn full height; the square
 * root keeps the many small chances from lying flat. `at` is the column each piece's middle falls in. */
export function columns(j: Judgement, cols: number): { columns: Column[]; at: number[] } {
  const total = shapeOf(j).earlier;
  const most = Math.max(0.05, ...j.pieces.map((p) => p.needed));
  const height = (p: Piece) => Math.sqrt(p.needed / most);
  const segments: { from: number; to: number; piece: number }[] = [];
  let pos = 0;
  j.pieces.forEach((p, i) => {
    segments.push({ from: pos, to: (pos += j.gaps[i]), piece: -1 }, { from: pos, to: (pos += p.chars), piece: i });
  });
  segments.push({ from: pos, to: pos + j.gaps[j.pieces.length], piece: -1 });
  const at = segments.filter((seg) => seg.piece >= 0).map((seg) => Math.min(cols - 1, Math.floor((((seg.from + seg.to) / 2) * cols) / total)));
  const out: Column[] = [];
  let s = 0;
  for (let c = 0; c < cols; c++) {
    const a = (c * total) / cols, b = ((c + 1) * total) / cols;
    const weight = new Map<Verdict | 'gap', number>();
    const tallest = new Map<Verdict | 'gap', number>();
    while (s < segments.length && segments[s].to <= a) s++;
    for (let k = s; k < segments.length && segments[k].from < b; k++) {
      const seg = segments[k];
      const overlap = Math.min(b, seg.to) - Math.max(a, seg.from);
      if (overlap <= 0) continue;
      const piece = j.pieces[seg.piece];
      const kind = piece?.verdict ?? 'gap';
      weight.set(kind, (weight.get(kind) ?? 0) + overlap);
      tallest.set(kind, Math.max(tallest.get(kind) ?? 0, piece ? height(piece) : 0));
    }
    const kind = [...weight].sort((x, y) => y[1] - x[1])[0]?.[0] ?? 'gap';
    out.push({ kind, height: tallest.get(kind) ?? 0 });
  }
  return { columns: out, at };
}

interface Cell {
  top: string;
  bottom: string;
  color: ThemeColor;
}

/** A bar `h` of 1 tall over two rows. A piece Drex judged is never drawn flat. */
function bar(h: number, color: ThemeColor): Cell {
  const eighths = Math.max(1, Math.round(h * 16));
  return { top: BARS[Math.max(0, eighths - 8)], bottom: BARS[Math.min(8, eighths)], color };
}

const settled = (c: Column): Cell => (c.kind === 'gap' ? { top: ' ', bottom: '▁', color: COLOR.gap } : bar(c.height, COLOR[c.kind]));
const UNREAD: Cell = { top: '█', bottom: '█', color: 'borderMuted' };
const solid = (color: ThemeColor): Cell => ({ top: '█', bottom: '█', color });

/** Two rows of cells, each run of one colour painted once. */
function rows(cells: Cell[], paint: Paint): [string, string] {
  const line = (pick: (c: Cell) => string) => {
    let out = '';
    for (let i = 0; i < cells.length; ) {
      let k = i;
      while (k < cells.length && cells[k].color === cells[i].color) k++;
      out += paint.fg(cells[i].color, cells.slice(i, k).map(pick).join(''));
      i = k;
    }
    return out;
  };
  return [line((c) => c.top), line((c) => c.bottom)];
}

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

/** The skyline of a scene at `now`, and how far the sweep has got, in columns. */
function skyline(scene: Scene, now: number, width: number, paint: Paint): { lines: [string, string]; head: number } {
  const shape = scene.kind === 'reading' ? scene.shape : shapeOf(scene.j);
  const { cols, tail } = split(shape, width);
  let cells: Cell[];
  let head = Infinity;
  if (scene.kind === 'reading') {
    const beam = (((now - scene.since) % BEAM_MS) / BEAM_MS) * (cols + 8) - 4;
    cells = Array.from({ length: cols }, (_, c) => {
      const d = Math.abs(c - beam);
      return d < 1 ? solid('accent') : d < 3 ? solid('borderAccent') : UNREAD;
    });
  } else {
    if (scene.kind === 'reveal') head = ease(Math.min(1, (now - scene.since) / REVEAL_MS)) * (cols + CRUMBS.length + 1);
    const layout = columns(scene.j, cols);
    const mark = scene.kind === 'done' && scene.mark !== undefined ? layout.at[scene.mark] : -1;
    cells = layout.columns.map((col, c) => {
      const behind = head - c;
      if (behind < 0) return UNREAD;
      if (behind < 1) return solid('accent'); // Drex's bite
      const crumb = CRUMBS[Math.floor(behind - 1)];
      if (crumb && (col.kind === 'cut' || col.kind === 'before')) return { top: crumb, bottom: crumb, color: 'dim' };
      return c === mark ? { ...settled({ ...col, height: Math.max(col.height, 0.5) }), color: 'accent' } : settled(col);
    });
  }
  const [top, bottom] = rows(cells, paint);
  const rule = tail ? paint.fg('border', '▕') : '';
  const newest = tail ? paint.fg('accent', '█'.repeat(tail)) : '';
  return { lines: [` ${top}${rule}${newest}`, ` ${bottom}${rule}${newest}`], head };
}

/** `left` and `right` on one line `width` wide, `right` dropped when there is no room for both. */
function spread(left: string, right: string, width: number): string {
  const gap = width - 2 - visibleWidth(left) - visibleWidth(right);
  return gap >= 1 ? ` ${left}${' '.repeat(gap)}${right}` : truncateToWidth(` ${left}`, width, '…');
}

/** The pieces of each verdict, of those drawn left of column `upTo`. */
function counts(j: Judgement, upTo = Infinity, at: number[] = []): Record<Verdict, number> {
  const n: Record<Verdict, number> = { kept: 0, excerpt: 0, cut: 0, before: 0 };
  for (const [i, p] of j.pieces.entries()) if ((at[i] ?? 0) < upTo) n[p.verdict]++;
  return n;
}

function header(j: Judgement, cut: number, paint: Paint, width: number, share = 1): string {
  const after = Math.round(j.tokens.before - share * (j.tokens.before - j.tokens.after));
  const left =
    paint.bold(paint.fg('accent', 'drexpactor')) +
    paint.fg('muted', ' · kept ') + paint.fg('text', tokens(after)) + paint.fg('muted', ' of ') + paint.fg('text', tokens(j.tokens.before)) +
    paint.fg('muted', ' tokens · ') + paint.fg('text', String(cut)) + paint.fg('muted', ` of ${j.pieces.length} pieces cut`);
  return spread(left, paint.fg('dim', `${j.seconds.toFixed(1)}s · $${j.usd.toFixed(4)}`), width);
}

function legend(j: Judgement, n: Record<Verdict, number>, paint: Paint, width: number): string {
  if (!j.pieces.length) return truncateToWidth(` ${paint.fg('dim', 'Nothing before the newest turns was long enough to judge.')}`, width, '…');
  const item = (v: Verdict, word: string) => (n[v] || v === 'kept' || v === 'cut' ? `${paint.fg(COLOR[v], '█')} ${paint.fg('muted', `${n[v]} ${word}`)}  ` : '');
  const newest = j.tail ? `${paint.fg('accent', '█')} ${paint.fg('muted', 'newest turns, as they are')}  ` : '';
  const line = ` ${item('kept', 'kept')}${item('excerpt', 'excerpted')}${item('cut', 'cut')}${item('before', 'cut before')}${newest}`;
  const tall = paint.fg('dim', '· height: how much Drex thinks the work still needs it');
  return visibleWidth(line + tall) <= width ? line + tall : truncateToWidth(line, width, '…');
}

/** The lines of a scene at `now`: a header, the two-row skyline and its legend. */
export function frame(scene: Scene, now: number, width: number, paint: Paint): string[] {
  const { lines, head } = skyline(scene, now, width, paint);
  if (scene.kind === 'reading') {
    const read = paint.bold(paint.fg('accent', 'drexpactor')) + paint.fg('muted', ' · Drex is reading ') + paint.fg('text', `${tokens(Math.round(scene.shape.earlier / CHARS_PER_TOKEN))} tokens`) + paint.fg('muted', ' of the session');
    return [
      spread(read, paint.fg('dim', `${((now - scene.since) / 1000).toFixed(1)}s`), width),
      ...lines,
      truncateToWidth(` ${paint.fg('dim', 'Every piece is judged: what the work still needs stays word for word.')}`, width, '…'),
    ];
  }
  const { j } = scene;
  const { cols } = split(shapeOf(j), width);
  const n = counts(j, head - 1, columns(j, cols).at);
  const share = Math.min(1, Math.max(0, head / (cols + 1)));
  return [header(j, n.cut + n.before, paint, width, share), ...lines, legend(j, n, paint, width)];
}

const range = (p: Piece) => `L${p.lines[0]}–${p.lines[1]}`;
const WORD: Record<Verdict, string> = { kept: 'kept', excerpt: 'excerpt', cut: 'cut', before: 'cut before' };
const percent = (p: number) => `${Math.round(p * 100)}%`.padStart(5);

/** The heading over `pieceLine`s. */
export function pieceHeading(width: number, paint: Paint, verdicts = true): string {
  return truncateToWidth(` ${paint.fg('dim', `  ${verdicts ? 'verdict     ' : ''}needs  tokens  piece`)}`, width, '…');
}

/** One piece on one line: what became of it, Drex's chance that the work needs its exact text, its size in tokens,
 * the call it belongs to, and its lines in the archive. */
export function pieceLine(p: Piece, width: number, paint: Paint, o: { selected?: boolean; verdict?: boolean } = {}): string {
  const mark = o.selected ? paint.fg('accent', '▶ ') : '  ';
  const verdict = o.verdict === false ? '' : paint.fg(COLOR[p.verdict], WORD[p.verdict].padEnd(12));
  const size = tokens(Math.round(p.chars / CHARS_PER_TOKEN)).padStart(6);
  const left = `${mark}${verdict}${paint.fg('text', percent(p.needed))}  ${paint.fg('muted', size)}  ${p.input ? paint.fg('muted', 'input of ') : ''}`;
  const where = paint.fg('dim', range(p));
  const room = width - 3 - visibleWidth(left) - visibleWidth(where);
  if (room < 8) return truncateToWidth(` ${left}${p.label}`, width, '…');
  const label = truncateToWidth(p.label, room, '…');
  return spread(left + (o.selected ? paint.bold(label) : label), where, width);
}

/** The card the chat keeps after a compaction. Expanded, it lists the largest pieces kept and cut. */
export function card(j: Judgement, expanded: boolean, width: number, paint: Paint, hint: string): string[] {
  const [head, ...rest] = frame({ kind: 'done', j }, 0, width, paint);
  const why = j.why ? wrapTextWithAnsi(j.why, Math.max(1, width - 2)).map((line) => truncateToWidth(` ${paint.fg('dim', line)}`, width, '…')) : [];
  const lines = [head, ...why, ...rest];
  if (!expanded) return j.pieces.length ? [...lines, truncateToWidth(` ${paint.fg('dim', hint)}`, width, '…')] : lines;
  const largest = (v: Verdict) => j.pieces.filter((p) => p.verdict === v).sort((a, b) => b.chars - a.chars).slice(0, 5);
  for (const [v, title] of [['kept', 'Kept, largest first'], ['cut', 'Cut, largest first']] as const) {
    const these = largest(v);
    if (!these.length) continue;
    lines.push('', truncateToWidth(` ${paint.fg(COLOR[v], title)}`, width, '…'), pieceHeading(width, paint, false), ...these.map((p) => pieceLine(p, width, paint, { verdict: false })));
  }
  lines.push('', truncateToWidth(` ${paint.fg('dim', '/drexpactor shows every piece, with its text from the archive')}`, width, '…'));
  return lines;
}

/** The live view above the editor: Drex reading, then the sweep, then the finished picture for a moment. */
class Live implements Component {
  #tui: TUI;
  #paint: Paint;
  #scene: Scene;
  #timer?: ReturnType<typeof setInterval>;
  #hold?: ReturnType<typeof setTimeout>;
  #leave: () => void;
  #ended?: () => void;

  /** `leave` takes the view away; pi then disposes of it. */
  constructor(tui: TUI, paint: Paint, shape: Shape, leave: () => void) {
    this.#tui = tui;
    this.#paint = paint;
    this.#leave = leave;
    this.#scene = { kind: 'reading', since: Date.now(), shape };
    this.#timer = setInterval(() => this.#tick(), FRAME_MS);
  }

  /** Plays what Drex decided; settles once the view is gone, played or not. */
  judged(j: Judgement): Promise<void> {
    this.#scene = { kind: 'reveal', since: Date.now(), j };
    return new Promise((ended) => (this.#ended = ended));
  }

  #tick(): void {
    const s = this.#scene;
    if (s.kind === 'reveal' && Date.now() - s.since >= REVEAL_MS) {
      this.#scene = { kind: 'done', j: s.j };
      clearInterval(this.#timer);
      this.#hold = setTimeout(this.#leave, HOLD_MS);
    }
    this.#tui.requestRender();
  }

  render(width: number): string[] {
    return frame(this.#scene, Date.now(), width, this.#paint);
  }

  invalidate(): void {}

  dispose(): void {
    clearInterval(this.#timer);
    clearTimeout(this.#hold);
    this.#ended?.();
    this.#ended = undefined;
  }
}

export interface Watch {
  /** Play what Drex decided, then leave. Settles when the view is gone; without a view there is nothing to wait for. */
  judged(j: Judgement): Promise<void> | undefined;
  /** Leave now: the compaction did not happen. */
  stop(): void;
}

/** The live view of one compaction, in pi's terminal UI only. */
export function watch(ctx: ExtensionContext, shape: Shape): Watch {
  if (ctx.mode !== 'tui') return { judged: () => undefined, stop() {} };
  let live: Live | undefined;
  const stop = () => ctx.ui.setWidget(KEY, undefined);
  ctx.ui.setWidget(KEY, (tui, theme) => (live = new Live(tui, theme, shape, stop)));
  return { judged: (j) => live?.judged(j), stop };
}
