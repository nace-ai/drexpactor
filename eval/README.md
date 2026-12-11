# Run the eval on your own sessions

The numbers in [RESULTS.md](RESULTS.md) were measured on private sessions, which cannot be handed out. What made
them is in this folder, and it runs on the sessions your own coding agents have left on your machine: Claude Code,
pi and Codex.

**This page is written for a coding agent.** Clone the repo, start your agent in it and say:

> Read eval/README.md and run the eval on my sessions.

From here on, "you" is that agent.

## What you will do

1. Pick past sessions on this machine and cut each where the user was about to write.
2. Have a model write ten questions a session. Their answers are in the history before the cut, and the work
   after the cut needed them.
3. Compact that history in several ways, ask the model the questions from each compacted context, and grade the
   answers.
4. Print a table and report it to the user.

The user's agents and their session files are only read. Everything written goes under `.bench/` in this repo,
which git ignores.

## Before you start

Check each of these and ask the user for what is missing.

| Needed | Check or get it |
| --- | --- |
| Node 22.18 or newer | `node --version` |
| The eval's one package | `npm install` |
| `DREX_API_KEY` | Sign in at https://console.nace.ai/dashboard and create one under **API Keys**. New accounts start with a $5 credit. |
| `OPENAI_API_KEY` | The model that writes the questions, answers them and grades is OpenAI's `gpt-6.1-sol`. `EVAL_MODEL` names another reasoning model on OpenAI's Responses API. |
| Sessions to cut | `node eval/newcases.ts --dry` (step 1) |

Both keys are read from the environment. If the user keeps them in a file, pass it to node:
`node --env-file=.env eval/run.ts …` (git ignores `.env`).

## Tell the user first, and wait for a yes

Steps 2 to 4 send session text off the machine and spend money. Before step 2, show the user the list from step 1
and tell them:

- **What is sent.** The text of the listed sessions goes to OpenAI and to Nace's API (`console.nace.ai`). Images
  are not sent. Nothing is sent anywhere else, and no session text goes into this repo's git history.
- **What it costs.** On our sessions (40K to 180K tokens each) the run below came to about $1 a session on OpenAI:
  $0.45 to write the ten questions, $0.06 for each context answered, and a cent or two to grade. Drex adds two to
  three cents a session. A run on three sessions, one from each agent, took four minutes and cost $3.33 on OpenAI
  and $0.07 on Drex. The eval stops when OpenAI spend reaches `SPEND_CAP_USD`, 20 by default; set it to what the
  user agrees to.
- **Where to check this.** The only hosts called are `api.openai.com` (in `eval/lib.ts`, which also holds the
  spend cap) and `console.nace.ai` (in `src/drex.ts`). One optional arm, `fjc:on=jev`, also sends the session to
  Jev's API (`api.typesafe.ai`): ask before running it.
- **How to leave sessions out.** `--only <text>` keeps the sessions whose project or file path contains the text.
  `--want <n>` is how many to take from each agent.

Go on when the user says yes.

## The run

Each step keeps what it finished. If one prints `FAILED …` lines, run the same command again and only the failed
cases are redone.

### 1. Choose the sessions

```sh
node eval/newcases.ts --want 5 --dry
```

Nothing is sent and nothing is spent. It prints how many sessions of each agent have a place to cut, then one line
for each session it would take: the agent, the project, where the cut is, the size of the history before it, and
the first words of the user's message at the cut. `--want 5` takes up to five sessions from each agent, a project
at a time, in an order fixed by a hash of the file path. Do not pick sessions by hand, and do not change the set
after you have seen results.

