<a href="https://nace.ai"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/nace-ai/drexpactor/main/docs/assets/drexpactor-hero-dark.gif">
  <img src="https://raw.githubusercontent.com/nace-ai/drexpactor/main/docs/assets/drexpactor-hero-light.gif" alt="Drexpactor, by Nace.AI: compaction with teeth. It cuts; it doesn't summarise. A coding session fills 180K tokens of a 200K context window, one tool call at a time. Drex, a pixel T-rex, reads all of it in one request and marks every piece needed, gist or dead. Then it runs along the session: it hops over what is needed, which stays word for word, bites the gist outputs down to their head, and eats the dead tool calls whole. Each cut leaves a short note with its lines in the archive, and the archive on disk keeps the whole session. The session closes up to 67K tokens, under the 35% budget. Then the agent asks recall where MAX_RETRY is set, and Drex fetches that passage back out of the archive and drops it into the session. The session is scripted; the time, cost and scores are measured: on 80 held-out sessions at a 35% budget, 90% of questions still answered against 77% for keeping the newest turns, at $0.004 and 3.3 s a compaction.">
</picture></a>

<p>
  <a href="https://pi.dev/packages/@nace-ai/drexpactor"><img src="https://img.shields.io/npm/dm/%40nace-ai%2Fdrexpactor?label=pi.dev" alt="On pi.dev, with its downloads a month"></a>
  <a href="https://github.com/nace-ai/drexpactor/actions/workflows/ci.yml"><img src="https://img.shields.io/badge/tests-GitHub_Actions-2088FF" alt="Tests"></a>
  <a href="https://github.com/nace-ai/drexpactor/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT license"></a>
  <a href="https://discord.com/invite/nace-ai"><img src="https://img.shields.io/badge/Discord-join_the_chat-5865F2?logo=discord&logoColor=white" alt="Nace on Discord"></a>
  <a href="https://x.com/NaceAI"><img src="https://img.shields.io/badge/X-%40NaceAI-000000?logo=x&logoColor=white" alt="Nace on X: @NaceAI"></a>
  <a href="https://www.linkedin.com/company/nace-ai/"><img src="https://img.shields.io/badge/LinkedIn-Nace.AI-0A66C2?logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCI%2BPHBhdGggZmlsbD0iI2ZmZiIgZD0iTTIwLjQ0NyAyMC40NTJoLTMuNTU0di01LjU2OWMwLTEuMzI4LS4wMjctMy4wMzctMS44NTItMy4wMzctMS44NTMgMC0yLjEzNiAxLjQ0NS0yLjEzNiAyLjkzOXY1LjY2N0g5LjM1MVY5aDMuNDE0djEuNTYxaC4wNDZjLjQ3Ny0uOSAxLjYzNy0xLjg1IDMuMzctMS44NSAzLjYwMSAwIDQuMjY3IDIuMzcgNC4yNjcgNC44OTJ2NC44OTJ6TTUuMzM3IDcuNDMzYTIuMDYyIDIuMDYyIDAgMSAxIDAtNC4xMjUgMi4wNjIgMi4wNjIgMCAwIDEgMCA0LjEyNXptMS43ODIgMTMuMDE5SDMuNTU1VjloMy41NjR2MTEuNDUyek0yMi4yMjUgMEgxLjc3MUMuNzkyIDAgMCAuNzc0IDAgMS43Mjl2MjAuNTQyQzAgMjMuMjI3Ljc5MiAyNCAxLjc3MSAyNGgyMC40NTFDMjMuMiAyNCAyNCAyMy4yMjcgMjQgMjIuMjcxVjEuNzI5QzI0IC43NzQgMjMuMiAwIDIyLjIyMiAwaC4wMDN6Ii8%2BPC9zdmc%2BCg%3D%3D" alt="Nace on LinkedIn"></a>
</p>

