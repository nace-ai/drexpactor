"""Drexpactor as Hermes Agent's context engine. When the context fills, Drex's cut of the session takes the place of
the earlier turns, and `recall` brings back what was cut. Without `DREX_API_KEY`, or when Drex cannot be reached,
Hermes's own compressor runs. This module is only loaded inside Hermes: it builds on Hermes's `ContextEngine`."""

from __future__ import annotations

import json
import logging
import re
import time
import uuid
from pathlib import Path
from typing import Any

from agent.context_engine import ContextEngine

from .chat import NOTHING, SEP, at, carry, from_chat, keep_share, seen, text_of
from .compact import TAIL_SHARE, compact, drex_from_env, home, keep, preface, write_archive
from .prune import newest
from .recall import recall

logger = logging.getLogger(__name__)

_HOW = "call the recall tool with a plain question, and it returns the passages that answer it."
_OPENING = preface("", "")[:40]
_ARCHIVE = re.compile(r"The archive is the file (.+?), readable by line number\.")

RECALL = {
    "name": "recall",
    "description": (
        "Ask the session archive. After a compaction, parts of the earlier session are cut from your context and a "
        "note marks each cut. recall takes what you need to know as plain questions and returns the passages of the "
        "earlier session that hold the answers, with their archive lines. When your context has cut notes "
        '("… omitted …; archive L…") and you need an exact name, value, piece of code or output from before them, '
        "call recall with the question before reading files again or guessing."
    ),
    "parameters": {
        "type": "object",
        "required": ["questions"],
        "properties": {
            "questions": {
                "type": "array",
                "minItems": 1,
                "maxItems": 10,
                "items": {"type": "string"},
                "description": "Each thing you need to know, as a plain question.",
            }
        },
    },
}


def _state_path(stem: str) -> Path:
    return home() / "hermes" / f"{stem}.json"


def _uncarry(m: dict[str, Any], text: str) -> list[dict[str, Any]] | None:
    """What is left of a message that carries the cut `text`: the user's own message, if any. None when it does not
    carry it."""
    c = m.get("content")
    if isinstance(c, str):
        if c == text:
            return []
        if c.startswith(text + SEP):
            return [{**m, "content": c[len(text) + len(SEP) :]}]
    elif isinstance(c, list) and c and isinstance(c[0], dict) and c[0].get("text") == text:
        return [{**m, "content": c[1:]}] if c[1:] else []
    return None


