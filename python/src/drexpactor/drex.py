"""Drex over `/v1/systemone`: one state, many questions, calibrated probabilities back. The port of `src/drex.ts`."""

from __future__ import annotations

import http.client
import json
import re
import threading
import time
import urllib.error
import urllib.request
from collections.abc import Callable, Iterable
from concurrent.futures import ThreadPoolExecutor
from typing import Any, TypeVar

# The package's version, which the build reads from here: an agent with its own Python, such as Hermes, runs a copy
# of the package that no installer has recorded.
VERSION = "0.3.1"
# Who asks, as Drex's traffic page records it: the package's name and version, the same name the npm package sends.
CLIENT = f"drexpactor/{VERSION}"
MAX_QUESTIONS = 512
# drex-max-v1.2 takes 262,144 tokens a request, state and questions together.
MAX_REQUEST_TOKENS = 262_144
_USD_PER_TOKEN = 0.04 / 1e6
_RETRIED = {408, 429, 500, 502, 503, 529}
# A state that holds a data URL is refused whole; in what Drex reads, such a URL's colon is set apart.
_DATA_URL = re.compile(r"data:(?=[a-z]+/[\w.+-]*[;,])", re.IGNORECASE | re.ASCII)

T = TypeVar("T")
R = TypeVar("R")


def drex_tokens(chars: float) -> float:
    """A cautious count of Drex's tokens: it reported 3.3 to 3.6 characters a token on real sessions."""
    return chars / 3.0


def json_len(value: Any) -> int:
    """The length of `value` as JavaScript's `JSON.stringify` writes it, which the limits are measured by."""
    return len(json.dumps(value, ensure_ascii=False, separators=(",", ":")))


def readable(state: str) -> str:
    return _DATA_URL.sub("data :", state)


def parallel(fn: Callable[[T], R], items: Iterable[T]) -> list[R]:
    """`fn` of every item side by side, results in order."""
    items = list(items)
    if len(items) < 2:
        return [fn(x) for x in items]
    with ThreadPoolExecutor(max_workers=len(items)) as pool:
        return list(pool.map(fn, items))


class DrexError(Exception):
    pass


Post = Callable[[str, dict[str, str], bytes], tuple[int, dict[str, str], str]]


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """urllib follows a redirect with the `Authorization` header, to any host, so the key would go wherever it points.
    Drex's API never redirects: a redirect comes back as its own status, which fails the request."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: ANN001, ANN201
        return None


_OPENER = urllib.request.build_opener(_NoRedirect)


def _post(url: str, headers: dict[str, str], body: bytes) -> tuple[int, dict[str, str], str]:
    request = urllib.request.Request(url, data=body, headers=headers, method="POST")
    try:
        with _OPENER.open(request, timeout=70) as r:
            return r.status, dict(r.headers), r.read().decode()
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers), e.read().decode(errors="replace")


class Drex:
    """`agent` is the coding agent the caller runs in, sent as `X-Nace-Agent`. `parallel` is the requests in flight at
    once (a paid account allows 16); `attempts` the tries before a request that cannot get through is given up."""

    def __init__(
        self,
        api_key: str,
        base_url: str | None = None,
        model: str | None = None,
        agent: str | None = None,
        parallel: int = 8,
        attempts: int = 5,
        post: Post = _post,
    ) -> None:
        self.usage = {"requests": 0, "input_tokens": 0, "usd": 0.0, "seconds": 0.0}
        base = re.sub(r"/v1(/systemone)?$", "", (base_url or "https://console.nace.ai").rstrip("/"))
        self.url = base + "/v1/systemone"
        self._key, self._model, self._agent, self._attempts, self._post = api_key, model, agent, attempts, post
        self._slots = threading.Semaphore(parallel)
        self._lock = threading.Lock()

    def ask(self, given: str | dict[str, Any], questions: dict[str, dict[str, Any]]) -> dict[str, dict[str, Any]]:
        """Every question answered about the one state, in as many requests as the limits need, side by side."""
        state: Any = readable(given) if isinstance(given, str) else json.loads(readable(json.dumps(given)))
        state_tokens = drex_tokens(len(state) if isinstance(state, str) else json_len(state))
        batches: list[dict[str, dict[str, Any]]] = [{}]
        size = state_tokens
        for qid, q in questions.items():
            cost = drex_tokens(json_len(q)) + 8
            last = batches[-1]
            if last and (len(last) >= MAX_QUESTIONS or size + cost > MAX_REQUEST_TOKENS * 0.97):
                batches.append({})
                size = state_tokens
            batches[-1][qid] = q
            size += cost
        if state_tokens + 200 > MAX_REQUEST_TOKENS * 0.97:
            raise DrexError(f"state of about {round(state_tokens)} tokens is over Drex's request limit")
        answered: dict[str, dict[str, Any]] = {}
        for a in parallel(lambda b: self._request(state, b), [b for b in batches if b]):
            answered.update(a)
        return answered

    def _request(self, state: Any, questions: dict[str, dict[str, Any]]) -> dict[str, dict[str, Any]]:
        headers = {
            "authorization": f"Bearer {self._key}",
            "content-type": "application/json",
            "x-nace-client": CLIENT,
            "user-agent": CLIENT,
        }
        if self._agent:
            headers["x-nace-agent"] = self._agent
        body = json.dumps({"model": self._model or "drex-latest", "state": state, "questions": questions}).encode()
        with self._slots:
            started = time.perf_counter()
            try:
                error = "no attempt"
                for attempt in range(self._attempts):
                    try:
                        status, got, raw = self._post(self.url, headers, body)
                    except (OSError, http.client.HTTPException) as e:
                        error = str(e)
                        time.sleep(2**attempt)
                        continue
                    if 200 <= status < 300:
                        data = json.loads(raw)
                        answers = data.get("answers") or {}
                        missing = [k for k in questions if not answers.get(k)]
                        if missing:
                            raise DrexError(f"Drex left {len(missing)} questions unanswered")
                        used = (data.get("usage") or {}).get("input_tokens") or 0
                        with self._lock:
                            self.usage["requests"] += 1
                            self.usage["input_tokens"] += used
                            self.usage["usd"] += used * _USD_PER_TOKEN
                        return answers
                    error = f"Drex {status}: {raw[:300]}"
                    if status not in _RETRIED:
                        raise DrexError(error)
                    wait = {k.lower(): v for k, v in got.items()}.get("retry-after-ms")
                    time.sleep(_number(wait) / 1000 or 2**attempt)
                raise DrexError(error)
            finally:
                with self._lock:
                    self.usage["seconds"] += time.perf_counter() - started


def _number(text: str | None) -> float:
    try:
        return max(0.0, float(text or 0))
    except ValueError:
        return 0.0
