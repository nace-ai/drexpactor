"""Drexpactor for mini-swe-agent, which has no compaction of its own. Once the context fills, the model is sent Drex's
cut of the earlier session in place of those turns; the agent's own messages, and so its trajectory, stay whole. The
agent gets back what was cut with the command `recall "<question>"`, answered here instead of in the environment.

    mini --agent-class drexpactor.mini.DrexpactorAgent

`DrexpactorDefaultAgent` is the same on mini-swe-agent's `DefaultAgent`, for batch runs. Without `DREX_API_KEY`
both run as mini-swe-agent does."""

from __future__ import annotations

import logging
import shlex
import time
import uuid
from dataclasses import dataclass
from typing import Any

from minisweagent.agents.default import DefaultAgent
from minisweagent.agents.interactive import InteractiveAgent

from .chat import NOTHING, carry, from_chat, reason, seen, text_of
from .compact import TAIL_SHARE, compact, preface, write_archive
from .env import drex_from_env, home, limits
from .messages import Message, tokens
from .prune import newest
from .recall import recall

logger = logging.getLogger(__name__)

AGENT = "mini-swe-agent"
_HOW = (
    'run the command recall "<question>" on its own, with one to ten questions each in quotes, and it prints the '
    "passages that answer them."
)
_SHELL = set("();<>|&")


def _window(model: Any) -> float:
    """The model's context window as LiteLLM knows it, which mini-swe-agent already uses for cost."""
    try:
        import litellm

        return float(litellm.get_model_info(model.config.model_name)["max_input_tokens"]) or 200_000
    except Exception:
        return 200_000


def questions(command: str) -> list[str] | None:
    """The questions of a `recall` command given on its own; None for any other command."""
    try:
        lex = shlex.shlex(command, posix=True, punctuation_chars=True)
        lex.whitespace_split = True
        words = list(lex)
    except ValueError:
        return None
    if not words or words[0] != "recall" or any(set(w) <= _SHELL for w in words):
        return None
    return [w for w in words[1:] if w.strip()]


@dataclass
class _Cut:
    first: int  # the row the kept tail starts at
    row: dict[str, Any]  # that row, to tell a new run's messages from these
    text: str
    cut: dict[str, tuple[float, float]]
    tail_from: int  # the message the kept tail starts at
    n: int  # how many messages the session had at the cut


