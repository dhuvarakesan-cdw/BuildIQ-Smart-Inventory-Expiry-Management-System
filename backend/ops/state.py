"""Persist operational freshness independently of business data."""

import os
from datetime import UTC, datetime
from pathlib import Path
from tempfile import NamedTemporaryFile

from pydantic import AwareDatetime, BaseModel, ValidationError

BACKUP_MARKER = "backup-delivery.json"
EVALUATION_MARKER = "alert-evaluation.json"


class BackupDelivery(BaseModel):
    """Track both the recoverable point and receiver confirmation time."""

    snapshot_created_at: AwareDatetime
    confirmed_at: AwareDatetime


class AlertEvaluation(BaseModel):
    """Record the last successfully committed alert evaluation."""

    completed_at: AwareDatetime


def state_directory(database: Path) -> Path:
    """Keep environment-specific markers beside, not inside, SQLite."""
    return database.parent / ".ops"


def write_marker(directory: Path, name: str, marker: BaseModel) -> None:
    """Atomically replace a marker; readers never see incomplete JSON."""
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=directory, delete=False) as stream:
        staged = Path(stream.name)
        try:
            stream.write(marker.model_dump_json().encode())
            stream.flush()
            os.fsync(stream.fileno())
            staged.replace(directory / name)
        finally:
            staged.unlink(missing_ok=True)


def read_marker[Marker: BaseModel](
    directory: Path, name: str, schema: type[Marker],
) -> Marker | None:
    """Treat missing or unreadable markers as unknown, never fresh."""
    try:
        return schema.model_validate_json((directory / name).read_bytes())
    except (OSError, ValidationError):
        return None


def record_alert_evaluation(database: Path, completed_at: datetime) -> None:
    """Publish the FEAT-004 heartbeat only after its transaction commits."""
    write_marker(
        state_directory(database),
        EVALUATION_MARKER,
        AlertEvaluation(completed_at=completed_at.astimezone(UTC)),
    )
