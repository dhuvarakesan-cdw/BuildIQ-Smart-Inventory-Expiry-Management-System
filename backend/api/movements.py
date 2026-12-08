"""Expose posted movements, availability, and advisory batch selection."""

from collections.abc import Iterator
from contextlib import contextmanager
from datetime import date, datetime
from decimal import Decimal
from sqlite3 import Connection, Row
from typing import Annotated, Literal, Self

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, field_validator, model_validator

from api.auth import Auth, CurrentUser
from api.catalog import CatalogInput, Nonblank, RecordId, ReferenceId
from api.errors import API_ERROR_RESPONSES, ApiError, ErrorBody
from db.connection import read_snapshot, write_transaction
from domain.auth import SessionView
from domain.costs import InvalidAmount, decimal_string
from domain.expiry import Clock, utc_now
from domain.stock import (
    MovementType,
    PostCommand,
    SaleBlocker,
    ScopeAvailability,
    StockError,
    StockScope,
    post_in_transaction,
    read_stock_availability,
)

router = APIRouter(prefix="/api/v1", tags=["Stock movements"])
PublicType = Literal["receipt", "sale", "damage", "waste", "other_removal"]
LedgerType = Literal["opening", "count_variance"] | PublicType
StockAmount = Annotated[
    Decimal, Field(ge=0, max_digits=15, decimal_places=3, allow_inf_nan=False)
]
PositiveAmount = Annotated[StockAmount, Field(gt=0)]
_CONFLICTS = {
    "count_locked": "COUNT_LOCKED",
    "expired_batch": "EXPIRED_BATCH",
    "insufficient_stock": "INSUFFICIENT_STOCK",
    "policy_unverified": "POLICY_UNVERIFIED",
    "count_decided": "COUNT_RESOLVED",
    "request_conflict": "REQUEST_CONFLICT",
    "inactive_product": "INACTIVE_PRODUCT",
    "balance_limit": "BALANCE_LIMIT",
}
_WRITE_ERRORS = {
    code: API_ERROR_RESPONSES[code] for code in (401, 403, 409, 422, 503)
}
_AVAILABILITY_ERRORS = {
    code: API_ERROR_RESPONSES[code] for code in (401, 404, 422, 503)
}


def get_stock_clock() -> Clock:
    """Supply server time, overridable for deterministic REST tests."""
    return utc_now


StockClock = Annotated[Clock, Depends(get_stock_clock)]


@contextmanager
def stock_errors(request_id: str) -> Iterator[None]:
    """Translate handled stock failures into the shared public schema."""
    try:
        yield
    except StockError as error:
        if error.code == "forbidden":
            raise HTTPException(status_code=403) from error
        if error.code == "count_not_found":
            raise HTTPException(status_code=404) from error
        conflict = _CONFLICTS.get(error.code)
        details = dict(error.details or {})
        if error.scope is not None:
            details["scope"] = error.scope
        raise ApiError(409 if conflict else 422, ErrorBody(
            code=conflict or "invalid_input", message=str(error),
            details=details or None, request_id=request_id,
        )) from error
    except InvalidAmount as error:
        raise ApiError(422, ErrorBody(
            code="invalid_input", message=str(error), request_id=request_id,
        )) from error


