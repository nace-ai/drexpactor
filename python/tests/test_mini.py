from __future__ import annotations

import json
import sys
import types
from typing import Any

import pytest


class _DefaultAgent:
    """The parts of mini-swe-agent's `DefaultAgent` the agent builds on: its step, and its trajectory."""

    def __init__(self, model: Any, env: Any, **kwargs: Any) -> None:
        self.model, self.env, self.messages = model, env, [{"role": "system", "content": "You are mini."}]
        self.messages.append({"role": "user", "content": "Fix the failing test. Never edit src/generated."})

    def step(self) -> None:
        message = self.model.query(self.messages)
        self.messages.append(message)
        for a in message["extra"]["actions"]:
            out = self.env.execute(a)
            self.messages.append({"role": "tool", "tool_call_id": a["tool_call_id"], "content": out["output"]})

    def serialize(self, *extra_dicts: dict) -> dict:
        data: dict[str, Any] = {"info": {}, "messages": self.messages}
        for d in extra_dicts:
            data["info"].update(d.get("info", {}))
        return data


for name, attrs in {
    "minisweagent": {},
    "minisweagent.agents": {},
    "minisweagent.agents.default": {"DefaultAgent": _DefaultAgent},
    "minisweagent.agents.interactive": {"InteractiveAgent": type("InteractiveAgent", (_DefaultAgent,), {})},
}.items():
    sys.modules.setdefault(name, types.ModuleType(name)).__dict__.update(attrs)

from drexpactor.chat import from_chat  # noqa: E402
from drexpactor.mini import DrexpactorAgent, questions  # noqa: E402


def big(tag: str) -> str:
    return "\n".join(f"{tag} line {n} {'.' * 40}" for n in range(60))


class Model:
    """Replies with one bash command a step, and keeps what it was sent."""

    config = types.SimpleNamespace(model_name="unknown/model")

    def __init__(self, commands: list[str]) -> None:
        self.commands, self.sent = list(commands), []

    def query(self, messages: list[dict[str, Any]]) -> dict[str, Any]:
        self.sent.append(messages)
        n = len(self.sent)
        cmd = self.commands.pop(0)
        call = {
            "id": f"c{n}",
            "type": "function",
            "function": {"name": "bash", "arguments": json.dumps({"command": cmd})},
        }
        return {
            "role": "assistant",
            "content": f"Step {n}.",
            "tool_calls": [call],
            "extra": {"actions": [{"command": cmd, "tool_call_id": f"c{n}"}]},
        }


class Env:
    OUT = {"cat dead.ts": big("DEAD"), "cat live.ts": big("LIVE"), "npm test": big("LIVE run")}

    def __init__(self) -> None:
        self.ran: list[str] = []

    def execute(self, action: dict[str, Any], cwd: str = "") -> dict[str, Any]:
        self.ran.append(action["command"])
        return {"output": self.OUT.get(action["command"], "ok"), "returncode": 0, "exception_info": ""}


@pytest.fixture
def drex(server, tmp_path, monkeypatch):
    url, seen, fail = server
    for k, v in {
        "DREX_API_KEY": "k",
        "DREX_BASE_URL": url,
        "DREXPACTOR_HOME": str(tmp_path),
        "DREXPACTOR_AT": "2200",
        "DREXPACTOR_KEEP": "0.5",
    }.items():
        monkeypatch.setenv(k, v)
    return seen, fail


def agent(*commands: str) -> tuple[DrexpactorAgent, Model, Env]:
    model, env = Model(list(commands)), Env()
    return DrexpactorAgent(model, env), model, env


def contents(messages: list[dict[str, Any]]) -> str:
    return "\n".join(str(m.get("content")) for m in messages)


def test_text_based_commands_and_their_outputs_read_as_calls() -> None:
    rows = [
        {"role": "user", "content": "Fix it."},
        {"role": "assistant", "content": "```bash\nls\n```", "extra": {"actions": [{"command": "ls"}]}},
        {"role": "user", "content": "<output>a.ts</output>", "extra": {"raw_output": "a.ts"}},
        {"role": "user", "content": "Now test.", "extra": {}},
        {"role": "exit", "content": "", "extra": {"exit_status": "Submitted"}},
    ]
    msgs, at = from_chat(rows)
    assert [(m.role, m.call_id) for m in msgs] == [("user", ""), ("assistant", ""), ("tool", "m1.0"), ("user", "")]
    assert msgs[1].calls[0].args == {"command": "ls"} and at == [0, 1, 2, 3]


def test_the_model_is_sent_the_cut_and_the_trajectory_stays_whole(drex) -> None:
    seen, _ = drex
    a, model, env = agent("cat dead.ts", "cat live.ts", "sed -i s/a/b/ live.ts", "ls", "npm test", "ls")
    for _ in range(3):
        a.step()
    sent = model.sent[-1]
    assert [m["role"] for m in sent] == ["system", "user", "assistant", "tool"]  # the last turn stays whole
    cut = sent[1]["content"]
    assert cut.startswith("What follows is not a summary.") and 'recall "<question>"' in cut
    assert "Never edit src/generated." in cut and "omitted" in cut and "DEAD line 5" not in contents(sent)
    assert "DEAD line 5" in contents(a.messages)  # the agent's own messages, and so its trajectory, stay whole
    assert seen[0]["headers"]["x-nace-agent"] == "mini-swe-agent"
    assert a.serialize()["info"]["drexpactor"]["compactions"] == 1

    # A short step is not cut again; the cut is still sent.
    a.step()
    assert model.sent[-1][1]["content"] == cut and len(model.sent[-1]) == 6 and len(seen) == 1
    # Once the session grows by a quarter of the budget it is, and nothing the first cut judged is asked again.
    asked = {i for s in seen for i in s["questions"]}
    a.step()
    a.step()
    assert a.drexpactor.stats["compactions"] == 2 and not ({i for s in seen[1:] for i in s["questions"]} & asked)
    assert "DEAD line 5" not in contents(model.sent[-1])


