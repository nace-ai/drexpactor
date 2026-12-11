/** A free proxy for the questions: does a context still hold the exact names and values of their answers? */
import type { Case } from './lib.ts';

const STOP = new Set('because should would could their there which about after before being these those through between while where other under again further without against during'.split(' '));

/** The exact names and values in a reference answer: what a context must still hold for the answer to be findable. */
export function keyTerms(answer: string): string[] {
  const words = answer.match(/[A-Za-z0-9_./:@#~$-]{3,}/g) ?? [];
  const clean = words.map((w) => w.replace(/^[.:,;'"`()-]+|[.:,;'"`()-]+$/g, '')).filter((w) => w.length >= 3);
  const exact = clean.filter((w) => /[0-9_./:@#~$]|.-.|[a-z][A-Z]|^[A-Z]{2,}/.test(w));
  const terms = exact.length ? exact : clean.filter((w) => w.length >= 6 && !STOP.has(w.toLowerCase()));
  return [...new Set(terms.map((w) => w.toLowerCase()))];
}

/** Per question, the share of its answer's key terms the context still holds. */
export function retention(c: Case, context: string): number[] {
  const hay = context.toLowerCase();
  return c.questions.map((q) => {
    const terms = keyTerms(q.answer);
    return terms.length ? terms.filter((t) => hay.includes(t)).length / terms.length : 1;
  });
}

