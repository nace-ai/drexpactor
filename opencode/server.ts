/** Drexpactor for OpenCode 1. OpenCode 1 lets a plugin change the messages before each model call, though not write its
 * compaction, so the cut is made there: once the context nears `DREXPACTOR_AT`, Drex cuts the session before its
 * newest turns, and from then on every call sends that cut in their place. What OpenCode stores is not changed.
 * `recall` brings back what was cut. Without `DREX_API_KEY`, or when Drex cannot be reached, OpenCode compacts as it
 * always does. `tool` is OpenCode's own helper, passed in so this file loads without OpenCode installed. */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TAIL_SHARE, compact, drexFromEnv, home, keep, preface, writeArchive, type Cut } from '../src/compact.ts';
import { fromOpencode, type OpencodeSession } from '../src/hosts/opencode.ts';
import { rendered, tokens } from '../src/messages.ts';
import { newest } from '../src/prune.ts';
import { recall } from '../src/recall.ts';
import { budget as budgetFor, compactAt, reason, wrongSettings } from '../src/settings.ts';

/** OpenCode compacts by itself once the last request comes near its window less the reply; the cut comes first. */
const BEFORE_OPENCODE = 0.7;
const MARK = 'drexpactor';
/** The recall tool as the agent is told of it, in OpenCode 1 and 2 alike. */
export const RECALL = {
  description:
    'Ask the session archive. After a compaction, parts of the earlier session are cut from your context and a note marks each cut. ' +
    'recall takes what you need to know as plain questions and returns the passages of the earlier session that hold the answers, with their archive lines. ' +
    'When your context has cut notes ("… omitted …; archive L…") and you need an exact name, value, piece of code or output from before them, call recall with the question before reading files again or guessing.',
  questions: 'Each thing you need to know, as a plain question.',
};

/** A session's cut: `text` is sent in place of every message before `upTo`. `n` is how many messages the session
 * had then: the next cut waits until those after them add up to a quarter of the budget. Until then a session still
 * over the limit, such as one whose system prompt and tools are large, is not cut again on every call. */
interface Cutting {
  upTo: string;
  text: string;
  cut: Cut;
  n: number;
}

type Msg = { info: any; parts: any[] };
const statePath = (session: string) => join(home(), 'opencode', `${session.replace(/[^\w.-]/g, '_')}.json`);
const reported = (t: any): number => (t ? t.total || t.input + t.output + (t.cache?.read ?? 0) + (t.cache?.write ?? 0) : 0);

