"""Verify the preview's public API and transaction boundary."""

import sqlite3
from pathlib import Path

import pytest
from httpx import ASGITransport, AsyncClient

from api.main import create_app
from db.config import Settings
from db.connection import read_snapshot, write_transaction


@pytest.mark.asyncio
@pytest.mark.parametrize("path", ["/api/health", "/health/live"])
async def test_public_health_returns_only_status(
    path: str, tmp_path: Path,
) -> None:
    """Verify the public API exposes only liveness without credentials.

    Run 851f289aea264a1fb485debc1e765d72, TASK-001, AC-001.
    """
    settings = Settings(
        environment="development", database_root=tmp_path, docs_enabled=False,
    )
    app = create_app(settings)
    async with (
        app.router.lifespan_context(app),
        AsyncClient(
            transport=ASGITransport(app=app), base_url="http://testserver",
        ) as client,
    ):
        response = await client.get(path)

    if not settings.database_path.is_file():
        pytest.fail("Startup did not create the isolated database.")
    if response.status_code != 200:
        pytest.fail(f"Expected HTTP 200, got {response.status_code}.")
    if response.json() != {"status": "ok"}:
        pytest.fail("Public health must contain only the liveness status.")


def test_failed_write_rolls_back(migrated_database: Path) -> None:
    """Verify a foreign-key failure rolls back the preceding write.

    Run 851f289aea264a1fb485debc1e765d72, TASK-001, AC-001.
    """
    with write_transaction(migrated_database) as connection:
        connection.execute("CREATE TABLE parent (id INTEGER PRIMARY KEY)")
        connection.execute(
            "CREATE TABLE child (parent_id INTEGER REFERENCES parent (id))"
        )
        connection.execute("INSERT INTO parent VALUES (1)")

    with pytest.raises(sqlite3.IntegrityError, match="FOREIGN KEY"):
        with write_transaction(migrated_database) as connection:
            connection.execute("INSERT INTO parent VALUES (2)")
            connection.execute("INSERT INTO child VALUES (3)")

    with read_snapshot(migrated_database) as connection:
        rows = connection.execute("SELECT id FROM parent ORDER BY id")
        parent_ids = [row["id"] for row in rows]
        if parent_ids != [1]:
            pytest.fail(f"Expected only the committed row, got {parent_ids}.")
