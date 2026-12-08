"""Verify the backup confirmation and public probe boundaries."""

from datetime import UTC, datetime
from pathlib import Path
from secrets import token_hex

import pytest
from httpx import ASGITransport, AsyncClient

from api.main import create_app
from api.ops import read_monitor_token
from db.config import Settings
from ops.backup import backup
from ops.state import (
    BACKUP_MARKER,
    BackupDelivery,
    record_alert_evaluation,
    state_directory,
    write_marker,
)


def test_failed_transfer_keeps_previous_delivery(
    migrated_database: Path, tmp_path: Path,
) -> None:
    """Simulate transfer failure after snapshot and encryption.

    Run 851f289aea264a1fb485debc1e765d72, TASK-003, AC-004.
    """
    state = state_directory(migrated_database)
    confirmed = datetime(2026, 1, 1, tzinfo=UTC)
    write_marker(state, BACKUP_MARKER, BackupDelivery(
        snapshot_created_at=confirmed, confirmed_at=confirmed,
    ))
    marker = state / BACKUP_MARKER
    previous = marker.read_bytes()

    def fake_encrypt(_source: Path, target: Path) -> None:
        target.write_bytes(b"test ciphertext marker")

    def fail_delivery(artifact: Path) -> None:
        if artifact.read_bytes() != b"test ciphertext marker":
            pytest.fail("Transfer did not receive the encrypted artifact.")
        if list(artifact.parent.iterdir()) != [artifact]:
            pytest.fail("Plaintext staging was not removed before transfer.")
        raise ConnectionError("receiver unavailable")

    with pytest.raises(ConnectionError, match="receiver unavailable"):
        backup(
            migrated_database, "rehearsal", "release-test", tmp_path,
            encrypt=fake_encrypt, deliver=fail_delivery,
        )
    if marker.read_bytes() != previous:
        pytest.fail("A failed transfer advanced the confirmed backup marker.")


@pytest.mark.asyncio
async def test_public_probes_do_not_expose_private_state(
    tmp_path: Path,
) -> None:
    """Verify exact public probe bodies and authenticated freshness fields.

    Run 851f289aea264a1fb485debc1e765d72, TASK-003, AC-004.
    """
    settings = Settings(environment="rehearsal", database_root=tmp_path)
    timestamp = datetime(2026, 1, 1, tzinfo=UTC)
    record_alert_evaluation(settings.database_path, timestamp)
    write_marker(
        state_directory(settings.database_path), BACKUP_MARKER,
        BackupDelivery(snapshot_created_at=timestamp, confirmed_at=timestamp),
    )
    app = create_app(settings)
    credential = token_hex(32)
    app.dependency_overrides[read_monitor_token] = lambda: credential
    endpoint = "/api/v1/ops/freshness"
    try:
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://testserver",
        ) as client:
            for path in ("/api/health", "/health/live"):
                response = await client.get(path)
                if response.status_code != 200 or response.json() != {
                    "status": "ok",
                }:
                    pytest.fail(f"Unexpected public probe response: {path}.")
            for headers in ({}, {"Authorization": "Bearer invalid"}):
                response = await client.get(endpoint, headers=headers)
                if response.status_code != 401 or response.json() != {
                    "code": "unauthenticated",
                    "message": "Sign-in is required.",
                }:
                    pytest.fail("Unauthenticated freshness exposed data.")
            response = await client.get(
                endpoint, headers={"Authorization": f"Bearer {credential}"},
            )
    finally:
        app.dependency_overrides.clear()

    expected = "2026-01-01T00:00:00Z"
    if response.status_code != 200 or response.json() != {
        "last_alert_evaluation_at": expected,
        "last_confirmed_backup_at": expected,
        "last_confirmed_snapshot_at": expected,
    } or response.headers.get("Cache-Control") != "no-store":
        pytest.fail("Authorized freshness must return only timestamps.")
