/** A session as drex-compact sees it, whatever the agent that wrote it. */

export interface ToolCall {
  id: string;
  name: string;
  args: unknown;
}

export type Message =
  | { role: 'user'; text: string; own: boolean; imageChars?: number }
  | { role: 'assistant'; text: string; calls: ToolCall[] }
  | { role: 'tool'; callId: string; name: string; text: string; error: boolean; imageChars?: number };

/** Characters a token is counted as before any reply calibrates the meter (Intern's, which sized the cases). */
export const CHARS_PER_TOKEN = 3.0;
const MESSAGE_OVERHEAD_CHARS = 12;

/** Length in code points, as Python counts it: the cases' sizes were measured that way. */
export function pyLen(s: string): number {
  let n = s.length;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) n--;
  }
  return n;
}

/** JSON as Python's `json.dumps` writes it: `, ` and `: ` separators; `ascii` escapes everything above 0x7f. */
export function pyJson(value: unknown, ascii = false): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'string') {
    const s = JSON.stringify(value);
    return ascii
      ? s.replace(/[\u007f-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
      : s;
  }
  if (typeof value !== 'object') return String(value);
  if (Array.isArray(value)) return '[' + value.map((v) => pyJson(v, ascii)).join(', ') + ']';
  return (
    '{' +
    Object.entries(value)
      .map(([k, v]) => pyJson(k, ascii) + ': ' + pyJson(v, ascii))
      .join(', ') +
    '}'
  );
}

export function messageChars(m: Message): number {
  let size: number;
  if (m.role === 'assistant') {
    size = pyLen(m.text) + m.calls.reduce((n, c) => n + pyLen(c.name) + pyLen(pyJson(c.args, true)), 0);
  } else {
    size = pyLen(m.text) + (m.imageChars ?? 0);
  }
  return size + MESSAGE_OVERHEAD_CHARS;
}

export const tokens = (m: Message): number => messageChars(m) / CHARS_PER_TOKEN;
export const textTokens = (s: string): number => s.length / CHARS_PER_TOKEN;

export const callLine = (c: ToolCall): string => `[tool_use: ${c.name} ${pyJson(c.args)}]`;

/** The messages as one text, the way the replay bench shows a session to its answering model. */
export function rendered(messages: Message[]): string {
  const lines: string[] = [];
  for (const m of messages) {
    if (m.role === 'user') lines.push(`[user] ${m.text}`);
    else if (m.role === 'assistant') lines.push(`[assistant] ${m.text}${m.calls.map((c) => '\n' + callLine(c)).join('')}`);
    else lines.push(`[tool_result] ${m.text}`);
  }
  return lines.join('\n');
}

// --- Intern journals ---------------------------------------------------------------------------------------------

const PIXELS_PER_IMAGE_TOKEN = 750;
const imageChars = (images: { width: number; height: number }[] | undefined): number =>
  (images ?? []).reduce((n, i) => n + Math.ceil(((i.width * i.height) / PIXELS_PER_IMAGE_TOKEN) * CHARS_PER_TOKEN), 0);

/** One line of an Intern `prefix.jsonl`; roles other than user, assistant and tool are not part of the context. */
export function fromIntern(raw: any): Message | undefined {
  if (raw.role === 'user') {
    return { role: 'user', text: raw.content, own: raw.source === 'user', imageChars: imageChars(raw.images) };
  }
  if (raw.role === 'assistant') {
    return {
      role: 'assistant',
      text: raw.text ?? '',
      calls: (raw.tool_calls ?? []).map((c: any) => ({ id: c.id, name: c.name, args: c.arguments })),
    };
  }
  if (raw.role === 'tool') {
    const r = raw.result;
    return {
      role: 'tool',
      callId: r.call_id,
      name: r.tool_name,
      text: r.content ?? '',
      error: r.status !== 'ok',
      imageChars: imageChars(r.images),
    };
  }
  return undefined;
}
