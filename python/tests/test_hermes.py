from __future__ import annotations

import json
import os
import sys
import types
from pathlib import Path
from typing import Any

import pytest


class _ContextEngine:
    """The parts of Hermes's `agent.context_engine.ContextEngine` the engine builds on."""

    last_prompt_tokens = last_completion_tokens = last_total_tokens = 0
    threshold_tokens = context_length = compression_count = 0
    threshold_percent = 0.75

    def update_model(self, model, context_length, base_url="", api_key="", provider="", api_mode="") -> None:
        self.context_length = context_length
        self.threshold_tokens = int(context_length * self.threshold_percent)

    def on_session_reset(self) -> None:
        self.last_prompt_tokens = self.compression_count = 0

    def handle_tool_call(self, name: str, args: dict[str, Any], **kwargs: Any) -> str:
        return json.dumps({"error": f"Unknown context engine tool: {name}"})


class _ContextCompressor:
    """Hermes's own compressor: keeps the last two messages."""

    made: list[dict[str, Any]] = []

    def __init__(self, **kwargs: Any) -> None:
        self.made.append(kwargs)
        self.compression_count = 0

    def compress(self, messages: list[dict[str, Any]], **kwargs: Any) -> list[dict[str, Any]]:
        self.compression_count += 1
        return messages[-2:]


for name, attrs in {
    "agent": {},
    "agent.context_engine": {"ContextEngine": _ContextEngine},
    "agent.context_compressor": {"ContextCompressor": _ContextCompressor},
    # Hermes serving one profile: a setting missing from the profile's `.env` falls through to the environment.
    "agent.secret_scope": {"get_secret": lambda name, default=None: os.environ.get(name, default)},
    "hermes_constants": {"get_hermes_home": lambda: Path(os.environ["HERMES_HOME"])},
}.items():
    sys.modules.setdefault(name, types.ModuleType(name)).__dict__.update(attrs)

from drexpactor import cli, hermes  # noqa: E402
from drexpactor.chat import from_chat  # noqa: E402
from drexpactor.drex import CLIENT, VERSION  # noqa: E402


def big(tag: str) -> str:
    return "\n".join(f"{tag} line {n} {'.' * 40}" for n in range(60))


def call(cid: str, name: str, args: dict[str, Any]) -> dict[str, Any]:
    return {"id": cid, "type": "function", "function": {"name": name, "arguments": json.dumps(args)}}


def session() -> list[dict[str, Any]]:
    return [
        {"role": "system", "content": "You are Hermes."},
        {"role": "user", "content": "Fix the failing test. Never edit src/generated."},
        {"role": "assistant", "content": "", "tool_calls": [call("x1", "read_file", {"path": "dead.ts"})]},
        {"role": "tool", "tool_call_id": "x1", "name": "read_file", "content": big("DEAD")},
        {
            "role": "assistant",
            "content": "That file is unrelated.",
            "tool_calls": [call("x2", "read_file", {"path": "live.ts"})],
        },
        {"role": "tool", "tool_call_id": "x2", "name": "read_file", "content": big("LIVE")},
        {"role": "assistant", "content": "The bug is in live.ts."},
        {
            "role": "user",
            "content": [{"type": "text", "text": "Fix it."}, {"type": "image_url", "image_url": {"url": "x"}}],
        },
        {"role": "assistant", "content": "", "tool_calls": [call("x3", "edit_file", {"path": "live.ts"})]},
        {"role": "tool", "tool_call_id": "x3", "name": "edit_file", "content": "ok"},
    ]


@pytest.fixture
def engine(server, tmp_path, monkeypatch):
    url, seen, fail = server
    for k, v in {
        "DREX_API_KEY": "k",
        "DREX_BASE_URL": url,
        "HERMES_HOME": str(tmp_path),
        "DREXPACTOR_KEEP": "0.008",
    }.items():
        monkeypatch.setenv(k, v)
    found: dict[str, Any] = {}
    hermes.register(types.SimpleNamespace(register_context_engine=lambda e: found.setdefault("engine", e)))
    e = found["engine"].clone_for_agent()
    e.on_session_start("ses 1")
    e.update_model("model-x", 200_000, base_url="https://llm", api_key="sk", provider="p", api_mode="chat")
    return e, seen, fail, tmp_path


