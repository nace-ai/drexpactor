<p align="center">
  <a href="https://nace.ai"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/nace-logo-white.svg"><img src="docs/assets/nace-logo-black.svg" alt="Nace" height="40"></picture></a>
</p>

<h1 align="center">drex-compact</h1>

<p align="center"><b>Compaction that cuts instead of summarising, and gives back what it cut.</b></p>

<p align="center">
  <a href="https://github.com/nace-ai/drex-compact/actions/workflows/ci.yml"><img src="https://img.shields.io/badge/tests-GitHub_Actions-2088FF" alt="Tests"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT license"></a>
</p>

When a coding agent fills its context, it writes itself a summary and carries on from that. The summary takes a
model call, and whatever it left out is gone. drex-compact makes two decisions instead, both by
[Drex](https://console.nace.ai/docs), Nace's decision model:

- **What stays.** Drex reads the whole session in one request and judges every tool output, piece by piece: needed
  again, or not. The session is cut to the size you set. Nothing is rewritten, so what stays is word for word.
  It takes 3 to 4 seconds and about $0.004.
- **What comes back.** Everything cut stays in an archive on your disk. The agent asks a plain question
  (`recall`), Drex reads the whole session again with that question in hand, and returns the passages that answer
  it.

It runs in **pi**, **Claude Code** and **Codex**.

[Quick start](#quick-start) · [What it scores](#what-it-scores) · [Your own sessions](#test-it-on-your-own-sessions) ·
[How it works](#how-it-works) · [Settings](#settings) · [Limits](#limits) · [Support](#support)

## Quick start

Get a key: sign in at https://console.nace.ai/dashboard and create one under **API Keys**. New accounts start with
a $5 credit, about a thousand compactions or recalls of a 120K-token session.

```sh
export DREX_API_KEY=...   # in the shell your agent starts from
```

You need Node 22.18 or newer. Then, for your agent:

**pi**

```sh
pi install git:github.com/nace-ai/drex-compact
```

**Claude Code**

```sh
claude plugin marketplace add nace-ai/drex-compact
claude plugin install drex-compact@drex-compact
```

**Codex**

```sh
codex plugin marketplace add nace-ai/drex-compact
codex plugin add drex-compact@drex-compact
```

Then open `/hooks` in Codex and trust the two drex-compact hooks. Codex's sandbox blocks the network by default,
and `recall` calls Drex: allow it once when Codex asks, or set `network_access = true` under
`[sandbox_workspace_write]` in `~/.codex/config.toml`.

There is nothing else to set up. Work as usual; the next compaction is Drex's.

## What it scores

Measured on real coding sessions that were held out while the method was tuned: 80 in all (Intern, Claude Code and
pi), of which the 50 from Intern, Nace's agent, have the agent's own LLM summary to compare with. Each session is
cut where the user is about to write, compacted, and the agent is asked 10 questions about the session that the
full context answers right. The sessions are private, so [what they are](#the-sessions-behind-the-numbers) is
described below, and the eval is here to [run on yours](#test-it-on-your-own-sessions). Every table and what was
not checked are in [REPORT.md](REPORT.md).

**The cut against keeping the newest turns**, on all 80 sessions:

| | questions still answered at 35% of the window | at 15% |
| --- | --- | --- |
| Keep the newest turns | 77% | 59% |
| **Drex's cut** | **90%** | **77%** |
| The whole session | 100% | 100% |

On the 30 Claude Code and pi sessions among them, the cut answers 93% and 83%, the newest turns 78% and 63%.

**The cut against a summary**, on those 50 sessions, compacted to 35% of the window:

| | questions still answered | cost of a compaction | time |
| --- | --- | --- | --- |
| Keep the newest turns | 76% | none | none |
| The agent's LLM summary | 86% | $0.20 | not recorded |
| **Drex's cut** | **88%** | **$0.004** | **3.3 s** |
| The whole session | 100% | | |

The cut and the summary are level (the difference is within the interval). The cut costs a fiftieth, and it keeps
the start of the session better: of questions about the oldest third, it answers 84% and the summary 70%.

**With recall**, same sessions, compacted hard to 15% of the window. The agent may look things up before it
answers:

| context | how it looks things up | questions answered | calls | tokens over all rounds |
| --- | --- | --- | --- | --- |
| Newest turns | grep and read over the old session | 93% | 3.9 | 81.0K |
| Newest turns | recall on word search | 93% | 3.5 | 83.9K |
| Newest turns | **recall on Drex** | 97% | 2.1 | 55.0K |
| **Drex's cut** | **recall on Drex** | **98%** | **1.7** | **47.0K** |

**In running agents.** One run each: a check that it works where it is installed, not a benchmark.

- **pi.** Six real sessions of 113K to 180K tokens were opened in pi, compacted by the extension in 3.3 to 5.8
  seconds, and asked their questions with `recall` as the only tool: 57 of 59 right at a 35% budget and 58 of 59 at
  15%. The eval, on the same sessions without recall, scores the cut 54 and 44 of 59. In a fresh task that outgrew
  its budget, the extension compacted between two turns in 1.2 seconds and the agent finished with every answer
  right.
- **Claude Code** (Sonnet). The agent read this repo's source, `/compact` ran, the files were taken away, and it
  was asked for seven exact values out of them. With drex-compact: 7 of 7, in 8 tool calls, 7 of them `recall`.
  Without: also 7 of 7, by grepping its own raw transcript, in 20 tool calls and almost four times the input
  tokens.
- **Codex.** The same task, with Codex compacting itself twice while it read. With drex-compact: 7 of 7, after one
  `recall` and one search of the archive. Without: 2 of 7, and "unknown" for the rest.

### The sessions behind the numbers

The sessions are our own working sessions on our own repositories, so they stay private. This is what they are
and how they became test cases.

- **100 cases from 81 sessions.** 70 cases from 51 sessions of Intern, Nace's coding agent, and 15 each from
  Claude Code and pi sessions on one developer's machine. Codex sessions were not among them.
- **Real work, not tasks written for a benchmark.** Each is a session a person ran to get something done. The
  history before the cut runs from 40K to 179K tokens (median 86K), with a median of 136 messages and 70 tool
  results. Tool outputs are three quarters of the characters.
- **One rule decides where a session is cut.** Before a message the user typed, with 40K to 180K tokens of history
  before it and the agent at work after it, and only in the part of the session that had never been compacted.
  Sessions are taken a project at a time in hash order, so none is picked by hand.
- **1,000 questions, ten a case, written by a model** (`gpt-6.1-sol`) that sees the history, the user's next
  message and what the session actually went on to do. It asks for what the later work relied on: the user's
  constraints, decisions and their reasons, approaches ruled out, exact names and values, errors and their causes.
  The questions fall evenly on the oldest, middle and newest third of the history. A question the whole session
  cannot answer is not scored (10 of the 800 held-out ones).
- **20 cases to tune on, 80 held out.** Wording and thresholds were set on 20 Intern cases, split off by whole
  session. The other 80 (50 Intern, 30 Claude Code and pi) were kept for the final tables.
- **The same model answers and grades.** It answers from the compacted context and is told to say so when the
  context does not tell it. A grader sees every method's answers for a case at once, unlabelled and shuffled.

What this leaves open: the questions are model-written and lean on exact names, the sessions come from one
team's work, and the summary it is compared with is one agent's. That is why the eval ships with the repo.

### Test it on your own sessions

Everything that made these numbers is in [`eval/`](eval/), and it runs on the sessions Claude Code, pi and Codex
have left on your machine. [eval/README.md](eval/README.md) is written for a coding agent to follow. Clone the
repo, start your agent in it and say:

> Read eval/README.md and run the eval on my sessions.

It lists the sessions it would use and what the run costs (about $1 a session on OpenAI, a few cents on Drex)
before anything leaves your machine. If your numbers differ from ours, we want to hear it in the
[Nace Discord](https://discord.com/invite/nace-ai).

## How it works

Drex takes a typed question and a state, and returns calibrated probabilities. It reads up to 262K tokens in one
request, so the state here is the session itself, outputs included, and the questions are about its pieces.

### In pi: the cut is the compaction

pi lets an extension supply the compaction, so drex-compact does:

1. Tool outputs and long tool inputs are split into pieces of about 2,000 characters. One Drex request asks of each
   piece whether the agent needs it again: needed, the gist is enough, or dead.
2. The budget (35% of the window by default) is spent on pieces in the order Drex ranks them. A piece that does not
   make it leaves a one-line note with its line numbers in the archive. Calls Drex finds dead go with their
   outputs. Your messages and the agent's own text stay.
3. The cut session replaces the old turns; the newest turns stay as pi keeps them.
4. The agent gets a `recall` tool: one to ten plain questions, answered with passages from the uncut session.

A later compaction does not ask again about what an earlier one cut. Past 180K tokens drex-compact compacts
between turns without waiting for the window to fill, because one Drex request reads about 260K tokens and current
windows are larger than that. If Drex cannot be reached, pi's own compaction runs.

### In Claude Code and Codex: beside the agent's own summary

These agents write their own summary and do not let a plugin replace it. drex-compact adds what a summary drops:

1. **Before the compaction** (`PreCompact` hook) the whole session is written to the archive, and Drex judges the
   part about to be summarised.
2. **After it** (`SessionStart` hook, on `compact`) the agent is handed the pieces Drex ranks highest, word for
   word, as far as the agent allows a hook to add (about 8,500 characters), and the `recall` command.
3. **When it needs more**, the agent runs `drex-compact recall --session <id> "its question"` in its shell.

### recall

```console
$ drex-compact recall --session <id> "How much may the eval spend before it stops?"
Recalled from the session archive for what is asked now, oldest first:

[output t14.1 of Read {"file_path": "…/eval/lib.ts"}, its lines 1–32; archive L2026–2057]
…
14	export const MODEL = 'gpt-6.1-sol';
15	const PRICE = { input: 2.0, cache_write: 2.5, cache_read: 0.1, output: 10.0 }; // $/M, as the replay bench priced it
16	export const SPEND_CAP_USD = Number(process.env.SPEND_CAP_USD ?? 300);
…
```

The output is trimmed here. The question does not name the constant; Drex returns the lines that define it. Each
passage names where it came from and its lines in the archive, so the agent can read further around it. What the
agent still holds is not returned again.

## Settings

| Variable | Default | What it does |
| --- | --- | --- |
| `DREX_API_KEY` | | Your key. Without it the agent compacts as it always did. |
| `DREX_COMPACT_KEEP` | `0.35` | pi: the share of the window the cut session may take. |
| `DREX_COMPACT_AT` | `180000` | pi: compact between turns once the context reaches this many tokens. `0` leaves the moment to pi. |
| `DREX_COMPACT_HOME` | `~/.drex-compact` | Where archives are kept. Files are readable by you only. |

## What it costs, and what leaves your machine

Drex is $0.04 per million input tokens. A compaction sends the session once: $0.004 to $0.008 for a 100K to 200K
token session. A recall sends it again, for the same price.

The session text goes to Nace's API (`console.nace.ai`) for each of those requests, images excluded. Archives are
written to `DREX_COMPACT_HOME` on your machine and nowhere else; delete the folder whenever you like.

## Limits

- **Claude Code and Codex keep their own summary.** drex-compact adds to it; it does not make their compaction
  cheaper or faster. Only in pi does the cut replace the summary.
- **Compact late.** Cutting an already cut session a second time cost one to three points in the eval. Recall
  covers what a cut drops; it does not make cutting often free.
- **A session longer than one Drex request** (262K tokens) is read in consecutive stretches, each judged without
  the others.
- **No Windows yet.** The command is a POSIX shell script.
- Codex says its session file format may change. A record drex-compact does not know is skipped.

## Development

```sh
npm test                      # the three adapters against a stub Drex; no key, no network
node eval/run.ts report ...   # the replay eval on your own sessions; see eval/README.md
node eval/live.ts task        # pi, compacting mid-task, over RPC
node eval/hosts.ts claude     # the hooks and recall in a running Claude Code; `codex` for Codex
```

There is no build step: Node runs the TypeScript as it is.

## Support

For questions or support, reach out in the Nace Discord: https://discord.com/invite/nace-ai

## License

[MIT](LICENSE)
