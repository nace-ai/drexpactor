/** Budgeted pruning: Drex reads the whole session, outputs included, and says what the work ahead still needs;
 * the most needed stays word for word until the budget is spent, and the rest leaves a note saying where it is. */
import { MAX_REQUEST_TOKENS, drexTokens, type ChoiceAnswer, type Drex, type Question } from './drex.ts';
import { CHARS_PER_TOKEN, tokens, type Message } from './messages.ts';
import { readSession, type Item, type Part, type Session } from './session.ts';

export interface PruneOptions {
  /** What the compacted context may hold, in tokens of `CHARS_PER_TOKEN` characters. */
  budget: number;
  /** Judge outputs in pieces of about this many characters; `Infinity` judges each output whole. */
  chunkChars?: number;
  /** The share of the budget given to the newest messages, kept whole whatever Drex says. */
  tailShare?: number;
  /** The first message the host itself keeps as it is; given, it takes the place of `tailShare`. */
  tailFrom?: number;
  /** What the last compaction of this session decided, by unit. Drex reads what the agent still holds and all that
   * came since: a piece cut then is not shown to it again and keeps the judgement it had. */
  prior?: Pruned['decisions'];
  /** What the agent itself says it does next and still needs; without it Drex reads that off the session's end. */
  intent?: string;
  /** The user's message that is waiting when the compaction runs: Drex cuts with it in view. */
  asked?: string;
  /** What the budget is spent on first: what Drex says is most needed, that per character, or (asking nothing)
   * the newest. */
  rank?: 'needed' | 'density' | 'recency';
  /** A call Drex calls dead leaves its one-line trace (`all`), or nothing but a count (`drex`). */
  traces?: 'all' | 'drex';
  /** `drex`: the paragraphs of the agent's older texts are judged too, and those it would not keep give their
   * room to outputs. `all` keeps every text whole. */
  texts?: 'all' | 'drex';
  wording?: keyof typeof WORDINGS;
}

export interface Pruned {
  context: string;
  /** The same up to the first kept message, without the opening line: what a host puts before its own tail. */
  head: string;
  /** The compacted context as messages. */
  messages: Message[];
  archive: string;
  stats: Record<string, number>;
  /** Per unit asked about: Drex's probabilities and what became of it. */
  decisions: Record<string, { needed: number; gist: number; level: string; size: number; msg: number }>;
}

/** An output or a long input shorter than this is never cut: its note would save nothing. */
const SMALL = 240;
/** What a long tool input or, when nothing else gives, an old assistant text is shortened to. */
const HEAD = 200;
const EXCERPT = 300;
/** About what a cut paragraph's note takes. */
const NOTE = 60;

export const WORDINGS = {
  v1: {
    lead: "A coding agent's context is being compacted to save room. Its whole session is above, oldest first.",
    ask: 'once the session continues, how much of it does the agent still need to have in front of it?',
    criteria: {
      needed:
        'Its exact text: it holds code, data, names, values or an error that the remaining work has to read, quote, change or check, and nothing later in the session repeats them.',
      gist: 'Only that it happened and roughly what it showed: its important facts are restated later in the session, by the agent or in a newer output.',
      dead: 'Nothing: a dead end, a duplicate, superseded by a newer output of the same thing, routine success output, or already fully used.',
    },
  },
  // One yes-or-no statement in place of the three-way choice.
  v2: {
    lead: "A coding agent's context is being compacted to save room. Its whole session is above, oldest first.",
    ask: 'the agent will need its exact text again to finish the work of this session, because it holds names, values, code or errors that later work depends on and that are written nowhere else in the session.',
    criteria: undefined,
  },
  // Asks what deleting it would lose, not what the agent needs.
  v3: {
    lead: "A coding agent's context is being compacted to save room. Its whole session is above, oldest first.",
    ask: 'if it were deleted now, what would the agent lose?',
    criteria: {
      needed:
        'Facts it could not get back from the rest of the session: specific names, values, code, data or error text that later steps of this work have used or are likely to use.',
      gist: 'Little: what mattered in it is already restated in the agent\'s own messages or in a newer output.',
      dead: 'Nothing: it was a dead end, routine or empty output, or is fully superseded.',
    },
  },
} as const;

/** What makes a paragraph of the agent's own text worth carrying on. */
export const STATEMENT: Record<string, string> = {
  keep: 'It states something the rest of the work relies on: a decision or its reason, a constraint, a finding or its cause, an exact name or value, the plan, or what is done and what is left.',
  drop: 'It narrates a step being taken, repeats something, is a pleasantry, or a later statement replaces it.',
};

