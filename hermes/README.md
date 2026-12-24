# Drexpactor for Hermes Agent

Compaction by [Drex](https://console.nace.ai). When the context fills, Drex judges every piece of the earlier session
against what the work still needs. What it needs stays word for word, the rest is cut, and a note marks each cut.
The engine's `recall` tool brings back what was cut, from plain questions.

This folder is the plugin Hermes's catalog installs: the engine (`hermes.py`) and the core it runs. The rest of the
[repository](https://github.com/nace-ai/drexpactor) holds the same core for other agents.

## Install

```sh
hermes plugins install drexpactor
hermes plugins enable drexpactor
hermes config set context.engine drexpactor
```

Get a key by signing in at https://console.nace.ai/dashboard and creating one under **API Keys**. Add it to the
profile's `.env` (`~/.hermes/.env`, or `~/.hermes/profiles/<name>/.env` for a named profile):

```sh
DREX_API_KEY=<your key>
```

Without a key, Hermes's own compressor runs, as it does for five minutes after Drex could not be reached. To go back
for good: `hermes config set context.engine compressor`.

## Settings

Every setting is read from the active Hermes profile, through Hermes's secret scope: the profile's `.env`, or the
environment Hermes was started with when it serves a single profile. A gateway that serves several profiles gives
each one its own; a profile without a scope gets no key, and Hermes's own compressor runs.

| Setting | Default | What it does |
|---|---|---|
| `DREX_API_KEY` | none | Your Drex key. |
| `DREX_BASE_URL` | `https://console.nace.ai` | The Drex API the session and the key are sent to. |
| `DREXPACTOR_AT` | `180000` | When to compact, if that is below Hermes's own threshold: a token count like `300000`, or a percentage of the model's window like `40%`, which never compacts below 180000 tokens. `0` leaves it to Hermes. |
| `DREXPACTOR_KEEP` | `0.35` | How much of the session a compaction keeps, as a share from 0 to 1 of the window or of `DREXPACTOR_AT`, whichever is smaller. The system prompt and tools come on top. |

A value that cannot be used gets a warning in Hermes's log, and the default is used. The log also says what set off each
compaction.

## What is sent to Drex

Requests go to `DREX_BASE_URL` at `/v1/systemone`, with the key as a bearer token, and with
`X-Nace-Client: drexpactor/<version>` and `X-Nace-Agent: hermes` so they can be counted.

- **On a compaction:** the session without its system prompt (messages, tool calls and their outputs), with a
  question about each piece before its newest turns. Long outputs are judged in pieces of about 2,000 characters.
- **On `recall`:** the session without its system prompt, uncut, with the agent's questions.

`DREX_BASE_URL` changes where all of this goes, the key included. Set it only to a Drex API you trust.

## What is kept on disk, and for how long

Each profile keeps its own files in `drexpactor/` under its Hermes home (`~/.hermes/drexpactor/`, or
`~/.hermes/profiles/<name>/drexpactor/`). They are readable by your user only.

| Path | What it holds | Written |
|---|---|---|
| `archives/<session>.txt` | The whole session, uncut. The notes in a cut point into it by line. | At each compaction and each `recall`. |
| `cuts/<session>.json` | The cut, the messages it replaced, and what Drex judged of each piece. | At each compaction. |

These are copies of your sessions, and can hold what they hold, secrets included. Drexpactor does not delete them,
and deleting a session in Hermes does not delete them. They are kept until you delete them, by session or with the
whole `drexpactor/` folder. A session that was cut then goes on from the cut it has in context, and what that cut
left out can no longer be recalled.

## Support

For questions or support, reach out in the Nace Discord: https://discord.com/invite/nace-ai

- X: https://x.com/NaceAI
- LinkedIn: https://www.linkedin.com/company/nace-ai/
