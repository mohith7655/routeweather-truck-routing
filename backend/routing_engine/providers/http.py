"""Thread-safe HTTP client helpers with per-thread connection pools, timeouts, and retries."""

from __future__ import annotations

import threading
import time
from typing import Any

import requests

from .errors import ProviderError, RateLimitError

USER_AGENT = "SpotterWeatherRouting/1.0 (+https://github.com/mohith7655/routeweather-truck-routing)"
_THREAD_LOCAL = threading.local()


def _get_session() -> requests.Session:
    """Return a thread-local requests.Session so multi-threaded Gunicorn bursts stay safe."""
    sess = getattr(_THREAD_LOCAL, "session", None)
    if sess is None:
        sess = requests.Session()
        sess.headers.update({"User-Agent": USER_AGENT, "Accept": "application/json"})
        _THREAD_LOCAL.session = sess
    return sess


def _parse_retry_after(response: requests.Response, default: int = 60) -> int:
    raw = response.headers.get("Retry-After")
    if raw and raw.isdigit():
        return max(5, min(300, int(raw)))
    return default


def request_json(
    service_name: str,
    url: str,
    *,
    method: str = "GET",
    params: dict[str, Any] | None = None,
    json_body: dict[str, Any] | None = None,
    headers: dict[str, str] | None = None,
    timeout: float = 15.0,
    retries: int = 1,
) -> Any:
    """Execute an HTTP request returning JSON with clean transient retry & error mapping."""
    last_exc: Exception | None = None
    session = _get_session()

    for attempt in range(retries + 1):
        try:
            resp = session.request(
                method=method,
                url=url,
                params=params,
                json=json_body,
                headers=headers,
                timeout=timeout,
            )
        except requests.Timeout as exc:
            last_exc = exc
            if attempt < retries:
                time.sleep(0.35 * (attempt + 1))
                continue
            raise ProviderError(
                f"{service_name} timed out while responding. Please try again.",
                status_code=504,
                code="upstream_timeout",
            ) from exc
        except requests.RequestException as exc:
            last_exc = exc
            if attempt < retries:
                time.sleep(0.35 * (attempt + 1))
                continue
            raise ProviderError(
                f"Could not connect to {service_name}. Please check network connectivity.",
                status_code=502,
                code="upstream_unreachable",
            ) from exc

        if resp.status_code == 429:
            retry_after = _parse_retry_after(resp)
            if attempt < retries and retry_after <= 3:
                time.sleep(retry_after)
                continue
            raise RateLimitError(service_name, retry_after=retry_after)

        if resp.status_code in (502, 503, 504) and attempt < retries:
            time.sleep(0.45 * (attempt + 1))
            continue

        if not resp.ok:
            detail = ""
            try:
                body = resp.json()
                detail = (
                    body.get("reason")
                    or body.get("error")
                    or body.get("message")
                    or body.get("status")
                    or ""
                )
                if isinstance(detail, dict):
                    detail = detail.get("message", "")
            except ValueError:
                detail = resp.text[:160].strip()
            msg = f"{service_name} returned HTTP {resp.status_code}."
            if detail:
                msg = f"{service_name} error: {detail}"
            raise ProviderError(msg, status_code=502)

        try:
            return resp.json()
        except ValueError as exc:
            raise ProviderError(f"{service_name} returned invalid JSON.", status_code=502) from exc

    raise ProviderError(f"{service_name} failed: {last_exc}", status_code=502)
