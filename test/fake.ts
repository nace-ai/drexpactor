/** A Drex for tests, over HTTP: it needs a piece when its text says LIVE, and says a piece answers the first question
 * asked when it says DEAD. Every request it gets is kept in `seen`. */
import { createServer } from 'node:http';

export interface Seen {
  headers: Record<string, string | string[] | undefined>;
  ids: string[];
  state: string;
}

export async function fakeDrex(): Promise<{ url: string; seen: Seen[]; close: () => void }> {
  const seen: Seen[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const { state, questions } = JSON.parse(body);
      seen.push({ headers: req.headers, ids: Object.keys(questions), state });
      const answers = Object.fromEntries(
        Object.entries(questions).map(([id, q]: [string, any]) => {
          const text = (state.split(`[part ${id}]\n`)[1] ?? state.split(`[output ${id.split('.')[0]}]\n`)[1] ?? '').split('\n[')[0];
          const probabilities = q.criteria.q1 ? (text.includes('DEAD') ? { q1: 0.9, none: 0.1 } : { q1: 0.01, none: 0.99 }) : text.includes('LIVE') ? { needed: 0.9, gist: 0.05, dead: 0.05 } : { needed: 0.02, gist: 0.08, dead: 0.9 };
          return [id, { type: 'choice', choice: 'x', probabilities }];
        }),
      );
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ answers, usage: { input_tokens: 1000 } }));
    });
  });
  await new Promise<void>((go) => server.listen(0, '127.0.0.1', go));
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, seen, close: () => server.close() };
}
