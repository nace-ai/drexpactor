/** Drexpactor for OpenCode 2, which lets a plugin write its compaction: when OpenCode compacts, Drex cuts the session
 * before its newest turns, the cut is the compaction and no summary is written. OpenCode keeps those newest turns
 * beside it. Later requests carry only the compaction, so the uncut session is kept here, for `recall` and the next
 * cut. Without `DREX_API_KEY`, or when Drex cannot be reached, OpenCode writes its own summary. */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TAIL_SHARE, compact, drexFromEnv, home, keep, preface, writeArchive, type Cut } from '../src/compact.ts';
import { fromOpencode2 } from '../src/hosts/opencode.ts';
import { rendered, type Message } from '../src/messages.ts';
import { newest } from '../src/prune.ts';
import { recall } from '../src/recall.ts';
import { budget as budgetFor, wrongSettings } from '../src/settings.ts';
import { RECALL } from './server.ts';

/** A compaction this wrote: its text, the uncut session it stands for and what it cut, for the next one. */
interface Saved {
  text: string;
  messages: Message[];
  cut: Cut;
}
type Msg = { id?: string; role: string; content: any[] };

const statePath = (session: string) => join(home(), 'opencode', `${session.replace(/[^\w.-]/g, '_')}.v2.json`);
const CHECKPOINT = '<conversation-checkpoint>';
/** OpenCode 2 gives a plugin no log of its own; its server log takes what a plugin writes to stderr. */
const say = (line: string) => console.error(`drexpactor: ${line}`);

export async function setup(ctx: any) {
  if (process.env.DREX_API_KEY) wrongSettings().forEach(say);
  const sent = new Map<string, Msg[]>(); // what each session's model was last sent
  const notBefore = new Map<string, number>();
  const windows = new Map<string, number>();
  const load = (session: string): Saved[] => (existsSync(statePath(session)) ? JSON.parse(readFileSync(statePath(session), 'utf8')) : []);

  /** The whole session: when it opens with a compaction of ours, the session that compaction stands for, then what
   * came after it. `from` is where the messages OpenCode still has begin; `at` maps those to `msgs`. */
  function uncut(session: string, msgs: Msg[]) {
    const s = fromOpencode2(msgs);
    const first = s.messages[0]?.role === 'user' ? s.messages[0].text : '';
    // Two are kept: a summary OpenCode wrote in the background can be dropped, and with it the last one written.
    const saved = first.startsWith(CHECKPOINT) ? load(session).find((x) => first.includes(x.text)) : undefined;
    if (!saved) return { messages: s.messages, at: s.at, from: 0, saved };
    const after = s.at.findIndex((n) => n > s.at[0]);
    const rest = after < 0 ? s.messages.length : after;
    return {
      messages: [...saved.messages, ...s.messages.slice(rest)],
      at: [...saved.messages.map(() => -1), ...s.at.slice(rest)],
      from: saved.messages.length,
      saved,
    };
  }

  async function contextWindow(model: { providerID: string; id: string }): Promise<number> {
    const key = `${model.providerID}/${model.id}`;
    if (!windows.has(key)) {
      const list: any = await Promise.resolve(ctx.model?.list?.()).catch(() => undefined);
      const models: any[] = Array.isArray(list) ? list : Array.isArray(list?.data) ? list.data : [];
      const info = models.find((m) => m.providerID === model.providerID && m.id === model.id);
      windows.set(key, info?.limit?.context || 200_000);
    }
    return windows.get(key)!;
  }

  await ctx.session.hook('context', (e: any) => void sent.set(e.sessionID, [...e.messages]));

  await ctx.session.hook('compaction', async (e: any) => {
    const drex = drexFromEnv('opencode');
    if (!drex || Date.now() < (notBefore.get(e.sessionID) ?? 0)) return;
    const msgs: Msg[] = e.messages;
    const u = uncut(e.sessionID, msgs);
    const budget = budgetFor(await contextWindow(e.model));
    // OpenCode keeps the newest messages that fit a quarter of the budget, as text, from one it has an id for. When
    // none fit, as after a turn that read many files at once, or none came since the last cut, it keeps none, and the
    // cut holds the whole session: OpenCode would summarize that turn too.
    let tailFrom = newest(u.messages, TAIL_SHARE * budget);
    while (tailFrom < u.messages.length && !(msgs[u.at[tailFrom]]?.id && u.at[tailFrom - 1] !== u.at[tailFrom])) tailFrom++;
    if (tailFrom <= u.from) tailFrom = u.messages.length;
    if (!u.messages.length) return;
    try {
      const r = await compact(u.messages, drex, { budget, tailFrom, prior: u.saved?.cut });
      // A session that already fits would come back whole, and OpenCode would compact again at once.
      if (!r.stats.cut) return say('the session fits as it is, nothing to cut; OpenCode compacts as it does');
      const archive = writeArchive(e.sessionID, u.messages);
      const text =
        preface(archive, 'call the recall tool with a plain question, and it returns the passages that answer it.') + `\n\n<session>\n${r.head}\n</session>`;
      e.result = { summary: text, metadata: { keepID: tailFrom < u.messages.length ? msgs[u.at[tailFrom]].id : undefined } };
      keep(statePath(e.sessionID), JSON.stringify([{ text, messages: u.messages, cut: r.cut }, ...load(e.sessionID)].slice(0, 2)));
      say(`kept ${Math.round(text.length / 3000)}K tokens of the earlier session, ${r.stats.cut} pieces cut, in ${r.stats.seconds.toFixed(1)}s. OpenCode started it: its compaction settings, or /compact`);
    } catch (error) {
      notBefore.set(e.sessionID, Date.now() + 5 * 60_000); // OpenCode writes its own summary meanwhile
      say(`${error instanceof Error ? error.message : String(error)}; OpenCode writes its own summary instead`);
    }
  });

  await ctx.tool.transform((tools: any) =>
    tools.add({
      name: 'recall',
      // Beside read and grep on the model's own tool list: inside Code Mode's `execute` it must be looked up first.
      options: { codemode: false },
      description: RECALL.description,
      input: {
        type: 'object',
        properties: { questions: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 10, description: RECALL.questions } },
        required: ['questions'],
      },
      async execute(input: { questions: string[] }, c: { sessionID: string }) {
        const drex = drexFromEnv('opencode');
        if (!drex) throw new Error('DREX_API_KEY is not set. Read the archive file named in the compaction note by line number.');
        const msgs = sent.get(c.sessionID) ?? [];
        const u = uncut(c.sessionID, msgs);
        if (!u.saved) return { content: 'Nothing of this session has been cut yet: it is all in your context.' };
        writeArchive(c.sessionID, u.messages);
        const have = rendered(fromOpencode2(msgs).messages);
        const r = await recall(u.messages, drex, input.questions, { budget: Math.min(10_000, 1000 * input.questions.length), have });
        return { content: r.text || 'The archive holds nothing more that answers these: what there is, is already in your context.' };
      },
    }),
  );
}
