/** Drexpactor for pi. When the context is compacted, Drex's cut of the session takes the place of a written
 * summary; `recall` brings back what was cut. Without `DREX_API_KEY`, or when Drex cannot be reached, pi compacts
 * as it always does. In pi's terminal UI each compaction plays as it happens and stays in the chat (`view.ts`). */
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { CHUNK, TAIL_SHARE, compact, drexFromEnv, preface, writeArchive, type Cut } from '../src/compact.ts';
import { fromPi, contextText, files } from '../src/hosts/pi.ts';
import { newest } from '../src/prune.ts';
import { recall } from '../src/recall.ts';
import { readSession } from '../src/session.ts';
import { budget as budgetFor, compactAt, reason, wrongSettings } from '../src/settings.ts';
import { Browser } from './browse.ts';
import { isJudgement, judge, shape, type Judgement } from './judgement.ts';
import { card, tokens, watch } from './view.ts';

interface Details {
  readFiles: string[];
  modifiedFiles: string[];
  drexpactor: { cut: Cut; stats: Record<string, number>; archive: string };
}

const windowOf = (ctx: ExtensionContext): number => ctx.model?.contextWindow ?? 200_000;

const listed = (tag: string, paths: string[]): string => (paths.length ? `\n\n<${tag}>\n${paths.join('\n')}\n</${tag}>` : '');

/** The custom entry that keeps each compaction's judgement in the chat. */
const CARD = 'drexpactor';

const note = (j: Judgement): string => {
  const cut = j.pieces.filter((p) => p.verdict === 'cut' || p.verdict === 'before').length;
  return `drexpactor: kept ${tokens(j.tokens.after)} of ${tokens(j.tokens.before)} tokens of the earlier session, ${cut} of ${j.pieces.length} pieces cut, in ${j.seconds.toFixed(1)}s${j.why ? `. ${j.why}` : ''}`;
};

/** The compaction of a branch, keeping its entries from `kept` on as they are. Without `kept` the newest messages
 * that fit a quarter of the budget are kept, and always the whole last turn: its outputs are still unread. `why` is
 * the line that says what set it off. */
async function cutBranch(ctx: ExtensionContext, entries: any[], kept: string | undefined, why: string | undefined, signal?: AbortSignal): Promise<{ summary: string; firstKeptEntryId: string | null; details: Details; judgement: Judgement; played?: Promise<void> } | undefined> {
  const drex = drexFromEnv('pi');
  if (!drex) return undefined;
  const { messages, at } = fromPi(entries);
  const budget = budgetFor(windowOf(ctx));
  let tailFrom: number;
  if (kept === undefined) {
    const lastTurn = messages.findLastIndex((m) => m.role === 'assistant');
    tailFrom = Math.min(newest(messages, TAIL_SHARE * budget), lastTurn < 0 ? messages.length : lastTurn);
  } else {
    const first = entries.findIndex((e) => e.id === kept);
    tailFrom = first < 0 ? messages.length : at.findIndex((n) => n >= first);
    if (tailFrom < 0) tailFrom = messages.length;
  }
  if (tailFrom === 0) return undefined; // nothing before the tail to cut
  const before = entries.findLast((e) => e.type === 'compaction' && e.details?.drexpactor)?.details.drexpactor as Details['drexpactor'] | undefined;
  const session = readSession(messages, CHUNK);
  const live = watch(ctx, shape(session, tailFrom));
  try {
    const r = await compact(messages, drex, { budget, tailFrom, prior: before?.cut });
    // Nothing before the newest turns was long enough to judge: a compaction now would keep it all. Between turns
    // the next turn tries again; on /compact pi compacts by itself.
    if (signal?.aborted || !Object.keys(r.decisions).length) {
      live.stop();
      return undefined;
    }
    const archive = writeArchive(ctx.sessionManager.getSessionId(), messages);
    const touched = files(messages, tailFrom);
    const summary =
      preface(archive, 'call the recall tool with a plain question, and it returns the passages that answer it.') +
      `\n\n<session>\n${r.head}\n</session>` + listed('read-files', touched.readFiles) + listed('modified-files', touched.modifiedFiles);
    const judgement: Judgement = { ...judge(session, tailFrom, r, before?.cut, archive), why };
    return {
      summary,
      firstKeptEntryId: tailFrom < messages.length ? entries[at[tailFrom]].id : null,
      details: { ...touched, drexpactor: { cut: r.cut, stats: r.stats, archive } },
      judgement,
      played: live.judged(judgement),
    };
  } catch (error) {
    live.stop();
    throw error;
  }
}

