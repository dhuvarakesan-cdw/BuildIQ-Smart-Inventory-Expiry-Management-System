"""Snapshot SQLite, encrypt locally and confirm authenticated delivery."""

import fcntl
import hashlib
import logging
import os
import re
import sqlite3
import subprocess  # nosec B404
from collections.abc import Callable
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from time import monotonic
from typing import Literal
from uuid import uuid4
from zipfile import ZipFile

from pydantic import AwareDatetime, BaseModel

from db.config import Settings
from ops.state import (
    BACKUP_MARKER,
    BackupDelivery,
    state_directory,
    write_marker,
)

DATABASE_MEMBER = "inventory.sqlite3"
MANIFEST_MEMBER = "manifest.json"
LOGGER = logging.getLogger("inventory.ops")
_TOOL_PATHS = {"age": "/usr/bin/age", "sftp": "/usr/bin/sftp"}


class BackupError(RuntimeError):
    """Signal failed snapshot, integrity or delivery checks."""


class ToolExecutionError(BackupError):
    """Signal tool failure without exposing arguments or output."""


class Manifest(BaseModel):
    """Describe an encrypted archive and the image needed to restore it."""

    format_version: int
    release: str
    environment: str
    created_at: AwareDatetime
    schema_revisions: list[str]
    sha256: str


def inspect_snapshot(connection: sqlite3.Connection) -> list[str]:
    """Check integrity and return the installed Alembic revisions."""
    if (
        connection.execute("PRAGMA integrity_check").fetchall() != [("ok",)]
        or connection.execute("PRAGMA foreign_key_check").fetchone()
    ):
        raise BackupError("SQLite integrity check failed.")
    revisions = connection.execute(
        "SELECT version_num FROM alembic_version ORDER BY version_num",
    ).fetchall()
    if not revisions:
        raise BackupError("Missing schema revision.")
    return [revision for (revision,) in revisions]


def file_digest(path: Path) -> str:
    """Hash a file without loading it into memory."""
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def run_tool(
    tool: Literal["age", "sftp"], args: list[str], timeout: int,
    *, directory: Path,
    batch: bytes | None = None,
) -> None:
    """Run an allowlisted absolute executable without a shell or output.

    Callers supply fixed switches and locally constructed path operands.
    The SFTP caller validates names separately for its batch command grammar.
    """
    executable = _TOOL_PATHS[tool]
    try:
        subprocess.run(  # nosec B603
            [executable, *args], cwd=directory, input=batch,
            stdin=subprocess.DEVNULL if batch is None else None,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            shell=False, check=True, timeout=timeout,
        )
    except (OSError, subprocess.SubprocessError):
        raise ToolExecutionError("Backup or restore tool failed.") from None


def _snapshot(database: Path, destination: Path) -> tuple[datetime, list[str]]:
    deadline = monotonic() + 120

    def check_deadline(_status: int, _remaining: int, _total: int) -> None:
        if monotonic() >= deadline:
            raise BackupError("Snapshot time budget exceeded.")

    with (
        closing(sqlite3.connect(
            f"{database.resolve().as_uri()}?mode=ro", uri=True, timeout=1,
        )) as source,
        closing(sqlite3.connect(destination)) as target,
    ):
        source.execute("BEGIN")
        created_at = datetime.now(UTC)
        source.execute("SELECT name FROM sqlite_schema LIMIT 1").fetchall()
        source.backup(target, pages=256, progress=check_deadline)
        source.rollback()
        target.execute("PRAGMA journal_mode = DELETE")
        return created_at, inspect_snapshot(target)


def encrypt_archive(archive: Path, artifact: Path) -> None:
    """Encrypt with the recipient's public key before any transfer."""
    run_tool(
        "age", ["-R", "/run/backup/recipient.txt",
                "-o", artifact.name, archive.name],
        120, directory=artifact.parent,
    )


def deliver_artifact(artifact: Path) -> None:
    """Return only after the receiver acknowledges upload and rename."""
    if not re.fullmatch(
        r"[0-9]{8}T[0-9]{6}Z-[0-9a-f]{32}\.age", artifact.name,
    ):
        raise BackupError("Invalid backup artifact name.")
    partial = f"{artifact.name}.partial"
    batch = (
        f"put -f {artifact.name} {partial}\n"
        f"rename {partial} {artifact.name}\n"
    ).encode("ascii")
    run_tool(
        "sftp", ["-F", "/run/backup/ssh_config", "-b", "-", "backup-target"],
        600, directory=artifact.parent, batch=batch,
    )


def backup(
    database: Path, environment: str, release: str, work_root: Path, *,
    encrypt: Callable[[Path, Path], None] = encrypt_archive,
    deliver: Callable[[Path], None] = deliver_artifact,
) -> None:
    """Deliver an encrypted snapshot and atomically mark its confirmation."""
    run_id = uuid4().hex
    state = state_directory(database)
    stage = "lock"
    try:
        state.mkdir(mode=0o700, parents=True, exist_ok=True)
        with (state / "backup.lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            with TemporaryDirectory(dir=work_root) as temporary:
                work = Path(temporary)
                stage = "snapshot"
                snapshot = work / DATABASE_MEMBER
                created_at, revisions = _snapshot(database, snapshot)
                manifest = Manifest(
                    format_version=1, release=release, environment=environment,
                    created_at=created_at, schema_revisions=revisions,
                    sha256=file_digest(snapshot),
                )
                archive = work / "snapshot.zip"
                with ZipFile(archive, "w") as bundle:
                    bundle.write(snapshot, DATABASE_MEMBER)
                    bundle.writestr(
                        MANIFEST_MEMBER, manifest.model_dump_json(),
                    )
                stage = "encrypt"
                artifact_name = f"{created_at:%Y%m%dT%H%M%SZ}-{run_id}.age"
                artifact = work / artifact_name
                encrypt(archive, artifact)
                snapshot.unlink()
                archive.unlink()
                stage = "transfer"
                started = monotonic()
                outcome = "failed"
                try:
                    deliver(artifact)
                    outcome = "acknowledged"
                finally:
                    LOGGER.info(
                        "event=backup_transfer run_id=%s outcome=%s "
                        "duration_seconds=%.3f",
                        run_id, outcome, monotonic() - started,
                    )
                stage = "record"
                write_marker(state, BACKUP_MARKER, BackupDelivery(
                    snapshot_created_at=created_at,
                    confirmed_at=datetime.now(UTC),
                ))
    except (BackupError, OSError, sqlite3.Error):
        LOGGER.error("event=backup_failed run_id=%s stage=%s", run_id, stage)
        raise
    LOGGER.info("event=backup_confirmed run_id=%s", run_id)


def main() -> None:
    """Run a single scheduled backup; fail without dumping sensitive data."""
    logging.basicConfig(level=logging.INFO)
    settings = Settings()
    try:
        backup(
            settings.database_path, settings.environment,
            os.environ["INVENTORY_RELEASE"], Path("/work"),
        )
    except (BackupError, OSError, sqlite3.Error):
        raise SystemExit(1) from None


if __name__ == "__main__":
    main()
