"""What the Python hosts share: their OpenAI chat-format messages, read for Drex, and the settings."""

from __future__ import annotations

import json
import os
from typing import Any

from .messages import Message, ToolCall

IMAGE_CHARS = 4_500  # an image counted as 1,500 tokens
SEP = "\n\n"
NOTHING = "The archive holds nothing more that answers these: what there is, is already in your context."


def _number(name: str, fallback: float) -> float:
    try:
        n = float(os.environ[name])
    except (KeyError, ValueError):
        return fallback
    return n if n >= 0 else fallback


def keep_share() -> float:
    """The share of the window the agent keeps after a compaction: the held-out runs' larger budget."""
    return _number("DREXPACTOR_KEEP", 0.35)


def at() -> float:
    """Context tokens at which Drexpactor compacts: Drex reads about 260K tokens in one request. 0 leaves it to the
    share of the window the agent compacts at."""
    return _number("DREXPACTOR_AT", 180_000)


def _parts(content: Any) -> list[dict[str, Any]]:
    if isinstance(content, str):
        return [{"type": "text", "text": content}]
    return [p for p in content if isinstance(p, dict)] if isinstance(content, list) else []


def text_of(content: Any) -> str:
    return "\n".join(str(p.get("text") or "") for p in _parts(content) if p.get("type") == "text")


def _images(content: Any) -> int:
    return sum(IMAGE_CHARS for p in _parts(content) if p.get("type") in ("image_url", "image", "input_image"))


def _args(call: dict[str, Any]) -> Any:
    raw = (call.get("function") or {}).get("arguments", call.get("arguments"))
    if isinstance(raw, str):
        try:
            return json.loads(raw)
        except ValueError:
            return raw
    return raw


def from_chat(rows: list[dict[str, Any]]) -> tuple[list[Message], list[int]]:
    """OpenAI chat-format messages as Drexpactor reads them, and for each the index of the row it came from. Other
    roles (`system`, mini-swe-agent's `exit`) are left out."""
    messages: list[Message] = []
    at: list[int] = []
    pending: list[str] = []  # commands a text-based model wrote, waiting for their outputs
    for n, m in enumerate(rows):
        role, content = m.get("role"), m.get("content")
        extra = m.get("extra") if isinstance(m.get("extra"), dict) else {}
        if role == "user" and pending and "raw_output" in extra:
            # mini-swe-agent with a text-based model: a command's output comes back as a user message.
            messages.append(Message("tool", text_of(content), call_id=pending.pop(0), name="bash"))
            at.append(n)
        elif role == "user":
            text = text_of(content)
            if text.strip():
                messages.append(Message("user", text, image_chars=_images(content)))
                at.append(n)
        elif role == "assistant":
            calls = [
                ToolCall(
                    str(c.get("id") or ""),
                    str((c.get("function") or {}).get("name") or c.get("name") or "tool"),
                    _args(c),
                )
                for c in m.get("tool_calls") or []
                if isinstance(c, dict)
            ]
            if not calls:  # the commands mini-swe-agent parsed from a text-based model's reply
                actions = [a for a in extra.get("actions") or [] if isinstance(a, dict)]
                calls = [
                    ToolCall(f"m{n}.{k}", "bash", {"command": a.get("command", "")}) for k, a in enumerate(actions)
                ]
            pending = [c.id for c in calls if not m.get("tool_calls")]
            text = text_of(content)
            if text.strip() or calls:
                messages.append(Message("assistant", text, calls=calls))
                at.append(n)
        elif role == "tool":
            messages.append(
                Message(
                    "tool",
                    text_of(content),
                    call_id=str(m.get("tool_call_id") or ""),
                    name=str(m.get("name") or ""),
                    image_chars=_images(content),
                )
            )
            at.append(n)
    return messages, at


def carry(m: dict[str, Any], text: str) -> dict[str, Any]:
    """The user's message with the cut in front of it, so the turns still alternate."""
    c = m.get("content")
    if isinstance(c, list):
        return {**m, "content": [{"type": "text", "text": text}, *c]}
    return {**m, "content": text + SEP + (c or "")}


def seen(rows: list[dict[str, Any]]) -> str:
    """What the model has in front of it, as text: `recall` returns nothing of it again."""
    return "\n".join(
        text_of(m.get("content"))
        + "".join("\n" + json.dumps(_args(c), ensure_ascii=False) for c in m.get("tool_calls") or [])
        for m in rows
    )
