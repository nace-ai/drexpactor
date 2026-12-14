<a href="https://nace.ai"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/drexpactor-hero-dark.gif">
  <img src="docs/assets/drexpactor-hero-light.gif" alt="Drexpactor, by Nace.AI: compaction with teeth. It cuts; it doesn't summarise. A coding session fills 180K tokens of a 200K context window, one tool call at a time. Drex, a pixel T-rex, reads all of it in one request and marks every piece needed, gist or dead. Then it runs along the session: it hops over what is needed, which stays word for word, bites the gist outputs down to their head, and eats the dead tool calls whole. Each cut leaves a short note with its lines in the archive, and the archive on disk keeps the whole session. The session closes up to 67K tokens, under the 35% budget. Then the agent asks recall where MAX_RETRY is set, and Drex fetches that passage back out of the archive and drops it into the session. The session is scripted; the time, cost and scores are measured: on 80 held-out sessions at a 35% budget, 90% of questions still answered against 77% for keeping the newest turns, at $0.004 and 3.3 s a compaction.">
</picture></a>

<p>
  <a href="https://github.com/nace-ai/drexpactor/actions/workflows/ci.yml"><img src="https://img.shields.io/badge/tests-GitHub_Actions-2088FF" alt="Tests"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT license"></a>
  <a href="https://discord.com/invite/nace-ai"><img src="https://img.shields.io/badge/Discord-join_the_chat-5865F2?logo=discord&logoColor=white" alt="Nace on Discord"></a>
  <a href="https://x.com/NaceAI"><img src="https://img.shields.io/badge/X-%40NaceAI-000000?logo=x&logoColor=white" alt="Nace on X: @NaceAI"></a>
  <a href="https://www.linkedin.com/company/nace-ai/"><img src="https://img.shields.io/badge/LinkedIn-Nace.AI-0A66C2?logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCI%2BPHBhdGggZmlsbD0iI2ZmZiIgZD0iTTIwLjQ0NyAyMC40NTJoLTMuNTU0di01LjU2OWMwLTEuMzI4LS4wMjctMy4wMzctMS44NTItMy4wMzctMS44NTMgMC0yLjEzNiAxLjQ0NS0yLjEzNiAyLjkzOXY1LjY2N0g5LjM1MVY5aDMuNDE0djEuNTYxaC4wNDZjLjQ3Ny0uOSAxLjYzNy0xLjg1IDMuMzctMS44NSAzLjYwMSAwIDQuMjY3IDIuMzcgNC4yNjcgNC44OTJ2NC44OTJ6TTUuMzM3IDcuNDMzYTIuMDYyIDIuMDYyIDAgMSAxIDAtNC4xMjUgMi4wNjIgMi4wNjIgMCAwIDEgMCA0LjEyNXptMS43ODIgMTMuMDE5SDMuNTU1VjloMy41NjR2MTEuNDUyek0yMi4yMjUgMEgxLjc3MUMuNzkyIDAgMCAuNzc0IDAgMS43Mjl2MjAuNTQyQzAgMjMuMjI3Ljc5MiAyNCAxLjc3MSAyNGgyMC40NTFDMjMuMiAyNCAyNCAyMy4yMjcgMjQgMjIuMjcxVjEuNzI5QzI0IC43NzQgMjMuMiAwIDIyLjIyMiAwaC4wMDN6Ii8%2BPC9zdmc%2BCg%3D%3D" alt="Nace on LinkedIn"></a>
</p>

