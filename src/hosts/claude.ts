/** A Claude Code transcript (`~/.claude/projects/<project>/<session>.jsonl`) as drex-compact reads it. */
import type { Message } from '../messages.ts';

const IMAGE_CHARS = 4_500; // an image counted as 1,500 tokens
const blocks = (content: unknown): any[] => (typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : []);
const textOf = (content: unknown): string => blocks(content).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
const images = (content: unknown): number => blocks(content).filter((b) => b.type === 'image').length * IMAGE_CHARS;

/** What Claude Code and its hooks put in the user's turn that the user did not write. */
const injected = (text: string): boolean =>
  /^\s*(<(task-notification|command-|local-command|bash-|system-reminder|user-prompt-submit-hook)|\[Request interrupted|Caveat:|This session is being continued)/.test(text);

export interface Transcript {
  messages: Message[];
  /** The first message after the last compaction: from there on the agent still holds everything. */
  since: number;
}

/** Every message of the main conversation, in the file's order, across compactions: the summaries Claude Code wrote
 * are passed over, and what they stood in for is read. Subagents' own turns are not part of it. */
export function fromClaude(entries: any[]): Transcript {
  const messages: Message[] = [];
  const names = new Map<string, string>();
  let since = 0;
  for (const e of entries) {
    if (e.isSidechain) continue;
    if (e.isCompactSummary || e.subtype === 'compact_boundary') {
      since = messages.length;
      continue;
    }
    if (e.type === 'assistant' && e.message) {
      let last = messages.at(-1);
      if (last?.role !== 'assistant') messages.push((last = { role: 'assistant', text: '', calls: [] }));
      for (const b of blocks(e.message.content)) {
        if (b.type === 'text' && b.text.trim()) last.text += (last.text ? '\n\n' : '') + b.text;
        if (b.type === 'tool_use') {
          names.set(b.id, b.name);
          last.calls.push({ id: b.id, name: b.name, args: b.input });
        }
      }
    } else if (e.type === 'user' && e.message) {
      const content = blocks(e.message.content);
      for (const b of content.filter((b) => b.type === 'tool_result')) {
        messages.push({ role: 'tool', callId: b.tool_use_id, name: names.get(b.tool_use_id) ?? '', text: textOf(b.content), error: Boolean(b.is_error), imageChars: images(b.content) });
      }
      const text = textOf(content);
      if (text.trim()) messages.push({ role: 'user', text, own: !e.isMeta && !injected(text), imageChars: images(content) });
    }
  }
  return { messages, since };
}
