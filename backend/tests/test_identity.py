"""Exercise identity permissions and session expiry with real persistence."""

import secrets
from collections.abc import AsyncIterator
from dataclasses import dataclass
from pathlib import Path

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient, Response

from api.auth import ACCESS_COOKIE, CSRF_HEADER, get_auth_service
from api.main import create_app
from db.config import Settings
from db.connection import read_snapshot, write_transaction
from domain.auth import (
    AuthService,
    AuthSettings,
    PermissionDenied,
    require_current_count_approver,
)
from domain.users import provision_owner

AUTH = "/api/v1/auth"
USERS = "/api/v1/users"


@dataclass
class Clock:
    """Provide deterministic application time without changing wall time."""

    value: int = 1_800_000_000

    def now(self) -> float:
        """Return the current test time."""
        return self.value


@dataclass
class Scenario:
    """Hold isolated clients sharing only the app and its test database."""

    clock: Clock
    auth: AuthService
    owner: AsyncClient
    staff: AsyncClient
    owner_csrf: dict[str, str]
    staff_password: str
    staff_id: int


def expect_status(response: Response, expected: int) -> None:
    """Report a mismatched status without printing credentials."""
    if response.status_code != expected:
        pytest.fail(f"Expected {expected}, got {response.status_code}.")


@pytest_asyncio.fixture
async def scenario(tmp_path: Path) -> AsyncIterator[Scenario]:
    """Provision the owner and create a named staff account via the API."""
    settings = Settings(database_root=tmp_path)
    app = create_app(settings)
    clock = Clock()
    policy = AuthSettings(renewal_seconds=900, minimum_password_length=15)
    auth = AuthService(settings.database_path, policy, clock=clock.now)
    app.dependency_overrides[get_auth_service] = lambda: auth
    base_url = "https://testserver"
    try:
        async with (
            app.router.lifespan_context(app),
            AsyncClient(
                transport=ASGITransport(app=app), base_url=base_url,
            ) as owner,
            AsyncClient(
                transport=ASGITransport(app=app), base_url=base_url,
            ) as staff,
        ):
            owner_password = secrets.token_urlsafe(24)
            staff_password = secrets.token_urlsafe(24)
            provision_owner(
                auth.database, "owner", "Store Owner", owner_password, 15,
            )
            signed_in = await owner.post(f"{AUTH}/login", json={
                "username": "owner", "password": owner_password,
            })
            expect_status(signed_in, 200)
            owner_csrf = {CSRF_HEADER: signed_in.json()["csrf_token"]}
            created = await owner.post(USERS, headers=owner_csrf, json={
                "username": "staff", "display_name": "Named Staff",
                "password": staff_password,
            })
            expect_status(created, 201)
            yield Scenario(
                clock, auth, owner, staff, owner_csrf, staff_password,
                created.json()["id"],
            )
    finally:
        app.dependency_overrides.clear()


@pytest.mark.asyncio
async def test_owner_routes_and_live_approval(scenario: Scenario) -> None:
    """Cover direct owner-route denials and rejection of a stale approver.

    Run fc6a782f12c5436f876fbcaf1fc9009e, TASK-001, AC-001.
    """
    staff = scenario.staff
    target = {"user_id": scenario.staff_id}
    expect_status(await staff.get(USERS), 401)
    expect_status(await staff.put(f"{USERS}/backup", json=target), 401)
    expect_status(await scenario.owner.put(
        f"{USERS}/backup", json=target,
    ), 403)
    expect_status(await scenario.owner.put(
        f"{USERS}/backup", json=target, headers=scenario.owner_csrf,
    ), 200)
    signed_in = await staff.post(f"{AUTH}/login", json={
        "username": "staff", "password": scenario.staff_password,
    })
    expect_status(signed_in, 200)
    staff_csrf = {CSRF_HEADER: signed_in.json()["csrf_token"]}
    expect_status(await staff.get(USERS), 403)
    expect_status(await staff.post(USERS, headers=staff_csrf, json={
        "username": "other", "display_name": "Other Staff",
        "password": scenario.staff_password,
    }), 403)
    expect_status(await staff.patch(
        f"{USERS}/{scenario.staff_id}", headers=staff_csrf,
        json={"active": False},
    ), 403)
    expect_status(await staff.put(
        f"{USERS}/backup", json={"user_id": None}, headers=staff_csrf,
    ), 403)
    with write_transaction(scenario.auth.database) as conn:
        require_current_count_approver(conn, scenario.staff_id)

    expect_status(await scenario.owner.put(
        f"{USERS}/backup", json={"user_id": None}, headers=scenario.owner_csrf,
    ), 200)
    stale = await staff.get(f"{AUTH}/session")
    expect_status(stale, 200)
    if stale.json()["capabilities"] != ["approve_counts"]:
        pytest.fail("Expected the original claim but no owner authority.")
    with (
        pytest.raises(PermissionDenied),
        write_transaction(scenario.auth.database) as conn,
    ):
        require_current_count_approver(conn, scenario.staff_id)
    with read_snapshot(scenario.auth.database) as conn:
        rows = conn.execute(
            "SELECT actor_id, old_grantee_id, new_grantee_id, occurred_at "
            "FROM identity_audit WHERE event = 'backup_changed' ORDER BY id",
        ).fetchall()
        if len(rows) != 2 or tuple(rows[1]) != (
            rows[0]["actor_id"], scenario.staff_id, None, scenario.clock.value,
        ):
            pytest.fail("The successful grant and revocation must be audited.")


@pytest.mark.asyncio
async def test_access_deadline_and_disabled_renewal(
    scenario: Scenario,
) -> None:
    """Check the exact expiry boundary and deny renewal after disable.

    Run fc6a782f12c5436f876fbcaf1fc9009e, TASK-001, AC-002.
    """
    staff = scenario.staff
    signed_in = await staff.post(f"{AUTH}/login", json={
        "username": "staff", "password": scenario.staff_password,
    })
    expect_status(signed_in, 200)
    if set(signed_in.json()) != {"user", "capabilities", "csrf_token"}:
        pytest.fail("The session response must not contain credentials.")
    csrf = {CSRF_HEADER: signed_in.json()["csrf_token"]}
    access_cookie = next(
        entry for entry in signed_in.headers.get_list("Set-Cookie")
        if entry.startswith(f"{ACCESS_COOKIE}=")
    )
    if "Max-Age=300" not in access_cookie:
        pytest.fail("The browser access cookie must last only five minutes.")
    scenario.clock.value += 299
    expect_status(await staff.get(f"{AUTH}/session"), 200)
    scenario.clock.value += 1
    expect_status(await staff.get(f"{AUTH}/session"), 401)
    expect_status(await staff.post(f"{AUTH}/renew", headers=csrf), 200)
    expect_status(await staff.get(f"{AUTH}/session"), 200)

    with write_transaction(scenario.auth.database) as conn:
        conn.execute(
            "UPDATE user_account SET active = 0 WHERE id = ?",
            (scenario.staff_id,),
        )
    expect_status(await staff.post(f"{AUTH}/renew", headers=csrf), 401)
    expect_status(await staff.get(f"{AUTH}/session"), 401)
