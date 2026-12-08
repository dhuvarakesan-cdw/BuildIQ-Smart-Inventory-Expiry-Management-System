"""Exercise stock and reconciliation through the authenticated REST API."""

import secrets
from collections.abc import AsyncIterator
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient, Response

from api.auth import CSRF_HEADER, get_auth_service
from api.main import create_app
from api.movements import get_stock_clock
from db.config import Settings
from domain.auth import AuthService, AuthSettings
from domain.expiry import verify_policy
from domain.users import provision_owner

ROOT = "/api/v1"
MOVEMENTS = f"{ROOT}/movements"
COUNTS = f"{ROOT}/counts"
SUPPLIERS = f"{ROOT}/suppliers"
USERS = f"{ROOT}/users"
SUGGESTIONS = f"{ROOT}/sale-batch-suggestions"
AVAILABILITY = f"{ROOT}/stock-availability"


def _clock() -> datetime:
    return datetime(2026, 12, 8, 12, tzinfo=UTC)


def _body(response: Response, status: int):
    if response.status_code != status:
        pytest.fail(
            f"Expected {status}: {response.status_code} {response.text}",
        )
    return response.json()


def _conflict(response: Response, code: str) -> dict:
    body = _body(response, 409)
    if body["code"] != code:
        pytest.fail(f"Expected {code}, received {body['code']}.")
    return body


@dataclass
class StockScenario:
    """Keep actor sessions and inventory seed IDs together."""

    database: Path
    owner: AsyncClient
    staff: AsyncClient
    owner_id: int
    staff_id: int
    product_id: int
    supplier_id: int

    def receipt(self, batch: str, expiry: str, **overrides: object) -> dict:
        """Build a tracked receipt for the fixture product."""
        return {
            "request_id": f"receipt-{batch}", "type": "receipt",
            "product_id": self.product_id, "quantity": "5",
            "batch_code": batch, "expiry_date": expiry,
            "supplier_id": self.supplier_id, "unit_cost": "1.25",
        } | overrides

    async def observe(self, batch_id: int, quantity: str, key: str) -> dict:
        """Submit a count through the staff session."""
        return _body(await self.staff.post(COUNTS, json={
            "request_id": key, "product_id": self.product_id,
            "batch_id": batch_id, "observed_quantity": quantity,
        }), 201)

    async def on_hand(self, batch_id: int) -> str:
        """Read the recorded balance for the selected batch."""
        stock = _body(await self.staff.get(AVAILABILITY), 200)
        return next(
            scope["on_hand"] for scope in stock["scopes"]
            if scope["batch_id"] == batch_id
        )


async def _login(client: AsyncClient, username: str, password: str) -> dict:
    session = _body(await client.post(f"{ROOT}/auth/login", json={
        "username": username, "password": password,
    }), 200)
    client.headers[CSRF_HEADER] = session["csrf_token"]
    return session


@pytest_asyncio.fixture
async def stock_api(migrated_database: Path) -> AsyncIterator[StockScenario]:
    """Use SQLite and actual browser sessions with an injected stock clock."""
    auth = AuthService(migrated_database, AuthSettings())
    app = create_app(Settings(database_root=migrated_database.parent))
    app.dependency_overrides[get_auth_service] = lambda: auth
    app.dependency_overrides[get_stock_clock] = lambda: _clock
    owner_password = secrets.token_urlsafe(24)
    staff_password = secrets.token_urlsafe(24)
    provision_owner(migrated_database, "owner", "Owner", owner_password, 15)
    transport = ASGITransport(app=app)
    origin = "https://inventory.test"
    try:
        async with (
            AsyncClient(transport=transport, base_url=origin) as owner,
            AsyncClient(transport=transport, base_url=origin) as staff,
        ):
            session = await _login(owner, "owner", owner_password)
            account = _body(await owner.post(USERS, json={
                "username": "receiver", "display_name": "Receiver",
                "password": staff_password,
            }), 201)
            await _login(staff, "receiver", staff_password)
            category = _body(await owner.post(f"{ROOT}/categories", json={
                "name": "Grocery",
            }), 201)
            supplier = _body(await owner.post(SUPPLIERS, json={
                "name": "Market Supply", "contact": "Private contact",
            }), 201)
            product = _body(await owner.post(f"{ROOT}/products", json={
                "sku": "TEA", "name": "Tea", "unit": "case",
                "category_id": category["id"], "expiry_tracked": True,
                "min_stock": "1", "purchase_price": "2", "selling_price": "4",
                "preferred_supplier_id": supplier["id"],
            }), 201)
            yield StockScenario(
                migrated_database, owner, staff, session["user"]["id"],
                account["id"], product["id"], supplier["id"],
            )
    finally:
        app.dependency_overrides.clear()