[Feed it](#-feed-it) · [What survives](#-what-survives) · [Your own sessions](#feed-it-your-own-sessions) ·
[How it bites](#-how-it-bites) · [Settings](#settings) · [Where it doesn't bite](#where-it-doesnt-bite) ·
[Support and community](#support-and-community)

When a coding agent fills its context, it writes itself a summary and carries on from that. The summary is a model
call, and whatever it left out is gone for good.

**Drexpactor doesn't summarise. It bites.** It makes two decisions instead, both by
[Drex](https://console.nace.ai/docs), Nace's decision model:

- **What stays.** Drex reads the whole session in one request and judges every tool output, piece by piece: needed
  again, the gist is enough, or dead. The dead is eaten and the session is cut to the size you set. Nothing is
  rewritten, so what stays is word for word. It takes 3 to 4 seconds and about $0.004.
- **What comes back.** Everything cut stays in an archive on your disk. The agent asks a plain question
  (`recall`), Drex reads the whole session again with that question in hand, and returns the passages that answer
  it.

It hunts in **pi**, **Claude Code** and **Codex**.

> On 80 held-out sessions, at a third of the window, the agent still answers **90%** of what it knew. Keeping the
> newest turns, it answers 77%. Against Intern's own LLM summary, the cut is level, at **a fiftieth of the cost**.

## 🦖 Feed it

Get a key: sign in at https://console.nace.ai/dashboard and create one under **API Keys**. New accounts start with
a $5 credit, about a thousand compactions or recalls of a 120K-token session.

```sh
export DREX_API_KEY=...   # in the shell your agent starts from
```

You need Node 22.18 or newer. Then, for your agent:

**pi**

```sh
pi install git:github.com/nace-ai/drexpactor
```

**Claude Code**

```sh
claude plugin marketplace add nace-ai/drexpactor
claude plugin install drexpactor@drexpactor
```

**Codex**

```sh
codex plugin marketplace add nace-ai/drexpactor
codex plugin add drexpactor@drexpactor
```

Then open `/hooks` in Codex and trust the two Drexpactor hooks. Codex's sandbox blocks the network by default,
and `recall` calls Drex: allow it once when Codex asks, or set `network_access = true` under
`[sandbox_workspace_write]` in `~/.codex/config.toml`.

There is nothing else to set up. Work as usual; the next time the context fills, Drex eats first.

## 🦴 What survives

Measured on 80 real coding sessions (Intern, Claude Code and pi) that were held out while the method was tuned.
Each is cut where the user is about to write and compacted, and the agent is asked 10 questions about the session
that the whole session answers right. Every table and the limits are in [eval/RESULTS.md](eval/RESULTS.md).

**Against keeping the newest turns**, all 80 sessions:

| | questions still answered at 35% of the window | at 15% |
| --- | --- | --- |
| Keep the newest turns | 77% | 59% |
| **Drex's cut** | **90%** | **77%** |
| The whole session | 100% | 100% |

**Against the agent's own summary**, the 50 sessions from Intern, Nace's agent, at 35%:

| | questions still answered | cost of a compaction | time |
| --- | --- | --- | --- |
| Keep the newest turns | 76% | none | none |
| The agent's LLM summary | 86% | $0.20 | not recorded |
| **Drex's cut** | **88%** | **$0.004** | **3.3 s** |

The cut and the summary are level (the difference is within the interval). The cut costs a fiftieth, and it
remembers how the session started: of questions about the oldest third, it answers 84% and the summary 70%.

**With recall**, same sessions, compacted hard to 15%. The agent may look things up before it answers:

| context | how it looks things up | questions answered | calls | tokens over all rounds |
| --- | --- | --- | --- | --- |
| Newest turns | grep and read over the old session | 93% | 3.9 | 81.0K |
| Newest turns | recall on word search | 93% | 3.5 | 83.9K |
| Newest turns | **recall on Drex** | 97% | 2.1 | 55.0K |
| **Drex's cut** | **recall on Drex** | **98%** | **1.7** | **47.0K** |

**Against other approaches.** fast-jev-compaction on all 80 sessions, the other two on the 50 Intern sessions:

| approach | questions answered | Drex's cut |
| --- | --- | --- |
| [fast-jev-compaction](https://github.com/tamaratran/fast-jev-compaction) on Jev. It picks its own size: 5.7K tokens, 6% of the window. | 59% | 58% at that size. Given a budget: 77% at 15%, 90% at 35%. |
| [FreeHand](https://github.com/microsoft/FreeHand)-style self-edit: the agent rewrites its own transcript. Leaves 3.5K tokens; $0.23 and 51 s. | 79% | 88% at 35% (29.9K tokens); $0.004 and 3.3 s. |
| Start fresh with a pointer to the old session ([MemoryTax](https://zedongpeng.com/memorytax/)), searched with grep and read. | 94% in 3.9 lookups | 98% with recall, in 1.7. |

**In running agents.** One run each: a check that it works where it is installed, not a benchmark.

- **pi.** Six real sessions of 113K to 180K tokens, compacted by the extension in 3.3 to 5.8 seconds and asked
  their questions with `recall` as the only tool: 57 of 59 right at a 35% budget, 58 of 59 at 15%. In a fresh task
  that outgrew its budget, the extension compacted between two turns in 1.2 seconds and every answer was right.
- **Claude Code** (Sonnet). The agent read this repo's source, `/compact` ran, the files were taken away, and it
  was asked for seven exact values. With Drexpactor: 7 of 7 in 8 tool calls. Without: 7 of 7 in 20 tool calls,
  grepping its own transcript, at almost four times the input tokens.
- **Codex.** The same task, with Codex compacting itself twice. With Drexpactor: 7 of 7. Without: 2 of 7.

### The sessions behind the numbers

They are our own working sessions on our own repositories, so they stay private. What they are:

- **100 cases from 81 sessions**: 70 from Intern, 15 from Claude Code, 15 from pi. Real work, not tasks written
  for a benchmark. 40K to 179K tokens of history before the cut (median 86K), a median of 136 messages and 70 tool
  results. Tool outputs are three quarters of the characters.
- **One rule cuts every session**: before a message the user typed, with 40K to 180K tokens of history before it
  and the agent at work after it, in the part never compacted before. Sessions are taken in hash order, none by
  hand.
- **1,000 questions, ten a case, written by a model** that sees the history and what the session went on to do. It
  asks for what the later work relied on: constraints, decisions and their reasons, approaches ruled out, exact
  names and values, errors and their causes. They fall evenly on the oldest, middle and newest third.
- **20 cases to tune on, 80 held out** for the tables.

The questions are model-written and the sessions are one team's. That is why the eval ships with the repo.

### Feed it your own sessions

The eval is in [`eval/`](eval/), and it runs on the sessions Claude Code, pi and Codex have left on your machine.
fast-jev-compaction, FreeHand-style self-edit and the pointer are arms of it too, to run beside the cut.
[eval/README.md](eval/README.md) is written for a coding agent to follow. Clone the repo, start your agent in it
and say:

> Read eval/README.md and run the eval on my sessions.

It lists the sessions it would use and what the run costs (about $1 a session on OpenAI, a few cents on Drex)
before anything leaves your machine. If your numbers differ from ours, we want to hear it in the
[Nace Discord](https://discord.com/invite/nace-ai).

## 🦷 How it bites

Drex takes a typed question and a state, and returns calibrated probabilities. It reads up to 262K tokens in one
request, so the state here is the session itself, outputs included, and the questions are about its pieces.

### In pi: the cut is the compaction

pi lets an extension supply the compaction, so Drexpactor does:

1. Tool outputs and long tool inputs are split into pieces of about 2,000 characters. One Drex request asks of each
   piece whether the agent needs it again: needed, the gist is enough, or dead.
2. The budget (35% of the window by default) is spent on pieces in the order Drex ranks them. A piece that does not
   make it leaves a one-line note with its line numbers in the archive. Calls Drex finds dead go with their
   outputs. Your messages and the agent's own text stay.
3. The cut session replaces the old turns; the newest turns stay as pi keeps them.
4. The agent gets a `recall` tool: one to ten plain questions, answered with passages from the uncut session.

A later compaction does not ask again about what an earlier one cut. Past 180K tokens Drexpactor compacts between
turns without waiting for the window to fill, because one Drex request reads about 260K tokens and current windows
are larger than that. If Drex cannot be reached, pi's own compaction runs.

### In Claude Code and Codex: beside the agent's own summary

These agents write their own summary and do not let a plugin replace it. Drexpactor adds what a summary drops:

1. **Before the compaction** (`PreCompact` hook) the whole session is written to the archive, and Drex judges the
   part about to be summarised.
2. **After it** (`SessionStart` hook, on `compact`) the agent is handed the pieces Drex ranks highest, word for
   word, as far as the agent allows a hook to add (about 8,500 characters), and the `recall` command.
3. **When it needs more**, the agent runs `drexpactor recall --session <id> "its question"` in its shell.

### recall: fetch!

Drex ate it; ask and it brings it back.

```console
$ drexpactor recall --session <id> "How much may the eval spend before it stops?"
Recalled from the session archive for what is asked now, oldest first:

[output t13.1 of Read {"file_path": "…/eval/lib.ts"}, its lines 1–31; archive L1802–1832]
…
14	export const MODEL = process.env.EVAL_MODEL ?? 'gpt-6.1-sol';
15	const PRICE = { input: 2.0, cache_write: 2.5, cache_read: 0.1, output: 10.0 }; // $/M …
16	export const SPEND_CAP_USD = Number(process.env.SPEND_CAP_USD ?? 20);
…
```

The output is trimmed here. The question does not name the constant; Drex returns the lines that define it. Each
passage names where it came from and its lines in the archive, so the agent can read further around it. What the
agent still holds is not returned again.

## Settings

| Variable | Default | What it does |
| --- | --- | --- |
| `DREX_API_KEY` | | Your key. Without it the agent compacts as it always did. |
| `DREXPACTOR_KEEP` | `0.35` | pi: the share of the window the cut session may take. |
| `DREXPACTOR_AT` | `180000` | pi: compact between turns once the context reaches this many tokens. `0` leaves the moment to pi. |
| `DREXPACTOR_HOME` | `~/.drexpactor` | Where archives are kept. Files are readable by you only. |

## The bill, and what leaves your machine

Drex is $0.04 per million input tokens. A compaction sends the session once: $0.004 to $0.008 for a 100K to 200K
token session. A recall sends it again, for the same price.

The session text goes to Nace's API (`console.nace.ai`) for each of those requests, images excluded. Archives are
written to `DREXPACTOR_HOME` on your machine and nowhere else; delete the folder whenever you like.

## Where it doesn't bite

- **Claude Code and Codex keep their own summary.** Drexpactor adds to it; it does not make their compaction
  cheaper or faster. Only in pi does the cut replace the summary.
- **A session longer than one Drex request** (262K tokens) is read in consecutive stretches, each judged without
  the others.
- **No Windows yet.** The command is a POSIX shell script.
- Codex says its session file format may change. A record Drexpactor does not know is skipped.

## Development

```sh
npm test                      # the three adapters against a stub Drex; no key, no network
node eval/run.ts report ...   # the replay eval on your own sessions; see eval/README.md
node eval/live.ts task        # pi, compacting mid-task, over RPC
node eval/hosts.ts claude     # the hooks and recall in a running Claude Code; `codex` for Codex
```

There is no build step: Node runs the TypeScript as it is. The animation at the top is
[docs/assets/src/hero.html](docs/assets/src/hero.html), rendered by `record_hero.py` beside it.

## Support and community

For questions or support, reach out in the Nace Discord: https://discord.com/invite/nace-ai

Nace is on Discord, X and LinkedIn:

<p>
  <a href="https://discord.com/invite/nace-ai"><img src="https://img.shields.io/badge/Join_us_on_Discord-5865F2?logo=discord&logoColor=white&style=for-the-badge" alt="Nace on Discord"></a>
  <a href="https://x.com/NaceAI"><img src="https://img.shields.io/badge/Follow_%40NaceAI-000000?logo=x&logoColor=white&style=for-the-badge" alt="Nace on X: @NaceAI"></a>
  <a href="https://www.linkedin.com/company/nace-ai/"><img src="https://img.shields.io/badge/Follow_on_LinkedIn-0A66C2?logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCI%2BPHBhdGggZmlsbD0iI2ZmZiIgZD0iTTIwLjQ0NyAyMC40NTJoLTMuNTU0di01LjU2OWMwLTEuMzI4LS4wMjctMy4wMzctMS44NTItMy4wMzctMS44NTMgMC0yLjEzNiAxLjQ0NS0yLjEzNiAyLjkzOXY1LjY2N0g5LjM1MVY5aDMuNDE0djEuNTYxaC4wNDZjLjQ3Ny0uOSAxLjYzNy0xLjg1IDMuMzctMS44NSAzLjYwMSAwIDQuMjY3IDIuMzcgNC4yNjcgNC44OTJ2NC44OTJ6TTUuMzM3IDcuNDMzYTIuMDYyIDIuMDYyIDAgMSAxIDAtNC4xMjUgMi4wNjIgMi4wNjIgMCAwIDEgMCA0LjEyNXptMS43ODIgMTMuMDE5SDMuNTU1VjloMy41NjR2MTEuNDUyek0yMi4yMjUgMEgxLjc3MUMuNzkyIDAgMCAuNzc0IDAgMS43Mjl2MjAuNTQyQzAgMjMuMjI3Ljc5MiAyNCAxLjc3MSAyNGgyMC40NTFDMjMuMiAyNCAyNCAyMy4yMjcgMjQgMjIuMjcxVjEuNzI5QzI0IC43NzQgMjMuMiAwIDIyLjIyMiAwaC4wMDN6Ii8%2BPC9zdmc%2BCg%3D%3D&style=for-the-badge" alt="Nace on LinkedIn"></a>
</p>

## License

[MIT](LICENSE)
