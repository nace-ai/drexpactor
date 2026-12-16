"""A session cut into the things a compaction can keep, shorten or drop, each with an id Drex can be asked about. The
port of `src/session.ts`. Lengths and offsets count code points where TypeScript counts UTF-16 units: the two agree
on text with no character beyond U+FFFF, and a session is only ever read by the one port its agent runs."""

from __future__ import annotations

import math
from dataclasses import dataclass, field

from .messages import Message, ToolCall, py_json


@dataclass(eq=False)
class Part:
    """`t12.3`: the third piece of output t12, `body[start:end]` with its line end, `lines` counted from 1, and its
    lines in the archive."""

    id: str
    start: int
    end: int
    lines: tuple[int, int]
    archive: tuple[int, int] = (0, 0)


@dataclass(eq=False)
class Item:
    """`u3` a user message, `a7` an assistant's text, `t12` a tool call and, with the same number, its output. `msg` is
    the index of its message; an output is cut into `parts` at line ends."""

    id: str
    kind: str
    msg: int
    body: str
    archive: tuple[int, int]
    parts: list[Part] = field(default_factory=list)
    call: ToolCall | None = None


@dataclass
class Session:
    """`archive` is the whole session as text, every item under its id: what Drex reads, and the archive what is
    dropped stays in. `of` holds each message's items in order: text or user first, then calls."""

    messages: list[Message]
    items: list[Item]
    by_id: dict[str, Item]
    archive: str
    of: list[list[Item]]


def chomp(text: str) -> str:
    return text[:-1] if text.endswith("\n") else text


def pieces(body: str, size: float) -> list[Part]:
    """Pieces of about `size` characters ending at line ends; a line longer than that is cut where it is."""
    out: list[Part] = []
    start, start_line, line, pos, mid_line = 0, 1, 1, 0, False
    if len(body) > size * 1.5:
        while pos < len(body):
            nl = body.find("\n", pos)
            line_end = len(body) if nl < 0 else nl + 1
            end = min(line_end, pos + int(size))
            if pos > start and end - start > size:
                out.append(Part("", start, pos, (start_line, line if mid_line else line - 1)))
                start, start_line = pos, line
            pos = end
            mid_line = end != line_end
            if not mid_line:
                line += 1
    total = max(1, len(body.split("\n")) - (1 if body.endswith("\n") else 0))
    out.append(Part("", start, len(body), (start_line, max(start_line, total))))
    return out


def read_session(messages: list[Message], chunk_chars: float = math.inf) -> Session:
    """`chunk_chars` cuts long outputs into pieces Drex can be asked about one by one."""
    items: list[Item] = []
    of: list[list[Item]] = [[] for _ in messages]
    lines: list[str] = []
    number_of: dict[str, int] = {}
    users = texts = calls = 0

    def put(text: str) -> tuple[int, int]:
        start = len(lines) + 1
        lines.extend(text.split("\n"))
        return (start, len(lines))

    def add(item: Item) -> None:
        items.append(item)
        of[item.msg].append(item)

    for msg, m in enumerate(messages):
        if m.role == "user":
            users += 1
            uid = f"u{users}"
            add(Item(uid, "user", msg, m.text, put(f"[user {uid}] {m.text}")))
        elif m.role == "assistant":
            if m.text.strip():
                texts += 1
                aid = f"a{texts}"
                add(Item(aid, "text", msg, m.text, put(f"[assistant {aid}] {m.text}")))
            for call in m.calls:
                calls += 1
                number_of[call.id] = calls
                body = py_json(call.args)
                add(Item(f"t{calls}", "call", msg, body, put(f"[call t{calls}] {call.name} {body}"), call=call))
        else:
            number = number_of.get(m.call_id)
            if number is None:
                calls += 1
                number = calls
            tid = f"t{number}"
            start = len(lines) + 1
            lines.append(f"[output {tid}]")
            cut = pieces(m.text, chunk_chars)
            for n, p in enumerate(cut):
                p.id = f"{tid}.{n + 1}"
                if len(cut) > 1:
                    lines.append(f"[part {p.id}]")
                p.archive = put(chomp(m.text[p.start : p.end]))
            add(Item(tid, "result", msg, m.text, (start, len(lines)), parts=cut))
    by_id = {item.id: item for item in items if item.kind != "call"}
    return Session(messages, items, by_id, "\n".join(lines), of)
