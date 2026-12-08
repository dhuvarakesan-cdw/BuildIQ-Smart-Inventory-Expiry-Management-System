"""Exercise pending count locks and decisions with competing writers."""

from dataclasses import replace
from datetime import date
from pathlib import Path

import pytest
from test_stock_domain import stock_database as stock_database
from test_stock_ledger import (
    commit_in_order,
    expect_balances,
    expect_postings,
    fixed_clock,
)

from db.connection import read_snapshot, write_transaction
from domain.expiry import Clock
from domain.stock import (
    PostCommand,
    Response,
    StockError,
    StockScope,
    decide_count,
    post,
    post_in_transaction,
    submit_count,
)
from domain.users import designate_backup


def _expect_counts(
    database: Path,
    expected: list[tuple[str | int | None, int, int, str | None, int | None]],
) -> None:
    with read_snapshot(database) as conn:
        rows = conn.execute(
            "SELECT id, recorded_quantity, observed_quantity, decision, "
            "decided_by FROM stock_count ORDER BY id",
        ).fetchall()
    actual = [tuple(row) for row in rows]
    if actual != expected:
        pytest.fail(f"Unexpected committed count state: {actual!r}.")


@pytest.mark.parametrize("count_first", [True, False])
def test_movement_and_count_follow_sqlite_commit_order(
    stock_database: Path, monkeypatch: pytest.MonkeyPatch, count_first: bool,
) -> None:
    """Run 7cb3858ac3544c909e2016c8287b17c0, TASK-004, AC-004.

    Verify a locked move fails or the count records the committed move.
    """
    scope = StockScope(1)
    opening = PostCommand(1, "seed", "opening", scope, "5")
    post(stock_database, opening, clock=fixed_clock)
    waste = PostCommand(2, "waste", "waste", scope, "-2")

    def count(clock: Clock = fixed_clock) -> Response:
        return submit_count(
            stock_database, 2, "count", scope, "4", clock=clock,
        )

    def movement(clock: Clock = fixed_clock) -> Response:
        return post(stock_database, waste, clock=clock)

    if count_first:
        submitted, blocked = commit_in_order(monkeypatch, count, movement)
        if blocked != "count_locked" or submitted["recorded_quantity"] != "5":
            pytest.fail(f"Pending count did not block movement: {blocked!r}.")
        expected_balance, postings, requests = 5000, [("opening", 5000)], 2
    else:
        posted, submitted = commit_in_order(monkeypatch, movement, count)
        if not isinstance(submitted, dict) or posted["balance"] != "3":
            pytest.fail(f"Expected the move and count to commit: {submitted}.")
        if submitted["recorded_quantity"] != "3":
            pytest.fail("The count did not record the committed movement.")
        expected_balance = 3000
        postings, requests = [("opening", 5000), ("waste", -2000)], 3
    _expect_counts(stock_database, [
        (submitted["id"], expected_balance, 4000, None, None),
    ])
    expect_balances(stock_database, {(1, None): expected_balance})
    expect_postings(stock_database, postings, requests)