def test_hermes_messages_read_as_drexpactor_messages() -> None:
    msgs, at = from_chat(session())
    assert [m.role for m in msgs] == [
        "user",
        "assistant",
        "tool",
        "assistant",
        "tool",
        "assistant",
        "user",
        "assistant",
        "tool",
    ]
    assert at[0] == 1 and msgs[1].calls[0].args == {"path": "dead.ts"} and msgs[2].call_id == "x1"
    assert msgs[6].text == "Fix it." and msgs[6].image_chars == 4500


def test_the_cut_takes_the_place_of_the_earlier_turns_and_the_next_one_reads_them_again(engine) -> None:
    e, seen, _, home = engine
    assert e.name == "drexpactor" and e.threshold_tokens == 150_000
    out = e.compress(session())
    assert out[0] == {"role": "system", "content": "You are Hermes."}
    cut = out[1]["content"]
    assert out[1]["role"] == "user" and "Fix it." in cut
    assert cut.startswith("What follows is not a summary.") and "LIVE line 5" in cut and "DEAD line 5" not in cut
    assert "Never edit src/generated." in cut and "omitted" in cut
    assert [m.get("tool_call_id") for m in out[2:]] == [None, "x3"]  # the last turn stays whole
    h = seen[0]["headers"]
    assert (h["x-nace-client"], h["user-agent"], h["x-nace-agent"]) == (CLIENT, CLIENT, "hermes")
    archive = (home / "drexpactor" / "archives" / "ses_1.txt").read_text()
    assert "DEAD line 5" in archive and str(home / "drexpactor" / "archives" / "ses_1.txt") in cut
    assert (home / "drexpactor" / "cuts" / "ses_1.json").is_file()
    assert e.compression_count == 1

    # Hermes keeps only the cut; the next compaction puts the messages it replaced back, and asks nothing again
    # about what the first one cut.
    asked = {i for s in seen for i in s["questions"]}
    later = [
        *out,
        {"role": "assistant", "content": "", "tool_calls": [call("x4", "bash", {"command": "npm test"})]},
        {"role": "tool", "tool_call_id": "x4", "content": big("LIVE run")},
        {"role": "user", "content": "Now run the tests."},
        {"role": "assistant", "content": "All green."},
    ]
    again = e.compress(later)
    assert not ({i for s in seen[1:] for i in s["questions"]} & asked & {"t1.1"})
    assert "DEAD line 5" in (home / "drexpactor" / "archives" / "ses_1.txt").read_text()
    # The cut rides on the user's message the tail starts with, so the turns still alternate.
    assert [m["role"] for m in again] == ["system", "user", "assistant"]
    assert "Never edit src/generated." in again[1]["content"] and again[1]["content"].endswith("\n\nNow run the tests.")
    # And a third time: the merged message gives back the user's own words.
    third = e.compress([*again, {"role": "user", "content": "Thanks."}, {"role": "assistant", "content": "Done."}])
    assert third[1]["content"].count("Now run the tests.") == 1 and third[1]["content"].endswith(
        "\n\nNow run the tests."
    )
    assert [m["content"] for m in third[2:]] == ["All green.", "Thanks.", "Done."]
    assert e.compression_count == 3


def test_recall_returns_what_was_cut(engine) -> None:
    e, *_ = engine
    out = e.compress(session())
    got = json.loads(e.handle_tool_call("recall", {"questions": ["What was in dead.ts?"]}, messages=out))
    assert "DEAD line 0" in got["recalled"]
    assert "error" in json.loads(e.handle_tool_call("recall", {"questions": []}, messages=out))
    assert "Unknown" in json.loads(e.handle_tool_call("other", {}))["error"]


