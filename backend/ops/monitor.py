"""Run independent HTTPS and freshness checks from an off-host timer."""

import json
import os
import re
import ssl
from datetime import UTC, datetime
from http.client import HTTPException
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import (
    HTTPRedirectHandler,
    HTTPSHandler,
    ProxyHandler,
    Request,
    build_opener,
)

_LIMITS = {
    "last_alert_evaluation_at": (15, "alert_evaluation_stale"),
    "last_confirmed_backup_at": (60, "backup_delivery_stale"),
    "last_confirmed_snapshot_at": (50, "backup_snapshot_stale"),
}


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_OPENER = build_opener(
    ProxyHandler({}), HTTPSHandler(context=ssl.create_default_context()),
    _NoRedirect(),
)


def https_request(
    url: str, *, token: str | None = None, body: bytes | None = None,
) -> tuple[int, bytes]:
    """Verify TLS, never follow redirects, and bound the response read."""
    target = urlsplit(url)
    if (
        target.scheme != "https" or not target.hostname
        or target.username or target.password or target.fragment
    ):
        raise ValueError("Expected an HTTPS URL without user information.")
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    if body is not None:
        headers["Content-Type"] = "text/plain; charset=utf-8"
    request = Request(url, data=body, headers=headers)
    try:
        response = _OPENER.open(request, timeout=10)
    except HTTPError as error:
        response = error
    with response:
        return response.status, response.read(4097)


def _fetch_json(url: str, token: str | None = None) -> dict:
    status, content = https_request(url, token=token)
    if status != 200 or len(content) > 4096:
        raise ValueError("Probe response rejected.")
    result = json.loads(content)
    if not isinstance(result, dict):
        raise ValueError("Probe response is not a JSON object.")
    return result


def _load_monitor_token() -> str:
    token_file = Path(os.environ["MONITOR_TOKEN_FILE"])
    token = token_file.read_text(encoding="ascii").strip()
    if not re.fullmatch(r"[0-9a-f]{64}", token):
        raise ValueError("Invalid freshness credential.")
    return token


def check(origin: str) -> list[str]:
    """Report independent failures without including any response data."""
    alerts = []
    try:
        if _fetch_json(f"{origin}/health/live") != {"status": "ok"}:
            alerts.append("https_liveness_failed")
    except (OSError, HTTPException, ValueError):
        alerts.append("https_liveness_failed")

    try:
        token = _load_monitor_token()
        freshness = _fetch_json(f"{origin}/api/v1/ops/freshness", token)
    except (KeyError, OSError, HTTPException, ValueError):
        alerts.append("authenticated_freshness_unavailable")
        return alerts

    now = datetime.now(UTC)
    for field, (minutes, alert) in _LIMITS.items():
        try:
            timestamp = datetime.fromisoformat(freshness[field])
            age = (now - timestamp).total_seconds()
            if not -60 <= age < minutes * 60:
                alerts.append(alert)
        except (KeyError, TypeError, ValueError, OverflowError):
            alerts.append(alert)
    return alerts


def main() -> None:
    """Push failures to the owner's HTTPS notification channel."""
    try:
        origin = os.environ["PILOT_ORIGIN"].rstrip("/")
        alerts = check(origin)
        if not alerts:
            return
        print("event=pilot_monitor_failed reasons=" + ",".join(alerts))
        notify_token = Path(os.environ["NOTIFY_TOKEN_FILE"])
        status, _ = https_request(
            os.environ["NOTIFY_URL"],
            token=notify_token.read_text().strip(),
            body=("Pilot alert: " + ", ".join(alerts)).encode(),
        )
        if not 200 <= status < 300:
            raise ValueError("Notification was not acknowledged.")
    except (KeyError, OSError, HTTPException, ValueError):
        print("event=pilot_monitor_configuration_or_notification_failed")
        raise SystemExit(1) from None


if __name__ == "__main__":
    main()