class DrexpactorEngine(ContextEngine):
    """The cut replaces Hermes's earlier turns, so what it replaced is kept in `DREXPACTOR_HOME/hermes/`, named as
    the archive the cut points to: the next compaction and `recall` read the whole session again, as in pi."""

    def __init__(self) -> None:
        self.session_id = ""
        self._model: dict[str, Any] = {}
        self._fallback: Any = None
        self._floor = 0  # the prompt's tokens just after the last cut
        self._cut_pending = False
        self._not_before = 0.0  # after a failure, not again on every turn: Hermes's own compressor runs meanwhile

    @property
    def name(self) -> str:
        return "drexpactor"

    def clone_for_agent(self) -> DrexpactorEngine:
        clone = DrexpactorEngine()
        clone.threshold_percent = self.threshold_percent
        if hasattr(self, "model_thresholds"):
            clone.model_thresholds = dict(self.model_thresholds)
        return clone

    def on_session_start(self, session_id: str, **kwargs: Any) -> None:
        self.session_id = session_id or self.session_id

    def on_session_reset(self) -> None:
        super().on_session_reset()
        self._floor, self._cut_pending = 0, False

    def update_from_response(self, usage: dict[str, Any]) -> None:
        self.last_prompt_tokens = int(usage.get("prompt_tokens") or 0)
        self.last_completion_tokens = int(usage.get("completion_tokens") or 0)
        self.last_total_tokens = int(usage.get("total_tokens") or 0)
        if self._cut_pending:
            self._floor, self._cut_pending = self.last_prompt_tokens, False

    def update_model(
        self,
        model: str,
        context_length: int,
        base_url: str = "",
        api_key: str = "",
        provider: str = "",
        api_mode: str = "",
    ) -> None:
        super().update_model(model, context_length, base_url, api_key, provider, api_mode)
        if at():
            self.threshold_tokens = min(self.threshold_tokens, int(at()))
        self._model = {
            "model": model,
            "context_length": context_length,
            "base_url": base_url,
            "api_key": api_key,
            "provider": provider,
            "api_mode": api_mode,
        }
        self._fallback = None

    def _budget(self) -> float:
        window = self.context_length or 200_000
        return keep_share() * (min(window, at()) if at() else window)

    def should_compress(self, prompt_tokens: int | None = None) -> bool:
        tokens = self.last_prompt_tokens if prompt_tokens is None else prompt_tokens
        if not self.threshold_tokens or tokens < self.threshold_tokens:
            return False
        # After a cut the next waits until the session has grown by a quarter of the budget: a context still over
        # the limit because its system prompt and tools are large is not cut again on every turn.
        return not self._floor or tokens >= self._floor + TAIL_SHARE * self._budget()

    def compress(
        self,
        messages: list[dict[str, Any]],
        current_tokens: int | None = None,
        focus_topic: str | None = None,
        force: bool = False,
        memory_context: str = "",
    ) -> list[dict[str, Any]]:
        drex = drex_from_env("hermes")
        if drex and time.monotonic() >= self._not_before:
            try:
                return self._cut(messages, drex)
            except Exception as e:
                self._not_before = time.monotonic() + 300
                logger.warning("drexpactor: %s; Hermes's own compaction runs instead, for the next 5 minutes", e)
        return self._own(
            messages, current_tokens=current_tokens, focus_topic=focus_topic, force=force, memory_context=memory_context
        )

    def _own(self, messages: list[dict[str, Any]], **kwargs: Any) -> list[dict[str, Any]]:
        """Hermes's built-in compressor, for the model Hermes last gave the engine."""
        if self._fallback is None:
            from agent.context_compressor import ContextCompressor

            if not self._model:
                raise RuntimeError("drexpactor: Hermes has not named the model yet, so its own compressor cannot run")
            m = self._model
            self._fallback = ContextCompressor(
                model=m["model"],
                quiet_mode=True,
                base_url=m["base_url"],
                api_key=m["api_key"],
                config_context_length=m["context_length"] or None,
                provider=m["provider"],
                api_mode=m["api_mode"],
            )
        before = self._fallback.compression_count
        out = self._fallback.compress(messages, **kwargs)
        self.compression_count += self._fallback.compression_count - before
        return out

    def _whole(
        self, convo: list[dict[str, Any]]
    ) -> tuple[str, list[dict[str, Any]], dict[str, tuple[float, float]] | None]:
        """The session's name, its messages with an earlier cut put back as the messages it replaced, and that cut."""
        for i, m in enumerate(convo):
            if m.get("role") != "user" or not text_of(m.get("content")).startswith(_OPENING):
                continue
            found = _ARCHIVE.search(text_of(m.get("content"))[:2000])
            stem = Path(found[1]).stem if found else ""
            path = _state_path(stem)
            if not stem or not path.is_file():
                continue
            state = json.loads(path.read_text(encoding="utf-8"))
            rest = _uncarry(m, state["text"])
            if rest is None:
                continue
            prior = {k: (v[0], v[1]) for k, v in state["cut"].items()}
            return stem, convo[:i] + state["before"] + rest + convo[i + 1 :], prior
        return self.session_id or uuid.uuid4().hex, list(convo), None

    def _cut(self, messages: list[dict[str, Any]], drex: Any) -> list[dict[str, Any]]:
        k = 0
        while k < len(messages) and messages[k].get("role") == "system":
            k += 1
        stem, whole, prior = self._whole(messages[k:])
        msgs, where = from_chat(whole)
        budget = self._budget()
        # The newest messages that fit a quarter of the budget stay, and always the whole last turn: its outputs are
        # still unread.
        last = max((i for i, m in enumerate(msgs) if m.role == "assistant"), default=len(msgs))
        tail_from = min(newest(msgs, TAIL_SHARE * budget), last)
        if tail_from == 0:
            raise ValueError("there is nothing before the newest turns to cut")
        r = compact(msgs, drex, budget, tail_from=tail_from, prior=prior)
        archive = write_archive(stem, msgs)
        text = preface(archive, _HOW) + f"\n\n<session>\n{r.head}\n</session>"
        first = where[tail_from] if tail_from < len(msgs) else len(whole)
        tail = list(whole[first:])
        if tail and tail[0].get("role") == "user":
            tail[0] = carry(tail[0], text)
        else:
            tail.insert(0, {"role": "user", "content": text})
        state = {"text": text, "before": whole[:first], "cut": r.cut}
        keep(_state_path(archive.stem), json.dumps(state, ensure_ascii=False, default=str))
        self.compression_count += 1
        self._cut_pending = True
        logger.info(
            "drexpactor: kept %dK tokens of the earlier session, %d pieces cut, in %.1fs for $%.4f",
            round(len(text) / 3000),
            r.stats["cut"],
            r.stats["seconds"],
            r.stats["drex_usd"],
        )
        return messages[:k] + tail

    def get_tool_schemas(self) -> list[dict[str, Any]]:
        return [RECALL]

    def handle_tool_call(self, name: str, args: dict[str, Any], **kwargs: Any) -> str:
        if name != "recall":
            return super().handle_tool_call(name, args, **kwargs)
        drex = drex_from_env("hermes")
        if not drex:
            return json.dumps(
                {"error": "DREX_API_KEY is not set. Read the archive file named in the compaction note by line number."}
            )
        questions = [q for q in (args or {}).get("questions") or [] if isinstance(q, str) and q.strip()][:10]
        if not questions:
            return json.dumps({"error": "questions: give one to ten plain questions."})
        live = [m for m in kwargs.get("messages") or [] if isinstance(m, dict) and m.get("role") != "system"]
        stem, whole, _ = self._whole(live)
        msgs, _ = from_chat(whole)
        write_archive(stem, msgs)
        # What the model has in front of it: nothing in it is returned again.
        have = seen(live)
        try:
            r = recall(msgs, drex, questions, budget=min(10_000, 1000 * len(questions)), have=have)
        except Exception as e:
            return json.dumps({"error": f"drexpactor: {e}"})
        return json.dumps({"recalled": r.text or NOTHING}, ensure_ascii=False)
