from __future__ import annotations

import re
import stat
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from importlib.metadata import version
from pathlib import Path
from typing import Any

import pytest

from drexpactor import CLIENT, Drex, DrexError, Message, write_archive
from drexpactor.drex import MAX_QUESTIONS


def question() -> dict[str, Any]:
    return {"type": "choice", "instructions": "Judge it.", "criteria": {"dead": "Nothing."}}


def test_every_request_names_its_source_as_the_manifest_does(server) -> None:
    url, seen, _ = server
    name = re.search(r'^name = "(.+)"', (Path(__file__).parents[1] / "pyproject.toml").read_text(), re.M)
    assert name and CLIENT == f"{name[1]}/{version(name[1])}"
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


@contextmanager
def serve(answer) -> Iterator[str]:
    """An HTTP server that hands every request, whatever its method, to `answer`; yields its URL."""

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            self.rfile.read(int(self.headers.get("content-length") or 0))  # unread, closing resets the connection
            answer(self)

        do_GET = do_POST

        def log_message(self, *_: Any) -> None:
            pass

    httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    try:
        yield f"http://127.0.0.1:{httpd.server_address[1]}"
    finally:
        httpd.shutdown()


@pytest.mark.parametrize("code", [301, 302, 303, 307, 308])
def test_a_redirect_is_refused_so_the_key_reaches_no_other_server(code) -> None:
    reached: list[str | None] = []

    def elsewhere(h: BaseHTTPRequestHandler) -> None:
        reached.append(h.headers.get("authorization"))
        h.send_response(200)
        h.end_headers()

    with serve(elsewhere) as other:

        def redirect(h: BaseHTTPRequestHandler) -> None:
            h.send_response(code)
            h.send_header("location", other + "/v1/systemone")
            h.end_headers()

        with serve(redirect) as url, pytest.raises(DrexError, match=f"Drex {code}"):
            Drex("nace_sk_secret", base_url=url, attempts=1).ask("state", {"q": question()})
    assert reached == []


def test_the_archive_is_for_its_owner_only(tmp_path) -> None:
    path = write_archive(tmp_path / "archives", "a/b c", [Message("user", "secret")])
    assert path == tmp_path / "archives" / "a_b_c.txt"
    assert path.read_text() == "[user u1] secret\n"
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert stat.S_IMODE(path.parent.stat().st_mode) == 0o700
