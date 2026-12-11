#!/usr/bin/env node
/** drex-compact for agents that run commands: the hooks Claude Code and Codex call around their own compaction, and
 * `recall` for the agent to get back what the compaction dropped.
 *
 *   drex-compact hook <claude-code|codex>          reads the hook's JSON from stdin
 *   drex-compact recall --session <id> "question"…  prints the passages of the earlier session that answer
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { drexFromEnv, evidence, home, writeArchive } from '../src/compact.ts';
import { fromClaude, type Transcript } from '../src/hosts/claude.ts';
import { fromCodex } from '../src/hosts/codex.ts';
import { rendered } from '../src/messages.ts';
import { recall } from '../src/recall.ts';

const AGENTS: Record<string, (records: any[]) => Transcript> = { 'claude-code': fromClaude, codex: fromCodex };
/** What each host lets a hook add to the context after a compaction, in characters, left a margin. */
const ROOM: Record<string, number> = { 'claude-code': 8_500, codex: 12_000 };

const records = (path: string): any[] =>
  readFileSync(path, 'utf8').split('\n').flatMap((l) => {
    try {
      return l.trim() ? [JSON.parse(l)] : [];
    } catch {
      return [];
    }
  });
const statePath = (session: string): string => join(home(), 'state', `${session.replace(/[^\w.-]/g, '_')}.json`);
const self = `node ${JSON.stringify(process.argv[1])}`;

interface State {
  agent: string;
  transcript: string;
  /** What was put in the agent's context after the last compaction. */
  evidence: string;
  archive: string;
}

async function hook(agent: string): Promise<void> {
  const read = AGENTS[agent];
  if (!read) throw new Error(`unknown agent ${agent}: one of ${Object.keys(AGENTS).join(', ')}`);
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const session: string = input.session_id;
  if (input.hook_event_name === 'PreCompact') {
    // Nothing is printed here: Claude Code would take it for instructions on how to write its summary.
    const drex = drexFromEnv(agent);
    if (!drex || !input.transcript_path || !existsSync(input.transcript_path)) return;
    const { messages, since } = read(records(input.transcript_path));
    const archive = writeArchive(session, messages);
    const state: State = { agent, transcript: input.transcript_path, evidence: '', archive };
    mkdirSync(join(home(), 'state'), { recursive: true });
    writeFileSync(statePath(session), JSON.stringify(state)); // recall works from here on, whatever Drex answers
    const head = `After this compaction, drex-compact kept the whole earlier session in an archive: ${archive}\n` +
      `To get an exact name, value, piece of code or output back, run: ${self} recall --session ${session} "your question"\n`;
    const found = await evidence(messages, drex, { chars: ROOM[agent] - head.length - 200, since });
    state.evidence = head + (found.text ? `\nThe parts of the earlier session most likely to be needed again, word for word (picked by Drex):\n\n${found.text}` : '');
    writeFileSync(statePath(session), JSON.stringify(state));
  } else if (input.hook_event_name === 'SessionStart' && input.source === 'compact' && existsSync(statePath(session))) {
    const state: State = JSON.parse(readFileSync(statePath(session), 'utf8'));
    if (state.evidence) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: state.evidence } }));
  }
}

async function recalled(args: string[]): Promise<void> {
  const at = args.indexOf('--session');
  const session = at >= 0 ? args[at + 1] : undefined;
  const questions = args.filter((a, n) => !(at >= 0 && (n === at || n === at + 1)));
  if (!session || !questions.length) throw new Error('usage: drex-compact recall --session <id> "question" ["question" …]');
  if (!existsSync(statePath(session))) throw new Error(`no compaction of session ${session} is recorded: nothing was cut from it`);
  const state: State = JSON.parse(readFileSync(statePath(session), 'utf8'));
  const drex = drexFromEnv(state.agent);
  if (!drex) throw new Error(`DREX_API_KEY is not set. The archive can be read by line number: ${state.archive}`);
  const { messages, since } = AGENTS[state.agent](records(state.transcript));
  writeArchive(session, messages);
  // What the agent still holds: what it was handed after the compaction, and all that came since.
  const have = state.evidence + '\n' + rendered(messages.slice(since));
  const r = await recall(messages, drex, questions.slice(0, 10), { budget: Math.min(10_000, 1000 * questions.length), have });
  console.log(r.text || 'The archive holds nothing more that answers these.');
}

const [command, ...rest] = process.argv.slice(2);
try {
  if (command === 'hook') await hook(rest[0]);
  else if (command === 'recall') await recalled(rest);
  else {
    console.error('usage: drex-compact hook <claude-code|codex> | drex-compact recall --session <id> "question"…');
    process.exitCode = 2;
  }
} catch (error) {
  // A hook that fails must not stop the agent's own compaction: say why on stderr and leave quietly.
  console.error(`drex-compact: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = command === 'hook' ? 0 : 1;
}