def turn(n: int, cmd: str) -> list[dict[str, Any]]:
    call = {"id": f"c{n}", "type": "function", "function": {"name": "bash", "arguments": json.dumps({"command": cmd})}}
    return [
        {"role": "assistant", "content": "", "tool_calls": [call], "extra": {"actions": [{"command": cmd}]}},
        {"role": "tool", "tool_call_id": f"c{n}", "content": Env.OUT.get(cmd, "ok")},
    ]


def test_the_log_says_why_it_compacted_and_what_setting_is_wrong(drex, caplog, monkeypatch) -> None:
    caplog.set_level("INFO", logger="drexpactor.mini")
    a, _, _ = agent("ls")
    a.messages += [*turn(1, "cat dead.ts"), *turn(2, "cat live.ts"), *turn(3, "ls")]
    a.step()
    assert "(DREXPACTOR_AT=2200)" in caplog.text and "not valid" not in caplog.text
    monkeypatch.setenv("DREXPACTOR_AT", "300k")
    agent("ls")
    assert 'DREXPACTOR_AT="300k" is not valid, so the default 180000 is used' in caplog.text


def test_the_cut_rides_on_the_users_message_the_tail_starts_with(drex) -> None:
    a, model, _ = agent("ls")
    a.messages += [*turn(1, "cat dead.ts"), *turn(2, "cat live.ts"), {"role": "user", "content": "Now test."}]
    a.messages += turn(3, "ls")
    a.step()
    sent = model.sent[-1]
    assert [m["role"] for m in sent] == ["system", "user", "assistant", "tool"]
    assert sent[1]["content"].startswith("What follows") and sent[1]["content"].endswith("</session>\n\nNow test.")
    assert a.messages[6] == {"role": "user", "content": "Now test."}


def test_a_large_system_prompt_is_not_cut_again_on_every_step(drex) -> None:
    a, model, _ = agent("cat dead.ts", "ls", "ls", "ls", "cat live.ts", "ls")
    a.messages[0]["content"] = "x" * 7_000  # over DREXPACTOR_AT by itself
    for _ in range(5):
        a.step()
    assert a.drexpactor.stats["compactions"] == 1
    a.step()  # once the session has grown by a quarter of the budget
    assert a.drexpactor.stats["compactions"] == 2


def test_recall_is_answered_before_it_reaches_the_shell(drex) -> None:
    a, _, env = agent("cat dead.ts", "cat live.ts", "x")
    a.env.execute({"command": 'recall "What was in dead.ts?"'})
    assert env.ran[0] == 'recall "What was in dead.ts?"'  # no cut yet, so no recall: the shell gets it
    for _ in range(3):
        a.step()
    out = a.env.execute({"command": "recall 'What was in dead.ts?' \"And live.ts?\""})
    assert out["returncode"] == 0 and "DEAD line 0" in out["output"] and env.ran[-1] == "x"
    assert a.env.execute({"command": "recall"})["returncode"] == 1
    a.env.execute({"command": 'recall "x" && ls'})
    assert env.ran[-1] == 'recall "x" && ls' and a.drexpactor.stats["recalls"] == 1


def test_recall_commands() -> None:
    assert questions("recall \"where is MAX_RETRY set?\" 'and why?'") == ["where is MAX_RETRY set?", "and why?"]
    assert questions('recall "a; b"') == ["a; b"]
    assert questions("recall x | head") is None and questions("recall 'x'; ls") is None
    assert questions("recalls x") is None and questions('recall "x') is None and questions("ls") is None


def test_without_a_key_or_with_drex_down_the_whole_session_is_sent(drex, monkeypatch) -> None:
    seen, fail = drex
    fail.append(400)
    a, model, _ = agent("cat dead.ts", "cat live.ts", "ls", "ls")
    for _ in range(4):
        a.step()
    assert model.sent[-1] is a.messages and len(seen) == 1  # and Drex is not asked again on every step
    monkeypatch.delenv("DREX_API_KEY")
    b, model, _ = agent("cat dead.ts", "cat live.ts", "ls")
    for _ in range(3):
        b.step()
    assert model.sent[-1] is b.messages and len(seen) == 1


def test_a_new_run_starts_without_the_cut(drex) -> None:
    a, model, _ = agent("cat dead.ts", "cat live.ts", "ls", "ls")
    for _ in range(3):
        a.step()
    assert a.drexpactor.stats["compactions"] == 1
    a.messages = [{"role": "system", "content": "You are mini."}, {"role": "user", "content": "Another task."}]
    a.step()
    assert model.sent[-1] is a.messages
