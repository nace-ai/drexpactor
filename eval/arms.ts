/** The arms: each turns the history before a case's cut into the context the answering model continues from. */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Drex } from '../src/drex.ts';
import { rendered, type Message } from '../src/messages.ts';
import { newest, prune, type PruneOptions } from '../src/prune.ts';
import { REPLAY, env, readJson, type Case, type Model } from './lib.ts';

export interface ArmInput {
  c: Case;
  prefix: Message[];
  /** What the arm may keep, in the meter's tokens: its share of the case's window. */
  budget: number;
  share: number;
  model: Model;
}

export interface ArmOutput {
  context: string;
  /** The old session as a text file the answering model may search in the lookup protocol. */
  archive?: string;
  /** Whatever the arm decided per unit, kept for diagnosis. */
  decisions?: unknown;
  stats: {
    seconds: number;
    drexUsd?: number;
    drexTokens?: number;
    drexRequests?: number;
    llmUsd?: number;
    fallback?: string;
    [more: string]: unknown;
  };
}

export type Arm = (input: ArmInput) => Promise<ArmOutput>;

type Options = Record<string, string | number>;
const drex = () => new Drex({ apiKey: env('DREX_API_KEY') });

const full: Arm = async ({ prefix }) => ({ context: 'The session so far:\n' + rendered(prefix), stats: { seconds: 0 } });

/** Keeps the newest messages that fit and nothing for the rest: the replay bench's `truncate`. */
const truncate: Arm = async ({ prefix, budget }) => ({
  context: 'The latest turns:\n' + rendered(prefix.slice(newest(prefix, budget))),
  stats: { seconds: 0 },
});

/** C1 `prune` judges each output whole; C2 `spans` judges it in pieces. Options tune either: `prune:tailShare=0.1`. */
const pruned =
  (base: Partial<PruneOptions>) =>
  (o: Options): Arm =>
  async ({ prefix, budget }) => {
    const r = await prune(prefix, drex(), { budget, ...base, ...(o as Partial<PruneOptions>) });
    return { context: r.context, archive: r.archive, stats: r.stats as ArmOutput['stats'], decisions: r.decisions };
  };

/** An arm of the earlier replay run, as that run left it: the context Intern's own compaction produced. */
const imported =
  (arm: string): Arm =>
  async ({ c }) => {
    const path = join(REPLAY, 'out', arm, `${c.id}.compaction.json`);
    if (!existsSync(path)) throw new Error(`the replay run has no ${arm} for ${c.id}`);
    const old = readJson(path);
    return { context: old.summary, stats: { seconds: 0, llmUsd: old.cost_usd, fallback: old.fallback || undefined } };
  };

export const ARMS: Record<string, (o: Options) => Arm> = {
  full: () => full,
  truncate: () => truncate,
  'intern-main': () => imported('main'),
  'intern-main15': () => imported('main15'),
  'intern-A': () => imported('A'),
  'intern-P': () => imported('P'),
  prune: pruned({}),
  spans: pruned({ chunkChars: 2000 }),
  // No Drex: every user and assistant text and a one-line trace of every call, then the newest outputs that fit.
  skeleton: pruned({ rank: 'recency', tailShare: 0 }),
};

/** `prune:tailShare=0.1@35` is the arm `prune`, with that option, allowed 35% of the window (the replay bench's
 * share, and the default). */
export function parseArm(spec: string): { name: string; share: number; arm: Arm } {
  const [named, pct] = spec.split('@');
  const [name, opts] = named.split(':');
  if (!ARMS[name]) throw new Error(`no arm ${name}; there are ${Object.keys(ARMS).join(', ')}`);
  const o: Options = Object.fromEntries(
    (opts ?? '').split(',').filter(Boolean).map((kv) => {
      const [k, v] = kv.split('=');
      return [k, v === 'Infinity' || !Number.isNaN(Number(v)) ? Number(v) : v];
    }),
  );
  return { name, share: pct ? Number(pct) / 100 : 0.35, arm: ARMS[name](o) };
}
