"""Record identity changes atomically with the action they describe."""

import json
from sqlite3 import Connection


def record_identity_event(
    conn: Connection,
    *,
    event: str,
    actor_id: int,
    occurred_at: int,
    subject_id: int | None = None,
    old_grantee_id: int | None = None,
    new_grantee_id: int | None = None,
    old_state: dict | None = None,
    new_state: dict | None = None,
) -> None:
    """Append an event on the caller's transaction using account references."""
    conn.execute(
        """INSERT INTO identity_audit (
               event, actor_id, subject_id, old_grantee_id, new_grantee_id,
               old_state, new_state, occurred_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
        (
            event, actor_id, subject_id, old_grantee_id, new_grantee_id,
            json.dumps(old_state) if old_state is not None else None,
            json.dumps(new_state) if new_state is not None else None,
            occurred_at,
        ),
    )