class MovementWrite(CatalogInput):
    """Accept an explicit movement and only fields applicable to its type."""

    request_id: Nonblank
    type: PublicType
    product_id: ReferenceId
    quantity: PositiveAmount
    batch_id: ReferenceId | None = None
    batch_code: Nonblank | None = None
    expiry_date: date | None = None
    supplier_id: ReferenceId | None = None
    unit_cost: StockAmount | None = None

    @field_validator("expiry_date", mode="before")
    @classmethod
    def validate_printed_date(cls, value: object) -> object:
        """Accept a printed ISO calendar date, not a numeric epoch."""
        if value is None:
            return None
        if not isinstance(value, str) or not value.isascii():
            raise ValueError("Use an ISO calendar date (YYYY-MM-DD).")
        printed_date = date.fromisoformat(value)
        if printed_date.isoformat() != value:
            raise ValueError("Use an ISO calendar date (YYYY-MM-DD).")
        return printed_date

    @model_validator(mode="after")
    def validate_movement_fields(self) -> Self:
        """Require receipt evidence and reject it on outgoing movements."""
        receipt = self.type == "receipt"
        if receipt and (self.supplier_id is None or self.unit_cost is None):
            raise ValueError("A receipt requires a supplier and unit cost.")
        if not receipt and any(value is not None for value in (
            self.supplier_id, self.unit_cost,
            self.batch_code, self.expiry_date,
        )):
            raise ValueError("Outgoing movements use the actual batch ID.")
        return self


class ScopeLabel(BaseModel):
    """Identify a SKU and, when tracked, the exact batch."""

    product_id: int
    sku: str
    product_name: str
    batch_id: int | None
    batch_code: str | None
    expiry_date: date | None


class MovementView(ScopeLabel):
    """Show operational audit data without supplier contacts or costs."""

    id: str
    sequence: int
    type: LedgerType
    quantity_delta: str
    actor_id: int
    actor_name: str
    posted_at: datetime
    supplier_id: int | None
    supplier_name: str | None
    source_ref: str | None
    count_id: int | None


class OwnerMovementView(MovementView):
    """Include recorded unit cost for the owner."""

    unit_cost: str | None


MovementRecord = OwnerMovementView | MovementView


class PostedMovement(BaseModel):
    """Return the record and its scope balance immediately after posting."""

    movement: MovementRecord
    balance: str


class AvailabilityScope(ScopeLabel):
    """Report physical quantities independently of sale eligibility."""

    unit: str
    active: bool
    on_hand: str
    available: str
    expired_quantity: str
    count_locked_quantity: str
    expired: bool
    count_locked: bool
    count_id: int | None
    sale_eligible: bool
    blockers: list[SaleBlocker]


class StockAvailability(BaseModel):
    """Return scope quantities and the separate store-wide sale gate."""

    policy_verified: bool
    scopes: list[AvailabilityScope]


class SaleSuggestions(BaseModel):
    """List dated candidates and the first eligible batch, if any."""

    policy_verified: bool
    candidates: list[AvailabilityScope]
    suggestion: AvailabilityScope | None


_MOVEMENT_SELECT = """
    SELECT movement.*, product.sku, product.name AS product_name,
           scope.normalized_batch_code AS batch_code,
           scope.printed_expiry_date AS expiry_date,
           actor.display_name AS actor_name, supplier.name AS supplier_name
    FROM stock_movement_detail AS movement
    JOIN stock_scope AS scope ON scope.id = movement.scope_id
    JOIN product ON product.id = movement.product_id
    JOIN user_account AS actor ON actor.id = movement.actor_id
    LEFT JOIN supplier ON supplier.id = movement.supplier_id
"""


def _movement_view(row: Row, current: SessionView) -> MovementRecord:
    values = dict(row)
    if row["type"] == "removal":
        values["type"] = "other_removal"
    values["quantity_delta"] = decimal_string(row["quantity_delta"])
    if current.user.role == "owner":
        cost = row["unit_cost"]
        values["unit_cost"] = None if cost is None else decimal_string(cost)
        return OwnerMovementView.model_validate(values)
    return MovementView.model_validate(values)


@router.get("/movements", response_model=list[MovementRecord])
def list_movements(current: CurrentUser, auth: Auth) -> list[MovementRecord]:
    """Return the posted ledger newest first, including count adjustments."""
    with read_snapshot(auth.database) as conn:
        rows = conn.execute(
            _MOVEMENT_SELECT + "ORDER BY posted_at DESC, sequence DESC",
        )
        return [_movement_view(row, current) for row in rows]


