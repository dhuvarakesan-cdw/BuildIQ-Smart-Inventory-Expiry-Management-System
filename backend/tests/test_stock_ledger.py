"""Exercise ledger invariants across real SQLite transactions."""

from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from sqlite3 import Connection, IntegrityError
from threading import Event

import pytest
from test_stock_domain import stock_database as stock_database

from db import connection
from db.connection import DatabaseBusyError, read_snapshot, write_transaction
from domain.expiry import Clock, Cutoff, revise_policy, verify_policy
from domain.stock import (
    PostCommand,
    Response,
    StockError,
    StockScope,
    post,
    post_in_transaction,
    scope_availability,
)


def fixed_clock() -> datetime:
    """Use a stable instant for stock commands in both suites."""
    return datetime(2026, 12, 8, 12, tzinfo=UTC)


def commit_in_order(
    monkeypatch: pytest.MonkeyPatch,
    first: Callable[[Clock], Response],
    second: Callable[[], Response],
) -> tuple[Response, Response | str]:
    """Hold the first writer until a separate connection attempts BEGIN."""
    writer_ready = Event()
    contender_started = Event()
    connect = connection.connect

    def trace(statement: str) -> None:
        if statement == "BEGIN IMMEDIATE" and writer_ready.is_set():
            contender_started.set()

    def traced_connect(database: Path) -> Connection:
        conn = connect(database)
        conn.set_trace_callback(trace)
        return conn

    def holding_clock() -> datetime:
        writer_ready.set()
        if not contender_started.wait(5):
            pytest.fail("The competing SQLite writer did not reach BEGIN.")
        return fixed_clock()

    with monkeypatch.context() as patch:
        patch.setattr(connection, "connect", traced_connect)
        with ThreadPoolExecutor(max_workers=2) as workers:
            winner = workers.submit(first, holding_clock)
            if not writer_ready.wait(5):
                if winner.done():
                    winner.result()
                pytest.fail("The first writer did not reach its clock.")
            contender = workers.submit(second)
            committed = winner.result(timeout=6)
            try:
                outcome = contender.result(timeout=6)
            except StockError as error:
                outcome = error.code
    return committed, outcome


def expect_balances(
    database: Path, expected: dict[tuple[int, str | None], int],
) -> None:
    """Check every scope's ledger, balance, layers, and running floor."""
    with read_snapshot(database) as conn:
        rows = conn.execute(
            """WITH running AS (
                   SELECT scope_id, quantity_delta,
                          SUM(quantity_delta) OVER (
                              PARTITION BY scope_id ORDER BY sequence
                          ) AS running_balance
                   FROM stock_movement
               ), ledger AS (
                   SELECT scope_id, SUM(quantity_delta) AS net,
                          MIN(running_balance) AS lowest
                   FROM running GROUP BY scope_id
               ), layers AS (
                   SELECT scope_id, SUM(remaining_quantity) AS total,
                          MIN(remaining_quantity) AS lowest
                   FROM stock_layer GROUP BY scope_id
               )
               SELECT product_id, normalized_batch_code, balance,
                      COALESCE(ledger.net, 0), COALESCE(layers.total, 0),
                      COALESCE(ledger.lowest, 0), COALESCE(layers.lowest, 0)
               FROM stock_scope
               LEFT JOIN ledger ON ledger.scope_id = stock_scope.id
               LEFT JOIN layers ON layers.scope_id = stock_scope.id""",
        ).fetchall()
    actual = {
        (product, batch): (balance, ledger, layers)
        for product, batch, balance, ledger, layers, _, _ in rows
    }
    if actual != {scope: (amount,) * 3 for scope, amount in expected.items()}:
        pytest.fail(f"Ledger, balance, and layers disagree: {actual!r}.")
    if any(min(row[5:]) < 0 for row in rows):
        pytest.fail("A ledger prefix or a cost layer went negative.")


