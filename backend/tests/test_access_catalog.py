"""Exercise REST authorization and persisted catalog history links."""

import secrets
from collections.abc import AsyncIterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient, Response

from api.auth import CSRF_HEADER, RENEWAL_COOKIE, get_auth_service
from api.catalog import lock_product_history
from api.main import create_app
from db.config import Settings
from db.connection import read_snapshot, write_transaction
from domain.auth import (
    ACCESS_SECONDS,
    AuthService,
    AuthSettings,
    PermissionDenied,
    require_current_count_approver,
)
from domain.users import provision_owner

AUTH = "/api/v1/auth"
USERS = "/api/v1/users"
PRODUCTS = "/api/v1/products"
CATEGORIES = "/api/v1/categories"
SUPPLIERS = "/api/v1/suppliers"
UNAUTHENTICATED = {
    "code": "unauthenticated", "message": "Sign-in is required.",
}
FORBIDDEN = {
    "code": "unauthorized",
    "message": "You do not have permission for this action.",
}
THROTTLED = {
    "code": "rate_limited",
    "message": "Too many sign-in attempts. Try again later.",
}


@dataclass
class _Clock:
    now: int = 1_800_000_000

    def read(self) -> float:
        return self.now


@dataclass
class _Access:
    auth: AuthService
    clock: _Clock
    owner: AsyncClient
    staff: AsyncClient
    owner_headers: dict[str, str]
    staff_id: int
    staff_password: str

    async def sign_in_staff(self) -> Response:
        return await self.staff.post(f"{AUTH}/login", json={
            "username": "floor-staff", "password": self.staff_password,
        })

    async def write(self, method: str, path: str, payload: dict) -> Response:
        return await self.owner.request(
            method, path, headers=self.owner_headers, json=payload,
        )

    async def create(self, path: str, **payload: Any) -> dict:
        return _body(await self.write("POST", path, payload), 201)


def _body(response: Response, status: int) -> Any:
    if response.status_code != status:
        pytest.fail(f"Expected HTTP {status}, got {response.status_code}.")
    return response.json()


@pytest_asyncio.fixture
async def access(migrated_database: Path) -> AsyncIterator[_Access]:
    """Configure independent HTTPS clients with a deterministic auth clock."""
    app = create_app(Settings(database_root=migrated_database.parent))
    clock = _Clock()
    policy = AuthSettings(
        renewal_seconds=900, login_window_seconds=20,
        login_per_username=2, login_total=5, minimum_password_length=15,
    )
    auth = AuthService(
        migrated_database, policy, clock=clock.read, rate_clock=clock.read,
    )
    app.dependency_overrides[get_auth_service] = lambda: auth
    transport = ASGITransport(app=app)
    base_url = "https://inventory.test"
    try:
        async with (
            AsyncClient(transport=transport, base_url=base_url) as owner,
            AsyncClient(transport=transport, base_url=base_url) as staff,
        ):
            owner_password = secrets.token_urlsafe(24)
            staff_password = secrets.token_urlsafe(24)
            provision_owner(
                migrated_database, "owner", "Store Owner", owner_password,
                policy.minimum_password_length,
            )
            login = await owner.post(f"{AUTH}/login", json={
                "username": "owner", "password": owner_password,
            })
            headers = {CSRF_HEADER: _body(login, 200)["csrf_token"]}
            created = await owner.post(USERS, headers=headers, json={
                "username": "floor-staff", "display_name": "Floor Staff",
                "password": staff_password,
            })
            yield _Access(
                auth, clock, owner, staff, headers, _body(created, 201)["id"],
                staff_password,
            )
    finally:
        app.dependency_overrides.clear()


def _database_state(access: _Access) -> tuple[str, ...]:
    with read_snapshot(access.auth.database) as conn:
        return tuple(conn.iterdump())


def _assert_unchanged(access: _Access, before: tuple[str, ...]) -> None:
    if _database_state(access) != before:
        pytest.fail("A denied request changed persisted state.")


