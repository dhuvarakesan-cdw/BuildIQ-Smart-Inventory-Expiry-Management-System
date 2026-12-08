"""Expose the FastAPI application and public liveness endpoints."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Literal

from fastapi import APIRouter, FastAPI
from pydantic import BaseModel
from starlette.concurrency import run_in_threadpool

from api.errors import ErrorBody, install_error_handlers
from db.config import Settings
from db.migrate import migrate

router = APIRouter(tags=["Health"])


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
        yield

    application = FastAPI(
        title="Smart Inventory API",
        version="0.1.0",
        openapi_url="/api/openapi.json",
        docs_url="/api/docs" if settings.docs_enabled else None,
        redoc_url=None,
        lifespan=lifespan,
        responses={
            500: {"model": ErrorBody, "description": "Unexpected error"},
        },
    )
    install_error_handlers(application)
    application.include_router(router)
    return application


app = create_app(Settings())