def test_opening_hook_obeys_pending_batch_lock_only(
    stock_database: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Run 7cb3858ac3544c909e2016c8287b17c0, TASK-004, AC-004.

    Verify the caller-managed opening cannot write to a newly locked batch.
    """
    batch = StockScope(
        2, batch_code="locked", printed_expiry_date=date(2026, 12, 20),
    )
    opening = PostCommand(1, "seed", "opening", batch, "5")
    seeded = post(stock_database, opening, clock=fixed_clock)
    scope = StockScope(2, batch_id=seeded["batch_id"])
    locked = replace(opening, request_id="locked-opening", quantity_delta="2")
    unrelated = replace(
        locked, request_id="other-opening",
        scope=replace(batch, batch_code="unrelated"),
    )

    def count(clock: Clock) -> Response:
        return submit_count(
            stock_database, 2, "count", scope, "4", clock=clock,
        )

    def opening_hook() -> Response:
        with write_transaction(stock_database) as conn:
            with pytest.raises(StockError) as denied:
                post_in_transaction(conn, locked, clock=fixed_clock)
            if denied.value.code != "count_locked":
                pytest.fail(f"Unexpected opening denial: {denied.value.code}.")
            return post_in_transaction(conn, unrelated, clock=fixed_clock)

    submitted, posted = commit_in_order(monkeypatch, count, opening_hook)
    if not isinstance(posted, dict) or posted["balance"] != "2":
        pytest.fail(f"The unrelated batch could not open: {posted!r}.")
    _expect_counts(stock_database, [
        (submitted["id"], 5000, 4000, None, None),
    ])
    expect_balances(
        stock_database, {(2, "locked"): 5000, (2, "unrelated"): 2000},
    )
    expect_postings(stock_database, [("opening", 5000), ("opening", 2000)], 3)


def test_two_approvers_commit_exactly_one_variance(
    stock_database: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Run 7cb3858ac3544c909e2016c8287b17c0, TASK-004, AC-004.

    Verify competing decisions cannot double-post a count variance.
    """
    scope = StockScope(1)
    opening = PostCommand(1, "seed", "opening", scope, "5")
    post(stock_database, opening, clock=fixed_clock)
    designate_backup(stock_database, 1, 2, int(fixed_clock().timestamp()))
    count = submit_count(
        stock_database, 2, "count", scope, "3", clock=fixed_clock,
    )
    count_id = count["id"]

    def owner_decision(clock: Clock = fixed_clock) -> Response:
        return decide_count(
            stock_database, 1, "owner", count_id, "approved", clock=clock,
        )

    def backup_decision() -> Response:
        return decide_count(
            stock_database, 2, "backup", count_id, "approved",
            clock=fixed_clock,
        )

    approved, losing = commit_in_order(
        monkeypatch, owner_decision, backup_decision,
    )
    if losing != "count_decided" or approved != owner_decision():
        pytest.fail(f"Decision was not serialized or replayed: {losing!r}.")
    with pytest.raises(StockError) as divergent:
        decide_count(
            stock_database, 1, "owner", count_id, "rejected",
            clock=fixed_clock,
        )
    if divergent.value.code != "request_conflict":
        pytest.fail(f"Unexpected decision conflict: {divergent.value.code}.")
    with read_snapshot(stock_database) as conn:
        rows = conn.execute(
            "SELECT id FROM stock_movement WHERE count_id = ?", (count_id,),
        ).fetchall()
    if len(rows) != 1 or rows[0][0] != approved["movement_id"]:
        pytest.fail("The winning decision did not link exactly one movement.")
    _expect_counts(stock_database, [(count_id, 5000, 3000, "approved", 1)])
    expect_balances(stock_database, {(1, None): 3000})
    expect_postings(
        stock_database, [("opening", 5000), ("count_variance", -2000)], 3,
    )


def test_revoked_backup_cannot_decide_or_replay_and_zero_variance_unlocks(
    stock_database: Path,
) -> None:
    """Run 7cb3858ac3544c909e2016c8287b17c0, TASK-004, AC-004.

    Verify live authority checks and clean unlock on zero variance.
    """
    scope = StockScope(1)
    opening = PostCommand(1, "seed", "opening", scope, "5")
    post(stock_database, opening, clock=fixed_clock)
    now = int(fixed_clock().timestamp())
    designate_backup(stock_database, 1, 2, now)
    first = submit_count(
        stock_database, 2, "first", scope, "5", clock=fixed_clock,
    )
    approved = decide_count(
        stock_database, 2, "backup-first", first["id"], "approved",
        clock=fixed_clock,
    )
    if approved["movement_id"] is not None:
        pytest.fail("A zero variance approval posted a movement.")
    pending = submit_count(
        stock_database, 2, "second", scope, "5", clock=fixed_clock,
    )
    designate_backup(stock_database, 1, None, now + 1)

    for key, count_id in (
        ("backup-first", first["id"]), ("backup-second", pending["id"]),
    ):
        with pytest.raises(StockError) as denied:
            decide_count(
                stock_database, 2, key, count_id, "approved",
                clock=fixed_clock,
            )
        if denied.value.code != "forbidden":
            pytest.fail(f"Revocation was not enforced: {denied.value.code}.")

    if submit_count(
        stock_database, 2, "second", scope, "5.0", clock=fixed_clock,
    ) != pending:
        pytest.fail("Replaying a submission did not return the pending count.")
    with pytest.raises(StockError) as divergent:
        submit_count(
            stock_database, 2, "second", scope, "4", clock=fixed_clock,
        )
    if divergent.value.code != "request_conflict":
        pytest.fail(f"Unexpected submission conflict: {divergent.value.code}.")

    first_row = (first["id"], 5000, 5000, "approved", 2)
    _expect_counts(
        stock_database, [first_row, (pending["id"], 5000, 5000, None, None)],
    )
    expect_balances(stock_database, {(1, None): 5000})
    expect_postings(stock_database, [("opening", 5000)], 4)

    owner = decide_count(
        stock_database, 1, "owner", pending["id"], "approved",
        clock=fixed_clock,
    )
    if owner["movement_id"] is not None:
        pytest.fail("The owner's zero variance approval posted a movement.")
    waste = PostCommand(2, "waste", "waste", scope, "-1")
    post(stock_database, waste, clock=fixed_clock)
    resolved = (pending["id"], 5000, 5000, "approved", 1)
    _expect_counts(stock_database, [first_row, resolved])
    expect_balances(stock_database, {(1, None): 4000})
    expect_postings(stock_database, [("opening", 5000), ("waste", -1000)], 6)
