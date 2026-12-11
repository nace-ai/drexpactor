/** A pi session as drex-compact reads it: the entries of one branch, from the session file or `getBranch()`. */
import type { Message, ToolCall } from '../messages.ts';

const IMAGE_CHARS = 4_500; // an image counted as 1,500 tokens
const blocks = (content: unknown): any[] => (typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : []);
const textOf = (content: unknown): string => blocks(content).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
const images = (content: unknown): number => blocks(content).filter((b) => b.type === 'image').length * IMAGE_CHARS;

export interface PiSession {
  messages: Message[];
  /** For each message, the index in the branch of the entry it came from. */
  at: number[];
}

/** Every message the branch ever held, oldest first. Compaction entries are passed over: the entries they stood in
 * for are still on the branch, and it is those that are read. */
export function fromPi(entries: any[]): PiSession {
  const messages: Message[] = [];
  const at: number[] = [];
  const add = (n: number, m: Message) => void (messages.push(m), at.push(n));
  entries.forEach((e, n) => {
    if (e.type === 'custom_message') {
      const text = textOf(e.content);
      if (text.trim()) add(n, { role: 'user', text, own: false, imageChars: images(e.content) });
    } else if (e.type === 'branch_summary') {
      add(n, { role: 'user', text: `[summary of a branch of this session that was left]\n${e.summary}`, own: false });
    }
    const m = e.type === 'message' ? e.message : undefined;
    if (!m) return;
    if (m.role === 'user') {
      const text = textOf(m.content);
      if (text.trim()) add(n, { role: 'user', text, own: true, imageChars: images(m.content) });
    } else if (m.role === 'assistant') {
      const calls: ToolCall[] = blocks(m.content).filter((b) => b.type === 'toolCall').map((b) => ({ id: b.id, name: b.name, args: b.arguments }));
      const text = textOf(m.content);
      if (text.trim() || calls.length) add(n, { role: 'assistant', text, calls });
    } else if (m.role === 'toolResult') {
      add(n, { role: 'tool', callId: m.toolCallId, name: m.toolName ?? '', text: textOf(m.content), error: Boolean(m.isError), imageChars: images(m.content) });
    } else if (m.role === 'bashExecution' && !m.excludeFromContext) {
      // A command the user ran with `!`: a call and its output, so a long output can be cut like any other.
      add(n, { role: 'assistant', text: '', calls: [{ id: `user-bash-${e.id}`, name: 'user_bash', args: { command: m.command } }] });
      add(n, { role: 'tool', callId: `user-bash-${e.id}`, name: 'user_bash', text: m.output ?? '', error: Boolean(m.exitCode) });
    }
  });
  return { messages, at };
}

/** What the model has in front of it, as text: the entries `buildContextEntries()` gives, a compaction as its summary. */
export function contextText(entries: any[]): string {
  const out: string[] = [];
  for (const e of entries) {
    if (e.type === 'compaction') out.push(e.summary);
    else if (e.type === 'custom_message') out.push(textOf(e.content));
    else if (e.type === 'message' && e.message) {
      const m = e.message;
      if (m.role === 'bashExecution') out.push(m.output ?? '');
      else out.push(textOf(m.content), ...blocks(m.content).filter((b) => b.type === 'toolCall').map((b) => JSON.stringify(b.arguments)));
    }
  }
  return out.join('\n');
}

/** The files the calls before message `end` read and changed, as pi's own compaction lists them. */
export function files(messages: Message[], end: number): { readFiles: string[]; modifiedFiles: string[] } {
  const read = new Set<string>(), modified = new Set<string>();
  for (const m of messages.slice(0, end)) {
    for (const c of m.role === 'assistant' ? m.calls : []) {
      const path = (c.args as { path?: unknown } | null)?.path;
      if (typeof path !== 'string') continue;
      if (c.name === 'read') read.add(path);
      if (c.name === 'write' || c.name === 'edit') modified.add(path);
    }
  }
  return { readFiles: [...read].filter((p) => !modified.has(p)).sort(), modifiedFiles: [...modified].sort() };
}
