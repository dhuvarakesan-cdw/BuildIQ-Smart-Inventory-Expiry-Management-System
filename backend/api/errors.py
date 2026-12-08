"""Define the shared public HTTP error schema and exception handlers."""

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, JsonValue
from starlette.exceptions import HTTPException

from db.connection import DatabaseBusyError
from domain.auth import (
    AuthenticationDenied,
    LoginThrottled,
    PermissionDenied,
)
from domain.users import (
    AccountConflict,
    PasswordPolicyError,
    StaffNotFound,
)


class ErrorBody(BaseModel):
    """Describe a public error without exposing underlying exceptions."""

    code: str
    message: str
    field_errors: dict[str, list[str]] | None = None
    details: JsonValue = None
    request_id: str | None = None


class ApiError(Exception):
    """Carry an explicitly public domain error for the caller."""

    def __init__(self, status_code: int, body: ErrorBody) -> None:
        super().__init__(body.message)
        self.status_code = status_code
        self.body = body


_ERROR_MESSAGES = {
    401: ("unauthenticated", "Sign-in is required."),
    403: ("unauthorized", "You do not have permission for this action."),
    404: ("not_found", "Resource not found."),
    405: ("method_not_allowed", "Method not allowed."),
    409: ("conflict", "The request conflicts with current state."),
    422: ("invalid_input", "Check the request fields and try again."),
    429: ("rate_limited", "Too many sign-in attempts. Try again later."),
    503: ("temporarily_unavailable", "Temporarily unavailable. Try again."),
}

API_ERROR_RESPONSES = {
    status_code: {"model": ErrorBody, "description": message}
    for status_code, (_, message) in _ERROR_MESSAGES.items()
}


def _respond(
    status_code: int,
    body: ErrorBody | None = None,
    headers: dict[str, str] | None = None,
    *,
    request_id: str | None = None,
) -> JSONResponse:
    if body is None:
        code, message = _ERROR_MESSAGES.get(
            status_code,
            ("request_failed", "The request could not be completed."),
        )
        body = ErrorBody(code=code, message=message, request_id=request_id)
    return JSONResponse(
        status_code=status_code,
        content=body.model_dump(mode="json", exclude_none=True),
        headers=headers,
    )


async def handle_unexpected(
    request: Request, _error: Exception,
) -> JSONResponse:
    """Return the shared sanitized 500 response and its correlation ID."""
    request_id = getattr(request.state, "request_id", None)
    headers = {"X-Request-ID": request_id} if request_id else None
    return _respond(500, headers=headers, request_id=request_id)


def install_error_handlers(app: FastAPI) -> None:
    """Normalize domain, validation, contention and framework errors."""

    @app.exception_handler(ApiError)
    async def handle_domain(
        _request: Request, error: ApiError,
    ) -> JSONResponse:
        return _respond(error.status_code, error.body)

    @app.exception_handler(HTTPException)
    async def handle_http(
        _request: Request, error: HTTPException,
    ) -> JSONResponse:
        return _respond(error.status_code, headers=error.headers)

    @app.exception_handler(RequestValidationError)
    async def handle_validation(
        _request: Request, error: RequestValidationError,
    ) -> JSONResponse:
        field_errors: dict[str, list[str]] = {}
        for issue in error.errors():
            location = ".".join(str(part) for part in issue["loc"])
            message = (
                "This field is required."
                if issue["type"] == "missing"
                else "Invalid value."
            )
            field_errors.setdefault(location, []).append(message)
        code, message = _ERROR_MESSAGES[422]
        return _respond(422, ErrorBody(
            code=code, message=message, field_errors=field_errors,
        ))

    @app.exception_handler(DatabaseBusyError)
    async def handle_busy(
        _request: Request, _error: DatabaseBusyError,
    ) -> JSONResponse:
        return _respond(503, headers={"Retry-After": "1"})

    app.add_exception_handler(Exception, handle_unexpected)

    identity_errors = {
        AuthenticationDenied: 401,
        PermissionDenied: 403,
        StaffNotFound: 404,
        AccountConflict: 409,
        PasswordPolicyError: 422,
        LoginThrottled: 429,
    }

    async def handle_identity(
        _request: Request, error: Exception,
    ) -> JSONResponse:
        if isinstance(error, PasswordPolicyError):
            return _respond(422, ErrorBody(
                code="invalid_input", message="Password length is invalid.",
                field_errors={
                    "body.password": ["Password length is invalid."],
                },
            ))
        return _respond(identity_errors[type(error)])

    for error_type in identity_errors:
        app.add_exception_handler(error_type, handle_identity)
