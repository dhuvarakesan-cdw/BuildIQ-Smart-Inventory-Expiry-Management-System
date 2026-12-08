"""Expose only timestamp-based freshness to a dedicated monitor."""

import os
import re
from pathlib import Path
from secrets import compare_digest
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import AwareDatetime, BaseModel

from api.errors import API_ERROR_RESPONSES
from ops.state import (
    BACKUP_MARKER,
    EVALUATION_MARKER,
    AlertEvaluation,
    BackupDelivery,
    read_marker,
    state_directory,
)

_BEARER = HTTPBearer(auto_error=False)
_NO_STORE = {"Cache-Control": "no-store"}


class FreshnessBody(BaseModel):
    """Report timestamps only; null means unknown or never completed."""

    last_alert_evaluation_at: AwareDatetime | None
    last_confirmed_backup_at: AwareDatetime | None
    last_confirmed_snapshot_at: AwareDatetime | None


def read_monitor_token() -> str | None:
    """Load the dedicated secret; fail closed if absent or invalid."""
    file = Path(os.getenv(
        "INVENTORY_OPS_TOKEN_FILE", "/run/secrets/ops_token",
    ))
    try:
        token = file.read_text(encoding="ascii").strip()
    except (OSError, UnicodeError):
        return None
    return token if re.fullmatch(r"[0-9a-f]{64}", token) else None


def _authorize_monitor(
    credentials: Annotated[
        HTTPAuthorizationCredentials | None, Depends(_BEARER),
    ],
    token: Annotated[str | None, Depends(read_monitor_token)],
) -> None:
    if token is None or credentials is None or not compare_digest(
        credentials.credentials.encode(), token.encode(),
    ):
        raise HTTPException(
            status_code=401,
            headers={**_NO_STORE, "WWW-Authenticate": "Bearer"},
        )


def freshness_router(database: Path) -> APIRouter:
    """Bind monitor routes to the selected database environment."""
    router = APIRouter(tags=["Operations"])

    @router.get(
        "/api/v1/ops/freshness", response_model=FreshnessBody,
        dependencies=[Depends(_authorize_monitor)],
        responses={401: API_ERROR_RESPONSES[401]},
    )
    def freshness(response: Response) -> FreshnessBody:
        response.headers.update(_NO_STORE)
        state = state_directory(database)
        evaluation = read_marker(state, EVALUATION_MARKER, AlertEvaluation)
        backup = read_marker(state, BACKUP_MARKER, BackupDelivery)
        return FreshnessBody(
            last_alert_evaluation_at=(
                evaluation.completed_at if evaluation else None
            ),
            last_confirmed_backup_at=backup.confirmed_at if backup else None,
            last_confirmed_snapshot_at=(
                backup.snapshot_created_at if backup else None
            ),
        )

    return router
