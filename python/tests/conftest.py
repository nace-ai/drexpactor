from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

import pytest


def _answer(state: str, qid: str, q: dict[str, Any]) -> dict[str, Any]:
    """test/fake.ts's answers: a piece is needed when its text says LIVE, and answers the first question asked when
    it says DEAD."""
    parts = state.split(f"[part {qid}]\n")
    whole = state.split(f"[output {qid.split('.')[0]}]\n")
    text = (parts[1] if len(parts) > 1 else whole[1] if len(whole) > 1 else "").split("\n[")[0]
    if "q1" in q["criteria"]:
        p = {"q1": 0.9, "none": 0.1} if "DEAD" in text else {"q1": 0.01, "none": 0.99}
    elif "LIVE" in text:
        p = {"needed": 0.9, "gist": 0.05, "dead": 0.05}
    else:
        p = {"needed": 0.02, "gist": 0.08, "dead": 0.9}
    return {"type": "choice", "choice": "x", "probabilities": p}


@pytest.fixture
def server():
    """A Drex over HTTP; `fail` holds statuses to answer first, one a request. Yields its URL, the requests it got
    and `fail`."""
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
            answers = {k: _answer(body["state"], k, q) for k, q in body["questions"].items()}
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
