"""Drexpactor: compaction by Drex, for agents written in Python. The port of the TypeScript core in `src/`."""

from .compact import (
    CHUNK,
    TAIL_SHARE,
    Compacted,
    Cut,
    archive_path,
    compact,
    drex_from_env,
    home,
    keep,
    preface,
    write_archive,
)
from .drex import CLIENT, Drex, DrexError
from .messages import Message, ToolCall, rendered, tokens
from .prune import newest
from .recall import Recalled, recall


def register(ctx):  # noqa: ANN001
    """Hermes Agent loads this package, copied into its plugins, as its context engine: `register_context_engine`."""
    from .hermes import DrexpactorEngine

    ctx.register_context_engine(DrexpactorEngine())


__all__ = [
    "CHUNK",
    "CLIENT",
    "TAIL_SHARE",
    "Compacted",
    "Cut",
    "Drex",
    "DrexError",
    "Message",
    "Recalled",
    "ToolCall",
    "archive_path",
    "compact",
    "drex_from_env",
    "home",
    "keep",
    "newest",
    "preface",
    "register",
    "recall",
    "rendered",
    "tokens",
    "write_archive",
]
