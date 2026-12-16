# drexpactor

Compaction by [Drex](https://console.nace.ai) for coding agents written in Python. When the context fills, Drex
reads the whole session and judges every piece of it: what the work still needs stays word for word, and the rest
leaves a one-line note pointing into an archive on your disk. `recall` brings back what was cut, from plain
questions.

This is the Python port of [drexpactor](https://github.com/nace-ai/drexpactor), which also runs in pi from npm. It
gives the same pieces, questions and cut as the TypeScript core; the tests check both against the same cases.

## Hermes Agent

Get a key: sign in at https://console.nace.ai/dashboard and create one under **API Keys**. Then:

```sh
uvx drexpactor install hermes
export DREX_API_KEY=...   # or the line DREX_API_KEY=... in ~/.hermes/.env
```

The installer copies Drexpactor into `~/.hermes/plugins/drexpactor` and runs
`hermes config set context.engine drexpactor`. Use `--hermes-home PATH` for another Hermes home, and
`hermes config set context.engine compressor` to go back.

In Hermes, Drexpactor compacts once the prompt reaches 180K tokens or Hermes's share of the window, whichever comes
first. The cut takes the place of the earlier turns, and the agent gets a `recall` tool. Without a key, or while
Drex cannot be reached, Hermes's own compressor runs.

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
