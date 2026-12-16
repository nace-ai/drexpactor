# drexpactor

Compaction by [Drex](https://console.nace.ai) for coding agents written in Python. When the context fills, Drex
reads the whole session and judges every piece of it: what the work still needs stays word for word, and the rest
leaves a one-line note pointing into an archive on your disk. `recall` brings back what was cut, from plain
questions.

This is the Python port of the core of [drexpactor](https://github.com/nace-ai/drexpactor), which runs in pi and
OpenCode from npm. It gives the same pieces, questions and cut as the TypeScript core; the tests check both against
the same cases.

```python
from drexpactor import Message, ToolCall, compact, drex_from_env, newest, recall

drex = drex_from_env("my-agent")  # None without DREX_API_KEY
budget = 0.35 * 200_000
r = compact(messages, drex, budget, tail_from=newest(messages, 0.25 * budget))
r.head  # the session before the tail, cut; r.cut goes to the next compaction as prior=
```

Get a key: sign in at https://console.nace.ai/dashboard and create one under **API Keys**.

For questions or support, reach out in the Nace Discord: https://discord.com/invite/nace-ai
