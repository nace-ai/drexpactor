/** `/drexpactor`: the last compaction piece by piece. The skyline marks where the selected piece sits in the session,
 * and Enter shows its text from the archive, so what Drex cut can be read before asking `recall` for it. */
import { readFileSync } from 'node:fs';
import type { KeybindingsManager } from '@earendil-works/pi-coding-agent';
import { truncateToWidth, visibleWidth, wrapTextWithAnsi, type Component, type TUI } from '@earendil-works/pi-tui';
import { shapeOf, type Judgement } from './judgement.ts';
import { COLOR, columns, frame, pieceHeading, pieceLine, split, type Paint } from './view.ts';

const TEXT_LINES = 12;

/** An archive line, with a call's input shown as the text it holds rather than as JSON. */
function input(line: string): string {
  const call = /^\[call t\d+\] (\S+) (\{.*\})$/.exec(line);
  if (!call) return line;
  try {
    const args = Object.values(JSON.parse(call[2]) as Record<string, unknown>).filter((v): v is string => typeof v === 'string');
    return args.length ? `${call[1]}: ${args.join('\n')}` : line;
  } catch {
    return line;
  }
}

export class Browser implements Component {
  #tui: TUI;
  #paint: Paint;
  #keys: KeybindingsManager;
  #j: Judgement;
  #done: () => void;
  #selected: number;
  #reading = false;
  #archive?: string[];

  constructor(tui: TUI, paint: Paint, keys: KeybindingsManager, j: Judgement, done: () => void) {
    this.#tui = tui;
    this.#paint = paint;
    this.#keys = keys;
    this.#j = j;
    this.#done = done;
    // Start on the largest cut: what the compaction took out is what there is to look at.
    const cut = j.pieces.map((p, i) => [p, i] as const).filter(([p]) => p.verdict === 'cut').sort(([a], [b]) => b.chars - a.chars)[0];
    this.#selected = cut?.[1] ?? 0;
  }

  handleInput(data: string): void {
    const n = this.#j.pieces.length;
    const page = Math.max(1, this.#listRows());
    const move = (to: number) => (this.#selected = Math.max(0, Math.min(n - 1, to)));
    if (this.#keys.matches(data, 'tui.select.cancel')) return this.#done();
    if (this.#keys.matches(data, 'tui.select.confirm')) this.#reading = !this.#reading;
    else if (this.#keys.matches(data, 'tui.select.up')) move(this.#selected - 1);
    else if (this.#keys.matches(data, 'tui.select.down')) move(this.#selected + 1);
    else if (this.#keys.matches(data, 'tui.select.pageUp')) move(this.#selected - page);
    else if (this.#keys.matches(data, 'tui.select.pageDown')) move(this.#selected + page);
    else return;
    this.#tui.requestRender();
  }

  /** Rows left for the list once the frame, the skyline and the text take theirs. */
  #listRows(): number {
    return Math.max(3, this.#tui.terminal.rows - 15 - (this.#reading ? TEXT_LINES + 1 : 0));
  }

  /** The selected piece's text from the archive, wrapped to `width`, at most `TEXT_LINES` lines. */
  #text(width: number): string[] {
    const p = this.#j.pieces[this.#selected];
    try {
      this.#archive ??= readFileSync(this.#j.archive, 'utf8').split('\n');
    } catch {
      return [this.#paint.fg('dim', `The archive ${this.#j.archive} is gone.`)];
    }
    const lines = this.#archive.slice(p.lines[0] - 1, p.lines[1]).flatMap((line) => wrapTextWithAnsi(input(line), width));
    return lines.length > TEXT_LINES ? [...lines.slice(0, TEXT_LINES - 1), this.#paint.fg('dim', `… ${lines.length - TEXT_LINES + 1} more lines`)] : lines;
  }

  render(width: number): string[] {
    const paint = this.#paint;
    const inner = Math.max(10, width - 4);
    const j = this.#j;
    const box = (line: string) => paint.fg('border', '│ ') + truncateToWidth(line, inner, '…', true) + paint.fg('border', ' │');
    const title = ' the last compaction ';
    const out = [paint.fg('border', '╭─') + paint.fg('accent', title) + paint.fg('border', '─'.repeat(Math.max(0, inner - title.length)) + '─╮')];

    const [head, top, bottom, legend] = frame({ kind: 'done', j, mark: this.#selected }, 0, inner, paint);
    const at = columns(j, split(shapeOf(j), inner).cols).at[this.#selected] ?? 0;
    out.push(box(head), box(top), box(bottom), box(' '.repeat(at + 1) + paint.fg('accent', '▲')), box(legend), box(''), box(pieceHeading(inner, paint)));

    const rows = this.#listRows();
    const first = Math.max(0, Math.min(this.#selected - Math.floor(rows / 2), j.pieces.length - rows));
    for (const [i, p] of j.pieces.slice(first, first + rows).entries()) out.push(box(pieceLine(p, inner, paint, { selected: first + i === this.#selected })));

    if (this.#reading) {
      const p = j.pieces[this.#selected];
      const rule = `── archive L${p.lines[0]}–${p.lines[1]} `;
      out.push(box(paint.fg(COLOR[p.verdict], rule) + paint.fg('borderMuted', '─'.repeat(Math.max(0, inner - visibleWidth(rule))))));
      for (const line of this.#text(inner - 1)) out.push(box(` ${line}`));
    }
    const keys = ` ↑↓ move · ${this.#reading ? 'enter hides the text' : 'enter shows its text'} · esc closes `;
    out.push(paint.fg('border', '╰' + '─'.repeat(Math.max(0, inner + 2 - keys.length))) + paint.fg('dim', keys) + paint.fg('border', '╯'));
    return out.map((line) => truncateToWidth(line, width, ''));
  }

  invalidate(): void {}
}