def _product_payload(category: int, supplier: int) -> dict:
    return {
        "sku": "TEA-01", "name": "Green Tea", "category_id": category,
        "unit": "case", "description": "Private intake notes",
        "min_stock": "2", "purchase_price": "3.75", "selling_price": "6",
        "expiry_tracked": True, "preferred_supplier_id": supplier,
    }


@pytest.mark.asyncio
async def test_named_session_expiry_and_renewal(access: _Access) -> None:
    """Run fc6a782f12c5436f876fbcaf1fc9009e TASK-004 AC-005.

    Expired sessions disclose nothing; denied renewal does not rotate state.
    """
    session = _body(await access.sign_in_staff(), 200)
    if not (
        session["user"] == {
            "id": access.staff_id, "username": "floor-staff",
            "display_name": "Floor Staff", "role": "staff", "active": True,
        }
    ):
        pytest.fail("Sign-in did not identify the named staff account.")
    if session["capabilities"] != []:
        pytest.fail("Ordinary staff gained privileges.")
    if set(session) != {"user", "capabilities", "csrf_token"}:
        pytest.fail("Sign-in exposed unexpected session fields.")
    csrf = {CSRF_HEADER: session["csrf_token"]}
    renewal = access.staff.cookies[RENEWAL_COOKIE]
    session_url = f"{AUTH}/session"
    renew_url = f"{AUTH}/renew"
    access.clock.now += ACCESS_SECONDS - 1
    if _body(await access.staff.get(session_url), 200) != session:
        pytest.fail("Access expired before its deadline.")
    access.clock.now += 1
    expired_access = await access.staff.get(session_url)
    if _body(expired_access, 401) != UNAUTHENTICATED:
        pytest.fail("Expired access did not return a generic denial.")
    before = _database_state(access)
    denied = await access.staff.post(renew_url)
    if _body(denied, 403) != FORBIDDEN:
        pytest.fail("Renewal did not return a generic CSRF denial.")
    if "set-cookie" in denied.headers:
        pytest.fail("Denied renewal set a cookie.")
    _assert_unchanged(access, before)

    renewed = await access.staff.post(renew_url, headers=csrf)
    if _body(renewed, 200) != session:
        pytest.fail("Renewal changed the identity.")
    if access.staff.cookies[RENEWAL_COOKIE] == renewal:
        pytest.fail("Renewal did not rotate its credential.")
    if _body(await access.staff.get(session_url), 200) != session:
        pytest.fail("Renewed access did not restore the session.")
    before = _database_state(access)
    replay = await access.staff.post(renew_url, headers={
        **csrf, "Cookie": f"{RENEWAL_COOKIE}={renewal}",
    })
    if _body(replay, 401) != UNAUTHENTICATED:
        pytest.fail("Replayed renewal did not return a generic denial.")
    access.clock.now += access.auth.settings.renewal_seconds - ACCESS_SECONDS
    expired = await access.staff.post(renew_url, headers=csrf)
    if _body(expired, 401) != UNAUTHENTICATED:
        pytest.fail("Expired renewal did not return a generic denial.")
    _assert_unchanged(access, before)


@pytest.mark.asyncio
async def test_generic_login_denial_and_throttling(access: _Access) -> None:
    """Run fc6a782f12c5436f876fbcaf1fc9009e TASK-004 AC-005.

    Wrong and unknown credentials disclose nothing or create sessions.
    """
    before = _database_state(access)
    wrong_password = secrets.token_urlsafe(24)
    for username, status in (
        ("floor-staff", 401), ("unknown", 401), ("unknown", 401),
        ("unknown", 429), ("another-unknown", 401),
    ):
        response = await access.staff.post(f"{AUTH}/login", json={
            "username": username, "password": wrong_password,
        })
        expected = UNAUTHENTICATED if status == 401 else THROTTLED
        if _body(response, status) != expected:
            pytest.fail("Sign-in denial exposed account details.")
        if "set-cookie" in response.headers:
            pytest.fail("Denied sign-in set a cookie.")
    if _body(await access.sign_in_staff(), 429) != THROTTLED:
        pytest.fail("The global sign-in limit did not apply.")
    _assert_unchanged(access, before)

    access.clock.now += access.auth.settings.login_window_seconds
    if not (
        _body(await access.sign_in_staff(), 200)["user"]["id"] == (
            access.staff_id
        )
    ):
        pytest.fail("Sign-in did not resume for the named user.")