@pytest.mark.asyncio
async def test_movement_errors_and_actual_batch(
    stock_api: StockScenario,
) -> None:
    """Run 7cb3858ac3544c909e2016c8287b17c0, TASK-002, AC-002.

    Distinguish blocked sales without substituting stock or changing it.
    """
    staff = stock_api.staff
    stale_receipt = stock_api.receipt("old", "2026-12-08")
    stale = _body(await staff.post(MOVEMENTS, json=stale_receipt), 201)
    expired_batch = stale["movement"]["batch_id"]
    for code in ("B", "a"):
        _body(await staff.post(MOVEMENTS, json=stock_api.receipt(
            code, "2026-12-09",
        )), 201)
    query = {"product_id": stock_api.product_id}
    result = _body(await staff.get(SUGGESTIONS, params=query), 200)
    if result["policy_verified"] or result["suggestion"] is not None:
        pytest.fail("The unverified policy must block all suggestions.")
    sale = {
        "request_id": "sale", "type": "sale", "quantity": "1",
        "product_id": stock_api.product_id, "batch_id": expired_batch,
    }
    _conflict(await staff.post(MOVEMENTS, json=sale), "POLICY_UNVERIFIED")
    verify_policy(stock_api.database, stock_api.owner_id, 1, clock=_clock)
    result = _body(await staff.get(SUGGESTIONS, params=query), 200)
    if result["suggestion"]["batch_code"] != "a":
        pytest.fail("Equal expiry dates must be ordered by batch code.")
    _conflict(await staff.post(MOVEMENTS, json=sale), "EXPIRED_BATCH")
    count = await stock_api.observe(expired_batch, "3", "count-old")
    error = _conflict(await staff.post(MOVEMENTS, json=sale), "COUNT_LOCKED")
    details = error["details"]
    if details["count_id"] != count["id"] or (
        details["scope"]["batch_id"] != expired_batch or not details["hint"]
    ):
        pytest.fail("The lock must identify the scope and escalation path.")
    stock = _body(await staff.get(AVAILABILITY, params=query), 200)
    stale_scope = stock["scopes"][0]
    if (stale_scope["expired_quantity"], stale_scope["count_locked_quantity"],
        stale_scope["available"]) != ("5", "5", "0"):
        pytest.fail("Expiry and count locks can overlap on the same stock.")
    actual = result["candidates"][-1]["batch_id"]
    sale |= {"batch_id": actual}
    error = _conflict(await staff.post(MOVEMENTS, json=sale | {
        "quantity": "6",
    }), "INSUFFICIENT_STOCK")
    if error["details"]["available_quantity"] != "5":
        pytest.fail("Insufficient stock must describe the actual batch.")
    posted = _body(await staff.post(MOVEMENTS, json=sale), 201)
    if posted["movement"]["batch_id"] != actual or posted["balance"] != "4":
        pytest.fail("The explicit batch, not the suggestion, must be used.")
    _conflict(await staff.post(MOVEMENTS, json=sale | {
        "quantity": "2",
    }), "REQUEST_CONFLICT")
    undecorated = stale_receipt | {
        "request_id": "new-receipt", "batch_id": expired_batch,
    }
    _body(await staff.post(MOVEMENTS, json=undecorated | {
        "expiry_date": None,
    }), 422)
    _body(await staff.post(MOVEMENTS, json=undecorated | {
        "expiry_date": "2026-12-10",
    }), 422)
    staff_records = _body(await staff.get(MOVEMENTS), 200)
    owner_records = _body(await stock_api.owner.get(MOVEMENTS), 200)
    if len(staff_records) != 4 or staff_records[0] != posted["movement"]:
        pytest.fail("Only posted rows should appear, newest first.")
    if (
        "unit_cost" in staff_records[-1]
        or owner_records[-1]["unit_cost"] != "1.25"
    ):
        pytest.fail("Recorded costs should only be disclosed to the owner.")
    purchases = _body(await stock_api.owner.get(
        f"{SUPPLIERS}/{stock_api.supplier_id}/purchases",
    ), 200)
    if (
        len(purchases) != 3
        or purchases[-1]["reference"] != stale["movement"]["id"]
    ):
        pytest.fail("Only receipts linked to the supplier should be listed.")


