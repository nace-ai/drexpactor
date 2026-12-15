/** A Codex rollout (`~/.codex/sessions/…/rollout-*.jsonl`) as Drexpactor reads it. Codex says the format is not a
 * stable interface: a record this does not know is passed over. */
import type { Message } from '../src/messages.ts';

export interface Transcript {
  messages: Message[];
  /** The first message after the last compaction: from there on the agent still holds everything. */
  since: number;
}

const textOf = (content: unknown): string =>
  typeof content === 'string' ? content : Array.isArray(content) ? content.filter((b) => typeof b?.text === 'string').map((b) => b.text).join('\n') : '';

/** What Codex puts in the user's turn itself: the project's instructions and the environment. */
const injected = (text: string): boolean => /^\s*(# AGENTS\.md instructions|<environment_context>|<user_instructions>|<turn_aborted>)/.test(text);

/** Every message of the thread across compactions; the histories a compaction left in its place are passed over. */
export function fromCodex(records: any[]): Transcript {
  const messages: Message[] = [];
  const names = new Map<string, string>();
  let since = 0;
  const assistant = () => {
    const last = messages.at(-1);
    if (last?.role === 'assistant') return last;
    const made = { role: 'assistant' as const, text: '', calls: [] };
    messages.push(made);
    return made;
  };
  for (const r of records) {
    if (r.type === 'compacted') {
      since = messages.length;
      continue;
    }
    const p = r.type === 'response_item' ? r.payload : undefined;
    if (!p) continue;
    if (p.type === 'message' && p.role === 'user') {
      const text = textOf(p.content);
      if (text.trim()) messages.push({ role: 'user', text, own: !injected(text) });
    } else if (p.type === 'message' && p.role === 'assistant') {
      const text = textOf(p.content);
      if (!text.trim()) continue;
      const last = assistant();
      last.text += (last.text ? '\n\n' : '') + text;
    } else if (p.type === 'function_call' || p.type === 'custom_tool_call') {
      let args: unknown = p.input ?? p.arguments ?? '';
      if (typeof p.arguments === 'string') {
        try {
          args = JSON.parse(p.arguments);
        } catch {
          args = p.arguments;
        }
      }
      names.set(p.call_id, p.name);
      assistant().calls.push({ id: p.call_id, name: p.name, args });
    } else if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
      messages.push({ role: 'tool', callId: p.call_id, name: names.get(p.call_id) ?? '', text: textOf(p.output), error: false });
    }
  }
  return { messages, since };
}
