"""Drexpactor as a condenser for the OpenHands Software Agent SDK. When the context fills, Drex's cut of the session
takes the place of the earlier events, and the `recall` tool brings back what was cut:

    import drexpactor.openhands  # registers the recall tool
    from drexpactor.openhands import DrexpactorCondenser

    agent = Agent(llm=llm, tools=[Tool(name="terminal"), Tool(name="recall")], condenser=DrexpactorCondenser())

Without `DREX_API_KEY`, or for 5 minutes after Drex fails, `fallback` runs if one is given."""

from __future__ import annotations

import bisect
import logging
import time
import uuid
from collections.abc import Sequence
from typing import Any

from openhands.sdk.context.condenser.base import (
    CondenserBase,
    NoCondensationAvailableException,
    PipelinableCondenserBase,
)
from openhands.sdk.context.view import View
from openhands.sdk.event.condenser import Condensation
from openhands.sdk.llm import LLM
from openhands.sdk.tool import Action, Observation, ToolAnnotations, ToolDefinition, ToolExecutor, register_tool
from pydantic import Field, PrivateAttr

from .chat import NOTHING, RECALL, from_chat, reason, restore, save, seen, text_of
from .compact import TAIL_SHARE, compact, preface, write_archive
from .env import drex_from_env, home, limits
from .messages import tokens
from .prune import newest
from .recall import recall

logger = logging.getLogger(__name__)

AGENT = "openhands"
_HOW = "call the recall tool with a plain question, and it returns the passages that answer it."


def _rows(events: Sequence[Any]) -> list[dict[str, Any]]:
    """Each event as the OpenAI chat message the agent's model is sent for it."""
    return [
        e.to_llm_message().to_chat_dict(
            cache_enabled=False,
            vision_enabled=True,
            function_calling_enabled=True,
            force_string_serializer=False,
            send_reasoning_content=False,
        )
        for e in events
    ]


def _system(rows: list[dict[str, Any]]) -> int:
    k = 0
    while k < len(rows) and rows[k].get("role") == "system":
        k += 1
    return k


