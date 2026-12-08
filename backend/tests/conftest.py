"""Provide a fresh migrated file for each persistence test."""

from pathlib import Path

import pytest

from db.migrate import migrate


@pytest.fixture
def migrated_database(tmp_path: Path) -> Path:
    """Apply revisions atomically without using an environment database."""
    database = tmp_path / "inventory.sqlite3"
    migrate(database)
    return database
