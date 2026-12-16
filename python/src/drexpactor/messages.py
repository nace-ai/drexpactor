"""A session as Drexpactor sees it, whatever the agent that wrote it. The port of `src/messages.ts`."""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any

# Characters a token is counted as before any reply calibrates the meter.
CHARS_PER_TOKEN = 3.0
_MESSAGE_OVERHEAD_CHARS = 12


@dataclass
class ToolCall:
    id: str
    name: str
    args: Any


@dataclass
class Message:
    """`user` (`own` when the user wrote it), `assistant` (its text and `calls`), or `tool` (the output of the call
    `call_id`)."""

    role: str
    text: str = ""
    own: bool = True
    calls: list[ToolCall] = field(default_factory=list)
    call_id: str = ""
    name: str = ""
    error: bool = False
    image_chars: int = 0


def py_json(value: Any, ascii: bool = False) -> str:
    return json.dumps(value, ensure_ascii=ascii, default=str)


def message_chars(m: Message) -> int:
    if m.role == "assistant":
        size = len(m.text)
        for c in m.calls:
            size += len(c.name) + len(py_json(c.args, True))
    else:
        size = len(m.text) + m.image_chars
    return size + _MESSAGE_OVERHEAD_CHARS


def tokens(m: Message) -> float:
    return message_chars(m) / CHARS_PER_TOKEN


def call_line(c: ToolCall) -> str:
    return f"[tool_use: {c.name} {py_json(c.args)}]"


def rendered(messages: list[Message]) -> str:
    """The messages as one text, the way the eval shows a session to its answering model."""
    lines: list[str] = []
    for m in messages:
        if m.role == "user":
            lines.append(f"[user] {m.text}")
        elif m.role == "assistant":
            lines.append(f"[assistant] {m.text}" + "".join("\n" + call_line(c) for c in m.calls))
        else:
            lines.append(f"[tool_result] {m.text}")
    return "\n".join(lines)
