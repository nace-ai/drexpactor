"""Budgeted pruning: Drex reads the whole session, outputs included, and says what the work ahead still needs; the
most needed stays word for word until the budget is spent, and the rest leaves a note saying where it is. The port
of `src/prune.ts` with the settings `compact` uses; the eval's other settings stay in TypeScript."""

from __future__ import annotations

import math
import time
from dataclasses import dataclass, field
from functools import cmp_to_key
from typing import Any, NamedTuple, Protocol

from .drex import MAX_REQUEST_TOKENS, drex_tokens, json_len, parallel
from .messages import CHARS_PER_TOKEN, Message, tokens
from .session import Item, Part, Session, chomp, read_session

# An output or a long input shorter than this is never cut: its note would save nothing.
SMALL = 240
# What a long tool input or, when nothing else gives, an old assistant text is shortened to.
HEAD = 200
EXCERPT = 300

LEAD = "A coding agent's context is being compacted to save room. Its whole session is above, oldest first."
ASK = "once the session continues, how much of it does the agent still need to have in front of it?"
CRITERIA = {
    "needed": "Its exact text: it holds code, data, names, values or an error that the remaining work has to read, quote, change or check, and nothing later in the session repeats them.",
    "gist": "Only that it happened and roughly what it showed: its important facts are restated later in the session, by the agent or in a newer output.",
    "dead": "Nothing: a dead end, a duplicate, superseded by a newer output of the same thing, routine success output, or already fully used.",
}
HEADER = (
    "The session so far, compacted: tool outputs and long tool inputs the work no longer needs were cut. A note in "
    "square brackets marks each cut and gives its lines in the session archive, where the full text still is.\n"
)


class Asks(Protocol):
    usage: dict[str, Any]

    def ask(self, given: str, questions: dict[str, dict[str, Any]]) -> dict[str, dict[str, Any]]: ...


class Stretch(NamedTuple):
    state: str
    items: set[int]


@dataclass
class Pruned:
    context: str
    # The same up to the first kept message, without the opening line: what a host puts before its own tail.
    head: str
    archive: str
    stats: dict[str, float]
    # Per unit asked about: Drex's probabilities and what became of it.
    decisions: dict[str, dict[str, Any]]


@dataclass(eq=False)
class _Unit:
    """A unit Drex is asked about: a piece of an output, or a long tool input."""

    id: str
    item: Item
    size: int
    part: Part | None = None
    needed: float = 0.0
    gist: float = 0.0
    level: str = "cut"


@dataclass(eq=False)
class _Pair:
    """A tool call with its output: what goes when Drex calls it dead, leaving a count. `keep` is how likely anything
    of it matters still: the most any of its units is needed or gist."""

    name: str
    start: int
    end: int
    units: list[_Unit] = field(default_factory=list)
    keep: float = 1.0
    gone: bool = False


def newest(messages: list[Message], budget: float) -> int:
    """The index of the first of the newest messages that fit `budget`: keeping the newest turns starts there."""
    total, first = 0.0, len(messages)
    for i in range(len(messages) - 1, -1, -1):
        if total + tokens(messages[i]) > budget:
            break
        total += tokens(messages[i])
        first = i
    while first < len(messages) and messages[first].role == "tool":  # no result without the call it answers
        first += 1
    return first


def _note(a: Part, b: Part, chars: int) -> str:
    return f"[… lines {a.lines[0]}–{b.lines[1]} omitted ({chars} chars); archive L{a.archive[0]}–{b.archive[1]} …]"


