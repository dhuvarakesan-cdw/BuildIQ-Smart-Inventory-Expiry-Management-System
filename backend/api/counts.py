"""Expose physical count history, submission, and authorized decisions."""

from datetime import datetime
from typing import Literal

from fastapi import APIRouter
from pydantic import BaseModel

from api.auth import Auth, CurrentUser
from api.catalog import CatalogInput, Nonblank, RecordId, ReferenceId
from api.errors import API_ERROR_RESPONSES
from api.movements import ScopeLabel, StockAmount, StockClock, stock_errors
from db.connection import read_snapshot
from domain.counts import count_history
from domain.stock import StockScope, decide_count, submit_count

router = APIRouter(prefix="/api/v1/counts", tags=["Physical counts"])
Disposition = Literal["approved", "rejected"]
CountStatus = Literal["pending"] | Disposition
_WRITE_ERRORS = {
    code: API_ERROR_RESPONSES[code] for code in (401, 403, 409, 422, 503)
}


class CountWrite(CatalogInput):
    """Accept an observation for one SKU or one existing tracked batch."""

    request_id: Nonblank
    product_id: ReferenceId
    batch_id: ReferenceId | None = None
    observed_quantity: StockAmount


class CountDecisionWrite(CatalogInput):
    """Accept the disposition of the specified pending count."""

    request_id: Nonblank
    decision: Literal["approve", "reject"]


class CountSubmission(BaseModel):
    """Describe the quantities captured when the scope was locked."""

    id: int
    product_id: int
    batch_id: int | None
    actor_id: int
    recorded_quantity: str
    observed_quantity: str
    variance: str
    submitted_at: datetime
    status: CountStatus


class CountDecision(BaseModel):
    """Return the committed decision and any resulting adjustment ID."""

    id: int
    status: Disposition
    decision: Disposition
    decided_by: int
    decided_at: datetime
    movement_id: str | None


class CountRecord(CountSubmission, ScopeLabel):
    """Show one count with its submitter and resolution audit fields."""

    actor_name: str
    decision: Disposition | None
    decided_by: int | None
    decided_by_name: str | None
    decided_at: datetime | None
    movement_id: str | None


@router.get("", response_model=list[CountRecord])
def list_counts(_current: CurrentUser, auth: Auth) -> list[CountRecord]:
    """Show count history to signed-in staff and reviewers without costs."""
    with read_snapshot(auth.database) as conn:
        return [CountRecord.model_validate(row) for row in count_history(conn)]


@router.post(
    "", status_code=201, response_model=CountSubmission,
    responses=_WRITE_ERRORS,
)
def create_count(
    payload: CountWrite, current: CurrentUser, auth: Auth, clock: StockClock,
) -> CountSubmission:
    """Record an observation and acquire the scope lock at commit."""
    with stock_errors(payload.request_id):
        submitted = submit_count(
            auth.database, current.user.id, payload.request_id,
            StockScope(payload.product_id, payload.batch_id),
            payload.observed_quantity, clock=clock,
        )
    return CountSubmission.model_validate(submitted | {"status": "pending"})


@router.post(
    "/{id}/decision", response_model=CountDecision,
    responses=_WRITE_ERRORS | {404: API_ERROR_RESPONSES[404]},
)
def resolve_count(
    id: RecordId, payload: CountDecisionWrite, current: CurrentUser,
    auth: Auth, clock: StockClock,
) -> CountDecision:
    """Resolve a count using live authority, even on an idempotent retry."""
    decision: Disposition = (
        "approved" if payload.decision == "approve" else "rejected"
    )
    with stock_errors(payload.request_id):
        resolved = decide_count(
            auth.database, current.user.id, payload.request_id, id, decision,
            clock=clock,
        )
    return CountDecision.model_validate(resolved | {"status": decision})