class DrexpactorCondenser(PipelinableCondenserBase):
    """Compacts at `DREXPACTOR_AT` (180000 tokens) or 70% of the agent's window, whichever is lower, and whenever the
    agent asks for a condensation. What the cut replaced is kept in `DREXPACTOR_HOME/openhands/`, named as the archive
    the cut points to: the next compaction and `recall` read the whole session again."""

    fallback: CondenserBase | None = Field(
        default=None, description="The condenser that runs without DREX_API_KEY, or while Drex cannot be reached."
    )
    _floor: float = PrivateAttr(default=0.0)  # the context's tokens just after the last cut
    _not_before: float = PrivateAttr(default=0.0)  # after a failure, not again on every step
    _checked: bool = PrivateAttr(default=False)  # the settings, once

    def handles_condensation_requests(self) -> bool:
        return True

    def condense(self, view: View, agent_llm: LLM | None = None) -> View | Condensation:
        drex = drex_from_env(AGENT)
        if not drex or time.monotonic() < self._not_before:
            return self._own(view, agent_llm)
        rows = _rows(view.events)
        k = _system(rows)
        size = sum(len(text_of(r.get("content"))) / 3 for r in rows[:k]) + sum(map(tokens, from_chat(rows[k:])[0]))
        window = (agent_llm.effective_max_input_tokens if agent_llm else None) or 200_000
        set_, most = limits(window), 0.7 * window
        limit, by = (set_.at, set_.by) if 0 < set_.at <= most else (most, "the 70% limit in OpenHands")
        if not self._checked:
            self._checked = True
            for wrong in set_.wrong:
                logger.warning("drexpactor: %s", wrong)
        # After a cut the next waits until the context has grown by a quarter of the budget: a context still over the
        # limit because its system prompt and tools are large is not cut again on every step.
        due = size >= limit and size >= self._floor + TAIL_SHARE * set_.budget
        if not (due or view.unhandled_condensation_request):
            return view
        try:
            why = reason(size, window, by) if due else "Compacted because the agent asked for it"
            cut = self._cut(view, rows, k, set_.budget, drex, why)
            if cut:
                return cut
        except Exception as e:
            self._not_before = time.monotonic() + 300
            logger.warning("drexpactor: %s; the fallback condenser runs instead, for the next 5 minutes", e)
        return self._own(view, agent_llm)

    def _own(self, view: View, agent_llm: LLM | None) -> View | Condensation:
        if self.fallback:
            return self.fallback.condense(view, agent_llm=agent_llm)
        if view.unhandled_condensation_request:
            raise NoCondensationAvailableException("drexpactor: Drex cannot compact now, and there is no fallback")
        return view

    def _cut(
        self, view: View, rows: list[dict[str, Any]], k: int, budget: float, drex: Any, why: str
    ) -> Condensation | None:
        stem, whole, prior, i, n = restore(rows[k:], home() / AGENT)
        msgs, where = from_chat(whole)
        live = i + n if i >= 0 else 0  # the first message of `whole` still in the view after an earlier cut

        def event(w: int) -> int:  # the view's event for row `w` of `whole`
            return k + (w - n + 1 if i >= 0 and w >= live else w)

        # The newest messages that fit a quarter of the budget stay, and always the whole last turn: its outputs are
        # still unread. The tail starts where the view may be cut, never inside a batch of tool calls.
        last = max((m for m, msg in enumerate(msgs) if msg.role == "assistant"), default=len(msgs))
        start = min(newest(msgs, TAIL_SHARE * budget), last)
        w = max(where[start] if start < len(msgs) else len(whole), live)
        t = max((x for x in view.manipulation_indices if k < x <= event(w)), default=0)
        if t <= k or (i >= 0 and t <= k + i + 1):
            return None  # nothing before the newest turns to cut yet
        w = t - k if i < 0 or t - k <= i else t - k + n - 1
        start = bisect.bisect_left(where, w)
        r = compact(msgs, drex, budget, tail_from=start, prior=prior)
        archive = write_archive(home() / "archives", stem or f"{AGENT}-{uuid.uuid4().hex[:12]}", msgs)
        text = preface(archive, _HOW) + f"\n\n<session>\n{r.head}\n</session>"
        save(home() / AGENT, archive.stem, text, whole[:w], r.cut)
        self._floor = (
            sum(len(text_of(x.get("content"))) / 3 for x in rows[:k]) + len(text) / 3 + sum(map(tokens, msgs[start:]))
        )
        logger.info(
            "drexpactor: kept %dK tokens of the earlier session, %d pieces cut, in %.1fs for $%.4f. %s",
            round(len(text) / 3000),
            r.stats["cut"],
            r.stats["seconds"],
            r.stats["drex_usd"],
            why,
        )
        return Condensation(
            forgotten_event_ids={e.id for e in view.events[k:t]},
            summary=text,
            summary_offset=k,
            llm_response_id=f"drexpactor-{uuid.uuid4().hex}",
        )


class RecallAction(Action):
    questions: list[str] = Field(
        min_length=1, max_length=10, description="Each thing you need to know, as a plain question."
    )


class RecallObservation(Observation):
    pass


class _Recall(ToolExecutor[RecallAction, RecallObservation]):
    def __call__(self, action: RecallAction, conversation: Any = None) -> RecallObservation:
        drex = drex_from_env(AGENT)
        if not drex:
            return RecallObservation.from_text(
                "DREX_API_KEY is not set. Read the archive file named in the compaction note by line number.",
                is_error=True,
            )
        questions = [q for q in action.questions if q.strip()][:10]
        if not questions or conversation is None:
            return RecallObservation.from_text("questions: give one to ten plain questions.", is_error=True)
        rows = _rows(conversation.state.view.events)
        live = rows[_system(rows) :]
        stem, whole, _, i, _ = restore(live, home() / AGENT)
        if i < 0:
            return RecallObservation.from_text(NOTHING)  # nothing was cut: it is all in context
        msgs, _ = from_chat(whole)
        write_archive(home() / "archives", stem, msgs)
        try:
            # What the model has in front of it: nothing in it is returned again.
            r = recall(msgs, drex, questions, budget=min(10_000, 1000 * len(questions)), have=seen(live))
        except Exception as e:
            return RecallObservation.from_text(f"drexpactor: {e}", is_error=True)
        return RecallObservation.from_text(r.text or NOTHING)


class RecallTool(ToolDefinition[RecallAction, RecallObservation]):
    """`recall`, which asks the session archive Drexpactor keeps."""

    @classmethod
    def create(cls, conv_state: Any = None, **params: Any) -> Sequence[RecallTool]:
        return [
            cls(
                description=RECALL["description"],
                action_type=RecallAction,
                observation_type=RecallObservation,
                executor=_Recall(),
                annotations=ToolAnnotations(
                    readOnlyHint=True, destructiveHint=False, idempotentHint=True, openWorldHint=True
                ),
            )
        ]


register_tool(RecallTool.name, RecallTool)