class _Draft:
    def __init__(self, s: Session) -> None:
        self.s = s
        self.units: dict[str, _Unit] = {}
        self.pairs: dict[str, _Pair] = {}
        self.shortened: set[str] = set()

    def level(self, uid: str) -> str:
        unit = self.units.get(uid)
        return unit.level if unit else "whole"

    def gone(self, item: Item) -> bool:
        pair = self.pairs.get(item.id)
        return bool(pair and pair.gone)

    def result(self, item: Item) -> str:
        if all(self.level(p.id) == "whole" for p in item.parts):
            return item.body
        out: list[str] = []
        i = 0
        while i < len(item.parts):
            state = self.level(item.parts[i].id)
            j = i
            while state != "excerpt" and j + 1 < len(item.parts) and self.level(item.parts[j + 1].id) == state:
                j += 1
            a, b = item.parts[i], item.parts[j]
            text = chomp(item.body[a.start : b.end])
            if state == "whole" or (state == "excerpt" and len(text) <= 3 * EXCERPT):
                out.append(text)
            elif state == "cut":
                out.append(_note(a, b, len(text)))
            else:
                out += [text[:EXCERPT], _note(a, b, len(text) - 2 * EXCERPT), text[-EXCERPT:]]
            i = j + 1
        return "\n".join(out)

    def call(self, item: Item) -> str:
        assert item.call
        head = f"[tool_use: {item.call.name} "
        if self.level("c" + item.id[1:]) == "whole":
            return head + item.body + "]"
        return f"{head}{item.body[:HEAD]}… ({len(item.body) - HEAD} more chars; archive L{item.archive[0]}–{item.archive[1]})]"

    def render(self, end: float = math.inf) -> str:
        """The compacted session as one text, as `rendered` shows a session; `end` stops it before that message. Cut
        things are notes, calls nothing needs are a count."""
        lines: list[str] = []
        run: list[Any] | None = None  # [names, from, to] of consecutive calls gone

        def flush() -> None:
            nonlocal run
            if run is None:
                return
            names, start, to = run
            n = sum(names.values())
            listed = ", ".join(f"{name} ×{k}" if k > 1 else name for name, k in names.items())
            lines.append(f"[… {n} tool call{'s' if n > 1 else ''} omitted ({listed}); archive L{start}–{to} …]")
            run = None

        def gone(item: Item) -> bool:
            nonlocal run
            pair = self.pairs.get(item.id)
            if not pair or not pair.gone:
                return False
            if run is None:
                run = [{}, item.archive[0], item.archive[1]]
            run[2] = max(run[2], item.archive[1])
            if item.kind == "call":
                run[0][pair.name] = run[0].get(pair.name, 0) + 1
            return True

        for n, m in enumerate(self.s.messages):
            if n >= end:
                break
            items = self.s.of[n]
            if m.role == "user":
                flush()
                lines.append(f"[user] {m.text}")
            elif m.role == "assistant":
                calls = [i for i in items if i.kind == "call"]
                kept = [i for i in calls if not self.gone(i)]
                if m.text.strip() or kept or not calls:
                    flush()
                    text = next((i for i in items if i.kind == "text"), None)
                    shown = (
                        f"{m.text[:HEAD]}… ({len(m.text) - HEAD} more chars; archive L{text.archive[0]}–{text.archive[1]})"
                        if text and text.id in self.shortened
                        else m.text
                    )
                    lines.append(f"[assistant] {shown}" + "".join("\n" + self.call(i) for i in kept))
                for c in calls:
                    gone(c)
            elif not gone(items[0]):
                flush()
                lines.append(f"[tool_result] {self.result(items[0])}")
        flush()
        return "\n".join(lines)


def state_for(s: Session, head: str, question_chars: float, hidden: set[str] | None = None) -> str | None:
    """The session as Drex reads it. Pieces in `hidden` (cut at an earlier compaction) are left out; when it is still
    over Drex's request limit, the longest pieces show their two ends. None when it cannot be made to fit."""
    room = (MAX_REQUEST_TOKENS * 0.9 - drex_tokens(question_chars + len(head))) * 3
    if not hidden and len(s.archive) <= room:
        return head + s.archive
    every = s.archive.split("\n")
    for cap in (math.inf, 20_000, 8_000, 3_000, 1_200, 500):
        lines: list[str] = []
        at = 0
        for item in s.items:
            for p in item.parts if item.kind == "result" else []:
                text = item.body[p.start : p.end]
                gone = bool(hidden and p.id in hidden)
                if not gone and len(text) <= cap:
                    continue
                if gone:
                    shown = [f"[… cut at an earlier compaction: {len(text)} chars not shown …]"]
                else:
                    half = int(cap) // 2
                    shown = [text[:half], f"[… {len(text) - int(cap)} chars not shown …]", text[-half:]]
                lines += every[at : p.archive[0] - 1] + shown
                at = p.archive[1]
        lines += every[at:]
        state = head + "\n".join(lines)
        if len(state) <= room:
            return state
    # Many small pieces make more questions than one request holds beside the session: they go out in several
    # requests, each with the session and at most 30% of questions.
    share = MAX_REQUEST_TOKENS * 0.3 * 3
    return state_for(s, head, share, hidden) if question_chars > share else None


