from __future__ import annotations

import json
from collections.abc import Sequence
from typing import Any

import pytest

pytest.importorskip("openhands.sdk")

from openhands.sdk import Agent, Conversation  # noqa: E402
from openhands.sdk.context.condenser import CondenserBase  # noqa: E402
from openhands.sdk.context.view import View  # noqa: E402
from openhands.sdk.event import CondensationRequest  # noqa: E402
from openhands.sdk.event.condenser import Condensation  # noqa: E402
from openhands.sdk.llm import Message, MessageToolCall, TextContent  # noqa: E402
from openhands.sdk.testing import TestLLM  # noqa: E402
from openhands.sdk.tool import Action, Observation, Tool, ToolDefinition, ToolExecutor, register_tool  # noqa: E402
from pydantic import PrivateAttr  # noqa: E402

from drexpactor.openhands import DrexpactorCondenser  # noqa: E402


def big(tag: str) -> str:
    return "\n".join(f"{tag} line {n} {'.' * 40}" for n in range(60))


class CatAction(Action):
    path: str


class CatObservation(Observation):
    pass


class _Cat(ToolExecutor[CatAction, CatObservation]):
    OUT = {"dead.ts": big("DEAD"), "live.ts": big("LIVE"), "test": big("LIVE run")}

    def __call__(self, action: CatAction, conversation: Any = None) -> CatObservation:
        return CatObservation.from_text(self.OUT.get(action.path, "ok"))


class CatTool(ToolDefinition[CatAction, CatObservation]):
    @classmethod
    def create(cls, conv_state: Any = None, **params: Any) -> Sequence[CatTool]:
        return [
            cls(description="Print a file.", action_type=CatAction, observation_type=CatObservation, executor=_Cat())
        ]


register_tool(CatTool.name, CatTool)


class Fallback(CondenserBase):
    """Counts the views it is given, and leaves them as they are."""

    _seen: list[int] = PrivateAttr(default_factory=list)

    def condense(self, view: View, agent_llm: Any = None) -> View:
        self._seen.append(len(view))
        return view


def call(n: int, tool: str, **args: Any) -> MessageToolCall:
    return MessageToolCall(id=f"c{n}", name=tool, arguments=json.dumps(args), origin="completion")


def step(n: int, *calls: MessageToolCall) -> Message:
    return Message(role="assistant", content=[TextContent(text=f"Step {n}.")], tool_calls=list(calls))


def run(steps: list[Message], condenser: CondenserBase, tmp_path: Any, system: str = "You are a coding agent.") -> Any:
    llm = TestLLM.from_messages([*steps, Message(role="assistant", content=[TextContent(text="Done.")])])
    agent = Agent(
        llm=llm,
        tools=[Tool(name="cat"), Tool(name="recall")],
        condenser=condenser,
        include_default_tools=[],
        system_prompt=system,
    )
    convo = Conversation(agent=agent, workspace=str(tmp_path / "work"), visualizer=None)
    convo.send_message("Fix the failing test. Never edit src/generated.")
    convo.run()
    return convo


@pytest.fixture
def drex(server, tmp_path, monkeypatch):
    url, seen, fail = server
    for k, v in {
        "DREX_API_KEY": "k",
        "DREX_BASE_URL": url,
        "DREXPACTOR_HOME": str(tmp_path / "dx"),
        "DREXPACTOR_AT": "2200",
        "DREXPACTOR_KEEP": "0.5",
    }.items():
        monkeypatch.setenv(k, v)
    return seen, fail


def test_the_cut_replaces_the_earlier_events_and_recall_brings_them_back(drex, tmp_path, caplog) -> None:
    seen, _ = drex
    caplog.set_level("INFO", logger="drexpactor.openhands")
    steps = [
        step(1, call(1, "cat", path="dead.ts")),
        step(2, call(2, "cat", path="live.ts")),
        step(3, call(3, "cat", path="x")),
        step(4, call(4, "recall", questions=["What was in dead.ts?"])),
    ]
    convo = run(steps, DrexpactorCondenser(), tmp_path)
    cuts = [e for e in convo.state.events if isinstance(e, Condensation)]
    assert len(cuts) == 1 and cuts[0].summary.startswith("What follows is not a summary.")
    assert "Never edit src/generated." in cuts[0].summary and "omitted" in cuts[0].summary
    view = convo.state.view
    assert view.events[0].__class__.__name__ == "SystemPromptEvent" and view.events[1].summary == cuts[0].summary
    dead = next(e for e in convo.state.events if getattr(e, "tool_call_id", "") == "c1" and hasattr(e, "observation"))
    assert dead.id in cuts[0].forgotten_event_ids and "DEAD line 5" not in cuts[0].summary
    assert "(DREXPACTOR_AT=2200)" in caplog.text
    assert seen[0]["headers"]["x-nace-agent"] == "openhands"
    recalled = [e for e in convo.state.events if getattr(e, "tool_name", "") == "recall" and hasattr(e, "observation")]
    assert "DEAD line 0" in recalled[0].observation.text and len(seen) == 2


