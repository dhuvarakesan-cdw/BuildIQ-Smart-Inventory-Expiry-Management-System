"""Check atomic stock posting and replay against SQLite."""

from dataclasses import replace
from datetime import UTC, date, datetime
from pathlib import Path
from sqlite3 import IntegrityError

import pytest

from db.connection import read_snapshot, write_transaction
from domain.costs import on_hand_value
from domain.expiry import revise_policy, verify_policy
from domain.stock import (
    PostCommand,
    StockError,
    StockScope,
    decide_count,
    post,
    post_in_transaction,
    scope_availability,
    submit_count,
)


def _clock() -> datetime:
    return datetime(2026, 12, 9, 2, tzinfo=UTC)


@pytest.fixture
def stock_database(migrated_database: Path) -> Path:
    """Seed one active owner, staff member, and tracked and undated SKUs."""
    with write_transaction(migrated_database) as conn:
        conn.execute(
            "INSERT INTO user_account VALUES "
            "(1, 'owner', 'Owner', 'owner', 1, 'unused'), "
            "(2, 'staff', 'Staff', 'staff', 1, 'unused')",
        )
        conn.execute("INSERT INTO category VALUES (1, 'Food', 'food')")
        conn.execute(
            """INSERT INTO product VALUES
               (1, 'A', 'a', 'Rice', 'rice', 1, '', 'kg', '0', '1.25', '3',
                0, 1, NULL),
               (2, 'B', 'b', 'Milk', 'milk', 1, '', 'L', '0', '1.1', '3',
                1, 1, NULL)""",
        )
    return migrated_database


def test_failed_receipt_rolls_back_even_if_caller_commits(
    stock_database: Path,
) -> None:
    """Run 7cb3858ac3544c909e2016c8287b17c0, TASK-001, AC-001.

    Fail at the success receipt and verify that no posting state commits.
    """
    command = PostCommand(1, "opening", "opening", StockScope(1), "1.125")
    with write_transaction(stock_database) as conn:
        conn.execute(
            """CREATE TEMP TRIGGER fail_receipt AFTER INSERT ON stock_request
               BEGIN SELECT RAISE(FAIL, 'receipt failure'); END""",
        )
        with pytest.raises(IntegrityError, match="receipt failure"):
            post_in_transaction(conn, command, clock=_clock)
    with read_snapshot(stock_database) as conn:
        counts = conn.execute(
            """SELECT (SELECT count(*) FROM stock_movement),
                      (SELECT count(*) FROM stock_scope),
                      (SELECT count(*) FROM stock_layer),
                      (SELECT count(*) FROM stock_request)""",
        ).fetchone()
        if tuple(counts) != (0, 0, 0, 0):
            pytest.fail("A failed receipt must roll back all posting state.")
    if post(stock_database, command, clock=_clock)["unit_cost"] != "1.25":
        pytest.fail("The retry must use the product purchase price.")


def test_sale_replay_keeps_fifo_and_balance_unchanged(
    stock_database: Path,
) -> None:
    """Run 7cb3858ac3544c909e2016c8287b17c0, TASK-001, AC-001.

    Verify FIFO, unchanged replay, and changed-payload rejection.
    """
    scope = StockScope(1)
    first = post(stock_database, PostCommand(
        1, "first", "receipt", scope, "1.5", "2",
    ), clock=_clock)
    second = post(stock_database, PostCommand(
        1, "second", "receipt", scope, "3", "4",
    ), clock=_clock)
    verify_policy(stock_database, 1, 1, clock=_clock)
    sale = PostCommand(2, "sale", "sale", scope, "-2.125")
    posted = post(stock_database, sale, clock=_clock)
    replay = replace(sale, quantity_delta="-2.1250")
    if post(stock_database, replay, clock=_clock) != posted:
        pytest.fail("An equivalent replay must return the original posting.")
    with pytest.raises(StockError, match="payload changed"):
        post(stock_database, replace(sale, quantity_delta="-1"), clock=_clock)
    with read_snapshot(stock_database) as conn:
        availability = scope_availability(conn, 1, clock=_clock)[0]
        if availability.on_hand != "2.375":
            pytest.fail("A replay must leave the on-hand balance unchanged.")
        if on_hand_value(conn, product_id=1) != "9.5":
            pytest.fail("A replay must leave the on-hand value unchanged.")
        allocations = conn.execute(
            "SELECT source_sequence, quantity FROM stock_allocation "
            "WHERE outgoing_sequence = ? ORDER BY source_sequence",
            (posted["sequence"],),
        )
        expected = [
            (first["sequence"], 1500), (second["sequence"], 625),
        ]
        if [tuple(row) for row in allocations] != expected:
            pytest.fail("The sale must consume the oldest layer first.")
        totals = conn.execute(
            "SELECT (SELECT count(*) FROM stock_request), "
            "(SELECT count(*) FROM stock_movement)",
        ).fetchone()
        if tuple(totals) != (3, 3):
            pytest.fail("A replay must not create a movement or receipt.")


def test_denied_sale_can_retry_after_policy_verification_and_count(
    stock_database: Path,
) -> None:
    """Run 7cb3858ac3544c909e2016c8287b17c0, TASK-001, AC-001.

    Verify denied attempts do not consume stock or reserve a request ID.
    """
    scope = StockScope(
        2, batch_code="Lot One", printed_expiry_date=date(2026, 12, 8),
    )
    receipt = post(stock_database, PostCommand(
        1, "receipt", "receipt", scope, "2", "3.75",
    ), clock=_clock)
    actual_batch = StockScope(2, batch_id=receipt["batch_id"])
    sale = PostCommand(2, "sale", "sale", actual_batch, "-1")
    policy = revise_policy(stock_database, 1, "America/New_York", "end")
    with pytest.raises(StockError, match="Unverified"):
        post(stock_database, sale, clock=_clock)
    verify_policy(stock_database, 1, policy.revision, clock=_clock)
    count = submit_count(
        stock_database, 2, "count", actual_batch, "1.5", clock=_clock,
    )
    with pytest.raises(StockError, match="pending physical count"):
        post(stock_database, sale, clock=_clock)
    with pytest.raises(StockError, match="not authorized"):
        decide_count(
            stock_database, 2, "decide", count["id"], "approved", clock=_clock,
        )
    approved = decide_count(
        stock_database, 1, "decide", count["id"], "approved", clock=_clock,
    )
    if approved["movement_id"] is None:
        pytest.fail("Approving the count must post its variance.")
    if post(stock_database, sale, clock=_clock)["quantity_delta"] != "-1":
        pytest.fail("The denied sale must succeed on retry after approval.")
    with read_snapshot(stock_database) as conn:
        if on_hand_value(conn, product_id=2) != "1.875":
            pytest.fail("The value must reflect only the remaining stock.")
        availability = scope_availability(conn, 2, clock=_clock)[0]
        if availability.on_hand != "0.5":
            pytest.fail("Only the approved variance and sale reduce stock.")