def stretches(s: Session, head: str, question_chars: float) -> list[Stretch]:
    """A session over Drex's request limit, as consecutive stretches that each fit a request with `head` and the
    questions about it; `items` are the indexes in `s.items` each stretch holds whole. One stretch when it all fits."""
    room = (MAX_REQUEST_TOKENS * 0.9 - drex_tokens(min(question_chars, MAX_REQUEST_TOKENS * 0.3 * 3) + len(head))) * 3
    if len(s.archive) <= room:
        return [Stretch(head + s.archive, set(range(len(s.items))))]
    every = s.archive.split("\n")
    out: list[Stretch] = []
    start, size, items = 0, 0, set[int]()

    def close(to: int) -> None:
        nonlocal start, size, items
        if items:  # an item longer than a request by itself is shown as far as it fits
            out.append(Stretch((head + "\n".join(every[start:to]))[: int(room)], items))
        start, size, items = to, 0, set()

    for n, item in enumerate(s.items):
        chars = sum(len(line) + 1 for line in every[item.archive[0] - 1 : item.archive[1]])
        if size + chars > room:
            close(item.archive[0] - 1)
        items.add(n)
        size += chars
    close(len(every))
    return out


def _probability(p: dict[str, Any], *keys: str) -> float:
    for k in keys:
        if p.get(k) is not None:
            return p[k]
    return 0


