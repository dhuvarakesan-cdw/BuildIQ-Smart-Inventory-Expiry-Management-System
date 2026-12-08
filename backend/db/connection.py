"""Provide bounded SQLite connections and atomic transaction boundaries."""

import sqlite3
from collections.abc import Iterator
from contextlib import closing, contextmanager
from pathlib import Path

BUSY_TIMEOUT_SECONDS = 1.0


class DatabaseBusyError(RuntimeError):
    """Indicate a transient SQLite lock or writer contention."""


@contextmanager
def _translate_contention() -> Iterator[None]:
    try:
        yield
    except sqlite3.OperationalError as error:
        error_code = getattr(error, "sqlite_errorcode", 0) & 0xFF
        if error_code in (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED):
            raise DatabaseBusyError("Database temporarily busy.") from error
        raise


def connect(database: Path) -> sqlite3.Connection:
    """Open a local file connection that the caller is responsible for."""
    with _translate_contention():
        connection = sqlite3.connect(
            database,
            timeout=BUSY_TIMEOUT_SECONDS,
            isolation_level=None,
            autocommit=sqlite3.LEGACY_TRANSACTION_CONTROL,
        )
        try:
            connection.row_factory = sqlite3.Row
            connection.execute("PRAGMA foreign_keys = ON")
            journal_mode = connection.execute("PRAGMA journal_mode").fetchone()
            if journal_mode[0] != "wal":
                journal_mode = connection.execute(
                    "PRAGMA journal_mode = WAL"
                ).fetchone()
                if journal_mode[0] != "wal":
                    raise RuntimeError("SQLite requires a WAL-capable volume.")
        except BaseException:
            connection.close()
            raise
    return connection


@contextmanager
def write_transaction(database: Path) -> Iterator[sqlite3.Connection]:
    """Reserve the writer before reads; commit only on successful exit."""
    with _translate_contention(), closing(connect(database)) as connection:
        with connection:
            connection.execute("BEGIN IMMEDIATE")
            yield connection


@contextmanager
def read_snapshot(database: Path) -> Iterator[sqlite3.Connection]:
    """Keep all reads on the snapshot established by the first query."""
    with _translate_contention(), closing(connect(database)) as connection:
        connection.execute("PRAGMA query_only = ON")
        connection.execute("BEGIN")
        yield connection
