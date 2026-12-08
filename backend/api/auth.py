"""Expose browser authentication and reusable authorization dependencies."""

from collections.abc import Callable
from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from domain.auth import (
    ACCESS_SECONDS,
    AuthService,
    Capability,
    PermissionDenied,
    SessionCookies,
    SessionView,
    Username,
    verify_csrf,
)

ACCESS_COOKIE = "__Host-inventory_access"
RENEWAL_COOKIE = "__Host-inventory_renewal"
CSRF_HEADER = "X-CSRF-Token"
router = APIRouter(prefix="/api/v1/auth", tags=["Authentication"])


class LoginInput(BaseModel):
    """Accept only a bounded username and password."""

    model_config = ConfigDict(extra="forbid")

    username: Username
    password: str = Field(min_length=1, max_length=256)


def get_auth_service(request: Request) -> AuthService:
    """Return the application-scoped auth service."""
    return request.app.state.auth_service


Auth = Annotated[AuthService, Depends(get_auth_service)]


def _same_origin(request: Request) -> None:
    if request.headers.get("Sec-Fetch-Site") not in (
        None, "same-origin", "none",
    ):
        raise PermissionDenied
    origin = request.headers.get("Origin")
    acceptable = {f"https://{request.url.netloc}"}
    if request.app.state.auth_allow_http_origin:
        acceptable.add(f"http://{request.url.netloc}")
    if origin is not None and origin not in acceptable:
        raise PermissionDenied


def require_user(request: Request, auth: Auth) -> SessionView:
    """Authenticate protected traffic and enforce CSRF on unsafe methods."""
    session = auth.authenticate(request.cookies.get(ACCESS_COOKIE))
    if request.method not in {"GET", "HEAD", "OPTIONS", "TRACE"}:
        _same_origin(request)
        verify_csrf(session.csrf_token, request.headers.get(CSRF_HEADER))
    return session


CurrentUser = Annotated[SessionView, Depends(require_user)]


def require_capability(
    capability: Capability,
) -> Callable[[SessionView], SessionView]:
    """Require a signed capability; count decisions additionally check live."""
    def check(session: CurrentUser) -> SessionView:
        if capability not in session.capabilities:
            raise PermissionDenied
        return session

    return check


def _set_cookies(response: Response, session: SessionCookies) -> SessionView:
    for name, value, max_age in (
        (ACCESS_COOKIE, session.access, ACCESS_SECONDS),
        (RENEWAL_COOKIE, session.renewal, session.renewal_max_age),
    ):
        response.set_cookie(
            name, value, max_age=max_age, secure=True, httponly=True,
            samesite="strict", path="/",
        )
    return session.view


@router.post("/login", response_model=SessionView)
def login(
    payload: LoginInput, request: Request, response: Response, auth: Auth,
) -> SessionView:
    """Authenticate credentials without exposing the issued tokens."""
    _same_origin(request)
    issued = auth.login(payload.username, payload.password)
    return _set_cookies(response, issued)


@router.post("/renew", response_model=SessionView)
def renew(request: Request, response: Response, auth: Auth) -> SessionView:
    """Refresh access even when the access cookie has expired."""
    _same_origin(request)
    return _set_cookies(response, auth.renew(
        request.cookies.get(RENEWAL_COOKIE), request.headers.get(CSRF_HEADER),
    ))


@router.post("/logout", status_code=204)
def logout(request: Request, auth: Auth) -> Response:
    """Revoke the renewable session and expire both browser cookies."""
    _same_origin(request)
    auth.logout(
        request.cookies.get(ACCESS_COOKIE),
        request.cookies.get(RENEWAL_COOKIE),
        request.headers.get(CSRF_HEADER),
    )
    response = Response(status_code=204)
    for name in (ACCESS_COOKIE, RENEWAL_COOKIE):
        response.delete_cookie(
            name, secure=True, httponly=True, samesite="strict", path="/",
        )
    return response


@router.get("/session", response_model=SessionView)
def session(current: CurrentUser) -> SessionView:
    """Describe the current authenticated session."""
    return current
