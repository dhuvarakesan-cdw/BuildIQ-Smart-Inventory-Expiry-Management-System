"""Restore a verified SQLite artifact into an offline, empty volume."""

import argparse
import logging
import os
import shutil
import sqlite3
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import BadZipFile, ZipFile

from alembic.config import Config
from alembic.script import ScriptDirectory
from pydantic import ValidationError

from db.config import Settings
from ops.backup import (
    DATABASE_MEMBER,
    LOGGER,
    MANIFEST_MEMBER,
    BackupError,
    Manifest,
    file_digest,
    inspect_snapshot,
    run_tool,
)


def _expected_revisions() -> list[str]:
    scripts = Path(__file__).resolve().parents[1] / "db" / "migrations"
    config = Config()
    config.set_main_option("script_location", str(scripts).replace("%", "%%"))
    return sorted(ScriptDirectory.from_config(config).get_heads())


def restore(
    database: Path, artifact: Path, identity: Path, environment: str,
    release: str, work_root: Path,
) -> None:
    """Decrypt, validate, and publish without overwriting a database."""
    database.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    names = [database, Path(f"{database}-wal"), Path(f"{database}-shm"),
             Path(f"{database}-journal"), database.parent / ".ops"]
    if any(os.path.lexists(path) for path in names):
        raise BackupError("Restore requires a clean, offline volume.")

    with (
        TemporaryDirectory(dir=work_root) as workspace,
        TemporaryDirectory(dir=database.parent) as staging,
    ):
        work = Path(workspace)
        archive = work / "snapshot.zip"
        restored = Path(staging) / DATABASE_MEMBER
        run_tool(
            "age", ["-d", "-i", str(identity.resolve()), "-o",
                    archive.name, str(artifact.resolve())],
            120, directory=work,
        )
        with ZipFile(archive) as bundle:
            if sorted(bundle.namelist()) != [DATABASE_MEMBER, MANIFEST_MEMBER]:
                raise BackupError("Unexpected archive contents.")
            manifest = Manifest.model_validate_json(
                bundle.read(MANIFEST_MEMBER),
            )
            if (
                manifest.format_version != 1
                or manifest.release != release
                or manifest.environment != environment
                or manifest.schema_revisions != _expected_revisions()
            ):
                raise BackupError("Archive does not match the deployment.")
            with (
                bundle.open(DATABASE_MEMBER) as source,
                restored.open("xb") as target,
            ):
                os.chmod(restored, 0o600)
                shutil.copyfileobj(source, target)
                target.flush()
                os.fsync(target.fileno())
        if file_digest(restored) != manifest.sha256:
            raise BackupError("Snapshot digest mismatch.")
        with closing(sqlite3.connect(
            f"{restored.as_uri()}?mode=ro&immutable=1", uri=True,
        )) as connection:
            if inspect_snapshot(connection) != manifest.schema_revisions:
                raise BackupError("Snapshot schema revision mismatch.")
        with closing(sqlite3.connect(restored)) as connection:
            mode = connection.execute("PRAGMA journal_mode = DELETE")
            if mode.fetchone()[0] != "delete":
                raise BackupError("Cannot prepare offline session cleanup.")
            with connection:
                connection.execute("DELETE FROM identity_session")
        os.link(restored, database)
        directory_fd = os.open(database.parent, os.O_DIRECTORY)
        try:
            os.fsync(directory_fd)
        finally:
            os.close(directory_fd)


def main() -> None:
    """Run recovery without exposing secrets in output."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("artifact", type=Path)
    parser.add_argument("--identity", required=True, type=Path)
    arguments = parser.parse_args()
    logging.basicConfig(level=logging.INFO)
    settings = Settings()
    try:
        restore(
            settings.database_path, arguments.artifact, arguments.identity,
            settings.environment, os.environ["INVENTORY_RELEASE"],
            Path("/work"),
        )
    except BackupError as error:
        LOGGER.error("event=restore_failed reason=%s", error)
        raise SystemExit(1) from None
    except (BadZipFile, OSError, ValidationError, sqlite3.Error):
        LOGGER.error("event=restore_failed reason=invalid_input_or_io")
        raise SystemExit(1) from None
    LOGGER.info("event=restore_verified")


if __name__ == "__main__":
    main()
