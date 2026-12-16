"""The compaction every host adapter runs: Drex's cut with the settings the held-out runs used, the uncut session
written to an archive file, and what was decided kept for the next compaction. The port of `src/compact.ts`."""

from __future__ import annotations

import math
import os
import re
from dataclasses import dataclass
from pathlib import Path

from .drex import Drex
from .messages import Message
from .prune import Asks, prune
from .session import read_session

# Outputs are judged in pieces of about this many characters. Piece ids depend on it, so it does not vary.
CHUNK = 2000
# The share of the budget a host with no tail of its own keeps as the newest messages.
TAIL_SHARE = 0.25

# The pieces a compaction cut, each with the chances Drex gave it then: `(needed, gist)`.
Cut = dict[str, tuple[float, float]]


@dataclass
class Compacted:
    # The session before the kept tail, cut: the session's own text with a note at each cut.
    head: str
    # What to hand the next compaction of the same session as `prior`.
    cut: Cut
    stats: dict[str, float]


def home() -> Path:
    """Where Drexpactor keeps a session's archive and state, whatever the agent."""
    return Path(os.environ.get("DREXPACTOR_HOME") or Path.home() / ".drexpactor")


def archive_path(session: str) -> Path:
    return home() / "archives" / (re.sub(r"[^\w.-]", "_", session, flags=re.ASCII) + ".txt")


def keep(path: Path, text: str) -> None:
    """A file under `home()`, for its owner only: a session can hold secrets, and this is a second copy of it."""
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(text)


def write_archive(session: str, messages: list[Message]) -> Path:
    """The whole session, uncut, as the file the notes point into; returns its path."""
    path = archive_path(session)
    keep(path, read_session(messages, CHUNK).archive + "\n")
    return path


def drex_from_env(agent: str) -> Drex | None:
    key = os.environ.get("DREX_API_KEY")
    return Drex(key, base_url=os.environ.get("DREX_BASE_URL"), agent=agent, attempts=3) if key else None


def _round(x: float) -> float:
    """To three places, halves up, as JavaScript's `Math.round` does."""
    n = math.floor(x * 1000)
    return (n + (x * 1000 - n >= 0.5)) / 1000


def compact(
    messages: list[Message], drex: Asks, budget: float, tail_from: int | None = None, prior: Cut | None = None
) -> Compacted:
    """`budget` is everything the agent keeps, the tail from `tail_from` on included, in tokens of three characters."""
    r = prune(
        messages,
        drex,
        budget,
        chunk_chars=CHUNK,
        tail_share=TAIL_SHARE,
        tail_from=tail_from,
        prior=prior,
        traces="drex",
    )
    cut = {uid: (_round(d["needed"]), _round(d["gist"])) for uid, d in r.decisions.items() if d["level"] == "cut"}
    return Compacted(r.head, cut, r.stats)


def preface(archive: str | Path, how: str) -> str:
    """What a host tells its agent above the cut session."""
    return (
        "What follows is not a summary. It is the session before this point in its own words, cut to size by Drex "
        "(drexpactor): tool outputs and long tool inputs the work no longer needs were taken out. A note in square "
        "brackets marks each cut and gives its lines in the session archive, where the full text still is.\n"
        f"To get something back: {how} The archive is the file {archive}, readable by line number."
    )
