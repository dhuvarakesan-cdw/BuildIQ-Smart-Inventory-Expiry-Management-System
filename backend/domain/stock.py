"""Post stock movements and resolve physical counts atomically."""

import json
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import date, datetime
from hashlib import sha256
from pathlib import Path
from sqlite3 import Connection, Row
from typing import Literal
from unicodedata import normalize
from uuid import uuid4

from db.connection import require_write_transaction, write_transaction
from domain.costs import (
    MAX_SCALED,
    Exact,
    decimal_string,
    resolve_unit_cost,
    scaled,
)
from domain.expiry import (
    Clock,
    current_policy,
    is_expired,
    server_time,
    utc_now,
)

MovementType = Literal[
    "opening", "receipt", "sale", "damage", "waste", "removal",
]
SaleBlocker = Literal[
    "COUNT_LOCKED", "EXPIRED_BATCH", "INSUFFICIENT_STOCK",
    "POLICY_UNVERIFIED", "INACTIVE_PRODUCT",
]
Response = dict[str, str | int | None]
_ADDITIONS = {"opening", "receipt"}
_REMOVALS = {"sale", "damage", "waste", "removal"}
_FIFO_BATCH_SIZE = 64


class StockError(ValueError):
    """Reject a stock command with a machine-readable domain reason."""

    def __init__(
        self, code: str, message: str, *, scope: Response | None = None,
        details: Response | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.scope = scope
        self.details = details


@dataclass(frozen=True)
class StockScope:
    """Identify an undated SKU or a dated batch within a SKU."""

    product_id: int
    batch_id: int | None = None
    batch_code: str | None = None
    printed_expiry_date: date | None = None


@dataclass(frozen=True)
class PostCommand:
    """Carry an authenticated actor's immutable stock posting intent."""

    actor_id: int
    request_id: str
    type: MovementType
    scope: StockScope
    quantity_delta: Exact
    unit_cost: Exact | None = None
    supplier_id: int | None = None
    source_ref: str | None = None


@dataclass(frozen=True)
class ScopeAvailability:
    """Keep physical stock and current sale verification distinct."""

    product_id: int
    batch_id: int | None
    printed_expiry_date: date | None
    on_hand: str
    physically_available: str
    locked: bool
    expired: bool
    policy_verified: bool
    sku: str
    product_name: str
    unit: str
    active: bool
    batch_code: str | None
    count_id: int | None
    blockers: tuple[SaleBlocker, ...]


@dataclass(frozen=True)
class AvailabilitySnapshot:
    """Report stock scopes and the sale gate, even without stock scopes."""

    policy_verified: bool
    scopes: tuple[ScopeAvailability, ...]


def _canonical_scope(
    scope: StockScope, *, receipt: bool = False,
) -> Response:
    code = scope.batch_code
    printed_date = scope.printed_expiry_date
    expiry_text = None
    if code is not None:
        code = normalize("NFKC", code).strip().casefold()
        if not code:
            raise StockError("invalid_scope", "Batch code cannot be blank.")
    if printed_date is not None and type(printed_date) is not date:
        raise StockError("invalid_scope", "Expected a printed expiry date.")
    if printed_date is not None:
        expiry_text = printed_date.isoformat()
    if scope.batch_id is not None and not receipt and code is not None:
        raise StockError("invalid_scope", "Batch ID and details cannot mix.")
    if (code is None) != (printed_date is None):
        raise StockError("invalid_scope", "Batch code and expiry required.")
    if receipt and scope.batch_id is not None and code is None:
        raise StockError("invalid_scope", "Batch code and expiry required.")
    return {
        "product_id": scope.product_id,
        "batch_id": scope.batch_id,
        "batch_code": code,
        "printed_expiry_date": expiry_text,
    }


@contextmanager
def _command_savepoint(conn: Connection) -> Iterator[None]:
    conn.execute("SAVEPOINT stock_command")
    try:
        yield
    except BaseException:
        if conn.in_transaction:
            conn.execute("ROLLBACK TO stock_command")
            conn.execute("RELEASE stock_command")
        raise
    else:
        conn.execute("RELEASE stock_command")


def _require_actor(
    conn: Connection, actor_id: int, *, approver: bool = False,
) -> None:
    actor = conn.execute(
        """SELECT account.role = 'owner' OR account.id IS backup.user_id
           FROM user_account AS account CROSS JOIN backup_designation AS backup
           WHERE account.id = ? AND account.active AND backup.singleton = 1""",
        (actor_id,),
    ).fetchone()
    if actor is None or (approver and not actor[0]):
        raise StockError("forbidden", "Actor is not authorized.")


def _run_command(
    conn: Connection, actor_id: int, operation: str, request_id: str,
    payload: Response, apply: Callable[[], Response],
    *, approver: bool = False,
) -> Response:
    require_write_transaction(conn)
    if not isinstance(request_id, str) or not request_id.strip():
        raise StockError("invalid_request_id", "A request ID is required.")
    _require_actor(conn, actor_id, approver=approver)
    canonical = json.dumps(payload, sort_keys=True, separators=(",", ":"))
    digest = sha256(canonical.encode("utf-8")).hexdigest()
    key = (actor_id, operation, request_id)
    receipt = conn.execute(
        """SELECT payload_digest, response FROM stock_request
           WHERE actor_id = ? AND operation = ? AND request_id = ?""", key,
    ).fetchone()
    if receipt is not None:
        if receipt[0] != digest:
            raise StockError("request_conflict", "Request payload changed.")
        return json.loads(receipt[1])
    with _command_savepoint(conn):
        response = apply()
        conn.execute(
            "INSERT INTO stock_request VALUES (?, ?, ?, ?, ?)",
            (*key, digest, json.dumps(response)),
        )
        return response


def _stock_product(conn: Connection, product_id: int) -> Row:
    product = conn.execute(
        "SELECT id, active, expiry_tracked, purchase_price FROM product "
        "WHERE id = ?", (product_id,),
    ).fetchone()
    if product is None:
        raise StockError("product_not_found", "Product does not exist.")
    return product


def _resolve_scope(
    conn: Connection, product: Row, scope: Response, *, allow_new_batch: bool,
) -> Row:
    product_id = product["id"]
    batch_id = scope["batch_id"]
    code = scope["batch_code"]
    printed = scope["printed_expiry_date"]
    dated = batch_id is not None or code is not None
    if bool(product["expiry_tracked"]) != dated:
        raise StockError("invalid_scope", "Scope does not match tracking.")
    if batch_id is not None:
        row = conn.execute(
            "SELECT * FROM stock_scope WHERE id = ? AND product_id = ? "
            "AND normalized_batch_code IS NOT NULL", (batch_id, product_id),
        ).fetchone()
    else:
        if code is not None and not allow_new_batch:
            raise StockError("batch_required", "Select a batch by ID.")
        row = conn.execute(
            "SELECT * FROM stock_scope WHERE product_id = ? "
            "AND normalized_batch_code IS ?", (product_id, code),
        ).fetchone()
        if row is not None and row["printed_expiry_date"] != printed:
            raise StockError("batch_conflict", "Batch expiry cannot change.")
        if row is None:
            row = conn.execute(
                """INSERT INTO stock_scope
                       (product_id, normalized_batch_code, printed_expiry_date)
                   VALUES (?, ?, ?) RETURNING *""",
                (product_id, code, printed),
            ).fetchone()
    if row is None:
        raise StockError("batch_not_found", "Batch does not belong to SKU.")
    if batch_id is not None and code is not None and (
        row["normalized_batch_code"] != code
        or row["printed_expiry_date"] != printed
    ):
        raise StockError("batch_conflict", "Batch code or expiry mismatch.")
    return row


def _pending_count(conn: Connection, scope_id: int) -> int | None:
    row = conn.execute(
        "SELECT id FROM stock_count WHERE scope_id = ? AND decision IS NULL",
        (scope_id,),
    ).fetchone()
    return row[0] if row is not None else None


def _printed_date(scope: Row) -> date | None:
    value = scope["printed_expiry_date"]
    return date.fromisoformat(value) if value is not None else None


def _batch_id(scope: Row) -> int | None:
    return scope["id"] if scope["normalized_batch_code"] is not None else None


def _scope_details(scope: Row) -> Response:
    return {
        "product_id": scope["product_id"], "batch_id": _batch_id(scope),
        "batch_code": scope["normalized_batch_code"],
        "expiry_date": scope["printed_expiry_date"],
    }


def _count_locked(scope: Row, count_id: int) -> StockError:
    return StockError(
        "count_locked", "Scope has a pending physical count.",
        scope=_scope_details(scope), details={
            "count_id": count_id,
            "hint": "Ask the owner or designated backup to review the count.",
        },
    )


def _consume(
    conn: Connection, scope_id: int, outgoing: int, quantity: int,
) -> None:
    while quantity:
        rows = conn.execute(
            """SELECT source_sequence, remaining_quantity FROM stock_layer
               WHERE scope_id = ? AND remaining_quantity > 0
               ORDER BY source_sequence LIMIT ?""",
            (scope_id, _FIFO_BATCH_SIZE),
        ).fetchall()
        if not rows:
            raise RuntimeError("Stock balance does not match its FIFO layers.")
        for source, remaining in rows:
            taken = min(remaining, quantity)
            conn.execute(
                "UPDATE stock_layer SET remaining_quantity = ? "
                "WHERE source_sequence = ?", (remaining - taken, source),
            )
            conn.execute(
                "INSERT INTO stock_allocation VALUES (?, ?, ?)",
                (outgoing, source, taken),
            )
            quantity -= taken
            if not quantity:
                return


def _lock_inventory_history(conn: Connection, product_id: int) -> None:
    conn.execute(
        "INSERT INTO stock_product_history_lock(product_id) VALUES (?) "
        "ON CONFLICT(product_id) DO NOTHING", (product_id,),
    )


def _write_movement(
    conn: Connection, scope: Row, movement_type: str, delta: int,
    unit_cost: int | None, actor_id: int, now: datetime, *,
    supplier_id: int | None = None, source_ref: str | None = None,
    count_id: int | None = None,
) -> Response:
    pending = _pending_count(conn, scope["id"])
    if pending is not None and pending != count_id:
        raise _count_locked(scope, pending)
    if pending != count_id:
        raise RuntimeError("Count adjustment requires its pending lock.")
    if movement_type == "sale":
        policy = current_policy(conn)
        if not policy.verified:
            raise StockError("policy_unverified", "Unverified expiry policy.")
        if is_expired(policy, _printed_date(scope), now):
            raise StockError(
                "expired_batch", "Expired stock cannot be sold.",
                scope=_scope_details(scope),
            )
    balance = scope["balance"] + delta
    if balance < 0:
        raise StockError(
            "insufficient_stock", "Not enough stock in scope.",
            scope=_scope_details(scope), details={
                "available_quantity": decimal_string(scope["balance"]),
                "requested_quantity": decimal_string(-delta),
            },
        )
    if balance > MAX_SCALED:
        raise StockError("balance_limit", "Stock exceeds the balance limit.")
    movement_id = uuid4().hex
    posted_at = now.isoformat()
    sequence = conn.execute(
        """INSERT INTO stock_movement
               (id, type, scope_id, quantity_delta, unit_cost, supplier_id,
                actor_id, posted_at, source_ref, count_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING sequence""",
        (movement_id, movement_type, scope["id"], delta, unit_cost,
         supplier_id, actor_id, posted_at, source_ref, count_id),
    ).fetchone()[0]
    conn.execute(
        "UPDATE stock_scope SET balance = ? WHERE id = ?",
        (balance, scope["id"]),
    )
    _lock_inventory_history(conn, scope["product_id"])
    if delta > 0:
        conn.execute(
            "INSERT INTO stock_layer VALUES (?, ?, ?)",
            (sequence, scope["id"], delta),
        )
    else:
        _consume(conn, scope["id"], sequence, -delta)
    return {
        "id": movement_id, "sequence": sequence, "type": movement_type,
        "product_id": scope["product_id"], "batch_id": _batch_id(scope),
        "quantity_delta": decimal_string(delta), "actor_id": actor_id,
        "unit_cost": None if unit_cost is None else decimal_string(unit_cost),
        "supplier_id": supplier_id, "posted_at": posted_at,
        "source_ref": source_ref, "count_id": count_id,
    }


def post_in_transaction(
    conn: Connection, command: PostCommand, *, clock: Clock = utc_now,
) -> Response:
    """Post an opening row or movement in the caller's immediate write."""
    scope_key = _canonical_scope(
        command.scope, receipt=command.type == "receipt",
    )
    delta = scaled(command.quantity_delta, signed=True)
    unit_cost = (
        None if command.unit_cost is None else scaled(command.unit_cost)
    )
    addition = command.type in _ADDITIONS
    if (addition and delta <= 0) or (command.type in _REMOVALS and delta >= 0):
        raise StockError("invalid_delta", "Invalid sign for movement type.")
    if not addition and command.type not in _REMOVALS:
        raise StockError("invalid_type", "Movement type is not supported.")
    if not addition and (
        unit_cost is not None or command.supplier_id is not None
    ):
        raise StockError("invalid_fields", "Outgoing stock uses FIFO layers.")

    def apply() -> Response:
        product = _stock_product(conn, command.scope.product_id)
        if not product["active"] and (addition or command.type == "sale"):
            raise StockError("inactive_product", "Product is inactive.")
        if not addition and scope_key["batch_code"] is not None:
            raise StockError("batch_required", "Select a batch by ID.")
        scope = _resolve_scope(
            conn, product, scope_key, allow_new_batch=addition,
        )
        if command.supplier_id is not None and conn.execute(
            "SELECT 1 FROM supplier WHERE id = ?", (command.supplier_id,),
        ).fetchone() is None:
            raise StockError("supplier_not_found", "Supplier does not exist.")
        basis = (
            resolve_unit_cost(
                command.type, unit_cost, product["purchase_price"],
            )
            if addition else None
        )
        movement = _write_movement(
            conn, scope, command.type, delta, basis, command.actor_id,
            server_time(clock), supplier_id=command.supplier_id,
            source_ref=command.source_ref,
        )
        return movement | {"balance": decimal_string(scope["balance"] + delta)}

    payload = scope_key | {
        "type": command.type, "delta": delta, "unit_cost": unit_cost,
        "supplier_id": command.supplier_id, "source_ref": command.source_ref,
    }
    return _run_command(
        conn, command.actor_id, "post_movement", command.request_id,
        payload, apply,
    )


def post(
    database: Path, command: PostCommand, *, clock: Clock = utc_now,
) -> Response:
    """Post one command in a short write, with retryable SQLite contention."""
    with write_transaction(database) as conn:
        return post_in_transaction(conn, command, clock=clock)


def submit_count(
    database: Path, actor_id: int, request_id: str, scope: StockScope,
    observed_quantity: Exact, *, clock: Clock = utc_now,
) -> Response:
    """Store observed and recorded quantities and acquire the scope lock."""
    scope_key = _canonical_scope(scope)
    observed = scaled(observed_quantity)
    with write_transaction(database) as conn:
        def apply() -> Response:
            product = _stock_product(conn, scope.product_id)
            row = _resolve_scope(
                conn, product, scope_key, allow_new_batch=False,
            )
            pending = _pending_count(conn, row["id"])
            if pending is not None:
                raise _count_locked(row, pending)
            recorded = row["balance"]
            submitted_at = server_time(clock).isoformat()
            count_id = conn.execute(
                """INSERT INTO stock_count
                       (scope_id, recorded_quantity, observed_quantity,
                        actor_id, submitted_at)
                   VALUES (?, ?, ?, ?, ?) RETURNING id""",
                (row["id"], recorded, observed, actor_id, submitted_at),
            ).fetchone()[0]
            _lock_inventory_history(conn, scope.product_id)
            return {
                "id": count_id, "product_id": scope.product_id,
                "batch_id": _batch_id(row), "actor_id": actor_id,
                "recorded_quantity": decimal_string(recorded),
                "observed_quantity": decimal_string(observed),
                "variance": decimal_string(observed - recorded),
                "submitted_at": submitted_at,
            }

        return _run_command(
            conn, actor_id, "submit_count", request_id,
            scope_key | {"observed": observed}, apply,
        )


def decide_count(
    database: Path, actor_id: int, request_id: str, count_id: int,
    decision: Literal["approved", "rejected"], *, clock: Clock = utc_now,
) -> Response:
    """Approve or reject a pending count as owner or active backup."""
    if decision not in {"approved", "rejected"}:
        raise StockError("invalid_decision", "Unknown count decision.")
    with write_transaction(database) as conn:
        def apply() -> Response:
            count = conn.execute(
                "SELECT * FROM stock_count WHERE id = ?", (count_id,),
            ).fetchone()
            if count is None:
                raise StockError("count_not_found", "Count does not exist.")
            if count["decision"] is not None:
                raise StockError("count_decided", "Count is already resolved.")
            now = server_time(clock)
            movement_id = None
            delta = count["observed_quantity"] - count["recorded_quantity"]
            if decision == "approved" and delta:
                scope = conn.execute(
                    "SELECT * FROM stock_scope WHERE id = ?",
                    (count["scope_id"],),
                ).fetchone()
                if scope["balance"] != count["recorded_quantity"]:
                    raise RuntimeError("Pending count balance has changed.")
                basis = None
                if delta > 0:
                    product = _stock_product(conn, scope["product_id"])
                    basis = resolve_unit_cost(
                        "count_variance", None, product["purchase_price"],
                    )
                movement = _write_movement(
                    conn, scope, "count_variance", delta, basis, actor_id,
                    now, count_id=count_id,
                )
                movement_id = movement["id"]
            decided_at = now.isoformat()
            conn.execute(
                "UPDATE stock_count SET decision = ?, decided_by = ?, "
                "decided_at = ? WHERE id = ?",
                (decision, actor_id, decided_at, count_id),
            )
            return {
                "id": count_id, "decision": decision, "decided_by": actor_id,
                "decided_at": decided_at, "movement_id": movement_id,
            }

        return _run_command(
            conn, actor_id, "decide_count", request_id,
            {"count_id": count_id, "decision": decision}, apply, approver=True,
        )


def scope_availability(
    conn: Connection, product_id: int, *, clock: Clock = utc_now,
) -> tuple[ScopeAvailability, ...]:
    """Read scope quantities and eligibility in the caller's snapshot."""
    snapshot = read_stock_availability(
        conn, product_id, clock=clock, include_empty=False,
    )
    if snapshot is None:
        return ()
    return tuple(sorted(snapshot.scopes, key=lambda scope: (
        scope.printed_expiry_date or date.min, scope.batch_id or 0,
    )))


def read_stock_availability(
    conn: Connection, product_id: int | None = None, *, clock: Clock = utc_now,
    include_empty: bool = True,
) -> AvailabilitySnapshot | None:
    """Read labeled stock in FEFO order, or None for an unknown product."""
    if not conn.in_transaction:
        raise RuntimeError("Availability needs a read or write transaction.")
    scopes = conn.execute(
        """SELECT product.id AS product_id, product.sku, product.unit,
                  product.name AS product_name, product.active,
                  CASE WHEN product.expiry_tracked THEN scope.id END
                      AS batch_id,
                  scope.normalized_batch_code AS batch_code,
                  scope.printed_expiry_date,
                  COALESCE(scope.balance, 0) AS balance, pending.id AS count_id
           FROM product
           LEFT JOIN stock_scope AS scope ON scope.product_id = product.id
           LEFT JOIN stock_count AS pending
             ON pending.scope_id = scope.id AND pending.decision IS NULL
           WHERE (:product_id IS NULL OR product.id = :product_id)
             AND (scope.id IS NOT NULL
                  OR (:include_empty AND NOT product.expiry_tracked))
           ORDER BY product.sku_key, scope.printed_expiry_date,
                    batch_code, batch_id""",
        {"product_id": product_id, "include_empty": include_empty},
    ).fetchall()
    if not scopes and product_id is not None and conn.execute(
        "SELECT 1 FROM product WHERE id = ?", (product_id,),
    ).fetchone() is None:
        return None
    policy = current_policy(conn)
    now = server_time(clock)
    result = []
    for scope in scopes:
        printed = _printed_date(scope)
        expired = is_expired(policy, printed, now)
        locked = scope["count_id"] is not None
        on_hand = decimal_string(scope["balance"])
        blockers: list[SaleBlocker] = []
        if locked:
            blockers.append("COUNT_LOCKED")
        if expired:
            blockers.append("EXPIRED_BATCH")
        if not scope["balance"]:
            blockers.append("INSUFFICIENT_STOCK")
        if not policy.verified:
            blockers.append("POLICY_UNVERIFIED")
        if not scope["active"]:
            blockers.append("INACTIVE_PRODUCT")
        result.append(ScopeAvailability(
            product_id=scope["product_id"], batch_id=scope["batch_id"],
            printed_expiry_date=printed, on_hand=on_hand,
            physically_available="0" if locked or expired else on_hand,
            locked=locked, expired=expired, policy_verified=policy.verified,
            sku=scope["sku"], product_name=scope["product_name"],
            unit=scope["unit"], active=bool(scope["active"]),
            batch_code=scope["batch_code"], count_id=scope["count_id"],
            blockers=tuple(blockers),
        ))
    return AvailabilitySnapshot(policy.verified, tuple(result))
