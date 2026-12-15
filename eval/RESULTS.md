# Results

Drexpactor against what agents do today and against three published approaches, on 80 held-out coding sessions.
To run the same eval on your own sessions, see [README.md](README.md).

## What is compared

| | what it does |
| --- | --- |
| **Drex's cut** | Drexpactor. Drex judges every tool output in pieces; the session is cut to a budget and stays word for word. |
| **Recall** | Drexpactor. The agent asks a plain question; Drex returns the cut passages that answer it. |
| Newest turns | Keeps the newest turns that fit. |
| LLM summary | The agent's own compaction: a model writes a summary. Intern's, so on Intern sessions only. |
| grep and read | The agent searches the uncut session on disk with its own tools. |
| Recall on word search | The recall tool with a word search (BM25) in Drex's place. |
| [fast-jev-compaction](https://github.com/tamaratran/fast-jev-compaction) | Version 0.4.1, unchanged, asking Jev. Drops the tool calls it finds no longer needed. It takes no size target. |
| [FreeHand](https://github.com/microsoft/FreeHand)-style self-edit | The agent rewrites its own transcript with a shell, under FreeHand's prompt. FreeHand edits at any time; here it is asked once, at the cut. |
| Start fresh with a pointer | No compaction: the user's words, an index of the old session and the newest turns, with the whole session on disk to search. After [MemoryTax: The Bitter Lesson of Agent Memory](https://zedongpeng.com/memorytax/). |

## How it is measured

- **Cases.** 100 cases from 81 real working sessions, each cut where the user was about to write: 70 from Intern
  (Nace's coding agent), 15 from Claude Code, 15 from pi. Real work, not tasks written for a benchmark. 40K to 179K
  tokens of history before the cut (median 86K), a median of 136 messages and 70 tool results. Tool outputs are
  three quarters of the characters.
- **One rule cuts every session**: before a message the user typed, with 40K to 180K tokens of history before it
  and the agent at work after it, in the part never compacted before. Sessions are taken in hash order, none by
  hand. [How a case is built](README.md#how-a-case-is-built).
- **Split.** Wording and thresholds were set on 20 Intern cases. The other 80 (50 Intern, 30 Claude Code and pi)
  are the held-out cases every table here uses.
- **Questions.** Ten a case, written by a model (`gpt-6.1-sol`) from the history and from what the session went on
  to do. They ask for what the later work relied on: constraints, decisions and their reasons, approaches ruled
  out, exact names and values, errors and their causes. They fall evenly on the oldest, middle and newest third.
  Only the questions the whole session answers right are scored: 790 of 800.
- **Score.** The model answers from the compacted context and says so when the context does not tell it. Share of
  questions right; intervals are 95% bootstrap intervals over cases, paired.
- **Budget.** A share of the case's window, 35% or 15%. The history fills 75% of the window.

## From the context alone

All 80 held-out sessions:

| | right at 35% | right at 15% | a compaction |
| --- | --- | --- | --- |
| Newest turns | 77% | 59% | free |
| **Drex's cut** | **90%** | **77%** | $0.004, 3.3 s |
| Start fresh with a pointer | | 64% | free |
| Whole session | 100% | 100% | |

The cut is ahead of the newest turns by 13 points at 35% [10, 16] and 18 points at 15% [14, 22]. By agent, at 35%
and 15%: Intern 88% and 74%, Claude Code 92% and 83%, pi 94% and 83%.

The 50 Intern sessions, which have the agent's own summary:

| | right | context left | a compaction |
| --- | --- | --- | --- |
| Newest turns, 35% | 76% | 31.0K tokens | free |
| LLM summary, 35% | 86% | 33.2K | $0.20 |
| **Drex's cut, 35%** | **88%** | 29.9K | $0.004, 3.3 s |
| FreeHand-style self-edit | 79% | 3.5K | $0.23, 51 s |
| Newest turns, 15% | 57% | 12.9K | free |
| LLM summary, 15% | 75% | 15.7K | $0.20 |
| **Drex's cut, 15%** | **74%** | 13.6K | $0.004, 3.8 s |

The cut and the summary are level at both budgets (+2 points [-1, +6] at 35%, -1 [-6, +3] at 15%); the cut costs
a fiftieth. Self-edit keeps a tenth of the size and is level with the newest turns at 35% (+3 [-3, +8]).

fast-jev-compaction chooses its own size, about 6% of the window. All 80 sessions:

| | right | context left | a compaction |
| --- | --- | --- | --- |
| fast-jev-compaction, on Jev | 59% | 5.7K tokens | 0.3 s |
| Drex's cut at the same size | 58% | 5.8K | $0.004, 5.4 s |

Level at equal size (+1 point [-1, +4]). The difference is the budget: fast-jev-compaction cannot be told to keep
more, and the cut at 15% and 35% scores 77% and 90%. In 1 of 80 sessions it removed under its own 25% minimum and
fell back to the host's compaction. With Drex answering in Jev's place the same code scores 62% at 7.0K tokens.

## With the old session in reach

Before answering, the model may look things up. 50 Intern sessions, 15% budget:

| context | how it looks things up | right | calls | tokens read, all rounds |
| --- | --- | --- | --- | --- |
| Newest turns | grep and read | 93% | 3.9 | 81.0K |
| Start fresh with a pointer | grep and read | 94% | 3.9 | 75.0K |
| Drex's cut | grep and read | 96% | 3.1 | 63.4K |
| Newest turns | recall on word search | 93% | 3.5 | 83.9K |
| Newest turns | **recall on Drex** | 97% | 2.1 | 55.0K |
| **Drex's cut** | **recall on Drex** | **98%** | **1.7** | **47.0K** |

- Recall on Drex beats grep and read by 4 points [2, 7] in half the calls.
- It beats the same tool on word search by 4 points [2, 6]: the gain is Drex, not having a tool. Word search
  is level with grep and read.
- The pointer's index adds nothing measurable over the newest turns (+1 [-1, +3]).
- A recall call costs $0.004 to $0.005.

## Where each one loses

Questions right by the third of the session the answer is in. 50 Intern sessions:

| | oldest third | middle | newest third |
| --- | --- | --- | --- |
| Newest turns, 35% | 48% | 80% | 100% |
| LLM summary, 35% | 70% | 88% | 100% |
| Drex's cut, 35% | 84% | 87% | 94% |
| FreeHand-style self-edit | 71% | 78% | 88% |
| Newest turns, 15% | 36% | 43% | 92% |
| LLM summary, 15% | 62% | 70% | 94% |
| Drex's cut, 15% | 61% | 77% | 83% |

The newest turns forget the start. At 35% the summary does too and the cut does not. The cut pays in the newest
third, where it keeps only a quarter of its budget for the latest turns. With recall the cut at 15% answers 99%,
99% and 96%.

## Compacting twice

19 sessions cut in two places: compacted at the first cut, carried on, compacted again at the second.

| | once | twice |
| --- | --- | --- |
| Drex's cut, 35% | 90% | 90% (-1 point [-4, +2]) |
| Drex's cut, 15% | 79% | 77% (-2 points [-6, +3]) |

No loss these 19 sessions can show.

## In running agents

One run each: a check that it works where it is installed, not a benchmark.

| agent | task | with Drexpactor | without |
| --- | --- | --- | --- |
| pi | 6 real sessions of 113K to 180K tokens, compacted by the extension in 3.3 to 5.8 s, asked their questions with `recall` as the only tool | 57 of 59 right at 35%, 58 of 59 at 15% | the eval's cut without recall: 54 and 44 of 59 |
| Claude Code (Sonnet) | read this repo's source, `/compact`, files removed, asked seven exact values | 7 of 7 in 8 tool calls, 7 of them recall | 7 of 7 in 20 tool calls, grepping its own transcript; almost 4 times the input tokens |
| Codex | the same, compacting itself twice while reading | 7 of 7 after one recall and one search of the archive | 2 of 7 |

In a fresh pi task that outgrew its budget, the extension compacted between two turns in 1.2 s and every answer was
right.

## Limits

- The questions are model-written and lean on exact names. They test what the agent still knows. Whether its next
  step is better was judged on 20 sessions, and no method, the newest turns included, could be told from the whole
  session.
- The sessions are one team's work on its own repositories, so they stay private. That is why the eval ships with
  the repo.
- The LLM summary is one agent's. Claude Code and pi sessions have no stored summary of the same history.
- Self-edit and the lookup rows ran on the 50 Intern sessions only.
- fast-jev-compaction ran with its defaults. Jev's cost was not measured.
- The same model answers and grades. The grader sees all methods' answers for a case at once, unlabelled and
  shuffled.