@router.post(
    "/movements", status_code=201, response_model=PostedMovement,
    responses=_WRITE_ERRORS,
)
def post_movement(
    payload: MovementWrite, current: CurrentUser, auth: Auth,
    clock: StockClock,
) -> PostedMovement:
    """Validate and post against the actual scope in one writer transaction."""
    movement_type: MovementType = (
        "removal" if payload.type == "other_removal" else payload.type
    )
    command = PostCommand(
        actor_id=current.user.id, request_id=payload.request_id,
        type=movement_type, scope=StockScope(
            payload.product_id, payload.batch_id, payload.batch_code,
            payload.expiry_date,
        ), quantity_delta=(
            payload.quantity if movement_type == "receipt"
            else payload.quantity.copy_negate()
        ), unit_cost=payload.unit_cost, supplier_id=payload.supplier_id,
    )
    with (
        stock_errors(payload.request_id),
        write_transaction(auth.database) as conn,
    ):
        posted = post_in_transaction(conn, command, clock=clock)

    with read_snapshot(auth.database) as conn:
        row = conn.execute(
            _MOVEMENT_SELECT + "WHERE movement.id = ?", (posted["id"],),
        ).fetchone()
        balance = posted.get("balance")
        if not isinstance(balance, str):
            previous_delta = conn.execute(
                "SELECT sum(quantity_delta) FROM stock_movement "
                "WHERE scope_id = ? AND sequence <= ?",
                (row["scope_id"], row["sequence"]),
            ).fetchone()[0]
            balance = decimal_string(previous_delta)
        return PostedMovement(
            movement=_movement_view(row, current), balance=balance,
        )


def _scope_view(scope: ScopeAvailability) -> AvailabilityScope:
    return AvailabilityScope(
        product_id=scope.product_id, sku=scope.sku,
        product_name=scope.product_name, batch_id=scope.batch_id,
        batch_code=scope.batch_code, expiry_date=scope.printed_expiry_date,
        unit=scope.unit, active=scope.active, on_hand=scope.on_hand,
        available=scope.physically_available,
        expired_quantity=scope.on_hand if scope.expired else "0",
        count_locked_quantity=scope.on_hand if scope.locked else "0",
        expired=scope.expired, count_locked=scope.locked,
        count_id=scope.count_id, sale_eligible=not scope.blockers,
        blockers=list(scope.blockers),
    )


def _availability(
    conn: Connection, product_id: int | None, clock: Clock,
) -> StockAvailability:
    snapshot = read_stock_availability(conn, product_id, clock=clock)
    if snapshot is None:
        raise HTTPException(status_code=404)
    return StockAvailability(
        policy_verified=snapshot.policy_verified,
        scopes=[_scope_view(scope) for scope in snapshot.scopes],
    )


@router.get(
    "/stock-availability", response_model=StockAvailability,
    responses=_AVAILABILITY_ERRORS,
)
def stock_availability(
    _current: CurrentUser, auth: Auth, clock: StockClock,
    product_id: RecordId | None = None,
) -> StockAvailability:
    """Read physical stock and its overlapping expiry and lock categories."""
    with read_snapshot(auth.database) as conn:
        return _availability(conn, product_id, clock)


@router.get(
    "/sale-batch-suggestions", response_model=SaleSuggestions,
    responses=_AVAILABILITY_ERRORS,
)
def sale_batch_suggestions(
    product_id: RecordId, _current: CurrentUser, auth: Auth, clock: StockClock,
) -> SaleSuggestions:
    """Suggest a dated batch in FEFO order without authorizing a sale."""
    with read_snapshot(auth.database) as conn:
        availability = _availability(conn, product_id, clock)
    candidates = [
        row for row in availability.scopes if row.batch_id is not None
    ]
    suggestion = next((row for row in candidates if row.sale_eligible), None)
    return SaleSuggestions(
        policy_verified=availability.policy_verified, candidates=candidates,
        suggestion=suggestion,
    )
