# drexpactor

Compaction by [Drex](https://console.nace.ai) for coding agents written in Python: Hermes Agent, mini-swe-agent
and agents built on the OpenHands Software Agent SDK. Drex is Nace's decision model, the #1 decision model in
the world right now: Drex Max v2.5 is first of 42 on the [Artificial Analysis Decision Index](https://artificialanalysis.ai/evaluations/artificial-analysis-decision-index) (24 Dec 2026). When the context fills, Drex reads the whole session and
judges every piece of it: what the work still needs stays word for word, and the rest leaves a one-line note
pointing into an archive on your disk. `recall` brings back what was cut, from plain questions.

This is the Python port of [drexpactor](https://github.com/nace-ai/drexpactor), which also runs in pi from npm. It
gives the same pieces, questions and cut as the TypeScript core; the tests check both against the same cases.

## Hermes Agent

Get a key: sign in at https://console.nace.ai/dashboard and create one under **API Keys**. Then:

```sh
uvx drexpactor install hermes
export DREX_API_KEY=...   # or the line DREX_API_KEY=... in ~/.hermes/.env
```

The installer copies Drexpactor's Hermes plugin into `~/.hermes/plugins/drexpactor` and runs
`hermes plugins enable drexpactor` and `hermes config set context.engine drexpactor`. Use `--hermes-home PATH` for another Hermes home, `--force` to replace
an earlier version, and `hermes config set context.engine compressor` to go back. The plugin is the engine and the
core it runs, without the other agents' adapters or this installer: the same files as the repository's
[hermes/](https://github.com/nace-ai/drexpactor/tree/main/hermes) folder, whose README says what is sent to Drex and
what is kept on disk.

In Hermes, Drexpactor compacts once the prompt reaches `DREXPACTOR_AT` (180000 tokens) or Hermes's share of the window, whichever comes
first. The cut takes the place of the earlier turns, and the agent gets a `recall` tool. Without a key, or while
Drex cannot be reached, Hermes's own compressor runs. Every setting (`DREX_API_KEY`, `DREX_BASE_URL`,
`DREXPACTOR_AT`, `DREXPACTOR_KEEP`) is read from the active Hermes profile, and each profile keeps its own archives,
in its `drexpactor/` folder.

## mini-swe-agent

mini-swe-agent has no compaction of its own. Install Drexpactor beside it and run its agent class:

```sh
uv tool install mini-swe-agent --with drexpactor
export DREX_API_KEY=...
mini --agent-class drexpactor.mini.DrexpactorAgent
```

For batch runs, set `agent.agent_class: drexpactor.mini.DrexpactorDefaultAgent` in the config.

Once the context reaches `DREXPACTOR_AT` (180000 tokens) or 70% of the model's window, whichever comes first, the model is sent the cut in place of the
earlier turns; the trajectory keeps every message, and its `info.drexpactor` counts compactions, recalls and Drex's
cost. The agent gets back what was cut with the command `recall "<question>"`, answered before it reaches the shell.
Models on the Responses API are sent the whole session.

## OpenHands Software Agent SDK

Install `drexpactor` in your agent's environment, then give the agent Drexpactor's condenser and the `recall` tool.
Importing `drexpactor.openhands` registers the tool.

```python
from drexpactor.openhands import DrexpactorCondenser
from openhands.sdk import Agent, Tool

agent = Agent(llm=llm, tools=[*tools, Tool(name="recall")], condenser=DrexpactorCondenser())
```

Drexpactor compacts once the context reaches `DREXPACTOR_AT` (180000 tokens) or 70% of the agent's window, whichever comes first,
and whenever the agent asks
for a condensation. The cut takes the place of the earlier events, and what it replaced stays in the conversation's
event log. Without a key, or while Drex cannot be reached, the condenser given as
`DrexpactorCondenser(fallback=...)` runs, for example the SDK's `LLMSummarizingCondenser`.

## Settings

`DREXPACTOR_AT` takes a token count like `300000` or a percentage of the model's window like `40%`. Every setting is
explained in the [main README](https://github.com/nace-ai/drexpactor#settings).

## As a library

```python
from drexpactor import compact, drex_from_env, newest

drex = drex_from_env("my-agent")  # None without DREX_API_KEY; the name is sent as X-Nace-Agent
budget = 0.35 * 200_000
r = compact(messages, drex, budget, tail_from=newest(messages, 0.25 * budget))
r.head  # the session before the tail, cut; pass r.cut to the next compaction as prior=
```

For questions or support, reach out in the Nace Discord: https://discord.com/invite/nace-ai

- X: https://x.com/NaceAI
- LinkedIn: https://www.linkedin.com/company/nace-ai/