def expect_postings(
    database: Path, movements: list[tuple[str, int]], requests: int,
) -> None:
    """Detect extra postings or receipts, including zero-net duplicates."""
    with read_snapshot(database) as conn:
        rows = conn.execute(
            "SELECT type, quantity_delta FROM stock_movement "
            "ORDER BY sequence",
        ).fetchall()
        receipts = conn.execute(
            "SELECT count(*) FROM stock_request",
        ).fetchone()[0]
    actual = [tuple(row) for row in rows]
    if actual != movements or receipts != requests:
        pytest.fail(f"Unexpected postings or receipts: {actual!r}, {receipts}")


def test_competing_sales_cannot_oversell(
    stock_database: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Run 7cb3858ac3544c909e2016c8287b17c0, TASK-004, AC-004.

    Verify the second sale checks stock after the first writer commits.
    """
    scope = StockScope(1)
    post(stock_database, PostCommand(1, "seed", "opening", scope, "5"),
         clock=fixed_clock)
    verify_policy(stock_database, 1, 1, clock=fixed_clock)
    sale = PostCommand(2, "sale-first", "sale", scope, "-4")
    competing = replace(sale, request_id="sale-second", quantity_delta="-2")

    winner, loser = commit_in_order(
        monkeypatch,
        lambda clock: post(stock_database, sale, clock=clock),
        lambda: post(stock_database, competing, clock=fixed_clock),
    )

    if winner["balance"] != "1" or loser != "insufficient_stock":
        pytest.fail(f"Unexpected sale results: {winner!r}, {loser!r}.")
    expect_balances(stock_database, {(1, None): 1000})
    expect_postings(stock_database, [("opening", 5000), ("sale", -4000)], 2)


def test_concurrent_replay_commits_one_movement(
    stock_database: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Run 7cb3858ac3544c909e2016c8287b17c0, TASK-004, AC-004.

    Verify an overlapping replay returns the winner and divergence fails.
    """
    receipt = PostCommand(1, "same", "receipt", StockScope(1), "1.25", "2")
    equivalent = replace(receipt, quantity_delta="1.250", unit_cost="2.0")
    original, replay = commit_in_order(
        monkeypatch,
        lambda clock: post(stock_database, receipt, clock=clock),
        lambda: post(stock_database, equivalent, clock=fixed_clock),
    )
    if replay != original:
        pytest.fail(f"Expected the committed receipt, received {replay!r}.")
    divergent = replace(receipt, unit_cost="3")
    with pytest.raises(StockError) as rejected:
        post(stock_database, divergent, clock=fixed_clock)
    if rejected.value.code != "request_conflict":
        pytest.fail(f"Unexpected divergence result: {rejected.value.code}.")
    expect_balances(stock_database, {(1, None): 1250})
    expect_postings(stock_database, [("receipt", 1250)], 1)


def test_busy_writer_is_retryable(stock_database: Path) -> None:
    """Run 7cb3858ac3544c909e2016c8287b17c0, TASK-004, AC-004.

    Verify SQLite contention does not reserve a key or post partial stock.
    """
    command = PostCommand(1, "busy", "opening", StockScope(1), "2")
    with write_transaction(stock_database):
        with pytest.raises(DatabaseBusyError):
            post(stock_database, command, clock=fixed_clock)
    expect_balances(stock_database, {})
    expect_postings(stock_database, [], 0)

    post(stock_database, command, clock=fixed_clock)
    expect_balances(stock_database, {(1, None): 2000})
    expect_postings(stock_database, [("opening", 2000)], 1)


def test_fifo_failure_rolls_back_append_and_layer_updates(
    stock_database: Path,
) -> None:
    """Run 7cb3858ac3544c909e2016c8287b17c0, TASK-004, AC-004.

    Fault the second layer update and verify the outer commit is clean.
    """
    scope = StockScope(1)
    first = post(stock_database, PostCommand(
        1, "first", "receipt", scope, "1", "2",
    ), clock=fixed_clock)
    second = post(stock_database, PostCommand(
        1, "second", "receipt", scope, "2", "4",
    ), clock=fixed_clock)
    waste = PostCommand(2, "waste", "waste", scope, "-2.25")
    with write_transaction(stock_database) as conn:
        conn.execute(
            """CREATE TEMP TRIGGER fail_second_layer
               AFTER UPDATE OF remaining_quantity ON stock_layer
               WHEN NEW.remaining_quantity = 750
               BEGIN SELECT RAISE(FAIL, 'second layer fault'); END""",
        )
        with pytest.raises(IntegrityError, match="second layer fault"):
            post_in_transaction(conn, waste, clock=fixed_clock)

    expect_balances(stock_database, {(1, None): 3000})
    expect_postings(stock_database, [("receipt", 1000), ("receipt", 2000)], 2)
    with read_snapshot(stock_database) as conn:
        if conn.execute("SELECT 1 FROM stock_allocation").fetchone():
            pytest.fail("The failed movement left a FIFO allocation behind.")

    outgoing = post(stock_database, waste, clock=fixed_clock)
    with read_snapshot(stock_database) as conn:
        allocations = conn.execute(
            "SELECT source_sequence, quantity FROM stock_allocation "
            "WHERE outgoing_sequence = ? ORDER BY source_sequence",
            (outgoing["sequence"],),
        ).fetchall()
    if [tuple(row) for row in allocations] != [
        (first["sequence"], 1000), (second["sequence"], 1250),
    ]:
        pytest.fail("Retry did not consume the original FIFO layers.")
    expect_balances(stock_database, {(1, None): 750})
    postings = [("receipt", 1000), ("receipt", 2000), ("waste", -2250)]
    expect_postings(stock_database, postings, 3)


@pytest.mark.parametrize(("cutoff", "utc_day"), [("start", 8), ("end", 9)])
def test_expiry_at_store_midnight_blocks_sale_but_not_waste(
    stock_database: Path, cutoff: Cutoff, utc_day: int,
) -> None:
    """Run 7cb3858ac3544c909e2016c8287b17c0, TASK-004, AC-004.

    Verify the cutoff and policy gate leave only sale and waste postings.
    """
    boundary = datetime(2026, 12, utc_day, 5, tzinfo=UTC)

    def before_cutoff() -> datetime:
        return boundary - timedelta(microseconds=1)

    def at_cutoff() -> datetime:
        return boundary

    batch = StockScope(
        2, batch_code="Milk", printed_expiry_date=date(2026, 12, 8),
    )
    receipt = post(stock_database, PostCommand(
        1, "seed", "receipt", batch, "3", "2",
    ), clock=before_cutoff)
    scope = StockScope(2, batch_id=receipt["batch_id"])
    sale = PostCommand(2, "sale", "sale", scope, "-1")
    policy = revise_policy(stock_database, 1, "America/New_York", cutoff)
    with pytest.raises(StockError) as unverified:
        post(stock_database, sale, clock=before_cutoff)
    if unverified.value.code != "policy_unverified":
        pytest.fail(f"Unexpected policy denial: {unverified.value.code}.")

    verify_policy(stock_database, 1, policy.revision, clock=before_cutoff)
    post(stock_database, sale, clock=before_cutoff)
    with pytest.raises(StockError) as expired:
        post(stock_database, replace(sale, request_id="late"), clock=at_cutoff)
    if expired.value.code != "expired_batch":
        pytest.fail(f"Unexpected cutoff denial: {expired.value.code}.")
    with read_snapshot(stock_database) as conn:
        availability = scope_availability(conn, 2, clock=at_cutoff)[0]
        if not availability.expired:
            pytest.fail("The batch was not marked expired at the cutoff.")
        if availability.physically_available != "0":
            pytest.fail("The expired batch is still physically available.")

    post(stock_database, replace(sale, request_id="waste", type="waste"),
         clock=at_cutoff)
    expect_balances(stock_database, {(2, "milk"): 1000})
    expect_postings(
        stock_database, [("receipt", 3000), ("sale", -1000), ("waste", -1000)],
        3,
    )