[Feed it](#-feed-it) · [How it performs](#-how-it-performs) · [Your own sessions](#check-it-on-your-own-sessions) ·
[How it bites](#-how-it-bites) · [Watch it bite](#watch-it-bite) · [Settings](#settings) · [Where it doesn't bite](#where-it-doesnt-bite) ·
[Support and community](#support-and-community)

When a coding agent fills its context, it writes itself a summary and carries on from that. The summary is a model
call, and whatever it left out is gone for good.

**Drexpactor doesn't summarise. It bites.** It makes two decisions instead, both by
[Drex](https://console.nace.ai/docs), Nace's decision model, the #1 decision model in the world right now: Drex Max
v2.5 is first of 42 on the [Artificial Analysis Decision Index](https://artificialanalysis.ai/evaluations/artificial-analysis-decision-index) (24 Dec 2026):

- **What stays.** Drex reads the whole session in one request and judges every tool output, piece by piece: needed
  again, the gist is enough, or dead. The dead is eaten and the session is cut to the size you set. Nothing is
  rewritten, so what stays is word for word. It takes 3 to 4 seconds and about $0.004.
- **What comes back.** Everything cut stays in an archive on your disk. The agent asks a plain question
  (`recall`), Drex reads the whole session again with that question in hand, and returns the passages that answer
  it.

It hunts in **[pi](https://github.com/earendil-works/pi)**, **[OpenCode](https://opencode.ai)**,
**[Hermes Agent](https://github.com/NousResearch/hermes-agent)**,
**[mini-swe-agent](https://github.com/SWE-agent/mini-swe-agent)** and agents built on the
**[OpenHands Software Agent SDK](https://github.com/OpenHands/software-agent-sdk)**. In pi, OpenCode, Hermes and
OpenHands the cut is the compaction: the agent writes no summary at all. mini-swe-agent has no compaction of its own;
there the cut is what the model is sent, and the trajectory keeps every message.

> On 80 held-out sessions, at a third of the window, the agent still answers **90%** of what it knew. Keeping the
> newest turns, it answers 77%. Against Intern's own LLM summary, the cut is level, at **a fiftieth of the cost**.

## 🦖 Feed it

Get a key: sign in at https://console.nace.ai/dashboard and create one under **API Keys**. New accounts start with
a $5 credit, about a thousand compactions or recalls of a 120K-token session.

```sh
export DREX_API_KEY=...   # in the shell your agent starts from
```

Then, for your agent:

**pi** ([on pi.dev](https://pi.dev/packages/@nace-ai/drexpactor))

```sh
pi install npm:@nace-ai/drexpactor
```

**OpenCode 2**: add the plugin, or list it in `opencode.json` (yours is `~/.config/opencode/opencode.json`, or one in
your project) as `{ "plugins": ["@nace-ai/drexpactor"] }`. **OpenCode 1** lists it as `{ "plugin": ["@nace-ai/drexpactor"] }`.

```sh
opencode plugin add @nace-ai/drexpactor
```

**Hermes Agent**: this copies Drexpactor's Hermes plugin, the repository's
[hermes/](https://github.com/nace-ai/drexpactor/tree/main/hermes) folder, into `~/.hermes/plugins/drexpactor`, enables it
and makes it Hermes's context engine (`context.engine: drexpactor`). The key can also go in `~/.hermes/.env`. Hermes
reads the settings below from its active profile, and each profile keeps its own archives.

```sh
uvx drexpactor install hermes
```

**mini-swe-agent**: install Drexpactor beside it and run its agent class. For batch runs, set
`agent.agent_class: drexpactor.mini.DrexpactorDefaultAgent` in the config.

```sh
uv tool install mini-swe-agent --with drexpactor
mini --agent-class drexpactor.mini.DrexpactorAgent
```

**OpenHands Software Agent SDK**: install `drexpactor` in your agent's environment, then give the agent Drexpactor's
condenser and the `recall` tool. Importing `drexpactor.openhands` registers the tool.

```python
from drexpactor.openhands import DrexpactorCondenser

agent = Agent(llm=llm, tools=[*tools, Tool(name="recall")], condenser=DrexpactorCondenser())
```

There is nothing else to set up. Work as usual; the next time the context fills, Drex eats first.

## 🦴 How it performs

80 real coding sessions, held out while Drexpactor was tuned, were compacted, and the agent was asked ten questions
about each that the whole session answers right. Against what agents do today and three published approaches:

| | they answer | Drexpactor answers |
| --- | --- | --- |
| **Keeping the newest turns** | 77% | **90%**, 13 points more |
| **The agent's own LLM summary** | 86%, at $0.20 a compaction | **88%, at $0.004**: 50 times cheaper |
| **[FreeHand](https://github.com/microsoft/FreeHand)-style self-edit** | 79%, at $0.23 and 51 s | **88%, at $0.004 and 3.3 s**: 9 points more, 15 times faster |
| **[fast-jev-compaction](https://github.com/tamaratran/fast-jev-compaction)** | 59%: it keeps 6% of the window and cannot be told to keep more | **90%**, 31 points more |
| **A fresh start with a pointer** ([MemoryTax](https://zedongpeng.com/memorytax/)), searched with grep and read | 94%, in 3.9 lookups | **98%** with `recall`, in 1.7 |

Drexpactor keeps 35% of the window here, and 15% in the last row. The summary, self-edit and pointer rows are the
50 sessions from Intern, Nace's coding agent, which stores its summaries. Self-edit leaves 3.5K tokens to the cut's
29.9K, and at fast-jev-compaction's own size the two are level. Every table, how the sessions and questions were
chosen, and the limits are in [eval/RESULTS.md](https://github.com/nace-ai/drexpactor/blob/main/eval/RESULTS.md).

### Check it on your own sessions

The eval ships with the repo and replays sessions already on your machine: pi's, and Claude Code's or Codex's too.
Clone the repo, start your coding agent in it and say:

> Read eval/README.md and run the eval on my sessions.

It lists the sessions it would use and what the run costs (about $1 a session on OpenAI, a few cents on Drex)
before anything leaves your machine. If your numbers differ from ours, we want to hear it in the
[Nace Discord](https://discord.com/invite/nace-ai).

## 🦷 How it bites

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/nace-ai/drexpactor/main/docs/assets/drexpactor-bites-dark.png">
  <img src="https://raw.githubusercontent.com/nace-ai/drexpactor/main/docs/assets/drexpactor-bites-light.png" width="100%" alt="How Drexpactor compacts, in four steps. 1, the session: tool outputs are cut into pieces of about 2,000 characters, and the user's messages and the agent's text always stay. 2, one Drex request judges every piece needed, gist or dead, each with its chance. 3, the cut: needed pieces stay word for word, gist keeps its head and tail, a run of dead pieces leaves one note with its archive lines, and a call that is dead throughout is eaten whole; the session goes from 180K tokens to under 35% of a 200K window. 4, recall: later the agent asks recall where MAX_RETRY is set, Drex reads the archive, which is the whole session uncut on disk, and the passage src/config.ts:14 MAX_RETRY = 5 comes back word for word with its archive line.">
</picture>

Drex takes a typed question and a state, and returns calibrated probabilities. It reads up to 262K tokens in one
request, so the state here is the session itself, outputs included, and the questions are about its pieces.

1. **The session.** Tool outputs and long tool inputs are split into pieces of about 2,000 characters. Your
   messages and the agent's own text stay.
2. **Drex judges every piece**, all in one request: the agent needs it again, the gist is enough, or it is dead.
3. **The cut.** The budget (`DREXPACTOR_KEEP`, [below](#settings)) is spent on pieces in the order Drex ranks them. What
   makes it stays word for word, a gist piece keeps its first and last 300 characters, and the rest leaves a
   one-line note with its lines in the archive. Calls Drex finds dead go with their outputs. The cut session
   replaces the old turns, and the newest turns stay as they are.
4. **recall.** Everything cut stays in an archive on your disk. The agent gets `recall`, a tool or a command: one
   to ten plain questions, answered with passages from the uncut session.

A later compaction does not ask again about what an earlier one cut. When one runs is a [setting](#when-it-compacts).
If Drex cannot be reached, the agent's own compaction runs: in OpenHands, the condenser given as
`DrexpactorCondenser(fallback=...)`. mini-swe-agent, which has none, is sent the whole session.

### Watch it bite

In pi, each compaction plays above the editor while Drex reads the session. The session is drawn oldest first,
every piece as tall as Drex's chance that the work still needs it, and the cut sweeps through it: what stays turns
green, what is cut crumbles. Then the picture moves into the chat as a card. `/drexpactor` opens the last
compaction piece by piece, with the text of each piece from the archive.

<img src="https://raw.githubusercontent.com/nace-ai/drexpactor/main/docs/assets/drexpactor-pi.gif" width="100%" alt="A real pi session, recorded in the terminal. The agent reads every file of a repository one at a time before changing a constant in src/drex.ts. When the context passes the limit, the Drexpactor view opens above the editor: Drex is reading the session, a beam crossing it. Then a sweep runs from the oldest piece to the newest, and the session settles into a skyline of Drex's judgement: low grey bars for the pieces cut, green for those kept, and a tall green block at src/drex.ts, the file the agent is about to edit. The view moves into the chat as a card, and the agent goes on reading and makes the edit. Then /drexpactor opens the last compaction: the skyline with the selected piece marked, the list of pieces with what became of each, Drex's chance that each is needed, its size and its archive lines, and, on Enter, the text of a cut piece read back from the archive.">

### recall: fetch!

Drex ate it; ask and it brings it back. The agent calls the tool with its question:

```console
recall  "How much may the eval spend before it stops?"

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
| `DREXPACTOR_AT` | `180000` | When to compact: a token count like `300000`, or a percentage of the model's window like `40%`. `0` leaves it to the agent. |
| `DREXPACTOR_KEEP` | `0.35` | How much of the session a compaction keeps, as a share from 0 to 1 of the window or of `DREXPACTOR_AT`, whichever is smaller. |
| `DREXPACTOR_HOME` | `~/.drexpactor` | Where archives are kept. Files are readable by you only. Hermes keeps them in the profile's `drexpactor/` folder instead. |
| `DREX_BASE_URL` | `https://console.nace.ai` | The Drex API the session and the key are sent to. |

They are read when the agent starts, so restart it after a change. A value that cannot be used, like `300k`, gets a
warning, and the default is used. Percentages need version 0.5.0 on npm or 0.3.0 on PyPI; earlier ones ignore them.

### When it compacts

At `DREXPACTOR_AT` or at the agent's own limit, whichever comes first:

| Agent | Its own limit |
| --- | --- |
| pi | the window less `compaction.reserveTokens`, 16384 by default |
| OpenCode 1, mini-swe-agent, OpenHands | 70% of the window |
| Hermes | its context engine's threshold |
| OpenCode 2 | its `compaction` settings, always: `DREXPACTOR_AT` only limits how much is kept |

So by default a model with a 200K window compacts in pi at 180K tokens, 90% full, and one with a 1M window also at
180K, 18% full. The default is a token count because one Drex request reads about 260K tokens: up to there, all of the
session is judged at once. On a large window, a higher `DREXPACTOR_AT` compacts less often; each model call then
carries more context, and a session too long for one request is judged in parts.

A percentage never compacts below 180000 tokens. On a small window the system prompt and tools alone could keep the
context over it, and every turn would compact again. To compact earlier than that, give a token count.

Each compaction says what set it off, in pi's chat, OpenCode's notice or log, or the Python agents' logs:

```
Compacted at 402K tokens, 40% of the 1M window (DREXPACTOR_AT=40%)
```

### How much it keeps

By default 35% of 180K, so 63K tokens, on any window of 180K or more. That is what Drexpactor aims for in the session
itself, newest turns included. The context after a compaction is larger: the system prompt and tools come on top, and
your messages, the agent's own text and the last turn always stay.

## The bill, and what leaves your machine

Drex is $0.04 per million input tokens. A compaction sends the session once: $0.004 to $0.008 for a 100K to 200K
token session. A recall sends it again, for the same price.

The session text goes to Nace's API (`console.nace.ai`) for each of those requests, images excluded. Archives are
written to `DREXPACTOR_HOME` on your machine (in Hermes, the profile's `drexpactor/` folder) and nowhere else, and
are kept until you delete them; delete the folder whenever you like.

## Where it doesn't bite

- **A session longer than one Drex request** (262K tokens) is read in consecutive stretches, each judged without
  the others.
- **In OpenCode 1, `/compact` runs OpenCode's own compaction.** Drexpactor cuts what each request sends, and
  OpenCode's own copy of the session stays whole.
- **In OpenCode 2, the newest turns kept beside the cut are sent as text,** with long outputs shortened, as OpenCode
  sends them after its own compaction.
- **In Hermes, the `compression` settings apply to Hermes's own compressor only**, the one that runs without a key
  or while Drex cannot be reached. Drexpactor reads the settings above.
- **In mini-swe-agent, `recall` is a command given on its own**, `recall "<question>"`, and models on the
  Responses API (`litellm_response`, `openrouter_response`, `portkey_response`) are sent the whole session.
- **In OpenHands, without a `fallback` condenser**, a context that overflows while Drex cannot be reached stops the
  agent, as it would with no condenser.
- **Run in agents on macOS and Linux only.** On Windows its tests pass, but it has not yet run inside an agent there.

## Development

```sh
npm ci && npm test            # the pi and OpenCode plugins, pi's view, the cut and recall against a stub Drex
node eval/run.ts report ...   # the replay eval on your own sessions; see eval/README.md
node eval/live.ts task        # pi, compacting mid-task, over RPC
cd python && uv run pytest    # the Python port and its Hermes and mini-swe-agent adapters
uv run --with openhands-sdk pytest tests/test_openhands.py   # the OpenHands condenser; Python 3.12 or later
```

There is no build step: Node runs the TypeScript as it is, and the tests need no key and no network. The Python port in
[python/](https://github.com/nace-ai/drexpactor/tree/main/python) is for agents written in Python; the cases it is
checked against come from the TypeScript core (`node python/tests/parity.ts` writes them, and `npm test` fails
when they are out of date). The Hermes plugin in [hermes/](https://github.com/nace-ai/drexpactor/tree/main/hermes),
which Hermes's plugin catalog installs, is written from the Python package by `python/scripts/hermes_catalog.py`,
and the Python tests fail when it is out of date. The animation at the top is
[docs/assets/src/hero.html](https://github.com/nace-ai/drexpactor/blob/main/docs/assets/src/hero.html), rendered by `record_hero.py` beside it, and the diagram in
How it bites is [docs/assets/src/bites.html](https://github.com/nace-ai/drexpactor/blob/main/docs/assets/src/bites.html). The recording in Watch it bite is a
real pi session with Claude Haiku 4.5, captured from tmux.

## Support and community

For questions or support, reach out in the Nace Discord: https://discord.com/invite/nace-ai

- X: https://x.com/NaceAI
- LinkedIn: https://www.linkedin.com/company/nace-ai/

<p>
  <a href="https://discord.com/invite/nace-ai"><img src="https://img.shields.io/badge/Join_us_on_Discord-5865F2?logo=discord&logoColor=white&style=for-the-badge" alt="Nace on Discord"></a>
  <a href="https://x.com/NaceAI"><img src="https://img.shields.io/badge/Follow_%40NaceAI-000000?logo=x&logoColor=white&style=for-the-badge" alt="Nace on X: @NaceAI"></a>
  <a href="https://www.linkedin.com/company/nace-ai/"><img src="https://img.shields.io/badge/Follow_on_LinkedIn-0A66C2?logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCI%2BPHBhdGggZmlsbD0iI2ZmZiIgZD0iTTIwLjQ0NyAyMC40NTJoLTMuNTU0di01LjU2OWMwLTEuMzI4LS4wMjctMy4wMzctMS44NTItMy4wMzctMS44NTMgMC0yLjEzNiAxLjQ0NS0yLjEzNiAyLjkzOXY1LjY2N0g5LjM1MVY5aDMuNDE0djEuNTYxaC4wNDZjLjQ3Ny0uOSAxLjYzNy0xLjg1IDMuMzctMS44NSAzLjYwMSAwIDQuMjY3IDIuMzcgNC4yNjcgNC44OTJ2NC44OTJ6TTUuMzM3IDcuNDMzYTIuMDYyIDIuMDYyIDAgMSAxIDAtNC4xMjUgMi4wNjIgMi4wNjIgMCAwIDEgMCA0LjEyNXptMS43ODIgMTMuMDE5SDMuNTU1VjloMy41NjR2MTEuNDUyek0yMi4yMjUgMEgxLjc3MUMuNzkyIDAgMCAuNzc0IDAgMS43Mjl2MjAuNTQyQzAgMjMuMjI3Ljc5MiAyNCAxLjc3MSAyNGgyMC40NTFDMjMuMiAyNCAyNCAyMy4yMjcgMjQgMjIuMjcxVjEuNzI5QzI0IC43NzQgMjMuMiAwIDIyLjIyMiAwaC4wMDN6Ii8%2BPC9zdmc%2BCg%3D%3D&style=for-the-badge" alt="Nace on LinkedIn"></a>
</p>

## License

[MIT](https://github.com/nace-ai/drexpactor/blob/main/LICENSE)

## Star History

<a href="https://www.star-history.com/?repos=nace-ai%2Fdrexpactor&amp;type=date&amp;legend=top-left">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=nace-ai/drexpactor&amp;type=date&amp;legend=top-left&amp;theme=dark">
    <img alt="Drexpactor GitHub stars over time" src="https://api.star-history.com/chart?repos=nace-ai/drexpactor&amp;type=date&amp;legend=top-left">
  </picture>
</a>