def test_without_a_key_or_with_drex_down_hermes_compacts_as_it_always_did(engine, monkeypatch) -> None:
    e, seen, fail, _ = engine
    fail.append(400)
    assert e.compress(session()) == session()[-2:]
    # Drex is not asked again on every turn after a failure.
    assert e.compress(session()) == session()[-2:] and len(seen) == 1
    assert _ContextCompressor.made[-1] == {
        "model": "model-x",
        "quiet_mode": True,
        "base_url": "https://llm",
        "api_key": "sk",
        "config_context_length": 200_000,
        "provider": "p",
        "api_mode": "chat",
    }
    monkeypatch.delenv("DREX_API_KEY")
    assert e.compress(session()) == session()[-2:] and e.compression_count == 3
    assert "DREX_API_KEY" in json.loads(e.handle_tool_call("recall", {"questions": ["x"]}, messages=session()))["error"]


def test_a_hermes_that_binds_a_host_gives_its_own_compressor(engine) -> None:
    e, _, fail, _ = engine
    given: list[_ContextCompressor] = []
    e.bind_host(types.SimpleNamespace(stock_compressor=lambda: given.append(_ContextCompressor()) or given[-1]))
    fail.append(400)
    assert e.compress(session()) == session()[-2:]
    assert len(given) == 1 and given[0].compression_count == 1 and e.compression_count == 1
    # A model switch asks for a new one; Drex is not asked again yet after the failure.
    e.update_model("model-y", 100_000)
    assert e.compress(session()) == session()[-2:] and len(given) == 2


def test_every_setting_comes_from_the_active_hermes_profile(engine, monkeypatch, caplog) -> None:
    e, seen, _, _ = engine
    profile = {"DREX_API_KEY": "profile-key", "DREX_BASE_URL": os.environ["DREX_BASE_URL"], "DREXPACTOR_KEEP": "0.008"}
    monkeypatch.setattr(hermes, "get_secret", lambda name, default=None: profile.get(name, default))
    for k, v in {"DREX_API_KEY": "another-profile", "DREXPACTOR_KEEP": "0.9", "DREXPACTOR_AT": "1000"}.items():
        monkeypatch.setenv(k, v)
    e.update_model("model-x", 200_000)
    assert e.threshold_tokens == 150_000
    e.compress(session())
    assert seen[-1]["headers"]["authorization"] == "Bearer profile-key"
    profile["DREXPACTOR_AT"] = "30000"
    e.update_model("model-x", 200_000)
    assert e.threshold_tokens == 30_000
    profile["DREXPACTOR_AT"] = "40%"
    e.update_model("model-x", 1_000_000)
    assert e.threshold_tokens == 400_000 and "not valid" not in caplog.text
    profile["DREXPACTOR_AT"] = "300k"
    e.update_model("model-x", 1_000_000)
    assert e.threshold_tokens == 180_000 and 'DREXPACTOR_AT="300k" is not valid' in caplog.text

    # Profiles multiplexed with no scope set: Hermes refuses, and no key is used rather than another profile's.
    def refuse(name: str, default: str | None = None) -> str:
        raise RuntimeError("no secret scope")

    monkeypatch.setattr(hermes, "get_secret", refuse)
    n = len(seen)
    assert e.compress(session()) == session()[-2:] and len(seen) == n


def test_each_profile_keeps_its_own_archives_and_cuts(engine, tmp_path, monkeypatch) -> None:
    e, *_ = engine
    e.compress(session())
    other = tmp_path / "profiles" / "work"
    monkeypatch.setenv("HERMES_HOME", str(other))
    e.compress(session())
    for home in (tmp_path, other):
        assert (home / "drexpactor" / "archives" / "ses_1.txt").is_file()
        assert (home / "drexpactor" / "cuts" / "ses_1.json").is_file()


