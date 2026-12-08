"""Manage named credentials, renewable sessions, and authorization."""

import hashlib
import hmac
import secrets
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from sqlite3 import Connection, Row
from threading import BoundedSemaphore, Lock
from time import monotonic, time
from typing import Annotated, Literal

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError
from pydantic import BaseModel, Field, StringConstraints
from pydantic_settings import BaseSettings, SettingsConfigDict

from db.connection import read_snapshot, write_transaction

ACCESS_SECONDS = 300
Role = Literal["owner", "staff"]
Capability = Literal["manage_users", "approve_counts"]
Username = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True, to_lower=True, min_length=1, max_length=64,
        pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_.-]*$",
    ),
]
DisplayName = Annotated[
    str, StringConstraints(
        strip_whitespace=True, min_length=1, max_length=120,
    ),
]


class AuthSettings(BaseSettings):
    """Configure provisional bounds pending the pilot security review."""

    model_config = SettingsConfigDict(env_prefix="INVENTORY_AUTH_")

    renewal_seconds: int = Field(default=8 * 3600, ge=300, le=7 * 86400)
    login_window_seconds: int = Field(default=60, ge=10, le=3600)
    login_per_username: int = Field(default=8, ge=1, le=100)
    login_total: int = Field(default=100, ge=1, le=1000)
    minimum_password_length: int = Field(default=15, ge=12, le=128)


class AuthenticationDenied(Exception):
    """Reject credentials or a session without revealing the reason."""


class PermissionDenied(Exception):
    """Reject a request lacking authority or CSRF proof."""


class LoginThrottled(Exception):
    """Report exhausted or temporarily unavailable password checks."""


class UserIdentity(BaseModel):
    """Expose only the non-secret fields of an account."""

    id: int
    username: str
    display_name: str
    role: Role
    active: bool


class SessionView(BaseModel):
    """Expose the signed identity and capabilities plus a CSRF token."""

    user: UserIdentity
    capabilities: list[Capability]
    csrf_token: str


@dataclass(frozen=True)
class SessionCookies:
    """Carry credentials internally for the HTTP cookie adapter."""

    view: SessionView
    access: str
    renewal: str
    renewal_max_age: int


def _hasher() -> PasswordHasher:
    return PasswordHasher(memory_cost=65536, time_cost=3, parallelism=2)


def hash_password(password: str) -> str:
    """Hash a validated password using salted Argon2id."""
    return _hasher().hash(password)


