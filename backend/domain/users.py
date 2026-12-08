"""Apply owner-only account and backup changes with audit evidence."""

import sys
from argparse import ArgumentParser
from getpass import getpass
from pathlib import Path
from sqlite3 import Connection, IntegrityError
from time import time

from pydantic import TypeAdapter, ValidationError

from db.config import Settings
from db.connection import read_snapshot, write_transaction
from db.migrate import migrate
from domain.audit import record_identity_event
from domain.auth import (
    AuthSettings,
    DisplayName,
    UserIdentity,
    Username,
    hash_password,
    require_current_owner,
)


class AccountConflict(Exception):
    """Reject a duplicate account or an ineligible backup designation."""


class StaffNotFound(Exception):
    """Reject an edit targeting anything other than an existing staff user."""


class PasswordPolicyError(Exception):
    """Reject an invalid new password without including its value."""


def _encoded(password: str, minimum: int) -> str:
    if not minimum <= len(password) <= 256:
        raise PasswordPolicyError
    return hash_password(password)


def _backup_id(conn: Connection) -> int | None:
    return conn.execute(
        "SELECT user_id FROM backup_designation WHERE singleton = 1",
    ).fetchone()[0]


def _set_backup(
    conn: Connection, actor_id: int, target: int | None, now: int,
) -> None:
    previous = _backup_id(conn)
    if previous == target:
        return
    conn.execute(
        "UPDATE backup_designation SET user_id = ? WHERE singleton = 1",
        (target,),
    )
    record_identity_event(
        conn, event="backup_changed", actor_id=actor_id, occurred_at=now,
        old_grantee_id=previous, new_grantee_id=target,
    )


def designate_backup(
    database: Path, actor_id: int, target: int | None, now: int,
) -> None:
    """Replace or revoke the singleton active staff approver."""
    with write_transaction(database) as conn:
        require_current_owner(conn, actor_id)
        if target is not None and not conn.execute(
            "SELECT 1 FROM user_account "
            "WHERE id = ? AND role = 'staff' AND active = 1", (target,),
        ).fetchone():
            raise AccountConflict
        _set_backup(conn, actor_id, target, now)


def list_accounts(
    database: Path, actor_id: int,
) -> tuple[list[UserIdentity], int | None]:
    """Read named accounts and current designation in a single snapshot."""
    with read_snapshot(database) as conn:
        require_current_owner(conn, actor_id)
        rows = conn.execute(
            "SELECT id, username, display_name, role, active "
            "FROM user_account ORDER BY username",
        ).fetchall()
        return [UserIdentity.model_validate(dict(row)) for row in rows], (
            _backup_id(conn)
        )


def create_staff(
    database: Path, actor_id: int, username: str, display_name: str,
    password: str, active: bool, minimum: int, now: int,
) -> UserIdentity:
    """Create a named staff account without supporting role escalation."""
    encoded = _encoded(password, minimum)
    with write_transaction(database) as conn:
        require_current_owner(conn, actor_id)
        try:
            row = conn.execute(
                """INSERT INTO user_account
                       (username, display_name, role, active, password_hash)
                   VALUES (?, ?, 'staff', ?, ?)
                   RETURNING id, username, display_name, role, active""",
                (username, display_name, active, encoded),
            ).fetchone()
        except IntegrityError as error:
            raise AccountConflict from error
        account = UserIdentity.model_validate(dict(row))
        record_identity_event(
            conn, event="staff_created", actor_id=actor_id,
            occurred_at=now, subject_id=account.id,
            new_state=account.model_dump(),
        )
        return account


def edit_staff(
    database: Path, actor_id: int, target: int, changes: dict,
    minimum: int, now: int,
) -> UserIdentity:
    """Update staff fields, revoking sessions on password reset or disable."""
    password = changes.get("password")
    encoded = _encoded(password, minimum) if password is not None else None
    with write_transaction(database) as conn:
        require_current_owner(conn, actor_id)
        row = conn.execute(
            "SELECT id, username, display_name, role, active "
            "FROM user_account WHERE id = ? AND role = 'staff'", (target,),
        ).fetchone()
        if row is None:
            raise StaffNotFound
        previous = UserIdentity.model_validate(dict(row))
        account = previous.model_copy(update={
            field: changes[field]
            for field in ("username", "display_name", "active")
            if field in changes
        })
        try:
            conn.execute(
                """UPDATE user_account
                   SET username = ?, display_name = ?, active = ?,
                       password_hash = COALESCE(?, password_hash)
                   WHERE id = ?""",
                (account.username, account.display_name, account.active,
                 encoded, target),
            )
        except IntegrityError as error:
            raise AccountConflict from error
        if not account.active or encoded is not None:
            conn.execute(
                "DELETE FROM identity_session WHERE user_id = ?", (target,),
            )
        if not account.active and _backup_id(conn) == target:
            _set_backup(conn, actor_id, None, now)
        if account != previous or encoded is not None:
            record_identity_event(
                conn, event="staff_updated", actor_id=actor_id,
                occurred_at=now, subject_id=target,
                old_state=previous.model_dump(),
                new_state=account.model_dump() | {
                    "password_reset": encoded is not None,
                },
            )
        return account


def provision_owner(
    database: Path, username: str, display_name: str, password: str,
    minimum: int,
) -> None:
    """Create the sole owner from trusted interactive operator input."""
    username = TypeAdapter(Username).validate_python(username)
    display_name = TypeAdapter(DisplayName).validate_python(display_name)
    encoded = _encoded(password, minimum)
    with write_transaction(database) as conn:
        try:
            owner_id = conn.execute(
                """INSERT INTO user_account
                       (username, display_name, role, active, password_hash)
                   VALUES (?, ?, 'owner', 1, ?) RETURNING id""",
                (username, display_name, encoded),
            ).fetchone()[0]
        except IntegrityError as error:
            raise AccountConflict from error
        record_identity_event(
            conn, event="owner_provisioned", actor_id=owner_id,
            subject_id=owner_id, occurred_at=int(time()),
        )


def main() -> None:
    """Provision the initial owner with no password argument or output."""
    parser = ArgumentParser(description="Provision the initial owner.")
    parser.add_argument("username")
    parser.add_argument("display_name")
    arguments = parser.parse_args()
    if not sys.stdin.isatty():
        parser.error("Owner provisioning requires an interactive terminal.")
    password = getpass("Owner password: ")
    if password != getpass("Confirm password: "):
        parser.error("Passwords do not match.")
    database = Settings().database_path
    try:
        migrate(database)
        provision_owner(
            database, arguments.username, arguments.display_name, password,
            AuthSettings().minimum_password_length,
        )
    except (AccountConflict, PasswordPolicyError, ValidationError):
        parser.error("Owner already exists or account details are invalid.")


if __name__ == "__main__":
    main()
