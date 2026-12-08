"""Expose the FastAPI application and public liveness endpoints."""

import logging
import re
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from time import perf_counter
from typing import Literal
from uuid import uuid4

from fastapi import APIRouter, FastAPI, Request, Response
from pydantic import BaseModel
from starlette.concurrency import run_in_threadpool

from api.auth import router as auth_router
from api.catalog import router as catalog_router
from api.counts import router as counts_router
from api.errors import ErrorBody, handle_unexpected, install_error_handlers
from api.movements import router as movements_router
from api.ops import freshness_router
from api.suppliers import router as suppliers_router
from api.users import router as users_router
from db.config import Settings
from db.migrate import migrate
from domain.auth import AuthService, AuthSettings

router = APIRouter(tags=["Health"])
LOGGER = logging.getLogger("uvicorn.error.inventory")


class HealthBody(BaseModel):
    """Report process liveness only."""

    status: Literal["ok"] = "ok"


@router.get("/api/health", response_model=HealthBody)
@router.get("/health/live", response_model=HealthBody)
async def health() -> HealthBody:
    """Return a public liveness signal without querying application data."""
    return HealthBody()


def create_app(settings: Settings) -> FastAPI:
    """Create an API instance using the supplied settings for startup."""
    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        await run_in_threadpool(migrate, settings.database_path)
        _app.state.auth_service = await run_in_threadpool(
            AuthService, settings.database_path, AuthSettings(),
        )
        yield

    application = FastAPI(
        title="Smart Inventory API",
        version="0.1.0",
        openapi_url=(
            "/api/openapi.json"
            if settings.environment == "development" or settings.docs_enabled
            else None
        ),
        docs_url="/api/docs" if settings.docs_enabled else None,
        redoc_url=None,
        lifespan=lifespan,
        responses={
            500: {"model": ErrorBody, "description": "Unexpected error"},
        },
    )
    install_error_handlers(application)
    application.include_router(router)
    application.include_router(freshness_router(settings.database_path))
    application.include_router(auth_router)
    application.include_router(catalog_router)
    application.include_router(suppliers_router)
    application.include_router(users_router)
    application.include_router(movements_router)
    application.include_router(counts_router)
    application.state.auth_allow_http_origin = (
        settings.environment == "development"
    )

    @application.middleware("http")
    async def log_request(
        request: Request,
        call_next: Callable[[Request], Awaitable[Response]],
    ) -> Response:
        inbound_id = request.headers.get("X-Request-ID", "")
        request_id = (
            inbound_id if re.fullmatch(r"[0-9a-f]{32}", inbound_id)
            else uuid4().hex
        )
        request.state.request_id = request_id
        started = perf_counter()
        try:
            response = await call_next(request)
        except Exception as error:
            response = await handle_unexpected(request, error)
        status = response.status_code
        event = "request"
        if status in (401, 403):
            event = "denial"
        elif status == 503 and response.headers.get("Retry-After") == "1":
            event = "sqlite_contention"
        LOGGER.info(
            "event=%s request_id=%s status=%d duration_ms=%.3f",
            event, request_id, status, (perf_counter() - started) * 1000,
        )
        response.headers["X-Request-ID"] = request_id
        if request.url.path.startswith("/api/v1/"):
            response.headers["Cache-Control"] = "no-store"
        return response

    return application


app = create_app(Settings())