/** The index of the first of the newest messages that fit `budget`: the replay bench's `truncate` keeps from there. */
export const newest = (messages: Message[], budget: number): number => {
  let total = 0, first = messages.length;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (total + tokens(messages[i]) > budget) break;
    total += tokens(messages[i]);
    first = i;
  }
  while (first < messages.length && messages[first].role === 'tool') first++; // no result without the call it answers
  return first;
};

/** A unit Drex is asked about: a piece of an output, or a long tool input. */
interface Unit {
  id: string;
  item: Item;
  part?: Part;
  size: number;
  needed: number;
  gist: number;
  level: 'cut' | 'excerpt' | 'whole';
}

/** A tool call with its output: what goes when Drex calls it dead, leaving a count. */
interface Pair {
  name: string;
  units: Unit[];
  /** How likely anything of it matters still: the most any of its units is needed or gist. */
  keep: number;
  gone: boolean;
  from: number;
  to: number;
}

class Draft {
  units = new Map<string, Unit>();
  pairs = new Map<string, Pair>();
  shortened = new Set<string>();
  s: Session;
  constructor(s: Session) {
    this.s = s;
  }

  private level = (id: string): Unit['level'] => this.units.get(id)?.level ?? 'whole';

  private result(item: Item): string {
    if (item.parts.every((p) => this.level(p.id) === 'whole')) return item.body;
    const out: string[] = [];
    for (let i = 0; i < item.parts.length; ) {
      const state = this.level(item.parts[i].id);
      let j = i;
      while (state !== 'excerpt' && j + 1 < item.parts.length && this.level(item.parts[j + 1].id) === state) j++;
      const [a, b] = [item.parts[i], item.parts[j]];
      const text = item.body.slice(a.from, b.to).replace(/\n$/, '');
      const cut = (chars: number) => `[… lines ${a.lines[0]}–${b.lines[1]} omitted (${chars} chars); archive L${a.archive[0]}–${b.archive[1]} …]`;
      if (state === 'whole' || (state === 'excerpt' && text.length <= 3 * EXCERPT)) out.push(text);
      else if (state === 'cut') out.push(cut(text.length));
      else out.push(text.slice(0, EXCERPT), cut(text.length - 2 * EXCERPT), text.slice(-EXCERPT));
      i = j + 1;
    }
    return out.join('\n');
  }

  /** An assistant text with the paragraphs Drex would not keep cut out, each run of them leaving one short note. */
  private says(item: Item): string {
    if (item.parts.every((p) => this.level(p.id) === 'whole')) return item.body;
    const out: string[] = [];
    for (let i = 0; i < item.parts.length; i++) {
      if (this.level(item.parts[i].id) === 'whole') {
        out.push(item.body.slice(item.parts[i].from, item.parts[i].to));
        continue;
      }
      let j = i;
      while (j + 1 < item.parts.length && this.level(item.parts[j + 1].id) !== 'whole') j++;
      out.push(`[… cut; archive L${item.parts[i].archive[0]}–${item.parts[j].archive[1]} …]`);
      i = j;
    }
    return out.join('\n\n');
  }

  private call(item: Item): string {
    const head = `[tool_use: ${item.call!.name} `;
    if (this.level('c' + item.id.slice(1)) === 'whole') return head + item.body + ']';
    return `${head}${item.body.slice(0, HEAD)}… (${item.body.length - HEAD} more chars; archive L${item.archive[0]}–${item.archive[1]})]`;
  }

  /** The compacted session, piece by piece: cut things are notes, calls nothing needs are a count. */
  private walk(sink: { user(m: Message): void; assistant(text: string, calls: Item[]): void; result(m: Message, text: string): void; note(text: string): void }, end = Infinity): void {
    let run: { names: Map<string, number>; from: number; to: number } | undefined;
    const flush = () => {
      if (!run) return;
      const n = [...run.names.values()].reduce((a, b) => a + b, 0);
      const names = [...run.names].map(([name, k]) => (k > 1 ? `${name} ×${k}` : name)).join(', ');
      sink.note(`[… ${n} tool call${n > 1 ? 's' : ''} omitted (${names}); archive L${run.from}–${run.to} …]`);
      run = undefined;
    };
    const gone = (item: Item): boolean => {
      const pair = this.pairs.get(item.id);
      if (!pair?.gone) return false;
      run ??= { names: new Map(), from: item.archive[0], to: item.archive[1] };
      run.to = Math.max(run.to, item.archive[1]);
      if (item.kind === 'call') run.names.set(pair.name, (run.names.get(pair.name) ?? 0) + 1);
      return true;
    };
    this.s.messages.forEach((m, n) => {
      if (n >= end) return;
      const items = this.s.of[n];
      if (m.role === 'user') {
        flush();
        sink.user(m);
      } else if (m.role === 'assistant') {
        const calls = items.filter((i) => i.kind === 'call');
        const kept = calls.filter((i) => !this.pairs.get(i.id)?.gone);
        if (m.text.trim() || kept.length || !calls.length) {
          flush();
          const text = items.find((i) => i.kind === 'text');
          const shown = text && this.shortened.has(text.id)
            ? `${m.text.slice(0, HEAD)}… (${m.text.length - HEAD} more chars; archive L${text.archive[0]}–${text.archive[1]})`
            : text?.parts.length ? this.says(text) : m.text;
          sink.assistant(shown, kept);
        }
        calls.forEach(gone);
      } else if (!gone(items[0])) {
        flush();
        sink.result(m, this.result(items[0]));
      }
    });
    flush();
  }

