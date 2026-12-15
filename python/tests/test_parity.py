"""The Python port against the TypeScript core: the same sessions, the same Drex, the same requests and cut. The
cases are `parity.json`, written by `parity.ts`."""

from __future__ import annotations

import hashlib
import json
import re
from pathlib import Path
from typing import Any

import pytest

from drexpactor import CHUNK, TAIL_SHARE, Message, ToolCall, compact, newest, recall, rendered
from drexpactor.drex import json_len
from drexpactor.session import read_session

SAVED = json.loads((Path(__file__).parent / "parity.json").read_text(encoding="utf-8"))


def fnv(s: str) -> int:
    h = 0x811C9DC5
    for c in s:
        h = ((h ^ ord(c)) * 0x01000193) & 0xFFFFFFFF
    return h


def digest(s: str) -> str:
    return f"sha256:{hashlib.sha256(s.encode()).hexdigest()}:{len(s)}" if len(s) > 2000 else s


class Fake:
    """parity.ts's Drex: every answer is a hash of the question id and the criterion."""

    def __init__(self) -> None:
        self.usage: dict[str, Any] = {"requests": 0, "input_tokens": 0, "usd": 0.0, "seconds": 0.0}
        self.requests: list[dict[str, Any]] = []

    def ask(self, state: str, questions: dict[str, dict[str, Any]]) -> dict[str, dict[str, Any]]:
        self.requests.append(
            {
                "ids": list(questions),
                "state": digest(state),
                "questions": digest(json.dumps(questions, ensure_ascii=False, separators=(",", ":"))),
            }
        )
        self.usage["requests"] += 1
        self.usage["input_tokens"] += len(state)
        return {
            qid: {"type": "choice", "probabilities": {k: (fnv(f"{qid}/{k}") % 1000) / 1000 for k in q["criteria"]}}
            for qid, q in questions.items()
        }

    def sorted(self) -> list[dict[str, Any]]:
        return sorted(self.requests, key=lambda r: r["ids"][0])


def message(m: dict[str, Any]) -> Message:
    calls = [ToolCall(c["id"], c["name"], c.get("args")) for c in m.get("calls", [])]
    return Message(
        m["role"],
        m.get("text", ""),
        m.get("own", True),
        calls,
        m.get("callId", ""),
        m.get("name", ""),
        m.get("error", False),
        m.get("imageChars", 0),
    )


def big() -> list[Message]:
    """parity.ts's `big`, from the same recipe."""
    m = [Message("user", "Read every log and find the slow request.")]
    for k in range(1, 37):
        m.append(
            Message(
                "assistant",
                f"Log {k} read; still looking." if k % 5 == 0 else "",
                calls=[ToolCall(f"b{k}", "read", {"path": f"logs/{k}.log"})],
            )
        )
        text = "\n".join(
            f"{k}:{i} GET /api/v{k % 3}/items/{(i * 37) % 1000} {(i * k) % 97}ms {'#' * ((i * 7) % 41)}"
            for i in range(400)
        )
        m.append(Message("tool", text, call_id=f"b{k}", name="read"))
    m.append(Message("assistant", "Request 5:12 is the slow one."))
    return m


def session(name: str) -> list[Message]:
    if name == "big":
        return big()
    raw = SAVED["sessions"]["mixed"] + SAVED["sessions"]["more"] if name == "later" else SAVED["sessions"][name]
    return [message(m) for m in raw]


def snake(stats: dict[str, Any]) -> dict[str, Any]:
    return {re.sub(r"([A-Z])", r"_\1", k).lower(): v for k, v in stats.items()}


@pytest.mark.parametrize("case", SAVED["cases"], ids=[c["name"] for c in SAVED["cases"]])
def test_the_same_requests_and_cut_as_typescript(case: dict[str, Any]) -> None:
    messages = session(case["session"])
    tail = newest(messages, TAIL_SHARE * case["budget"])
    assert tail == case["tailFrom"]
    assert digest(read_session(messages, CHUNK).archive) == case["archive"]

    drex = Fake()
    prior = {k: tuple(v) for k, v in case["prior"].items()} if "prior" in case else None
    r = compact(messages, drex, case["budget"], tail_from=tail, prior=prior)
    want = case["compact"]
    assert drex.sorted() == want["requests"]
    assert {k: list(v) for k, v in r.cut.items()} == want["cut"]
    assert {k: v for k, v in r.stats.items() if k != "seconds"} == snake(want["stats"])
    assert digest(r.head) == want["head"]

    if "recall" in case:
        want = case["recall"]
        drex = Fake()
        got = recall(messages, drex, want["queries"], want["budget"], r.head + "\n" + rendered(messages[tail:]))
        assert drex.sorted() == want["requests"]
        assert got.picked == want["picked"]
        assert {k: v for k, v in got.stats.items() if k != "seconds"} == snake(want["stats"])
        assert digest(got.text) == want["text"]


def test_lengths_are_javascripts() -> None:
    assert json_len({"a": 'é "中" \n'}) == len('{"a":"é \\"中\\" \\n"}')