class Drexpactor:
    """The cut, kept apart from the agent's messages: each query is sent the rows before the cut's tail as the cut."""

    def __init__(self, model: Any) -> None:
        self.session = f"{AGENT}-{uuid.uuid4().hex[:12]}"
        self.window = _window(model)
        self.stats = {"compactions": 0, "recalls": 0, "drex_usd": 0.0}
        self._cut: _Cut | None = None
        self._rows: list[dict[str, Any]] = []
        self._sent: list[dict[str, Any]] = []
        self._not_before = 0.0  # after a failure, not again on every step
        if drex_from_env(AGENT):
            for wrong in limits(self.window).wrong:
                logger.warning("drexpactor: %s", wrong)

    def view(self, rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """What the model is sent for the agent's `rows`."""
        self._rows = rows
        c = self._cut
        if c and (len(rows) <= c.first or rows[c.first] is not c.row):
            self._cut = c = None  # a new run
        if any("role" not in r for r in rows):
            # shortcut: Responses API models keep other items; they are sent as they are until someone needs them.
            return rows
        k = 0
        while k < len(rows) and rows[k].get("role") == "system":
            k += 1
        msgs, where = from_chat(rows[k:])
        drex = drex_from_env(AGENT)
        why = self._due(rows[:k], msgs) if drex else None
        if why:
            try:
                self._compact(rows, k, msgs, where, drex, why)
            except Exception as e:
                self._not_before = time.monotonic() + 300
                logger.warning("drexpactor: %s; the whole session is sent, and Drex is asked again in 5 minutes", e)
        self._sent = self._apply(rows, k)
        return self._sent

    def _due(self, system: list[dict[str, Any]], msgs: list[Message]) -> str | None:
        """Why the session is to be cut now, None when it is not."""
        c = self._cut
        size = sum(len(text_of(r.get("content"))) / 3 for r in system)
        if c:
            size += len(c.text) / 3 + sum(map(tokens, msgs[c.tail_from :]))
        else:
            size += sum(map(tokens, msgs))
        set_, most = limits(self.window), 0.7 * self.window
        limit, by = (set_.at, set_.by) if 0 < set_.at <= most else (most, "the 70% limit in mini-swe-agent")
        # After a cut the next waits until the session has grown by a quarter of the budget: a context still over
        # the limit because its system prompt is large is not cut again on every step.
        grown = sum(tokens(m) for m in msgs[c.n :]) if c else float("inf")
        due = size >= limit and grown >= TAIL_SHARE * set_.budget and time.monotonic() >= self._not_before
        return reason(size, self.window, by) if due else None

    def _compact(
        self, rows: list[dict[str, Any]], k: int, msgs: list[Message], where: list[int], drex: Any, why: str
    ) -> None:
        budget = limits(self.window).budget
        # The newest messages that fit a quarter of the budget stay, and always the whole last turn: its outputs are
        # still unread.
        last = max((i for i, m in enumerate(msgs) if m.role == "assistant"), default=len(msgs))
        tail_from = min(newest(msgs, TAIL_SHARE * budget), last)
        if tail_from in (0, len(msgs)):
            return  # nothing before the newest turns to cut yet
        r = compact(msgs, drex, budget, tail_from=tail_from, prior=self._cut.cut if self._cut else None)
        archive = write_archive(home() / "archives", self.session, msgs)
        text = preface(archive, _HOW) + f"\n\n<session>\n{r.head}\n</session>"
        first = k + where[tail_from]
        self._cut = _Cut(first, rows[first], text, r.cut, tail_from, len(msgs))
        self.stats["compactions"] += 1
        self.stats["drex_usd"] += r.stats["drex_usd"]
        logger.info(
            "drexpactor: kept %dK tokens of the earlier session, %d pieces cut, in %.1fs for $%.4f. %s",
            round(len(text) / 3000),
            r.stats["cut"],
            r.stats["seconds"],
            r.stats["drex_usd"],
            why,
        )

    def _apply(self, rows: list[dict[str, Any]], k: int) -> list[dict[str, Any]]:
        c = self._cut
        if not c:
            return rows
        tail = rows[c.first :]
        if tail and tail[0].get("role") == "user":
            return rows[:k] + [carry(tail[0], c.text), *tail[1:]]
        return rows[:k] + [{"role": "user", "content": c.text}, *tail]

    def answer(self, command: str) -> dict[str, Any] | None:
        """The output of a `recall` command, once there is a cut to recall from; None for any other command."""
        qs = questions(command)
        if qs is None or not self._cut:
            return None
        drex = drex_from_env(AGENT)
        if not drex:
            return _output(
                "DREX_API_KEY is not set. Read the archive file named in the compaction note by line number."
            )
        if not qs:
            return _output('recall: give one to ten plain questions, each in quotes: recall "<question>"')
        k = 0
        while k < len(self._rows) and self._rows[k].get("role") == "system":
            k += 1
        msgs, _ = from_chat(self._rows[k:])
        write_archive(home() / "archives", self.session, msgs)
        try:
            # Nothing the model has in front of it is returned again: what it was sent, and its reply since.
            r = recall(
                msgs, drex, qs[:10], budget=min(10_000, 1000 * len(qs[:10])), have=seen(self._sent + self._rows[-1:])
            )
        except Exception as e:
            return _output(f"drexpactor: {e}")
        self.stats["recalls"] += 1
        self.stats["drex_usd"] += r.stats["drex_usd"]
        return _output(r.text or NOTHING, 0)


def _output(text: str, returncode: int = 1) -> dict[str, Any]:
    return {"output": text, "returncode": returncode, "exception_info": ""}


class _Model:
    """The agent's model, sent the cut session."""

    def __init__(self, model: Any, d: Drexpactor) -> None:
        self._model, self._d = model, d

    def __getattr__(self, name: str) -> Any:
        return getattr(self._model, name)

    def query(self, messages: list[dict[str, Any]], **kwargs: Any) -> dict[str, Any]:
        return self._model.query(self._d.view(messages), **kwargs)


class _Env:
    """The agent's environment, with `recall` answered before it reaches the shell."""

    def __init__(self, env: Any, d: Drexpactor) -> None:
        self._env, self._d = env, d

    def __getattr__(self, name: str) -> Any:
        return getattr(self._env, name)

    def execute(self, action: dict[str, Any], *args: Any, **kwargs: Any) -> dict[str, Any]:
        return self._d.answer(str(action.get("command", ""))) or self._env.execute(action, *args, **kwargs)


class _Drexpactor:
    def __init__(self, model: Any, env: Any, **kwargs: Any) -> None:
        self.drexpactor = Drexpactor(model)
        super().__init__(_Model(model, self.drexpactor), _Env(env, self.drexpactor), **kwargs)

    def serialize(self, *extra_dicts: dict) -> dict:
        return super().serialize({"info": {"drexpactor": dict(self.drexpactor.stats)}}, *extra_dicts)


class DrexpactorAgent(_Drexpactor, InteractiveAgent):
    """mini-swe-agent's interactive agent, the one `mini` runs, with Drexpactor."""


class DrexpactorDefaultAgent(_Drexpactor, DefaultAgent):
    """mini-swe-agent's default agent, for batch runs, with Drexpactor."""