export function server(input: any, tool: any) {
  const cuts = new Map<string, Cutting | undefined>();
  const seen = new Map<string, OpencodeSession & { ids: string[] }>();
  const windows = new Map<string, number>();
  const notBefore = new Map<string, number>();
  let checked = false; // the settings, once the terminal is there to say what is wrong with them
  const toast = (message: string, variant: 'info' | 'warning') =>
    Promise.resolve(input.client?.tui?.showToast?.({ body: { title: 'drexpactor', message, variant } })).catch(() => {});
  const load = (session: string): Cutting | undefined => {
    if (!cuts.has(session)) cuts.set(session, existsSync(statePath(session)) ? JSON.parse(readFileSync(statePath(session), 'utf8')) : undefined);
    return cuts.get(session);
  };

  /** Cuts the session if it has grown past the limit since it was last cut; returns the cut in force. */
  async function cutIfDue(session: string, msgs: Msg[], s: OpencodeSession): Promise<Cutting | undefined> {
    const c = load(session);
    const window = windows.get(session) ?? 200_000;
    const at = compactAt(window);
    const most = BEFORE_OPENCODE * window;
    const limit = at.tokens && at.tokens <= most ? at : { tokens: most, by: 'the 70% limit in OpenCode 1' };
    const last = msgs.findLast((m) => m.info.role === 'assistant' && reported(m.info.tokens) > 0);
    const lastAt = last ? msgs.indexOf(last) : -1;
    // The last reply's own count, which is of what was sent, plus what came after it, by estimate.
    const size = reported(last?.info.tokens) + s.messages.reduce((n, m, i) => n + (s.at[i] > lastAt ? tokens(m) : 0), 0);
    const budget = budgetFor(window);
    const grown = c ? s.messages.slice(c.n).reduce((n, m) => n + tokens(m), 0) : Infinity;
    if (size < limit.tokens || grown < TAIL_SHARE * budget || Date.now() < (notBefore.get(session) ?? 0)) return c;
    const drex = drexFromEnv('opencode');
    if (!drex) return c;
    // The newest messages that fit a quarter of the budget stay, and always the whole last reply: its outputs are unread.
    const lastTurn = s.messages.findLastIndex((m) => m.role === 'assistant');
    let tailFrom = Math.min(newest(s.messages, TAIL_SHARE * budget), lastTurn < 0 ? s.messages.length : lastTurn);
    while (tailFrom > 0 && tailFrom < s.messages.length && s.at[tailFrom - 1] === s.at[tailFrom]) tailFrom--; // whole OpenCode messages
    if (tailFrom === 0 || tailFrom >= s.messages.length) return c;
    try {
      const r = await compact(s.messages, drex, { budget, tailFrom, prior: c?.cut });
      const archive = writeArchive(session, s.messages);
      const text =
        preface(archive, 'call the recall tool with a plain question, and it returns the passages that answer it.') + `\n\n<session>\n${r.head}\n</session>`;
      const next: Cutting = { upTo: msgs[s.at[tailFrom]].info.id, text, cut: r.cut, n: s.messages.length };
      cuts.set(session, next);
      keep(statePath(session), JSON.stringify(next));
      void toast(`kept ${Math.round(text.length / 3000)}K tokens of the earlier session, ${r.stats.cut} pieces cut, in ${r.stats.seconds.toFixed(1)}s. ${reason(size, window, limit.by)}`, 'info');
      return next;
    } catch (error) {
      notBefore.set(session, Date.now() + 5 * 60_000); // not again on every call: OpenCode's own compaction is still there
      void toast(`${error instanceof Error ? error.message : String(error)}; OpenCode's own compaction runs instead`, 'warning');
      return c;
    }
  }

  return {
    'chat.params': async (i: any) => {
      if (i?.sessionID && i.model?.limit?.context) windows.set(i.sessionID, i.model.limit.context);
    },

    // OpenCode sends what this leaves in `messages`, the same array, so it is changed in place.
    'experimental.chat.messages.transform': async (_: unknown, output: { messages: Msg[] }) => {
      const msgs = output.messages;
      const session = msgs.find((m) => m.info?.sessionID)?.info.sessionID;
      if (!session || !process.env.DREX_API_KEY) return;
      if (!checked) for (const wrong of wrongSettings()) void toast(wrong, 'warning');
      checked = true;
      const s = fromOpencode(msgs);
      seen.set(session, { ...s, ids: msgs.map((m) => m.info.id) });
      const c = await cutIfDue(session, msgs, s);
      if (!c) return;
      const k = msgs.findIndex((m) => m.info.id === c.upTo);
      if (k < 0) return void cuts.set(session, undefined); // OpenCode compacted or reverted past the cut: it no longer applies
      if (k === 0) return;
      const part = { id: MARK, sessionID: session, messageID: c.upTo, type: 'text', text: c.text, synthetic: true };
      if (msgs[k].info.role === 'user') {
        if (msgs[k].parts[0]?.id !== MARK) msgs[k].parts.unshift(part);
        msgs.splice(0, k);
      } else {
        const user = msgs.find((m) => m.info.role === 'user')?.info ?? {};
        msgs.splice(0, k, { info: { ...user, id: MARK, role: 'user' }, parts: [{ ...part, messageID: MARK }] });
      }
    },

    tool: {
      recall: tool({
        description: RECALL.description,
        args: { questions: tool.schema.array(tool.schema.string()).min(1).max(10).describe(RECALL.questions) },
        async execute(args: { questions: string[] }, ctx: { sessionID: string }) {
          const drex = drexFromEnv('opencode');
          if (!drex) throw new Error('DREX_API_KEY is not set. Read the archive file named in the compaction note by line number.');
          const s = seen.get(ctx.sessionID);
          if (!s) return 'Nothing of this session has been cut yet: it is all in your context.';
          writeArchive(ctx.sessionID, s.messages);
          // What the model holds: the cut in place of the messages before it, and those from it on as they are.
          const c = load(ctx.sessionID);
          const k = c ? s.ids.indexOf(c.upTo) : -1;
          const have = c && k >= 0 ? c.text + '\n' + rendered(s.messages.slice(s.at.findIndex((n) => n >= k))) : rendered(s.messages);
          const r = await recall(s.messages, drex, args.questions, { budget: Math.min(10_000, 1000 * args.questions.length), have });
          return r.text || 'The archive holds nothing more that answers these: what there is, is already in your context.';
        },
      }),
    },
  };
}