  /** The compacted context as one text, as the replay bench shows a session; `end` stops it before that message. */
  render(end = Infinity): string {
    const lines: string[] = [];
    this.walk({
      user: (m) => lines.push(`[user] ${m.text}`),
      assistant: (text, calls) => lines.push(`[assistant] ${text}${calls.map((i) => '\n' + this.call(i)).join('')}`),
      result: (_, text) => lines.push(`[tool_result] ${text}`),
      note: (text) => lines.push(text),
    }, end);
    return lines.join('\n');
  }

  /** The same as messages, for a host that keeps a list of them, and for compacting again later. A cut input
   * becomes its shortened text; a count of omitted calls is a note in the user's turn that the user did not write. */
  messages(): Message[] {
    const out: Message[] = [];
    this.walk({
      user: (m) => out.push(m),
      assistant: (text, calls) =>
        out.push({ role: 'assistant', text, calls: calls.map((i) => (this.level('c' + i.id.slice(1)) === 'whole' ? i.call! : { ...i.call!, args: this.call(i).slice(`[tool_use: ${i.call!.name} `.length, -1) })) }),
      result: (m, text) => out.push({ ...m, text } as Message),
      note: (text) => out.push({ role: 'user', text, own: false }),
    });
    return out;
  }
}

const HEADER =
  'The session so far, compacted: tool outputs and long tool inputs the work no longer needs were cut. A note in ' +
  'square brackets marks each cut and gives its lines in the session archive, where the full text still is.\n';

/** The session as Drex reads it. Pieces in `hidden` (cut at an earlier compaction) are left out; when it is still
 * over Drex's request limit, the longest pieces show their two ends. Undefined when it cannot be made to fit. */
export function stateFor(s: Session, head: string, questionChars: number, hidden?: Set<string>): string | undefined {
  const room = (MAX_REQUEST_TOKENS * 0.9 - drexTokens(questionChars + head.length)) * 3;
  if (!hidden?.size && s.archive.length <= room) return head + s.archive;
  const all = s.archive.split('\n');
  for (const cap of [Infinity, 20_000, 8_000, 3_000, 1_200, 500]) {
    const lines: string[] = [];
    let at = 0;
    for (const item of s.items) {
      for (const p of item.kind === 'result' ? item.parts : []) {
        const text = item.body.slice(p.from, p.to);
        const gone = hidden?.has(p.id);
        if (!gone && text.length <= cap) continue;
        const shown = gone ? [`[… cut at an earlier compaction: ${text.length} chars not shown …]`] : [text.slice(0, cap / 2), `[… ${text.length - cap} chars not shown …]`, text.slice(-cap / 2)];
        lines.push(...all.slice(at, p.archive[0] - 1), ...shown);
        at = p.archive[1];
      }
    }
    lines.push(...all.slice(at));
    const state = head + lines.join('\n');
    if (state.length <= room) return state;
  }
  // Many small pieces make more questions than one request holds beside the session: they go out in several
  // requests, each with the session and at most 30% of questions.
  const share = MAX_REQUEST_TOKENS * 0.3 * 3;
  return questionChars > share ? stateFor(s, head, share, hidden) : undefined;
}

/** A session over Drex's request limit, as consecutive stretches that each fit a request with `head` and the
 * questions about it; `items` are the indexes in `s.items` each stretch holds whole. One stretch when it all fits. */
