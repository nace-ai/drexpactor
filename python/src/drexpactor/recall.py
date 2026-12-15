"""What was cut comes back when it is asked for: Drex reads the whole session together with what the agent is asked
now, and picks the cut pieces that hold the answer. The port of `src/recall.ts`, with Drex's ranking only."""

from __future__ import annotations

import time
from dataclasses import dataclass
from functools import cmp_to_key
from typing import Any

from .drex import json_len, parallel
from .messages import CHARS_PER_TOKEN, Message
from .prune import Asks, stretches
from .session import Item, Session, chomp, read_session

_SMALL = 240


@dataclass(eq=False)
class Piece:
    """`item` is the index in the session's items of the item it is a piece of; `what` is how a question names it to
    Drex, `label` how the agent is told what it is."""

    id: str
    item: int
    what: str
    label: str
    text: str
    archive: tuple[int, int]
    scores: list[float]


@dataclass
class Recalled:
    """`text` is what is appended to the agent's context; empty when nothing is recalled."""

    text: str
    picked: list[dict[str, Any]]
    stats: dict[str, float]


def _head(text: str, n: int) -> str:
    return text[:n] + "…" if len(text) > n else text


def candidates(s: Session, size: int, have: str, queries: int = 0) -> tuple[list[Piece], int]:
    """Everything of a session that can come back: pieces of outputs, long tool inputs, and what was said. A piece
    the context in `have` already holds is counted and left out."""
    call_of: dict[str, Item] = {i.id: i for i in s.items if i.kind == "call"}
    pieces: list[Piece] = []
    held = 0

    def offer(pid: str, item: int, text: str, archive: tuple[int, int], what: str, label: str) -> None:
        nonlocal held
        t = text.strip()
        if len(t) < 40 or (t[:100] in have and t[-100:] in have):
            held += 1
        else:
            pieces.append(Piece(pid, item, what, label, text, archive, [0] * queries))

    for n, item in enumerate(s.items):
        if item.kind == "result":
            call = call_of.get(item.id)
            of = f" of {call.call.name} {_head(call.body, 160)}" if call and call.call else ""
            one = len(item.parts) == 1
            for part in item.parts:
                what = f"tool output {item.id}" if one else f"part {part.id} of tool output {item.id}"
                where = "" if one else f", its lines {part.lines[0]}–{part.lines[1]}"
                label = f"output {item.id if one else part.id}{of}{where}"
                offer(part.id, n, item.body[part.start : part.end], part.archive, what, label)
        elif item.kind == "call":
            if len(item.body) <= _SMALL:
                continue
            assert item.call
            what = f'the input of tool call {item.id} (the text after "[call {item.id}]")'
            offer(
                "c" + item.id[1:],
                n,
                _head(item.body, size),
                item.archive,
                what,
                f"input of tool call {item.id}, {item.call.name}",
            )
        else:
            who = "user" if item.kind == "user" else "assistant"
            name = f"the {who}'s message {item.id}"
            offer(item.id, n, _head(item.body, size), item.archive, name, name)
    return pieces, held


def shown(pieces: list[Piece]) -> str:
    """Pieces as the agent is shown them, oldest first, each under what it is and where it is in the archive."""
    ordered = sorted(pieces, key=lambda p: p.archive[0])
    return "\n\n".join(f"[{p.label}; archive L{p.archive[0]}–{p.archive[1]}]\n{chomp(p.text)}" for p in ordered)


def recall(
    messages: list[Message],
    drex: Asks,
    queries: list[str],
    budget: float,
    have: str,
    chunk_chars: int = 2000,
    per: int = 3,
    floor: float = 0.2,
) -> Recalled:
    """`queries` are what the agent is asked now. `budget` is the room for everything recalled, in tokens of three
    characters; nothing the context in `have` already holds comes back. At most `per` pieces for one thing asked,
    each with at least `floor` chance of holding the answer."""
    started = time.perf_counter()
    s = read_session(messages, chunk_chars)
    pieces, held = candidates(s, chunk_chars, have, len(queries))

    before = dict(drex.usage)
    if pieces:
        asked = "\n".join(f"Q{j + 1}. {_head(q.strip(), 2000)}" for j, q in enumerate(queries))
        top = f"<what the agent is asked now>\n{asked}\n</what the agent is asked now>\n\n"
        criteria = {
            **{
                f"q{j + 1}": f"It holds what the answer to Q{j + 1} rests on, an exact name, value, piece of code, error or reason: {_head(q.strip(), 200)}"
                for j, q in enumerate(queries)
            },
            "none": "It holds nothing that any of them needs.",
        }
        questions = {
            p.id: {
                "type": "choice",
                "instructions": f"A coding agent's session is above, oldest first, and at the top what the agent is asked now. Parts of the session were cut from the agent's context. Judge {p.what}: which of the things asked now does it hold the answer to?",
                "criteria": criteria,
            }
            for p in pieces
        }

        # A session longer than a request is read a stretch at a time, each stretch whole, and a piece is judged
        # where it is read.
        def judge(st: Any) -> None:
            here = [p for p in pieces if p.item in st.items]
            if not here:
                return
            answers = drex.ask(st.state, {p.id: questions[p.id] for p in here})
            for p in here:
                probabilities = answers[p.id].get("probabilities") or {}
                p.scores = [probabilities.get(f"q{j + 1}") or 0 for j in range(len(queries))]

        parallel(judge, stretches(s, top, json_len(questions)))

    # The best piece of each thing asked first, then each one's second best: no question takes all the room.
    order = []
    for j in range(len(queries)):
        fit = [p for p in pieces if p.scores[j] >= floor]
        order.append(sorted(fit, key=cmp_to_key(lambda a, b, j=j: b.scores[j] - a.scores[j]))[:per])
    taken: dict[Piece, tuple[int, float]] = {}
    room = budget * CHARS_PER_TOKEN
    for rank in range(per):
        for j in range(len(queries)):
            p = order[j][rank] if rank < len(order[j]) else None
            cost = len(p.text) + len(p.label) + 40 if p else 0
            if not p or p in taken or cost > room:
                continue
            taken[p] = (j, p.scores[j])
            room -= cost

    picked = sorted(taken, key=lambda p: p.archive[0])
    text = (
        "Recalled from the session archive for what is asked now, oldest first:\n\n" + shown(picked) if picked else ""
    )
    return Recalled(
        text=text,
        picked=[{"id": p.id, "query": taken[p][0], "score": taken[p][1], "archive": list(p.archive)} for p in picked],
        stats={
            "seconds": time.perf_counter() - started,
            "candidates": len(pieces),
            "held": held,
            "recalled": len(picked),
            "recalled_tokens": len(text) / CHARS_PER_TOKEN,
            "drex_usd": drex.usage["usd"] - before["usd"],
            "drex_tokens": drex.usage["input_tokens"] - before["input_tokens"],
            "drex_requests": drex.usage["requests"] - before["requests"],
        },
    )