@pytest.mark.asyncio
async def test_direct_denials_and_stale_approval(access: _Access) -> None:
    """Run fc6a782f12c5436f876fbcaf1fc9009e TASK-004 AC-005.

    Direct denials disclose nothing or change data, even for a backup.
    """
    category = await access.create(CATEGORIES, name="Drinks")
    supplier = await access.create(
        SUPPLIERS, name="Private supplier", contact="Private contact",
    )
    payload = _product_payload(category["id"], supplier["id"])
    product = await access.create(PRODUCTS, **payload)
    product_url = f"{PRODUCTS}/{product['id']}"
    supplier_url = f"{SUPPLIERS}/{supplier['id']}"
    if _body(await access.staff.get(USERS), 401) != UNAUTHENTICATED:
        pytest.fail("An anonymous request did not get a generic denial.")
    _body(await access.write("PUT", f"{USERS}/backup", {
        "user_id": access.staff_id,
    }), 200)
    staff = _body(await access.sign_in_staff(), 200)
    if staff["capabilities"] != ["approve_counts"]:
        pytest.fail("Staff backup received incorrect capabilities.")
    csrf = {CSRF_HEADER: staff["csrf_token"]}
    before = _database_state(access)

    for path in (
        USERS, SUPPLIERS, f"{supplier_url}/purchases",
        f"{SUPPLIERS}/999999/purchases",
    ):
        if _body(await access.staff.get(path), 403) != FORBIDDEN:
            pytest.fail("A forbidden read did not return a generic denial.")
    for method, path, data in (
        ("POST", USERS, {
            "username": "unwanted", "display_name": "Unwanted User",
            "password": secrets.token_urlsafe(24),
        }),
        ("PATCH", f"{USERS}/{access.staff_id}", {"active": False}),
        ("PUT", f"{USERS}/backup", {"user_id": None}),
        ("POST", PRODUCTS, payload | {"sku": "NEW-01"}),
        ("PATCH", product_url, {"active": False}),
        ("POST", CATEGORIES, {"name": "New category"}),
        ("PATCH", f"{CATEGORIES}/{category['id']}", {"name": "Renamed"}),
        ("POST", SUPPLIERS, {"name": "New supplier"}),
        ("PATCH", supplier_url, {"name": "Renamed supplier"}),
    ):
        result = await access.staff.request(
            method, path, headers=csrf, json=data,
        )
        if _body(result, 403) != FORBIDDEN:
            pytest.fail("A forbidden write did not return a generic denial.")
    for headers in (
        {}, csrf, access.owner_headers | {"Origin": "https://other.test"},
    ):
        result = await access.owner.patch(
            product_url, headers=headers, json={"active": False},
        )
        if _body(result, 403) != FORBIDDEN:
            pytest.fail("Invalid CSRF did not receive a generic denial.")
    picker = _body(await access.staff.get(product_url), 200)
    if not (
        picker == {key: product[key] for key in (
            "id", "sku", "name", "category_id", "unit",
            "expiry_tracked", "active",
        )}
    ):
        pytest.fail("Product picker exposed owner-only fields.")
    _assert_unchanged(access, before)

    with write_transaction(access.auth.database) as conn:
        require_current_count_approver(conn, access.staff_id)
    _body(await access.write("PUT", f"{USERS}/backup", {"user_id": None}), 200)
    stale = _body(await access.staff.get(f"{AUTH}/session"), 200)
    if stale["capabilities"] != ["approve_counts"]:
        pytest.fail("Expected an unexpired claim before the live check.")
    before = _database_state(access)
    with (
        pytest.raises(PermissionDenied),
        write_transaction(access.auth.database) as conn,
    ):
        require_current_count_approver(conn, access.staff_id)
    _assert_unchanged(access, before)
    refreshed = await access.staff.post(f"{AUTH}/renew", headers=csrf)
    if _body(refreshed, 200)["capabilities"] != []:
        pytest.fail("Renewal retained the revoked approval claim.")


