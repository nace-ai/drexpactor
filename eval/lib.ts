/** What every step of the eval shares: where things are, the cases, the answering model and what it has cost. */
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fromIntern, rendered, tokens, type Message } from '../src/messages.ts';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const BENCH = join(ROOT, '.bench');
/** The replay bench's cases (NAC-2039), read and never written. */
export const REPLAY = process.env.REPLAY_DIR ?? '/Users/work/nace/worktrees/intern-compact-bench/.bench/replay';
export const PROMPTS: Record<string, string> = JSON.parse(readFileSync(join(ROOT, 'eval/prompts.json'), 'utf8'));
export const MODEL = 'gpt-6.1-sol';
const PRICE = { input: 2.0, cache_write: 2.5, cache_read: 0.1, output: 10.0 }; // $/M, as the replay bench priced it
export const SPEND_CAP_USD = Number(process.env.SPEND_CAP_USD ?? 300);

export const fill = (template: string, values: Record<string, string>): string =>
  template.replace(/\{(\w+)\}/g, (whole, key) => (key in values ? values[key] : whole));

export const readJson = (path: string): any => JSON.parse(readFileSync(path, 'utf8'));
export function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 1));
}

export function env(name: string): string {
  if (process.env[name]) return process.env[name]!;
  const file = join(homedir(), 'nace/intern/.env');
  for (const line of existsSync(file) ? readFileSync(file, 'utf8').split('\n') : []) {
    if (line.startsWith(name + '=')) return line.slice(name.length + 1).trim().replace(/^['"]|['"]$/g, '');
  }
  throw new Error(`no ${name} in the environment or ${file}`);
}

// --- cases -------------------------------------------------------------------------------------------------------

export interface Question {
  question: string;
  answer: string;
  part: number;
  kind: string;
}

export interface Case {
  id: string;
  dir: string;
  source: 'intern' | 'claude' | 'pi';
  session: string;
  cut: number;
  tokens: number;
  window: number;
  message: string;
  future: string;
  questions: Question[];
}

function caseAt(dir: string, id: string, source: Case['source']): Case {
  const c = readJson(join(dir, 'case.json'));
  const extra = join(BENCH, 'extra', `${id}.json`);
  const more: Question[] = existsSync(extra) ? readJson(extra).questions : [];
  return { ...c, id, dir, source: c.source ?? source, questions: [...c.questions, ...more] };
}

export function allCases(): Case[] {
  const found: Case[] = [];
  for (const [root, source] of [[join(REPLAY, 'cases'), 'intern'], [join(BENCH, 'cases'), 'new']] as const) {
    if (!existsSync(root)) continue;
    for (const id of readdirSync(root).sort()) {
      if (existsSync(join(root, id, 'case.json'))) found.push(caseAt(join(root, id), id, source as Case['source']));
    }
  }
  return found;
}

const sha = (s: string): string => createHash('sha1').update(s).digest('hex');

/** The tuning split: whole sessions, in hash order, until 20 Intern cases are in. Every other case is held out. */
export function tuningIds(cases: Case[]): Set<string> {
  const intern = cases.filter((c) => c.source === 'intern');
  const sessions = [...new Set(intern.map((c) => c.session))].sort((a, b) => sha(a).localeCompare(sha(b)));
  const ids = new Set<string>();
  for (const s of sessions) {
    if (ids.size >= 20) break;
    for (const c of intern) if (c.session === s) ids.add(c.id);
  }
  return ids;
}

export function selectCases(split: string, only?: string[]): Case[] {
  const cases = allCases();
  const tune = tuningIds(cases);
  return cases.filter((c) => {
    if (only?.length) return only.includes(c.id);
    if (split === 'dev') return tune.has(c.id);
    if (split === 'test') return !tune.has(c.id) && c.source === 'intern';
    if (split === 'new') return c.source !== 'intern';
    if (split === 'heldout') return !tune.has(c.id);
    return true;
  });
}

export function loadPrefix(c: Case): Message[] {
  const lines = readFileSync(join(c.dir, 'prefix.jsonl'), 'utf8').split('\n').filter((l) => l.trim());
  const intern = c.dir.startsWith(REPLAY);
  return lines.map((l) => (intern ? fromIntern(JSON.parse(l)) : JSON.parse(l))).filter(Boolean) as Message[];
}

// --- concurrency -------------------------------------------------------------------------------------------------

export class Gate {
  private waiting: (() => void)[] = [];
  private free: number;
  constructor(free: number) {
    this.free = free;
  }
  async run<T>(job: () => Promise<T>): Promise<T> {
    if (this.free > 0) this.free--;
    else await new Promise<void>((go) => this.waiting.push(go));
    try {
      return await job();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.free++;
    }
  }
}

export class Fatal extends Error {}

/** Runs every job, at most `n` at once; one that fails is reported and the rest go on, except after a `Fatal`. */
export async function pool<T>(items: T[], n: number, job: (item: T) => Promise<void>, name = (i: T) => String(i)) {
  const gate = new Gate(n);
  let failures = 0;
  let fatal: Fatal | undefined;
  await Promise.all(
    items.map((item) =>
      gate.run(async () => {
        if (fatal) return;
        try {
          await job(item);
        } catch (e) {
          if (e instanceof Fatal) fatal = e;
          failures++;
          console.log(`FAILED ${name(item)}: ${String((e as Error)?.stack ?? e).slice(0, 1200)}`);
        }
      }),
    ),
  );
  if (fatal) throw fatal;
  if (failures) console.log(`${failures} failed; rerun to retry them`);
  return failures;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// --- spend -------------------------------------------------------------------------------------------------------

const LEDGER = join(BENCH, 'spend.jsonl');

export function spent(): number {
  if (!existsSync(LEDGER)) return 0;
  let total = 0;
  for (const line of readFileSync(LEDGER, 'utf8').split('\n')) if (line) total += JSON.parse(line).usd;
  return total;
}

export function charge(purpose: string, usd: number): void {
  mkdirSync(BENCH, { recursive: true });
  appendFileSync(LEDGER, JSON.stringify({ at: new Date().toISOString(), purpose, usd }) + '\n');
}

// --- the answering and judging model -----------------------------------------------------------------------------

export function cost(usage: any): number {
  const details = usage.input_tokens_details ?? {};
  const read = details.cached_tokens ?? 0;
  const write = details.cache_write_tokens ?? 0;
  const fresh = (usage.input_tokens ?? 0) - read - write;
  const input = fresh * PRICE.input + write * PRICE.cache_write + read * PRICE.cache_read;
  return (input + (usage.output_tokens ?? 0) * PRICE.output) / 1e6;
}

export interface AskOptions {
  purpose: string;
  schema?: object;
  effort?: 'low' | 'medium' | 'high';
  cacheKey?: string;
  maxOutput?: number;
  tools?: object[];
  /** `none` makes the model answer with what it has. */
  toolChoice?: 'auto' | 'none';
  /** Raw input items, for a conversation that carries tool calls; replaces `messages`. */
  input?: object[];
}

export interface Asked {
  text: string;
  json?: any;
  usage: any;
  usd: number;
  output: any[];
}

export class Model {
  private gate: Gate;
  private key = env('OPENAI_API_KEY');
  constructor(parallel = 6) {
    this.gate = new Gate(parallel);
  }

  async ask(messages: [string, string][], o: AskOptions): Promise<Asked> {
    const body: any = {
      model: MODEL,
      input: o.input ?? messages.map(([role, content]) => ({ role, content })),
      reasoning: { effort: o.effort ?? 'medium' },
      store: false,
      max_output_tokens: o.maxOutput ?? 16_000,
    };
    if (o.cacheKey) body.prompt_cache_key = o.cacheKey;
    if (o.schema) body.text = { format: { type: 'json_schema', name: 'out', schema: o.schema, strict: true } };
    if (o.tools) {
      body.tools = o.tools;
      body.tool_choice = o.toolChoice ?? 'auto';
      body.include = ['reasoning.encrypted_content'];
    }
    let error = 'no attempt';
    for (let attempt = 0; attempt < 7; attempt++) {
      if (spent() >= SPEND_CAP_USD) throw new Fatal(`spend cap of $${SPEND_CAP_USD} reached`);
      const done = await this.gate.run(async (): Promise<Asked | undefined> => {
        let r: Response;
        try {
          r = await fetch('https://api.openai.com/v1/responses', {
            method: 'POST',
            headers: { authorization: `Bearer ${this.key}`, 'content-type': 'application/json' },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(900_000),
          });
        } catch (e) {
          error = String(e);
          return undefined;
        }
        const raw = await r.text();
        if (r.status === 200) {
          const data = JSON.parse(raw);
          const output: any[] = data.output ?? [];
          const text = output
            .filter((i) => i.type === 'message')
            .flatMap((i) => i.content ?? [])
            .map((p: any) => p.text ?? '')
            .join('');
          const called = output.some((i) => i.type === 'function_call');
          if (data.usage) charge(o.purpose, cost(data.usage));
          if (data.status === 'completed' && (text || called)) {
            const json = o.schema && text ? JSON.parse(text) : undefined;
            return { text, json, usage: data.usage, usd: cost(data.usage), output };
          }
          error = `status ${data.status}: ${JSON.stringify(data.incomplete_details)}`;
        } else if ([401, 402, 403].includes(r.status)) {
          throw new Fatal(`OpenAI refused the key: ${raw.slice(0, 300)}`);
        } else {
          error = `HTTP ${r.status}: ${raw.slice(0, 300)}`;
          if (r.status === 400) throw new Error(error);
        }
        return undefined;
      });
      if (done) return done;
      await sleep(Math.min(120_000, 5000 * 2 ** attempt));
    }
    throw new Error(error);
  }
}

// --- small statistics --------------------------------------------------------------------------------------------

export const mean = (xs: number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
export function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
}

/** A seeded generator (mulberry32): the same shuffle and the same bootstrap on every run. */
export function rng(seed: string): () => number {
  let a = parseInt(sha(seed).slice(0, 8), 16);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The mean of paired differences and its 95% bootstrap interval. */
export function interval(diffs: number[], digits = 2): string {
  if (!diffs.length) return '–';
  const next = rng('bootstrap');
  const means: number[] = [];
  for (let i = 0; i < 2000; i++) means.push(mean(diffs.map(() => diffs[Math.floor(next() * diffs.length)])));
  means.sort((a, b) => a - b);
  const f = (x: number) => (x >= 0 ? '+' : '') + x.toFixed(digits);
  return `${f(mean(diffs))} [${f(means[50])}, ${f(means[1949])}]`;
}

// --- the questions' writer ---------------------------------------------------------------------------------------

/** The history in three parts by size, for the questions' writer to spread them (the replay bench's `parts`). */
export function parts(messages: Message[]): string {
  const total = messages.reduce((n, m) => n + tokens(m), 0);
  const out: Message[][] = [[], [], []];
  let part = 0, acc = 0;
  for (const m of messages) {
    if (acc > (total * (part + 1)) / 3 && part < 2) part++;
    out[part].push(m);
    acc += tokens(m);
  }
  return out.map((ms, n) => `<part_${n + 1}>\n${rendered(ms)}\n</part_${n + 1}>`).join('\n\n');
}

export const QUESTIONS = {
  type: 'object', additionalProperties: false, required: ['questions'],
  properties: { questions: { type: 'array', items: {
    type: 'object', additionalProperties: false, required: ['question', 'answer', 'part', 'kind'],
    properties: { question: { type: 'string' }, answer: { type: 'string' }, part: { type: 'integer', enum: [1, 2, 3] }, kind: { type: 'string' } },
  } } },
};
