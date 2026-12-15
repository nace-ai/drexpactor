from __future__ import annotations

import json
import re
import stat
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest

from drexpactor import CLIENT, Drex, DrexError, Message, write_archive
from drexpactor.drex import MAX_QUESTIONS


@pytest.fixture
def server():
    """A Drex over HTTP that answers every question; `fail` holds statuses to answer first, one a request."""
    seen: list[dict[str, Any]] = []
    fail: list[int] = []

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            body = json.loads(self.rfile.read(int(self.headers["content-length"])))
            seen.append({"headers": {k.lower(): v for k, v in self.headers.items()}, **body})
            if fail:
                self.send_response(fail.pop(0))
                self.send_header("retry-after-ms", "1")
                self.end_headers()
                self.wfile.write(b"busy")
                return
            answers = {k: {"type": "choice", "choice": "dead", "probabilities": {"dead": 1}} for k in body["questions"]}
            out = json.dumps({"answers": answers, "usage": {"input_tokens": 1000}}).encode()
            self.send_response(200)
            self.send_header("content-type", "application/json")
            self.end_headers()
            self.wfile.write(out)

        def log_message(self, *_: Any) -> None:
            pass

    httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{httpd.server_address[1]}", seen, fail
    httpd.shutdown()


def question() -> dict[str, Any]:
    return {"type": "choice", "instructions": "Judge it.", "criteria": {"dead": "Nothing."}}


def test_every_request_names_its_source_as_the_manifest_does(server) -> None:
    url, seen, _ = server
    manifest = (Path(__file__).parents[1] / "pyproject.toml").read_text()
    name = re.search(r'^name = "(.+)"', manifest, re.M)
    version = re.search(r'^version = "(.+)"', manifest, re.M)
    assert name and version and CLIENT == f"{name[1]}/{version[1]}"
    Drex("k", base_url=url + "/v1", agent="hermes").ask("state", {"q": question()})
    h = seen[0]["headers"]
    assert (h["x-nace-client"], h["user-agent"], h["x-nace-agent"], h["authorization"]) == (
        CLIENT,
        CLIENT,
        "hermes",
        "Bearer k",
    )
    assert seen[0]["model"] == "drex-latest"


def test_many_questions_go_out_in_several_requests_and_a_busy_drex_is_asked_again(server) -> None:
    url, seen, fail = server
    fail.append(503)
    drex = Drex("k", base_url=url)
    answers = drex.ask(
        "a session quoting data:image/png;base64,AAAA", {f"q{i}": question() for i in range(MAX_QUESTIONS + 1)}
    )
    assert len(answers) == MAX_QUESTIONS + 1
    assert len(seen) == 3 and drex.usage["requests"] == 2 and drex.usage["input_tokens"] == 2000
    assert sorted(len(s["questions"]) for s in seen[1:]) == [1, MAX_QUESTIONS]
    assert all(s["state"] == "a session quoting data :image/png;base64,AAAA" for s in seen)


def test_a_refused_request_is_not_asked_again(server) -> None:
    url, seen, fail = server
    fail.append(400)
    with pytest.raises(DrexError, match="Drex 400: busy"):
        Drex("k", base_url=url).ask("state", {"q": question()})
    assert len(seen) == 1


def test_the_archive_is_for_its_owner_only(tmp_path, monkeypatch) -> None:
    monkeypatch.setenv("DREXPACTOR_HOME", str(tmp_path / "home"))
    path = write_archive("a/b c", [Message("user", "secret")])
    assert path == tmp_path / "home" / "archives" / "a_b_c.txt"
    assert path.read_text() == "[user u1] secret\n"
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert stat.S_IMODE(path.parent.stat().st_mode) == 0o700