def test_a_later_cut_reads_the_whole_session_and_judges_nothing_twice(drex, tmp_path) -> None:
    seen, _ = drex
    files = ["dead.ts", "live.ts", "x", "test", "x", "dead.ts", "x"]
    convo = run([step(n, call(n, "cat", path=f)) for n, f in enumerate(files, 1)], DrexpactorCondenser(), tmp_path)
    cuts = [e for e in convo.state.events if isinstance(e, Condensation)]
    assert len(cuts) == len(seen) >= 2
    asked = [i for s in seen for i in s["questions"]]
    assert len(asked) == len(set(asked))
    assert "Never edit src/generated." in cuts[-1].summary  # the first user message, from before the first cut
    assert "DEAD line 5" not in cuts[-1].summary and "archive L" in cuts[-1].summary


def test_a_large_system_prompt_is_not_cut_again_on_every_step(drex, tmp_path) -> None:
    files = ["dead.ts", "x", "x", "x", "x"]
    steps = [step(n, call(n, "cat", path=f)) for n, f in enumerate(files, 1)]
    convo = run(steps, DrexpactorCondenser(), tmp_path, system="x" * 7_000)  # over DREXPACTOR_AT by itself
    assert len([e for e in convo.state.events if isinstance(e, Condensation)]) == 1


def test_recall_before_any_cut_has_nothing_to_add(drex, tmp_path) -> None:
    seen, _ = drex
    convo = run([step(1, call(1, "recall", questions=["What was in dead.ts?"]))], DrexpactorCondenser(), tmp_path)
    out = next(e for e in convo.state.events if getattr(e, "tool_name", "") == "recall" and hasattr(e, "observation"))
    assert out.observation.text.startswith("The archive holds nothing more") and not seen


def test_a_batch_of_tool_calls_is_not_split(drex, tmp_path) -> None:
    steps = [
        step(1, call(1, "cat", path="dead.ts")),
        step(2, call(21, "cat", path="live.ts"), call(22, "cat", path="x"), call(23, "cat", path="test")),
        step(3, call(3, "cat", path="x")),
    ]
    convo = run(steps, DrexpactorCondenser(), tmp_path)
    assert [e for e in convo.state.events if isinstance(e, Condensation)]
    ids = [getattr(e, "tool_call_id", None) for e in convo.state.view.events]
    kept = {i for i in ids if i in ("c21", "c22", "c23")}
    assert kept in (set(), {"c21", "c22", "c23"}) and ids.count("c21") in (0, 2)


def test_a_request_is_cut_below_the_limit(drex, tmp_path) -> None:
    convo = run(
        [step(1, call(1, "cat", path="dead.ts")), step(2, call(2, "cat", path="x"))], DrexpactorCondenser(), tmp_path
    )
    assert not [e for e in convo.state.events if isinstance(e, Condensation)]
    view = View.from_events([*convo.state.events, CondensationRequest()])
    assert view.unhandled_condensation_request
    assert isinstance(DrexpactorCondenser().condense(view), Condensation)


def test_without_a_key_or_with_drex_down_the_fallback_runs(drex, tmp_path, monkeypatch) -> None:
    seen, fail = drex
    fail.append(400)
    fallback = Fallback()
    convo = run(
        [step(n, call(n, "cat", path=f)) for n, f in enumerate(["dead.ts", "live.ts", "x", "x"], 1)],
        DrexpactorCondenser(fallback=fallback),
        tmp_path,
    )
    assert not [e for e in convo.state.events if isinstance(e, Condensation)]
    assert len(seen) == 1 and len(fallback._seen) >= 3  # and Drex is not asked again on every step
    monkeypatch.delenv("DREX_API_KEY")
    fallback = Fallback()
    run([step(1, call(1, "cat", path="dead.ts"))], DrexpactorCondenser(fallback=fallback), tmp_path / "b")
    assert fallback._seen and len(seen) == 1
    with pytest.raises(Exception, match="no fallback"):
        DrexpactorCondenser().condense(View.from_events([*convo.state.events, CondensationRequest()]))


def test_the_condenser_round_trips_as_agent_config() -> None:
    c = DrexpactorCondenser(fallback=Fallback())
    back = CondenserBase.model_validate(c.model_dump())
    assert isinstance(back, DrexpactorCondenser) and isinstance(back.fallback, Fallback)