export function stretches(s: Session, head: string, questionChars: number): { state: string; items: Set<number> }[] {
  const room = (MAX_REQUEST_TOKENS * 0.9 - drexTokens(Math.min(questionChars, MAX_REQUEST_TOKENS * 0.3 * 3) + head.length)) * 3;
  const every = new Set(s.items.keys());
  if (s.archive.length <= room) return [{ state: head + s.archive, items: every }];
  const all = s.archive.split('\n');
  const out: { state: string; items: Set<number> }[] = [];
  let from = 0, size = 0, items = new Set<number>();
  const close = (to: number) => {
    // An item longer than a request by itself is shown as far as it fits.
    if (items.size) out.push({ state: head + all.slice(from, to).join('\n').slice(0, room), items });
    from = to;
    size = 0;
    items = new Set();
  };
  s.items.forEach((item, n) => {
    const chars = all.slice(item.archive[0] - 1, item.archive[1]).reduce((sum, l) => sum + l.length + 1, 0);
    if (size + chars > room) close(item.archive[0] - 1);
    items.add(n);
    size += chars;
  });
  close(all.length);
  return out;
}

export async function prune(messages: Message[], drex: Drex | undefined, o: PruneOptions): Promise<Pruned> {
  const started = performance.now();
  const s = readSession(messages, o.chunkChars ?? Infinity, o.texts === 'drex');
  const tail = o.tailFrom ?? newest(messages, (o.tailShare ?? 0.25) * o.budget);
  const w = WORDINGS[o.wording ?? 'v1'];
  const against = o.intent
    ? ' Judge it against what the agent says it does next (at the top) and the session.'
    : o.asked
      ? ' The user has just asked what is at the top, and the agent answers that next: judge it against that and the session.'
      : '';
  const head = o.intent
    ? `<what the agent says it does next>\n${o.intent}\n</what the agent says it does next>\n\n`
    : o.asked
      ? `<what the user asks next>\n${o.asked.length > 4000 ? o.asked.slice(0, 4000) + '…' : o.asked}\n</what the user asks next>\n\n`
      : '';
  const rank = o.rank ?? 'needed';
  const d = new Draft(s);

  const questions: Record<string, Question> = {};
  const hidden = new Set<string>();
  const add = (unit: Omit<Unit, 'needed' | 'gist' | 'level'>, what: string) => {
    const whole: Unit = { ...unit, needed: 0, gist: 0, level: 'cut' };
    d.units.set(unit.id, whole);
    d.pairs.get(unit.item.id)?.units.push(whole);
    const before = o.prior?.[unit.id];
    if (before?.level === 'cut' && unit.part) {
      Object.assign(whole, { needed: before.needed, gist: before.gist });
      hidden.add(unit.id);
      return;
    }
    questions[unit.id] = w.criteria
      ? { type: 'choice', instructions: `${w.lead} Judge ${what}: ${w.ask}${against}`, criteria: w.criteria }
      : { type: 'noul', instructions: `${w.lead} About ${what}: ${w.ask}${against}` };
  };
  for (const item of s.items) {
    if (item.msg >= tail) continue;
    if (item.kind === 'call') d.pairs.set(item.id, { name: item.call!.name, units: [], keep: 1, gone: false, from: item.msg, to: item.msg });
    if (item.kind === 'result' && d.pairs.has(item.id)) d.pairs.get(item.id)!.to = item.msg;
    if (item.kind === 'text') {
      // A paragraph shorter than the note that would replace it is never worth cutting.
      for (const part of item.parts.filter((p) => p.to - p.from > NOTE)) {
        const unit: Unit = { id: part.id, item, part, size: part.to - part.from - NOTE, needed: 0, gist: 0, level: 'cut' };
        d.units.set(part.id, unit);
        questions[part.id] = { type: 'choice', instructions: `${w.lead} Judge statement ${part.id} of the agent (the text after "[says ${part.id}]"): does the agent need it once the session continues?${against}`, criteria: STATEMENT };
      }
    }
    if (item.body.length <= SMALL) continue;
    if (item.kind === 'call') {
      add({ id: 'c' + item.id.slice(1), item, size: item.body.length - HEAD }, `the input of tool call ${item.id} (the text after "[call ${item.id}]")`);
    } else if (item.kind === 'result') {
      for (const part of item.parts) {
        add({ id: part.id, item, part, size: part.to - part.from }, item.parts.length > 1 ? `part ${part.id} of tool output ${item.id}` : `tool output ${item.id}`);
      }
    }
  }

  const before = drex ? { ...drex.usage } : undefined;
  if (rank !== 'recency') {
    const size = JSON.stringify(questions).length;
    const state = size > 2 ? stateFor(s, head, size, hidden) : '';
    // A session that does not fit a request even with its outputs cut to their ends is judged a stretch at a time:
    // each stretch is read whole and asked about the units it holds.
    const answers =
      state !== undefined
        ? size > 2 ? await drex!.ask(state, questions) : {}
        : Object.assign({}, ...(await Promise.all(
            stretches(s, head, size).map(({ state, items }) => {
              const here = Object.entries(questions).filter(([id]) => items.has(s.items.indexOf(d.units.get(id)!.item)));
              return here.length ? drex!.ask(state, Object.fromEntries(here)) : {};
            }),
          )));
    for (const [id, a] of Object.entries(answers)) {
      const p = a.type === 'noul' ? { needed: a.noul, gist: 0 } : ((a as ChoiceAnswer).probabilities ?? {});
      Object.assign(d.units.get(id)!, { needed: p.needed ?? p.keep ?? 0, gist: p.gist ?? 0 });
    }
    for (const pair of d.pairs.values()) {
      if (pair.units.length) pair.keep = Math.max(...pair.units.map((u) => u.needed + u.gist));
      pair.gone = o.traces === 'drex' && pair.keep < 0.5;
    }
  }

  // A statement Drex would keep is never up for cutting; one it would drop comes back only if room is left over.
  for (const u of d.units.values()) if (u.item.kind === 'text' && u.needed >= 0.5) u.level = 'whole';

  // Everything else asked about starts cut. If even that is over the budget, the least kept calls go, oldest first among
  // equals, then old assistant texts keep their first lines only.
  const room = o.budget * CHARS_PER_TOKEN - HEADER.length;
  let context = d.render();
  const skeleton = context.length;
  const pairs = [...d.pairs.values()].sort((a, b) => a.keep - b.keep || a.from - b.from);
  for (const pair of pairs) {
    if (context.length <= room) break;
    if (pair.gone) continue;
    pair.gone = true;
    context = d.render();
  }
  for (const item of s.items) {
    if (context.length <= room) break;
    if (item.kind !== 'text' || item.msg >= tail || item.body.length <= SMALL) continue;
    d.shortened.add(item.id);
    context = d.render();
  }

  // The budget is spent on the most needed first, then on excerpts of what was only gist.
  let size = context.length;
  const key = (u: Unit) => (rank === 'recency' ? u.item.msg : rank === 'density' ? u.needed / Math.sqrt(u.size) : u.needed);
  const ranked = [...d.units.values()].filter((u) => u.level === 'cut').sort((a, b) => key(b) - key(a) || b.item.msg - a.item.msg);
  const trace = (u: Unit) => (d.pairs.get(u.item.id)?.gone ? 2 * SMALL : 0);
  for (const u of ranked) {
    if (size + u.size + trace(u) > room) continue;
    size += u.size + trace(u);
    u.level = 'whole';
    const pair = d.pairs.get(u.item.id);
    if (pair) pair.gone = false;
  }
  for (const u of ranked.filter((x) => x.level === 'cut' && x.item.kind === 'result' && x.part && x.size > 3 * EXCERPT).sort((a, b) => b.needed + b.gist - a.needed - a.gist)) {
    if (u.needed + u.gist < 0.5 || size + 2 * EXCERPT > room) break;
    if (d.pairs.get(u.item.id)?.gone) continue;
    u.level = 'excerpt';
    size += 2 * EXCERPT;
  }
  context = d.render();
  for (let i = ranked.length - 1; i >= 0 && context.length > room; i--) {
    if (ranked[i].level === 'cut') continue;
    ranked[i].level = 'cut'; // the sizes above were estimates: give back the least needed until it fits
    context = d.render();
  }

  const all = [...d.units.values()];
  return {
    context: HEADER + context,
    head: d.render(tail),
    messages: d.messages(),
    archive: s.archive,
    decisions: Object.fromEntries(all.map((u) => [u.id, { needed: u.needed, gist: u.gist, level: u.level, size: u.size, msg: u.item.msg }])),
    stats: {
      seconds: (performance.now() - started) / 1000,
      drexUsd: drex && before ? drex.usage.usd - before.usd : 0,
      drexTokens: drex && before ? drex.usage.inputTokens - before.inputTokens : 0,
      drexRequests: drex && before ? drex.usage.requests - before.requests : 0,
      chunkChars: Number.isFinite(o.chunkChars ?? Infinity) ? o.chunkChars! : 0,
      units: all.length,
      whole: all.filter((u) => u.level === 'whole').length,
      excerpt: all.filter((u) => u.level === 'excerpt').length,
      cut: all.filter((u) => u.level === 'cut').length,
      gone: [...d.pairs.values()].filter((p) => p.gone).length,
      shortened: d.shortened.size,
      skeletonShare: skeleton / room,
      overBudget: Number(context.length > room),
      meanNeeded: all.length ? all.reduce((n, u) => n + u.needed, 0) / all.length : 0,
    },
  };
}