def test_the_catalog_folder_is_the_hermes_plugin_and_reads_no_environment() -> None:
    folder = Path(__file__).resolve().parents[2] / "hermes"
    plugin = cli.hermes_plugin()
    names = {p.name for p in folder.iterdir()} - {"__pycache__"}
    assert names == {*plugin, "README.md", "LICENSE"}, "run scripts/hermes_catalog.py"
    for name, data in plugin.items():
        assert (folder / name).read_bytes() == data, f"hermes/{name} differs: run scripts/hermes_catalog.py"
    assert (folder / "LICENSE").read_bytes() == (Path(cli.__file__).parents[2] / "LICENSE").read_bytes()
    code = "\n".join(data.decode() for name, data in plugin.items() if name.endswith(".py"))
    assert "os.environ" not in code and "getenv" not in code
    assert not {"cli.py", "env.py", "mini.py", "openhands.py"} & set(plugin)


def test_the_manifest_is_the_package_version(tmp_path) -> None:
    text = (Path(cli.__file__).parent / "plugin.yaml").read_text()
    assert "name: drexpactor\n" in text and f"version: {VERSION}\n" in text and "provides_tools" not in text


def test_after_a_cut_the_next_waits_until_the_session_has_grown(engine, monkeypatch) -> None:
    e, *_ = engine
    assert not e.should_compress(149_999) and e.should_compress(150_000)
    monkeypatch.setenv("DREXPACTOR_AT", "30000")
    e.update_model("model-x", 200_000)
    assert e.threshold_tokens == 30_000
    e.compress(session())
    e.update_from_response({"prompt_tokens": 40_000, "completion_tokens": 10, "total_tokens": 40_010})
    budget = 0.008 * 30_000
    assert not e.should_compress(40_000 + budget / 4 - 1) and e.should_compress(40_000 + budget / 4)


def test_the_installer_copies_the_hermes_plugin_into_hermes(tmp_path, monkeypatch, capsys) -> None:
    monkeypatch.setattr(cli.shutil, "which", lambda _: None)
    assert cli.main(["install", "hermes", "--hermes-home", str(tmp_path / "none")]) == 1
    hermes = tmp_path / "hermes"
    hermes.mkdir()
    assert cli.main(["install", "hermes", "--hermes-home", str(hermes)]) == 0
    dest = hermes / "plugins" / "drexpactor"
    assert {p.name: p.read_bytes() for p in dest.iterdir()} == cli.hermes_plugin()
    assert f"version: {VERSION}" in (dest / "plugin.yaml").read_text()
    assert "hermes plugins enable drexpactor && " in capsys.readouterr().out
    assert cli.main(["install", "hermes", "--hermes-home", str(hermes)]) == 0
    (dest / "prune.py").write_text("changed")
    assert cli.main(["install", "hermes", "--hermes-home", str(hermes)]) == 1
    assert cli.main(["install", "hermes", "--hermes-home", str(hermes), "--force"]) == 0
    assert (dest / "prune.py").read_text() != "changed"


def test_the_installer_enables_the_plugin_before_selecting_it(tmp_path, monkeypatch) -> None:
    ran: list[tuple[list[str], str]] = []
    monkeypatch.setattr(cli.shutil, "which", lambda _: "/bin/hermes")
    monkeypatch.setattr(
        cli.subprocess,
        "run",
        lambda cmd, env, stdin: ran.append((cmd, env["HERMES_HOME"])) or types.SimpleNamespace(returncode=0),
    )
    assert cli.main(["install", "hermes", "--hermes-home", str(tmp_path)]) == 0
    assert ran == [
        (["/bin/hermes", "plugins", "enable", "drexpactor"], str(tmp_path)),
        (["/bin/hermes", "config", "set", "context.engine", "drexpactor"], str(tmp_path)),
    ]
    ran.clear()
    monkeypatch.setattr(
        cli.subprocess, "run", lambda cmd, env, stdin: ran.append(cmd) or types.SimpleNamespace(returncode=2)
    )
    assert cli.main(["install", "hermes", "--hermes-home", str(tmp_path)]) == 2
    assert len(ran) == 1