A session qualifies only if it is long enough: see [How a case is built](#how-a-case-is-built). If none
qualifies, there is nothing to run; say so.

### 2. Build the cases

```sh
node eval/newcases.ts --want 5      # the same flags as step 1, without --dry
node eval/run.ts questions          # five more questions a case: ten in all, as in our numbers
```

### 3. Compact, answer, grade

```sh
ARMS="full,truncate@35,cut@35,truncate@15,cut@15"
node eval/run.ts compact --arm "$ARMS"
node eval/run.ts answer  --arm "$ARMS"
node eval/run.ts grade   --arm "$ARMS"
node eval/run.ts report  --arm "$ARMS"
```

| arm | what the model answers from |
| --- | --- |
| `full` | the whole history: the reference |
| `truncate@35` | the newest turns that fit in 35% of the window |
| `cut@35` | **Drex's cut** at 35%: what drex-compact does |
| `truncate@15`, `cut@15` | the same two at 15% |

### 4. With recall

The same questions from the 15% contexts, with the old session in reach. `--tool recall` gives the model
drex-compact's `recall`. `--lookup` gives it `grep` and `read` over the archived session, which is what an agent
has without it. `--tool words` is `recall` with a word search in Drex's place: the control for whether Drex or the tool
makes the difference.

```sh
node eval/run.ts answer --tool recall --arm "truncate@15,cut@15"
node eval/run.ts grade  --tool recall --arm "truncate@15,cut@15"
node eval/run.ts report --tool recall --arm "full,truncate@15,cut@15" --vs truncate@15

node eval/run.ts answer --lookup --arm "truncate@15"
node eval/run.ts grade  --lookup --arm "truncate@15"
node eval/run.ts report --lookup --arm "full,truncate@15" --vs truncate@15
```

### 5. Where the cut loses

```sh
node eval/run.ts patterns --arm "truncate@35,cut@35,truncate@15,cut@15"
```

Questions right by the third of the history the answer sits in (part 1 is the oldest) and by agent, and for the
missed ones whether the answer's exact terms were cut or were still in the context.

## Reading the table

| column | meaning |
| --- | --- |
| questions right | Share of the scored questions graded correct. A question the whole history (`full`) gets wrong is not scored: that is the question's fault. |
| vs … [95% CI] | The difference from the arm named, case by case, with a bootstrap interval over cases. An interval that includes zero means these sessions cannot tell the two apart. |
| partial, abstained, wrong | The rest. "Abstained" is the model saying its context does not tell it. |
| retention | Share of the reference answers' exact terms still in the context. Free to compute, and only a rough guide. |
| context tokens | The answering model's own count of the context it was given. |
| compact $ / case, compact s | What the compaction cost and how long it took. |

With `--tool` or `--lookup`, each row also says how many calls the model made, in how many rounds, how many
tokens it read over all rounds, and what that cost a case.

`--vs <arm>` names the arm the differences are taken against, `truncate@35` if not given. For the two 15% arms
against each other, run the step 3 report again with `--vs truncate@15`.

A handful of sessions gives wide intervals. Ours, for comparison, on 80 held-out sessions: truncation 77% and
Drex's cut 90% at 35%; 59% and 77% at 15%. With recall at 15%, on 50 of them: 97% from the newest turns and 98%
from Drex's cut, against 93% with grep and read.

## What to tell the user

- The tables, as printed.
- How many sessions, from which agents, and how many questions were scored.
- Whether each difference's interval includes zero.
- What was spent: the last line of `report` gives the model and Drex totals.
- Every `FAILED` line that a rerun did not clear, with its error.
- How their numbers sit beside ours, without explaining a gap away. Their sessions are not ours.

If the user wants to share the result, the tables and counts are safe to post in the
[Nace Discord](https://discord.com/invite/nace-ai). Session text is not: do not paste it into an issue, a pull
request or a chat.

## Rules

- Do not change `src/`, `eval/prompts.json` or an arm to move a number. If a step breaks, report the error as it
  is.
- Do not commit or upload anything under `.bench/`.
- Stay under the spend the user agreed to.
- Run this from a fresh session. The session that runs the eval comes to hold the cases' answers, which is why a
  session written in the last hour is never taken as a case.

## How a case is built

`eval/newcases.ts` applies one rule to every session, the rule our own cases were cut by.

- **Which sessions.** Session files of 250 KB or more under `~/.claude/projects`, `~/.pi/agent/sessions` and
  `~/.codex/sessions`, not written in the last hour. Claude Code's subagent turns are left out.
- **How much history.** Only up to the session's first compaction, so nothing in a case has been summarised
  before.
- **Where the cut is.** Before a message the user typed themself, of three words or more, with 40K to 180K tokens
  of history before it and the agent at work after it (at least two of the next five messages are the agent's).
  Of a session's possible cuts, the one nearest 100K tokens is taken: one case a session. A token is counted as
  three characters and an image as 1,500 tokens.
- **The window.** Set so that the history fills 75% of it. The budgets, 35% and 15%, are shares of this window.
- **The questions.** The model reads the history in three parts, the user's message at the cut, and up to 60,000
  characters of what the session went on to do. It writes five questions whose answers are stated in the history
  and that the later turns relied on: the user's instructions and constraints, decisions and their reasons,
  approaches ruled out, exact names and values, what was done and what was left, errors and their causes. At least
  three must come from the older two thirds. A second call writes five more about other facts. The prompt is `ASK`
  in `eval/prompts.json`.
- **The answers.** The model gets a compacted context and the ten questions, and is told to answer "not in my
  context" when the context does not say (`PROBE`). A grader sees all arms' answers for a case at once, unlabelled
  and in shuffled order, beside the reference answers (`GRADE`).

What our numbers have that this run does not: 70 of our 100 cases are sessions of Intern, Nace's own agent, which
also give the agent's own LLM summary to compare with. For Claude Code, pi and Codex sessions there is no stored
summary of the same history, so this eval has no summary arm for them.

## Other approaches

Three published approaches are arms too, to run beside the cut on the same sessions. An arm is
`name:option=value@percent`.

| arm | approach | needs |
| --- | --- | --- |
| `fjc:on=jev` | [fast-jev-compaction](https://github.com/tamaratran/fast-jev-compaction) 0.4.1 as published, asking Jev. It has no size target: it cuts to what it finds needed. | `JEV_API_KEY`. Plain `fjc` runs the same code with Drex answering. |
| `cut:like=fjc~on=jev` | Drex's cut at the size `fjc:on=jev` came to, case by case. | `fjc:on=jev` compacted first, in a command of its own. |
| `selfedit@35` | [FreeHand](https://github.com/microsoft/FreeHand)-style self-edit: the agent rewrites its own transcript with a shell, under FreeHand's prompt. FreeHand edits at any time; here it is asked once, at the cut. | macOS (the shell is sandboxed). About $0.23 and a minute a case. |
| `pointer@15` | Start fresh with a pointer: no compaction, only the user's words, an index of the old session and the newest turns, with the session on disk to search. After [MemoryTax](https://zedongpeng.com/memorytax/). | Run it with `--lookup` too: searching is the point. |

Run them as in step 3, for example `--arm "fjc:on=jev"` then `--arm "cut:like=fjc~on=jev"`.

Two arms in our tables need our own data and do not run on yours: `intern-main` (Intern's stored LLM summary) and
`twice:of=cut@35` (a session cut in two places).

## In a running agent

The eval replays sessions; it does not start an agent. Two scripts do, and both use the user's own agent logins
and tokens, so ask first:

```sh
node eval/live.ts task          # pi: a task that outgrows its budget and is compacted midway
node eval/hosts.ts claude       # Claude Code: the hooks and recall around a real /compact; `codex` for Codex
```

## When something goes wrong

| what you see | what it means |
| --- | --- |
| `0 sessions with a cut` | No session is long enough, or all were compacted early. Nothing to run. |
| `DREX_API_KEY is not set` | Export the key, or pass `--env-file`. |
| `spend cap of $… reached` | Raise `SPEND_CAP_USD` only if the user agrees. |
| `OpenAI refused the key` | The key is wrong, out of credit, or has no access to the model. |
| `HTTP 429` in a `FAILED` line | Rate limit. Add `--parallel 2` and run the command again. |
| `not compacted yet` | Run `compact` for that arm first. |

For anything else: https://discord.com/invite/nace-ai
