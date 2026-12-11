/** drex-compact for pi. When the context is compacted, Drex's cut of the session takes the place of a written
 * summary; `recall` brings back what was cut. Without `DREX_API_KEY`, or when Drex cannot be reached, pi compacts
 * as it always does. */
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { TAIL_SHARE, compact, drexFromEnv, preface, writeArchive, type Cut } from '../src/compact.ts';
import { fromPi, contextText, files } from '../src/hosts/pi.ts';
import { newest } from '../src/prune.ts';
import { recall } from '../src/recall.ts';

const number = (name: string, fallback: number): number => {
  const n = Number(process.env[name]);
  return process.env[name] !== undefined && Number.isFinite(n) && n >= 0 ? n : fallback;
};

/** The share of the window the agent keeps after a compaction: the held-out runs' larger budget. */
const KEEP = () => number('DREX_COMPACT_KEEP', 0.35);
/** Context tokens at which drex-compact compacts by itself. Drex reads about 260K tokens in one request, and pi
 * would let a 1M-token window fill; 0 leaves the moment to pi. */
const AT = () => number('DREX_COMPACT_AT', 180_000);

interface Details {
  readFiles: string[];
  modifiedFiles: string[];
  drexCompact: { cut: Cut; stats: Record<string, number>; archive: string };
}

const listed = (tag: string, paths: string[]): string => (paths.length ? `\n\n<${tag}>\n${paths.join('\n')}\n</${tag}>` : '');

/** The compaction of a branch, keeping its entries from `kept` on as they are. Without `kept` the newest messages
 * that fit a quarter of the budget are kept, and always the whole last turn: its outputs are still unread. */
async function cutBranch(ctx: ExtensionContext, entries: any[], kept: string | undefined): Promise<{ summary: string; firstKeptEntryId: string | null; details: Details; note: string } | undefined> {
  const drex = drexFromEnv('pi');
  if (!drex) return undefined;
  const { messages, at } = fromPi(entries);
  const window = ctx.model?.contextWindow ?? 200_000;
  const budget = KEEP() * (AT() ? Math.min(window, AT()) : window);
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
  const before = entries.findLast((e) => e.type === 'compaction' && e.details?.drexCompact)?.details.drexCompact as Details['drexCompact'] | undefined;
  const r = await compact(messages, drex, { budget, tailFrom, prior: before?.cut });
  const archive = writeArchive(ctx.sessionManager.getSessionId(), messages);
  const touched = files(messages, tailFrom);
  const summary =
    preface(archive, 'call the recall tool with a plain question, and it returns the passages that answer it.') +
    `\n\n<session>\n${r.head}\n</session>` + listed('read-files', touched.readFiles) + listed('modified-files', touched.modifiedFiles);
  return {
    summary,
    firstKeptEntryId: tailFrom < messages.length ? entries[at[tailFrom]].id : null,
    details: { ...touched, drexCompact: { cut: r.cut, stats: r.stats, archive } },
    note: `drex-compact: kept ${Math.round(summary.length / 3000)}K tokens of the earlier session, ${r.stats.cut} pieces cut, in ${r.stats.seconds.toFixed(1)}s`,
  };
}

export default function (pi: ExtensionAPI) {
  let warned = false;
  const failed = (ctx: ExtensionContext, error: unknown) => {
    if (ctx.hasUI) ctx.ui.notify(`drex-compact: ${error instanceof Error ? error.message : String(error)}; pi's own compaction runs instead`, 'warning');
  };
  const noKey = (ctx: ExtensionContext): boolean => {
    if (process.env.DREX_API_KEY) return false;
    if (!warned && ctx.hasUI) ctx.ui.notify('drex-compact: DREX_API_KEY is not set, so pi compacts as usual. Get a key at https://console.nace.ai/dashboard', 'warning');
    warned = true;
    return true;
  };

  // `/compact`, and pi's own threshold on models whose window is within Drex's reach.
  pi.on('session_before_compact', async (event, ctx) => {
    if (noKey(ctx)) return;
    try {
      const r = await cutBranch(ctx, event.branchEntries, event.preparation.firstKeptEntryId);
      if (!r || event.signal.aborted) return;
      if (ctx.hasUI) ctx.ui.notify(r.note, 'info');
      return { compaction: { summary: r.summary, firstKeptEntryId: event.preparation.firstKeptEntryId, tokensBefore: event.preparation.tokensBefore, details: r.details } };
    } catch (error) {
      failed(ctx, error);
    }
  });

  // On a larger window the session would outgrow what Drex reads in one request before pi compacts, so the cut is
  // made here, between two turns, once the context reaches `DREX_COMPACT_AT`.
  let notBefore = 0; // after a failure, not again on every turn: pi's own threshold is still there
  pi.on('turn_end', async (event, ctx) => {
    const tokens = ctx.getContextUsage()?.tokens;
    if (!AT() || !tokens || tokens < AT() || event.outcome !== 'completed' || event.entries.some((e) => e.type === 'compaction') || Date.now() < notBefore || noKey(ctx)) return;
    try {
      const r = await cutBranch(ctx, ctx.sessionManager.getBranch(), undefined);
      if (!r) return;
      if (ctx.hasUI) ctx.ui.notify(r.note, 'info');
      return { entries: [...event.entries, { type: 'compaction', summary: r.summary, firstKeptEntryId: r.firstKeptEntryId, details: r.details }] };
    } catch (error) {
      notBefore = Date.now() + 5 * 60_000;
      failed(ctx, error);
    }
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