@pytest.mark.asyncio
async def test_count_decisions_cannot_apply_twice(
    stock_api: StockScenario,
) -> None:
    """Run 7cb3858ac3544c909e2016c8287b17c0, TASK-002, AC-002.

    Verify rejection, replay, and revoked authority never change stock.
    """
    owner, staff = stock_api.owner, stock_api.staff
    receipt = _body(await staff.post(MOVEMENTS, json=stock_api.receipt(
        "counted", "2026-12-10",
    )), 201)
    batch_id = receipt["movement"]["batch_id"]
    first = await stock_api.observe(batch_id, "8", "first")
    first_url = f"{COUNTS}/{first['id']}/decision"
    reject = {"request_id": "reject", "decision": "reject"}
    _body(await staff.post(first_url, json=reject), 403)
    rejected = _body(await owner.post(first_url, json=reject), 200)
    repeated = _body(await owner.post(first_url, json=reject), 200)
    if repeated != rejected or rejected["movement_id"] is not None:
        pytest.fail("Rejection and its replay must not post a movement.")
    _conflict(await owner.post(first_url, json={
        "request_id": "approve-rejected", "decision": "approve",
    }), "COUNT_RESOLVED")
    if await stock_api.on_hand(batch_id) != "5":
        pytest.fail("Rejection must preserve the recorded balance.")
    second = await stock_api.observe(batch_id, "7", "second")
    second_url = f"{COUNTS}/{second['id']}/decision"
    approve = {"request_id": "approve", "decision": "approve"}
    _body(await owner.put(f"{USERS}/backup", json={
        "user_id": stock_api.staff_id,
    }), 200)
    approved = _body(await staff.post(second_url, json=approve), 200)
    replay = _body(await staff.post(second_url, json=approve), 200)
    if not approved["movement_id"] or replay != approved:
        pytest.fail("The same request must replay the unique adjustment.")
    _body(await owner.put(f"{USERS}/backup", json={"user_id": None}), 200)
    _body(await staff.post(second_url, json=approve), 403)
    _conflict(await owner.post(second_url, json=approve), "COUNT_RESOLVED")
    if await stock_api.on_hand(batch_id) != "7":
        pytest.fail("A repeated decision must not change stock.")
    history = _body(await staff.get(COUNTS), 200)
    if [(item["status"], item["movement_id"]) for item in history] != [
        ("approved", approved["movement_id"]), ("rejected", None),
    ]:
        pytest.fail("History should show each distinct disposition.")
    ledger = _body(await staff.get(MOVEMENTS), 200)
    if len(ledger) != 2 or ledger[0]["count_id"] != second["id"]:
        pytest.fail("Only one movement may reference the approved count.")