def _digest(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def verify_csrf(expected: str, supplied: str | None) -> None:
    """Require a constant-time match against the session's CSRF token."""
    if supplied is None or not hmac.compare_digest(
        expected.encode(), supplied.encode(),
    ):
        raise PermissionDenied


def _approval(conn: Connection, user_id: int) -> tuple[Role, bool] | None:
    account = conn.execute(
        """SELECT role, COALESCE(backup_designation.user_id = account.id, 0)
           FROM user_account AS account
           JOIN backup_designation ON singleton = 1
           WHERE account.id = ? AND account.active = 1""",
        (user_id,),
    ).fetchone()
    return (account[0], bool(account[1])) if account else None


def require_current_count_approver(conn: Connection, user_id: int) -> None:
    """Check live approval authority inside the caller's write transaction."""
    if not conn.in_transaction:
        raise RuntimeError("Count approval requires a write transaction.")
    authority = _approval(conn, user_id)
    if authority is None or (authority[0] != "owner" and not authority[1]):
        raise PermissionDenied


def require_current_owner(conn: Connection, user_id: int) -> None:
    """Require an enabled owner before administrative mutations."""
    authority = _approval(conn, user_id)
    if authority is None or authority[0] != "owner":
        raise PermissionDenied


def _session_view(
    account: Row, role: Role, backup: bool, csrf_token: str,
) -> SessionView:
    capabilities: list[Capability] = []
    if role == "owner":
        capabilities.append("manage_users")
    if role == "owner" or backup:
        capabilities.append("approve_counts")
    return SessionView(
        user=UserIdentity.model_validate(dict(account) | {"role": role}),
        capabilities=capabilities,
        csrf_token=csrf_token,
    )


class AuthService:
    """Own a worker's signing key, clock, and bounded login admission."""

    def __init__(
        self, database: Path, settings: AuthSettings,
        clock: Callable[[], float] = time,
        rate_clock: Callable[[], float] = monotonic,
    ) -> None:
        self.database = database
        self.settings = settings
        self._clock = clock
        self._rate_clock = rate_clock
        self._signing_key = secrets.token_bytes(32)
        self._hasher = _hasher()
        self._dummy_hash = self._hasher.hash(secrets.token_urlsafe(32))
        self._limit_lock = Lock()
        self._checks = BoundedSemaphore(4)
        self._window_end = 0.0
        self._total = 0
        self._attempts: dict[str, int] = {}

    def now(self) -> int:
        """Read application time as Unix seconds."""
        return int(self._clock())

    def _admit_login(self, username: str) -> None:
        with self._limit_lock:
            now = self._rate_clock()
            if now >= self._window_end:
                self._window_end = now + self.settings.login_window_seconds
                self._total = 0
                self._attempts.clear()
            attempts = self._attempts.get(username, 0)
            if (
                self._total >= self.settings.login_total
                or attempts >= self.settings.login_per_username
                or not self._checks.acquire(blocking=False)
            ):
                raise LoginThrottled
            self._total += 1
            self._attempts[username] = attempts + 1

    def login(self, username: str, password: str) -> SessionCookies:
        """Verify credentials and create a renewable session atomically."""
        self._admit_login(username)
        try:
            with read_snapshot(self.database) as conn:
                account = conn.execute(
                    "SELECT id, password_hash FROM user_account "
                    "WHERE username = ? AND active = 1", (username,),
                ).fetchone()
            encoded = account["password_hash"] if account else self._dummy_hash
            try:
                self._hasher.verify(encoded, password)
            except (VerificationError, InvalidHashError):
                raise AuthenticationDenied from None
            if account is None:
                raise AuthenticationDenied
            upgraded = (
                self._hasher.hash(password)
                if self._hasher.check_needs_rehash(encoded) else None
            )
        finally:
            self._checks.release()

        with write_transaction(self.database) as conn:
            current = conn.execute(
                "SELECT id, username, display_name, role, active "
                "FROM user_account WHERE id = ? AND username = ? "
                "AND active = 1 AND password_hash = ?",
                (account["id"], username, encoded),
            ).fetchone()
            if current is None:
                raise AuthenticationDenied
            if upgraded:
                conn.execute(
                    "UPDATE user_account SET password_hash = ? WHERE id = ?",
                    (upgraded, current["id"]),
                )
            now = self.now()
            session_id = secrets.token_urlsafe(32)
            renewal = secrets.token_urlsafe(32)
            csrf_token = secrets.token_urlsafe(32)
            expires_at = now + self.settings.renewal_seconds
            conn.execute(
                "DELETE FROM identity_session WHERE expires_at <= ?", (now,),
            )
            conn.execute(
                "INSERT INTO identity_session VALUES (?, ?, ?, ?, ?)",
                (session_id, current["id"], _digest(renewal), csrf_token,
                 expires_at),
            )
            return self._issue(conn, current, session_id, renewal, csrf_token,
                               now, expires_at)

    def _issue(
        self, conn: Connection, account: Row, session_id: str, renewal: str,
        csrf_token: str, now: int, expires_at: int,
    ) -> SessionCookies:
        authority = _approval(conn, account["id"])
        if authority is None:
            raise AuthenticationDenied
        role, backup = authority
        access = jwt.encode(
            {"sub": str(account["id"]), "sid": session_id, "iat": now,
             "exp": now + ACCESS_SECONDS, "role": role, "backup": backup},
            self._signing_key, algorithm="HS256",
        )
        return SessionCookies(
            _session_view(account, role, backup, csrf_token), access, renewal,
            expires_at - now,
        )

    def _claims(self, access: str | None) -> dict:
        """Verify signatures and enforce JWT time using the injected clock."""
        if not access:
            raise AuthenticationDenied
        try:
            claims = jwt.decode(
                access, self._signing_key, algorithms=["HS256"],
                options={"verify_exp": False, "verify_iat": False,
                         "require": ["sub", "sid", "iat", "exp", "role",
                                     "backup"]},
            )
        except jwt.InvalidTokenError:
            raise AuthenticationDenied from None
        now = self.now()
        issued_at, expires_at = claims["iat"], claims["exp"]
        if (
            type(issued_at) is not int or type(expires_at) is not int
            or not issued_at <= now < expires_at
            or expires_at - issued_at != ACCESS_SECONDS
        ):
            raise AuthenticationDenied
        return claims

    def authenticate(self, access: str | None) -> SessionView:
        """Verify signature and time, then require a live session and user."""
        claims = self._claims(access)
        with read_snapshot(self.database) as conn:
            account = conn.execute(
                """SELECT account.id, username, display_name, role, active,
                          csrf_token
                   FROM identity_session AS session
                   JOIN user_account AS account ON account.id = user_id
                   WHERE session.id = ? AND account.id = ? AND active = 1
                         AND expires_at > ?""",
                (claims["sid"], claims["sub"], self.now()),
            ).fetchone()
        if account is None:
            raise AuthenticationDenied
        return _session_view(
            account, claims["role"], claims["backup"], account["csrf_token"],
        )

    def renew(
        self, renewal: str | None, csrf: str | None,
    ) -> SessionCookies:
        """Rotate the renewal credential and issue fresh live claims."""
        if not renewal:
            raise AuthenticationDenied
        with write_transaction(self.database) as conn:
            now = self.now()
            account = conn.execute(
                """SELECT account.id, username, display_name, role, active,
                          session.id AS session_id, csrf_token, expires_at
                   FROM identity_session AS session
                   JOIN user_account AS account ON account.id = user_id
                   WHERE renewal_digest = ? AND active = 1 AND expires_at > ?
                """,
                (_digest(renewal), now),
            ).fetchone()
            if account is None:
                raise AuthenticationDenied
            verify_csrf(account["csrf_token"], csrf)
            new_renewal = secrets.token_urlsafe(32)
            conn.execute(
                "UPDATE identity_session SET renewal_digest = ? WHERE id = ?",
                (_digest(new_renewal), account["session_id"]),
            )
            return self._issue(
                conn, account, account["session_id"], new_renewal,
                account["csrf_token"], now, account["expires_at"],
            )

    def logout(
        self, access: str | None, renewal: str | None, csrf: str | None,
    ) -> None:
        """Revoke sessions identified by the cookies with valid CSRF proof."""
        if not access and not renewal:
            return
        try:
            claims = self._claims(access)
        except AuthenticationDenied:
            claims = {}
        with write_transaction(self.database) as conn:
            sessions = conn.execute(
                "SELECT id, csrf_token FROM identity_session "
                "WHERE (renewal_digest = ? OR (id = ? AND user_id = ?)) "
                "AND expires_at > ?",
                (_digest(renewal) if renewal else None, claims.get("sid"),
                 claims.get("sub"), self.now()),
            ).fetchall()
            for session in sessions:
                verify_csrf(session["csrf_token"], csrf)
            conn.executemany(
                "DELETE FROM identity_session WHERE id = ?",
                [(session["id"],) for session in sessions],
            )
