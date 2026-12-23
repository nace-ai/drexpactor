/** An OpenCode session as Drexpactor reads it: the `{ info, parts }` messages OpenCode hands a plugin before each
 * model call. A tool call and its output are one part of the assistant message that made the call. */
import type { Message, ToolCall } from '../messages.ts';

const IMAGE_CHARS = 4_500; // an image counted as 1,500 tokens, as for pi

export interface OpencodeSession {
  messages: Message[];
  /** For each message, the index of the OpenCode message it came from. */
  at: number[];
}

/** OpenCode 2's messages, as its hooks see them: model messages of `text`, `media`, `tool-call` and `tool-result`
 * parts, a tool's results in a `tool` message of their own. `at` is the index of each one's OpenCode message. */
export function fromOpencode2(msgs: { role: string; content: any[] }[]): OpencodeSession {
  const messages: Message[] = [];
  const at: number[] = [];
  const add = (n: number, m: Message) => void (messages.push(m), at.push(n));
  const textOf = (parts: any[]) => parts.filter((p) => p.type === 'text' && p.text).map((p) => p.text).join('\n');
  msgs.forEach(({ role, content }, n) => {
    const text = textOf(content);
    if (role === 'user') {
      const images = content.filter((p) => p.type === 'media' && String(p.media?.source?.mediaType ?? '').startsWith('image/')).length * IMAGE_CHARS;
      if (text.trim()) add(n, { role: 'user', text, own: !text.startsWith('<conversation-checkpoint>'), imageChars: images });
    } else if (role === 'assistant') {
      const calls: ToolCall[] = content.filter((p) => p.type === 'tool-call').map((p) => ({ id: p.id, name: p.name, args: p.input ?? {} }));
      if (text.trim() || calls.length) add(n, { role: 'assistant', text, calls });
    } else if (role === 'tool') {
      for (const p of content.filter((p) => p.type === 'tool-result')) {
        const r = p.result ?? {};
        const value = r.type === 'content' ? textOf(r.value ?? []) : typeof r.value === 'string' ? r.value : JSON.stringify(r.value ?? '');
        add(n, { role: 'tool', callId: p.id, name: p.name, text: value, error: r.type === 'error' });
      }
    }
  });
  return { messages, at };
}

/** What the model is sent of each message, as OpenCode's `toModelMessages` builds it: reasoning and step markers
 * are left out, a pruned output is its placeholder, and a call still running is not sent at all. */
export function fromOpencode(msgs: { info: any; parts: any[] }[]): OpencodeSession {
  const messages: Message[] = [];
  const at: number[] = [];
  const add = (n: number, m: Message) => void (messages.push(m), at.push(n));
  msgs.forEach(({ info, parts }, n) => {
    const texts = parts.filter((p) => p.type === 'text' && !p.ignored && p.text);
    const text = texts.map((p) => p.text).join('\n');
    if (info.role === 'user') {
      const images = parts.filter((p) => p.type === 'file' && String(p.mime).startsWith('image/')).length * IMAGE_CHARS;
      if (text.trim()) add(n, { role: 'user', text, own: texts.some((p) => !p.synthetic), imageChars: images });
      return;
    }
    if (info.role !== 'assistant') return;
    const tools = parts.filter((p) => p.type === 'tool' && (p.state?.status === 'completed' || p.state?.status === 'error'));
    const calls: ToolCall[] = tools.map((p) => ({ id: p.callID, name: p.tool, args: p.state.input ?? {} }));
    if (text.trim() || calls.length) add(n, { role: 'assistant', text, calls });
    for (const p of tools) {
      const s = p.state;
      const output = s.status === 'error' ? String(s.error ?? '') : s.time?.compacted ? '[Old tool result content cleared]' : String(s.output ?? '');
      add(n, { role: 'tool', callId: p.callID, name: p.tool, text: output, error: s.status === 'error' });
    }
  });
  return { messages, at };
}