def prune(
    messages: list[Message],
    drex: Asks,
    budget: float,
    chunk_chars: float = math.inf,
    tail_share: float = 0.25,
    tail_from: int | None = None,
    prior: dict[str, tuple[float, float]] | None = None,
    traces: str = "all",
) -> Pruned:
    """`budget` is what the compacted context may hold, in tokens of three characters; the newest messages in
    `tail_share` of it, or from `tail_from` on, stay whole. `prior` holds the pieces the last compaction of the
    session cut, with Drex's `(needed, gist)` then: they are not shown to Drex again. `traces="drex"` leaves only a
    count of the calls Drex calls dead."""
    started = time.perf_counter()
    s = read_session(messages, chunk_chars)
    tail = tail_from if tail_from is not None else newest(messages, tail_share * budget)
    head = ""
    d = _Draft(s)
    index = {item: n for n, item in enumerate(s.items)}

    questions: dict[str, dict[str, Any]] = {}
    hidden: set[str] = set()

    def add(uid: str, item: Item, size: int, what: str, part: Part | None = None) -> None:
        unit = _Unit(uid, item, size, part)
        d.units[uid] = unit
        if item.id in d.pairs:
            d.pairs[item.id].units.append(unit)
        before = (prior or {}).get(uid)
        if before and part:
            unit.needed, unit.gist = before
            hidden.add(uid)
            return
        questions[uid] = {"type": "choice", "instructions": f"{LEAD} Judge {what}: {ASK}", "criteria": CRITERIA}

    for item in s.items:
        if item.msg >= tail:
            continue
        if item.kind == "call":
            assert item.call
            d.pairs[item.id] = _Pair(item.call.name, item.msg, item.msg)
        if item.kind == "result" and item.id in d.pairs:
            d.pairs[item.id].end = item.msg
        if len(item.body) <= SMALL:
            continue
        if item.kind == "call":
            what = f'the input of tool call {item.id} (the text after "[call {item.id}]")'
            add("c" + item.id[1:], item, len(item.body) - HEAD, what)
        elif item.kind == "result":
            for part in item.parts:
                what = f"part {part.id} of tool output {item.id}" if len(item.parts) > 1 else f"tool output {item.id}"
                add(part.id, item, part.end - part.start, what, part)

    before = dict(drex.usage)
    size = json_len(questions)
    state = state_for(s, head, size, hidden) if size > 2 else ""
    answers: dict[str, dict[str, Any]] = {}
    if state is not None:
        if size > 2:
            answers = drex.ask(state, questions)
    else:
        # A session that does not fit a request even with its outputs cut to their ends is judged a stretch at a
        # time: each stretch is read whole and asked about the units it holds.
        jobs = []
        for st in stretches(s, head, size):
            here = {k: q for k, q in questions.items() if index[d.units[k].item] in st.items}
            if here:
                jobs.append((st.state, here))
        for a in parallel(lambda job: drex.ask(*job), jobs):
            answers.update(a)
    for uid, a in answers.items():
        p = {"needed": a["noul"], "gist": 0} if a.get("type") == "noul" else (a.get("probabilities") or {})
        d.units[uid].needed = _probability(p, "needed", "keep")
        d.units[uid].gist = _probability(p, "gist")
    for pair in d.pairs.values():
        if pair.units:
            pair.keep = max(u.needed + u.gist for u in pair.units)
        pair.gone = traces == "drex" and pair.keep < 0.5

    # Everything asked about starts cut. If even that is over the budget, the least kept calls go, oldest first among
    # equals, then old assistant texts keep their first lines only.
    room = budget * CHARS_PER_TOKEN - len(HEADER)
    context = d.render()
    skeleton = len(context)
    for pair in sorted(d.pairs.values(), key=cmp_to_key(lambda a, b: (a.keep - b.keep) or (a.start - b.start))):
        if len(context) <= room:
            break
        if pair.gone:
            continue
        pair.gone = True
        context = d.render()
    for item in s.items:
        if len(context) <= room:
            break
        if item.kind != "text" or item.msg >= tail or len(item.body) <= SMALL:
            continue
        d.shortened.add(item.id)
        context = d.render()

    # The budget is spent on the most needed first, then on excerpts of what was only gist.
    size = len(context)
    cut = [u for u in d.units.values() if u.level == "cut"]
    ranked = sorted(cut, key=cmp_to_key(lambda a, b: (b.needed - a.needed) or (b.item.msg - a.item.msg)))

    def trace(u: _Unit) -> int:
        return 2 * SMALL if d.gone(u.item) else 0

    for u in ranked:
        if size + u.size + trace(u) > room:
            continue
        size += u.size + trace(u)
        u.level = "whole"
        if u.item.id in d.pairs:
            d.pairs[u.item.id].gone = False
    gist = [x for x in ranked if x.level == "cut" and x.item.kind == "result" and x.part and x.size > 3 * EXCERPT]
    for u in sorted(gist, key=cmp_to_key(lambda a, b: b.needed + b.gist - a.needed - a.gist)):
        if u.needed + u.gist < 0.5 or size + 2 * EXCERPT > room:
            break
        if d.gone(u.item):
            continue
        u.level = "excerpt"
        size += 2 * EXCERPT
    context = d.render()
    for u in reversed(ranked):
        if len(context) <= room:
            break
        if u.level == "cut":
            continue
        u.level = "cut"  # the sizes above were estimates: give back the least needed until it fits
        context = d.render()

    units = list(d.units.values())
    mean = 0.0
    for u in units:  # in order, as JavaScript adds: Python's `sum` of floats compensates
        mean += u.needed
    return Pruned(
        context=HEADER + context,
        head=d.render(tail),
        archive=s.archive,
        decisions={
            u.id: {"needed": u.needed, "gist": u.gist, "level": u.level, "size": u.size, "msg": u.item.msg}
            for u in units
        },
        stats={
            "seconds": time.perf_counter() - started,
            "drex_usd": drex.usage["usd"] - before["usd"],
            "drex_tokens": drex.usage["input_tokens"] - before["input_tokens"],
            "drex_requests": drex.usage["requests"] - before["requests"],
            "chunk_chars": chunk_chars if math.isfinite(chunk_chars) else 0,
            "units": len(units),
            "whole": sum(u.level == "whole" for u in units),
            "excerpt": sum(u.level == "excerpt" for u in units),
            "cut": sum(u.level == "cut" for u in units),
            "gone": sum(p.gone for p in d.pairs.values()),
            "shortened": len(d.shortened),
            "skeleton_share": skeleton / room,
            "over_budget": int(len(context) > room),
            "mean_needed": mean / len(units) if units else 0,
        },
    )