@pytest.mark.asyncio
async def test_catalog_conflicts_filters_and_history(access: _Access) -> None:
    """Run fc6a782f12c5436f876fbcaf1fc9009e TASK-004 AC-005.

    Conflicts preserve storage and archived products still join by ID.
    """
    drinks = await access.create(CATEGORIES, name="Drinks")
    pantry = await access.create(CATEGORIES, name="Pantry")
    grower = await access.create(SUPPLIERS, name="Tea Grower")
    distributor = await access.create(SUPPLIERS, name="Tea Distributor")
    payload = _product_payload(drinks["id"], grower["id"])
    tracked = await access.create(PRODUCTS, **payload)
    active = await access.create(PRODUCTS, **(payload | {"sku": "TEA-02"}))
    await access.create(PRODUCTS, **(payload | {
        "sku": "TEA-03", "category_id": pantry["id"], "active": False,
    }))
    with write_transaction(access.auth.database) as conn:
        lock_product_history(conn, tracked["id"])

    before = _database_state(access)
    for path, data, code in (
        (CATEGORIES, {"name": " drinks "}, "duplicate_category"),
        (PRODUCTS, payload | {"sku": " tea-01 "}, "duplicate_sku"),
    ):
        conflict = await access.write("POST", path, data)
        if _body(conflict, 409)["code"] != code:
            pytest.fail("Unexpected uniqueness conflict response.")
    tracked_url = f"{PRODUCTS}/{tracked['id']}"
    _body(await access.write("PATCH", tracked_url, {"sku": "NEW-SKU"}), 409)
    _assert_unchanged(access, before)

    _body(await access.write("PATCH", f"{CATEGORIES}/{drinks['id']}", {
        "name": "Tea and Coffee",
    }), 200)
    _body(await access.write("PATCH", f"{SUPPLIERS}/{grower['id']}", {
        "name": "Original Tea Grower",
    }), 200)
    _body(await access.write("PATCH", tracked_url, {"active": False}), 200)
    _body(await access.write("PATCH", f"{PRODUCTS}/{active['id']}", {
        "preferred_supplier_id": distributor["id"],
    }), 200)
    for status, expected in ((True, active), (False, tracked)):
        response = await access.owner.get(PRODUCTS, params={
            "q": " tea- ", "category_id": drinks["id"], "active": status,
        })
        product_ids = [item["id"] for item in _body(response, 200)]
        if product_ids != [expected["id"]]:
            pytest.fail("Incorrect category or active status filter results.")

    with read_snapshot(access.auth.database) as conn:
        row = conn.execute(
            """SELECT product.sku, product.active, category.name,
                      supplier.id, supplier.name
               FROM product_history_lock AS history
               JOIN product ON product.id = history.product_id
               JOIN category ON category.id = product.category_id
               JOIN supplier ON supplier.id = product.preferred_supplier_id
               WHERE history.product_id = ?""",
            (tracked["id"],),
        ).fetchone()
    if row is None:
        pytest.fail("Archived product lost its historical catalog join.")
    if not (
        tuple(row) == (
            tracked["sku"], 0, "Tea and Coffee", grower["id"],
            "Original Tea Grower",
        )
    ):
        pytest.fail("The historical catalog join returned incorrect links.")
    for supplier in (grower, distributor):
        response = await access.owner.get(
            f"{SUPPLIERS}/{supplier['id']}/purchases",
        )
        if _body(response, 200) != []:
            pytest.fail("Supplier metadata must not fabricate purchases.")
