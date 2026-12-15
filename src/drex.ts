/** Drex over `/v1/systemone`: one state, many questions, calibrated probabilities back. */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export type Question =
  | { type: 'noul'; instructions: string }
  | { type: 'choice'; instructions: string; criteria: Record<string, string> }
  | { type: 'score'; instructions: string; criteria: string[] };

export interface ChoiceAnswer {
  type: 'choice';
  choice: string;
  probabilities: Record<string, number>;
}
export interface NoulAnswer {
  type: 'noul';
  noul: number;
}
export type Answer = ChoiceAnswer | NoulAnswer | { type: 'score'; score: number };

const manifest = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8'));
/** Who asks, as Drex's traffic page records it: the package's own name, without its npm scope (Drex keeps what is
 * before the first slash), and its version. */
export const CLIENT = `${manifest.name.replace(/^@[^/]+\//, '')}/${manifest.version}`;
export const MAX_QUESTIONS = 512;
/** drex-max-v1.2 takes 262,144 tokens a request, state and questions together. */
export const MAX_REQUEST_TOKENS = 262_144;
/** A cautious count of Drex's tokens: it reported 3.3 to 3.6 characters a token on real sessions. */
export const drexTokens = (chars: number): number => chars / 3.0;
const USD_PER_TOKEN = 0.04 / 1e6;
const RETRIED = new Set([408, 429, 500, 502, 503, 529]);

export class DrexError extends Error {}

export interface DrexOptions {
  apiKey: string;
  baseUrl?: string;
  model?: string;
  fetch?: typeof fetch;
  /** Requests in flight at once; a paid account allows 16. */
  parallel?: number;
  /** The coding agent the caller runs in (`pi`), sent as `X-Nace-Agent`. */
  agent?: string;
  /** Tries before a request that cannot get through is given up; an agent waiting on a compaction wants fewer. */
  attempts?: number;
}

/** Drex takes a state that holds a data URL (`data:image/png;base64,…`) for media and refuses the whole request.
 * Sessions quote such URLs in tool outputs, so in what Drex reads their colon is set apart. */
export const readable = (state: string): string => state.replace(/data:(?=[a-z]+\/[\w.+-]*[;,])/gi, 'data :');

export class Drex {
  usage = { requests: 0, inputTokens: 0, usd: 0, seconds: 0 };
  private url: string;
  private inFlight = 0;
  private waiting: (() => void)[] = [];
  private o: DrexOptions;

  constructor(o: DrexOptions) {
    this.o = o;
    this.url = (o.baseUrl ?? 'https://console.nace.ai').replace(/\/+$/, '').replace(/\/v1(\/systemone)?$/, '') + '/v1/systemone';
  }

  /** Every question answered about the one state, in as many requests as the limits need, side by side. */
  async ask(given: string | object, questions: Record<string, Question>): Promise<Record<string, Answer>> {
    const state = typeof given === 'string' ? readable(given) : JSON.parse(readable(JSON.stringify(given)));
    const stateTokens = drexTokens((typeof state === 'string' ? state : JSON.stringify(state)).length);
    const batches: [string, Question][][] = [[]];
    let size = stateTokens;
    for (const entry of Object.entries(questions)) {
      const q = drexTokens(JSON.stringify(entry[1]).length) + 8;
      const last = batches[batches.length - 1];
      if (last.length && (last.length >= MAX_QUESTIONS || size + q > MAX_REQUEST_TOKENS * 0.97)) {
        batches.push([]);
        size = stateTokens;
      }
      batches[batches.length - 1].push(entry);
      size += q;
    }
    if (stateTokens + 200 > MAX_REQUEST_TOKENS * 0.97) throw new DrexError(`state of about ${Math.round(stateTokens)} tokens is over Drex's request limit`);
    const answered = await Promise.all(batches.filter((b) => b.length).map((b) => this.request(state, Object.fromEntries(b))));
    return Object.assign({}, ...answered);
  }

  private async request(state: string | object, questions: Record<string, Question>): Promise<Record<string, Answer>> {
    if (this.inFlight >= (this.o.parallel ?? 8)) await new Promise<void>((go) => this.waiting.push(go));
    this.inFlight++;
    const started = performance.now();
    try {
      let error = 'no attempt';
      for (let attempt = 0; attempt < (this.o.attempts ?? 5); attempt++) {
        let r: Response;
        try {
          r = await (this.o.fetch ?? fetch)(this.url, {
            method: 'POST',
            headers: {
              authorization: `Bearer ${this.o.apiKey}`,
              'content-type': 'application/json',
              'x-nace-client': CLIENT,
              'user-agent': CLIENT,
              ...(this.o.agent ? { 'x-nace-agent': this.o.agent } : {}),
            },
            body: JSON.stringify({ model: this.o.model ?? 'drex-latest', state, questions }),
            signal: AbortSignal.timeout(70_000),
          });
        } catch (e) {
          error = String(e);
          await new Promise((go) => setTimeout(go, 1000 * 2 ** attempt));
          continue;
        }
        const raw = await r.text();
        if (r.ok) {
          const data = JSON.parse(raw);
          const missing = Object.keys(questions).filter((k) => !data.answers?.[k]);
          if (missing.length) throw new DrexError(`Drex left ${missing.length} questions unanswered`);
          this.usage.requests++;
          this.usage.inputTokens += data.usage?.input_tokens ?? 0;
          this.usage.usd += (data.usage?.input_tokens ?? 0) * USD_PER_TOKEN;
          return data.answers;
        }
        error = `Drex ${r.status}: ${raw.slice(0, 300)}`;
        if (!RETRIED.has(r.status)) throw new DrexError(error);
        const wait = Number(r.headers.get('retry-after-ms')) || 1000 * 2 ** attempt;
        await new Promise((go) => setTimeout(go, wait));
      }
      throw new DrexError(error);
    } finally {
      this.usage.seconds += (performance.now() - started) / 1000;
      this.inFlight--;
      this.waiting.shift()?.();
    }
  }
}
