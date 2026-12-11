/** A session cut into the things a compaction can keep, shorten or drop, each with an id Drex can be asked about. */
import { pyJson, type Message, type ToolCall } from './messages.ts';

export interface Part {
  /** `t12.3`: the third piece of output t12. */
  id: string;
  /** Where it is in the output's text: `body.slice(from, to)`, its line end included. */
  from: number;
  to: number;
  /** Lines of the output this piece covers, counted from 1. */
  lines: [number, number];
  /** Where it is in the archive. */
  archive: [number, number];
}

export interface Item {
  /** `u3` a user message, `a7` an assistant's text, `t12` a tool call and, with the same number, its output. */
  id: string;
  kind: 'user' | 'text' | 'call' | 'result';
  /** Index of its message. */
  msg: number;
  call?: ToolCall;
  body: string;
  /** An output cut into pieces at line ends; one piece when it is short. */
  parts: Part[];
  archive: [number, number];
}

export interface Session {
  messages: Message[];
  items: Item[];
  byId: Map<string, Item>;
  /** The whole session as text, every item under its id: what Drex reads, and the archive what is dropped stays in. */
  archive: string;
  /** For each message, its items in order: text or user first, then calls. */
  of: Item[][];
}

/** Pieces of about `size` characters ending at line ends; a line longer than that is cut where it is. */
export function pieces(body: string, size: number): { from: number; to: number; lines: [number, number] }[] {
  const out: { from: number; to: number; lines: [number, number] }[] = [];
  let start = 0, startLine = 1, line = 1, pos = 0, midLine = false;
  if (body.length > size * 1.5) {
    while (pos < body.length) {
      const nl = body.indexOf('\n', pos);
      const lineEnd = nl < 0 ? body.length : nl + 1;
      const end = Math.min(lineEnd, pos + size);
      if (pos > start && end - start > size) {
        out.push({ from: start, to: pos, lines: [startLine, midLine ? line : line - 1] });
        start = pos;
        startLine = line;
      }
      pos = end;
      midLine = end !== lineEnd;
      if (!midLine) line++;
    }
  }
  const total = Math.max(1, body.split('\n').length - (body.endsWith('\n') ? 1 : 0));
  out.push({ from: start, to: body.length, lines: [startLine, Math.max(startLine, total)] });
  return out;
}

/** A text's paragraphs: runs of lines between blank ones. */
function paragraphs(body: string): { from: number; to: number; lines: [number, number] }[] {
  const out: { from: number; to: number; lines: [number, number] }[] = [];
  const gap = /\n[ \t]*\n+/g;
  let from = 0, line = 1;
  for (let m = gap.exec(body); ; m = gap.exec(body)) {
    const to = m ? m.index : body.length;
    const last = line + body.slice(from, to).split('\n').length - 1;
    if (body.slice(from, to).trim()) out.push({ from, to, lines: [line, last] });
    if (!m) break;
    line = last + m[0].split('\n').length - 1;
    from = m.index + m[0].length;
  }
  return out;
}

/** `chunkChars` cuts long outputs into pieces Drex can be asked about one by one; `statements` does the same for
 * the paragraphs of the assistant's texts. */
export function readSession(messages: Message[], chunkChars = Infinity, statements = false): Session {
  const items: Item[] = [];
  const of: Item[][] = messages.map(() => []);
  const lines: string[] = [];
  const numberOf = new Map<string, number>();
  let users = 0, texts = 0, calls = 0;
  const put = (text: string): [number, number] => {
    const from = lines.length + 1;
    lines.push(...text.split('\n'));
    return [from, lines.length];
  };
  messages.forEach((m, msg) => {
    const add = (item: Omit<Item, 'archive' | 'parts'> & { parts?: Part[] }, archive: [number, number]) => {
      const whole: Item = { parts: [], ...item, archive };
      items.push(whole);
      of[msg].push(whole);
      return whole;
    };
    if (m.role === 'user') {
      const id = `u${++users}`;
      add({ id, kind: 'user', msg, body: m.text }, put(`[user ${id}] ${m.text}`));
    } else if (m.role === 'assistant') {
      if (m.text.trim()) {
        const id = `a${++texts}`;
        if (!statements) add({ id, kind: 'text', msg, body: m.text }, put(`[assistant ${id}] ${m.text}`));
        else {
          const from = lines.length + 1;
          lines.push(`[assistant ${id}]`);
          const parts: Part[] = paragraphs(m.text).map((p, n) => {
            lines.push(`[says ${id}.${n + 1}]`);
            return { id: `${id}.${n + 1}`, ...p, archive: put(m.text.slice(p.from, p.to)) };
          });
          add({ id, kind: 'text', msg, body: m.text, parts }, [from, lines.length]);
        }
      }
      for (const call of m.calls) {
        const id = `t${++calls}`;
        numberOf.set(call.id, calls);
        const body = pyJson(call.args);
        add({ id, kind: 'call', msg, call, body }, put(`[call ${id}] ${call.name} ${body}`));
      }
    } else {
      const id = `t${numberOf.get(m.callId) ?? ++calls}`;
      const from = lines.length + 1;
      lines.push(`[output ${id}]`);
      const cut = pieces(m.text, chunkChars);
      const parts: Part[] = cut.map((p, n) => {
        const pid = `${id}.${n + 1}`;
        if (cut.length > 1) lines.push(`[part ${pid}]`);
        return { id: pid, ...p, archive: put(m.text.slice(p.from, p.to).replace(/\n$/, '')) };
      });
      add({ id, kind: 'result', msg, body: m.text, parts }, [from, lines.length]);
    }
  });
  const byId = new Map<string, Item>();
  for (const item of items) if (item.kind !== 'call') byId.set(item.id, item);
  return { messages, items, byId, archive: lines.join('\n'), of };
}
