"""Evaluate stock expiry using the current store-local policy."""

from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, date, datetime
from pathlib import Path
from sqlite3 import Connection
from typing import Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from db.connection import write_transaction

Cutoff = Literal["start", "end"]
Clock = Callable[[], datetime]


class PolicyError(ValueError):
    """Reject invalid or unauthorized policy changes."""


@dataclass(frozen=True)
class StorePolicy:
    """Represent a policy revision and its current verification status."""

    revision: int
    zone: str
    cutoff: Cutoff
    verified: bool

    def __post_init__(self) -> None:
        if self.cutoff not in {"start", "end"}:
            raise PolicyError("Unknown expiry cutoff.")
        try:
            ZoneInfo(self.zone)
        except (ZoneInfoNotFoundError, ValueError) as error:
            raise PolicyError("Unknown IANA time zone.") from error


def utc_now() -> datetime:
    """Supply the default server clock."""
    return datetime.now(UTC)


def server_time(clock: Clock) -> datetime:
    """Sample an injected server clock and normalize its aware instant."""
    current = clock()
    if current.utcoffset() is None:
        raise ValueError("Server time must be timezone-aware.")
    return current.astimezone(UTC)


def current_policy(conn: Connection) -> StorePolicy:
    """Read the current revision and verification from the same snapshot."""
    row = conn.execute(
        """SELECT revision.revision, revision.zone, revision.cutoff,
                  policy.verified_revision IS NOT NULL
           FROM store_policy AS policy
           JOIN store_policy_revision AS revision USING (revision)
           WHERE policy.singleton = 1""",
    ).fetchone()
    if row is None:
        raise PolicyError("Store policy is not configured.")
    revision, zone, cutoff, verified = row
    return StorePolicy(revision, zone, cutoff, bool(verified))


def is_expired(
    policy: StorePolicy, printed_date: date | None, now: datetime,
) -> bool:
    """Classify physical expiry independently of sale verification."""
    if now.utcoffset() is None:
        raise ValueError("Expiry evaluation requires timezone-aware time.")
    if printed_date is None:
        return False
    today = now.astimezone(ZoneInfo(policy.zone)).date()
    if policy.cutoff == "start":
        return today >= printed_date
    return today > printed_date


def _require_owner(conn: Connection, owner_id: int) -> None:
    owner = conn.execute(
        "SELECT 1 FROM user_account WHERE id = ? AND active "
        "AND role = 'owner'",
        (owner_id,),
    ).fetchone()
    if owner is None:
        raise PolicyError("Only the active owner can change expiry policy.")


def revise_policy(
    database: Path, owner_id: int, zone: str, cutoff: Cutoff,
) -> StorePolicy:
    """Make a changed zone or cutoff current and clear its verification."""
    with write_transaction(database) as conn:
        _require_owner(conn, owner_id)
        previous = current_policy(conn)
        if (zone, cutoff) == (previous.zone, previous.cutoff):
            return previous
        policy = StorePolicy(previous.revision + 1, zone, cutoff, False)
        conn.execute(
            "INSERT INTO store_policy_revision VALUES (?, ?, ?)",
            (policy.revision, policy.zone, policy.cutoff),
        )
        conn.execute(
            "UPDATE store_policy SET revision = ?, verified_revision = NULL",
            (policy.revision,),
        )
        return policy


def verify_policy(
    database: Path, owner_id: int, revision: int, *, clock: Clock = utc_now,
) -> StorePolicy:
    """Record owner verification only for the revision actually reviewed."""
    with write_transaction(database) as conn:
        _require_owner(conn, owner_id)
        policy = current_policy(conn)
        if revision != policy.revision:
            raise PolicyError("The reviewed policy is no longer current.")
        if not policy.verified:
            conn.execute(
                "INSERT INTO store_policy_verification VALUES (?, ?, ?, ?, ?)",
                (revision, policy.zone, policy.cutoff, owner_id,
                 server_time(clock).isoformat()),
            )
            conn.execute(
                "UPDATE store_policy SET verified_revision = ?", (revision,),
            )
        return current_policy(conn)