export default function (pi: ExtensionAPI) {
  let warned = false;
  const failed = (ctx: ExtensionContext, error: unknown) => {
    if (ctx.hasUI) ctx.ui.notify(`drexpactor: ${error instanceof Error ? error.message : String(error)}; pi's own compaction runs instead`, 'warning');
  };
  // The terminal UI shows the compaction itself; elsewhere one line says what it did.
  const tell = (ctx: ExtensionContext, j: Judgement) => ctx.hasUI && ctx.mode !== 'tui' && ctx.ui.notify(note(j), 'info');
  // A session replaced since the compaction (/new, /resume) can no longer be written to; its card is dropped.
  const land = (j: Judgement) => {
    try {
      pi.appendEntry(CARD, j);
    } catch {}
  };
  const noKey = (ctx: ExtensionContext): boolean => {
    if (process.env.DREX_API_KEY) return false;
    if (!warned && ctx.hasUI) ctx.ui.notify('drexpactor: DREX_API_KEY is not set, so pi compacts as usual. Get a key at https://console.nace.ai/dashboard', 'warning');
    warned = true;
    return true;
  };

  pi.on('session_start', async (_event, ctx) => {
    if (process.env.DREX_API_KEY && ctx.hasUI) for (const wrong of wrongSettings()) ctx.ui.notify(`drexpactor: ${wrong}`, 'warning');
  });

  // `/compact`, and pi's own threshold on models whose window is within Drex's reach. The card comes after the
  // compaction in the chat: once pi has saved the compaction, and once the live view has played it.
  let landing: { summary: string; judgement: Judgement; waits: number } | undefined;
  const arrive = (pending: NonNullable<typeof landing>) => {
    if (--pending.waits) return;
    land(pending.judgement);
    if (landing === pending) landing = undefined;
  };
  pi.on('session_before_compact', async (event, ctx) => {
    landing = undefined;
    if (noKey(ctx)) return;
    try {
      const why = {
        manual: 'Compacted by /compact',
        threshold: reason(event.preparation.tokensBefore, windowOf(ctx), "pi's limit: compaction.reserveTokens"),
        overflow: 'Compacted because the context overflowed',
      }[event.reason];
      const r = await cutBranch(ctx, event.branchEntries, event.preparation.firstKeptEntryId, why, event.signal);
      if (!r) return;
      tell(ctx, r.judgement);
      const pending = (landing = { summary: r.summary, judgement: r.judgement, waits: r.played ? 2 : 1 });
      void r.played?.then(() => arrive(pending));
      return { compaction: { summary: r.summary, firstKeptEntryId: event.preparation.firstKeptEntryId, tokensBefore: event.preparation.tokensBefore, details: r.details } };
    } catch (error) {
      failed(ctx, error);
    }
  });
  pi.on('session_compact', async (event) => {
    if (landing && event.compactionEntry.summary === landing.summary) arrive(landing);
  });

  // On a larger window the session would outgrow what Drex reads in one request before pi compacts, so the cut is
  // made here, between two turns, once the context reaches `DREXPACTOR_AT`.
  let notBefore = 0; // after a failure, not again on every turn: pi's own threshold is still there
  pi.on('turn_end', async (event, ctx) => {
    const tokens = ctx.getContextUsage()?.tokens;
    const at = compactAt(windowOf(ctx));
    if (!at.tokens || !tokens || tokens < at.tokens || event.outcome !== 'completed' || event.entries.some((e) => e.type === 'compaction') || Date.now() < notBefore || noKey(ctx)) return;
    try {
      const r = await cutBranch(ctx, ctx.sessionManager.getBranch(), undefined, reason(tokens, windowOf(ctx), at.by));
      if (!r) return;
      tell(ctx, r.judgement);
      const compaction = { type: 'compaction' as const, summary: r.summary, firstKeptEntryId: r.firstKeptEntryId, details: r.details };
      // With a live view the card follows it into the chat; pi appends the compaction as soon as this returns.
      if (r.played) {
        void r.played.then(() => land(r.judgement));
        return { entries: [...event.entries, compaction] };
      }
      return { entries: [...event.entries, compaction, { type: 'custom' as const, customType: CARD, data: r.judgement }] };
    } catch (error) {
      notBefore = Date.now() + 5 * 60_000;
      failed(ctx, error);
    }
  });

  pi.registerEntryRenderer(CARD, (entry, { expanded, keyHint }, theme) => {
    const j = entry.data;
    if (!isJudgement(j)) return undefined;
    const hint = keyHint('app.tools.expand', 'to list the largest pieces');
    return { render: (width: number) => card(j, expanded, width, theme, hint), invalidate() {} };
  });

  pi.registerCommand('drexpactor', {
    description: 'Show the last Drex compaction piece by piece, with the text of what was cut',
    handler: async (_args, ctx) => {
      const last = ctx.sessionManager.getBranch().findLast((e) => e.type === 'custom' && e.customType === CARD && isJudgement(e.data));
      const j = last?.type === 'custom' ? (last.data as Judgement) : undefined;
      if (!j?.pieces.length) {
        ctx.ui.notify('drexpactor: no Drex compaction on this branch yet. One runs when the context fills, or on /compact.', 'info');
        return;
      }
      if (ctx.mode !== 'tui') return void ctx.ui.notify(note(j), 'info');
      await ctx.ui.custom<void>((tui, theme, keys, close) => new Browser(tui, theme, keys, j, () => close()), {
        overlay: true,
        overlayOptions: { width: '90%', maxHeight: '90%', anchor: 'center' },
      });
    },
  });

  pi.registerTool({
    name: 'recall',
    label: 'Recall',
    description:
      'Ask the session archive. After a compaction, parts of the earlier session are cut from your context and a note marks each cut. ' +
      'recall takes what you need to know as plain questions and returns the passages of the earlier session that hold the answers, with their archive lines.',
    promptSnippet: 'Get back what a compaction cut from this session: ask plain questions, get the passages that answer them',
    promptGuidelines: ['When your context has cut notes ("… omitted …; archive L…") and you need an exact name, value, piece of code or output from before them, call recall with the question before reading files again or guessing.'],
    // Plain JSON Schema: pi validates it as it would a TypeBox one, and nothing has to be installed for it.
    parameters: {
      type: 'object',
      required: ['questions'],
      properties: { questions: { type: 'array', minItems: 1, maxItems: 10, items: { type: 'string' }, description: 'Each thing you need to know, as a plain question.' } },
    } as never,
    async execute(_id, params: { questions: string[] }, _signal, _onUpdate, ctx) {
      const drex = drexFromEnv('pi');
      if (!drex) throw new Error('DREX_API_KEY is not set. Read the archive file named in the compaction note by line number.');
      const { messages } = fromPi(ctx.sessionManager.getBranch());
      writeArchive(ctx.sessionManager.getSessionId(), messages);
      // Each question may bring back about 1000 tokens; what the context already holds is not returned again.
      const r = await recall(messages, drex, params.questions, { budget: Math.min(10_000, 1000 * params.questions.length), have: contextText(ctx.sessionManager.buildContextEntries()) });
      return {
        content: [{ type: 'text', text: r.text || 'The archive holds nothing more that answers these: what there is, is already in your context.' }],
        details: { recalled: r.picked.map((p) => p.id), stats: r.stats },
      };
    },
  });
}
