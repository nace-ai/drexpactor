/** The settings a user tunes compaction with, and the line that says why one ran. */

/** Drex reads about 260K tokens in one request; a session cut here is judged whole. */
const AT = 180_000;
/** The held-out runs' larger budget. */
const KEEP = 0.35;

interface Read {
  value: number;
  percent?: boolean;
  /** What to tell the user when what they set is not used. */
  wrong?: string;
}

function readAt(): Read {
  const raw = process.env.DREXPACTOR_AT;
  if (raw === undefined) return { value: AT };
  const percent = /^\s*(\d+(?:\.\d+)?)\s*%\s*$/.exec(raw);
  const n = percent ? Number(percent[1]) / 100 : Number(raw);
  if (n === 0 || (percent ? n <= 1 : n >= 1 && Number.isFinite(n))) return { value: n, percent: Boolean(percent) };
  const meant = n > 0 && n < 1 ? `${+(n * 100).toFixed(2)}%` : '40%';
  return { value: AT, wrong: `DREXPACTOR_AT="${raw}" is not valid, so the default ${AT} is used. Use a token count like 300000 or a percentage like ${meant}.` };
}

function readKeep(): Read {
  const raw = process.env.DREXPACTOR_KEEP;
  if (raw === undefined) return { value: KEEP };
  const n = Number(raw);
  if (n >= 0 && n <= 1) return { value: n };
  return { value: KEEP, wrong: `DREXPACTOR_KEEP="${raw}" is not valid, so the default ${KEEP} is used. Use a share from 0 to 1, like ${KEEP}.` };
}

/** What to tell the user about settings that are not used as they wrote them. */
export const wrongSettings = (): string[] => [readAt(), readKeep()].flatMap((r) => r.wrong ?? []);

/** The context tokens `DREXPACTOR_AT` compacts at on a model with this window, 0 for never, and the setting as it is
 * written. A percentage is never less than the default: on a small window the system prompt and tools alone could
 * keep the context over it, and every turn would compact again. */
export function compactAt(window: number): { tokens: number; by: string } {
  const { value, percent, wrong } = readAt();
  if (wrong || process.env.DREXPACTOR_AT === undefined) return { tokens: AT, by: `DREXPACTOR_AT=${AT}, the default` };
  const by = `DREXPACTOR_AT=${process.env.DREXPACTOR_AT.trim()}`;
  if (!percent || !value) return { tokens: value, by };
  return value * window < AT ? { tokens: AT, by: `${by}, minimum ${AT}` } : { tokens: value * window, by };
}

/** The tokens a compaction may keep. */
export const budget = (window: number): number => readKeep().value * Math.min(window, compactAt(window).tokens || window);

const short = (n: number): string => (n < 999_500 ? `${Math.round(n / 1000)}K` : `${+(n / 1e6).toFixed(1)}M`);
export const reason = (size: number, window: number, by: string): string =>
  `Compacted at ${short(size)} tokens, ${Math.round((100 * size) / window)}% of the ${short(window)} window (${by})`;
