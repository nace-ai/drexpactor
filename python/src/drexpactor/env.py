"""Settings from the process environment, for the hosts that have no settings of their own: mini-swe-agent and the
OpenHands SDK. Hermes Agent reads the same settings from its active profile instead (`hermes.py`)."""

from __future__ import annotations

import os
from pathlib import Path

from .chat import AT, KEEP, setting
from .drex import Drex


def home() -> Path:
    """Where Drexpactor keeps a session's archive and state."""
    return Path(os.environ.get("DREXPACTOR_HOME") or Path.home() / ".drexpactor")


def keep_share() -> float:
    return setting(os.environ.get("DREXPACTOR_KEEP"), KEEP)


def at() -> float:
    return setting(os.environ.get("DREXPACTOR_AT"), AT)


def drex_from_env(agent: str) -> Drex | None:
    key = os.environ.get("DREX_API_KEY")
    return Drex(key, base_url=os.environ.get("DREX_BASE_URL"), agent=agent, attempts=3) if key else None
