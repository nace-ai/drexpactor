#!/usr/bin/env node
/** drex-compact for agents that run commands: the hook Claude Code and Codex call around their own compaction, and
 * `recall` for the agent to get back what the compaction dropped.
 *
 *   drex-compact hook                               reads the hook's JSON from stdin
 *   drex-compact recall --session <id> "question"…  prints the passages of the earlier session that answer
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { drexFromEnv, evidence, home, keep, writeArchive } from './compact.ts';
import { fromClaude, type Transcript } from './hosts/claude.ts';
import { fromCodex } from './hosts/codex.ts';
import { rendered } from './messages.ts';
import { recall } from './recall.ts';

const AGENTS: Record<string, (records: any[]) => Transcript> = { 'claude-code': fromClaude, codex: fromCodex };
/** Both hosts call the same hook; a Codex rollout opens with its `session_meta` record. */
const agentOf = (records: any[]): string => (records.some((r) => r.type === 'session_meta') ? 'codex' : 'claude-code');
/** What a hook may add to the context after a compaction, in bytes: Claude Code takes 10,000 characters, and
 * Codex about 2,500 tokens before it hands the agent a preview instead. */
const ROOM = 8_500;

const records = (path: string): any[] =>
  readFileSync(path, 'utf8').split('\n').flatMap((l) => {
    try {
      return l.trim() ? [JSON.parse(l)] : [];
    } catch {
      return [];
    }
  });
const statePath = (session: string): string => join(home(), 'state', `${session.replace(/[^\w.-]/g, '_')}.json`);
/** The command as the agent can run it: Claude Code puts a plugin's `bin/` on its shell's PATH, Codex does not. */
const self = (agent: string): string =>
  agent === 'claude-code' && process.env.CLAUDE_PLUGIN_ROOT ? 'drex-compact' : JSON.stringify(join(fileURLToPath(new URL('..', import.meta.url)), 'bin', 'drex-compact'));

interface State {
  agent: string;
  transcript: string;
  /** What was put in the agent's context after the last compaction. */
  evidence: string;
  archive: string;
}

async function hook(): Promise<void> {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const session: string = input.session_id;
  if (input.hook_event_name === 'PreCompact') {
    // Nothing is printed here: Claude Code would take it for instructions on how to write its summary.
    if (!input.transcript_path || !existsSync(input.transcript_path)) return;
    const lines = records(input.transcript_path);
    const agent = agentOf(lines);
    const drex = drexFromEnv(agent);
    if (!drex) return;
    const { messages, since } = AGENTS[agent](lines);
    const archive = writeArchive(session, messages);
    const head = `After this compaction, drex-compact kept the whole earlier session in an archive: ${archive}\n` +
      `To get an exact name, value, piece of code or output back, run: ${self(agent)} recall --session ${session} "your question"\n`;
    const state: State = { agent, transcript: input.transcript_path, evidence: head, archive };
    keep(statePath(session), JSON.stringify(state)); // the agent is told of recall whatever Drex answers next
    const found = await evidence(messages, drex, { chars: ROOM - head.length - 200, since });
    if (!found.text) return;
    state.evidence += `\nThe parts of the earlier session most likely to be needed again, word for word (picked by Drex):\n\n${found.text}`;
    keep(statePath(session), JSON.stringify(state));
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
  // What the agent still holds: what it was handed after the compaction, and all that came since.
  const have = state.evidence + '\n' + rendered(messages.slice(since));
  const r = await recall(messages, drex, questions.slice(0, 10), { budget: Math.min(10_000, 1000 * questions.length), have });
  console.log(r.text || 'The archive holds nothing more that answers these.');
}

const [command, ...rest] = process.argv.slice(2);
try {
  if (command === 'hook') await hook();
  else if (command === 'recall') await recalled(rest);
  else {
    console.error('usage: drex-compact hook | drex-compact recall --session <id> "question"…');
    process.exitCode = 2;
  }
} catch (error) {
  // A hook that fails must not stop the agent's own compaction: say why on stderr and leave quietly.
  console.error(`drex-compact: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = command === 'hook' ? 0 : 1;
}
