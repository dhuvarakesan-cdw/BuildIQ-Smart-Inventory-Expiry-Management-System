"""Exercise the catalog's persistence and role boundaries via the API."""

import secrets
from collections.abc import AsyncIterator
from dataclasses import dataclass
from pathlib import Path

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient, Response

from api.auth import CSRF_HEADER
from api.catalog import lock_product_history
from api.main import create_app
from db.config import Settings
from db.connection import write_transaction
from domain.users import provision_owner

API = "/api/v1"
PRODUCTS = f"{API}/products"
CATEGORIES = f"{API}/categories"
SUPPLIERS = f"{API}/suppliers"


@dataclass(frozen=True)
class CatalogScenario:
    """Provide authenticated actors and their persisted catalog records."""

    database: Path
    owner: AsyncClient
    staff: AsyncClient
    owner_csrf: dict[str, str]
    staff_csrf: dict[str, str]
    product: dict


def _status(response: Response, expected: int) -> None:
    if response.status_code != expected:
        pytest.fail(f"Expected HTTP {expected}, got {response.status_code}.")


@pytest_asyncio.fixture
async def catalog(tmp_path: Path) -> AsyncIterator[CatalogScenario]:
    """Seed a catalog through the API and sign in a staff backup approver."""
    settings = Settings(database_root=tmp_path)
    app = create_app(settings)
    transport = ASGITransport(app=app)
    base_url = "https://testserver"
    async with (
        app.router.lifespan_context(app),
        AsyncClient(transport=transport, base_url=base_url) as owner,
        AsyncClient(transport=transport, base_url=base_url) as staff,
    ):
        owner_password = secrets.token_urlsafe(24)
        staff_password = secrets.token_urlsafe(24)
        provision_owner(
            settings.database_path, "owner", "Store Owner", owner_password,
            app.state.auth_service.settings.minimum_password_length,
        )
        login = await owner.post(f"{API}/auth/login", json={
            "username": "owner", "password": owner_password,
        })
        _status(login, 200)
        owner_csrf = {CSRF_HEADER: login.json()["csrf_token"]}
        created = await owner.post(f"{API}/users", headers=owner_csrf, json={
            "username": "staff", "display_name": "Inventory Staff",
            "password": staff_password,
        })
        _status(created, 201)
        _status(await owner.put(
            f"{API}/users/backup", headers=owner_csrf,
            json={"user_id": created.json()["id"]},
        ), 200)
        login = await staff.post(f"{API}/auth/login", json={
            "username": "staff", "password": staff_password,
        })
        _status(login, 200)
        staff_csrf = {CSRF_HEADER: login.json()["csrf_token"]}
        category = await owner.post(
            CATEGORIES, headers=owner_csrf, json={"name": " Grocery "},
        )
        _status(category, 201)
        supplier = await owner.post(SUPPLIERS, headers=owner_csrf, json={
            "name": "Wholesale", "contact": "purchasing@example.test",
        })
        _status(supplier, 201)
        product = await owner.post(PRODUCTS, headers=owner_csrf, json={
            "sku": " CAFÉ-100 ", "name": "Ground Coffee", "unit": " bag ",
            "category_id": category.json()["id"],
            "preferred_supplier_id": supplier.json()["id"],
            "description": "Owner catalog notes", "expiry_tracked": True,
            "min_stock": "1.5", "purchase_price": "12.345",
            "selling_price": "18.2534567890123456",
        })
        _status(product, 201)
        yield CatalogScenario(
            settings.database_path, owner, staff, owner_csrf, staff_csrf,
            product.json(),
        )


@pytest.mark.asyncio
async def test_catalog_edits_preserve_identity(
    catalog: CatalogScenario,
) -> None:
    """Verify stable joins, exact prices, and scope locks after edits.

    Run fc6a782f12c5436f876fbcaf1fc9009e, TASK-002, AC-003.
    """
    product = catalog.product
    product_url = f"{PRODUCTS}/{product['id']}"
    category_url = f"{CATEGORIES}/{product['category_id']}"
    supplier_url = f"{SUPPLIERS}/{product['preferred_supplier_id']}"
    with write_transaction(catalog.database) as conn:
        lock_product_history(conn, product["id"])
    category = await catalog.owner.patch(
        category_url, headers=catalog.owner_csrf, json={"name": " Pantry "},
    )
    _status(category, 200)
    if category.json() != {"id": product["category_id"], "name": "Pantry"}:
        pytest.fail("Renaming must preserve the category ID.")
    supplier = await catalog.owner.patch(
        supplier_url, headers=catalog.owner_csrf, json={"contact": "Updated"},
    )
    _status(supplier, 200)
    if (supplier.json()["id"], supplier.json()["contact"]) != (
        product["preferred_supplier_id"], "Updated",
    ):
        pytest.fail("Editing supplier details must preserve the supplier ID.")
    for update in ({"sku": "NEW"}, {"expiry_tracked": False}, {"unit": "kg"}):
        _status(await catalog.owner.patch(
            product_url, headers=catalog.owner_csrf, json=update,
        ), 409)
    edits = {"name": "Coffee", "active": False}
    _status(await catalog.owner.patch(
        product_url, headers=catalog.owner_csrf, json=edits,
    ), 200)
    saved = await catalog.owner.get(product_url)
    _status(saved, 200)
    expected = product | edits | {"category_name": "Pantry"}
    if saved.json() != expected or (
        product["purchase_price"], product["selling_price"],
    ) != (
        "12.345", "18.2534567890123456",
    ):
        pytest.fail("Editing must preserve the links and exact stored cost.")
    purchases = await catalog.owner.get(f"{supplier_url}/purchases")
    _status(purchases, 200)
    if purchases.json() != []:
        pytest.fail("A preferred supplier is not evidence of a receipt.")


@pytest.mark.asyncio
async def test_catalog_staff_projection(catalog: CatalogScenario) -> None:
    """Verify least-data search and detail, even for a backup approver.

    Run fc6a782f12c5436f876fbcaf1fc9009e, TASK-002, AC-003.
    """
    product = catalog.product
    product_url = f"{PRODUCTS}/{product['id']}"
    supplier_url = f"{SUPPLIERS}/{product['preferred_supplier_id']}"
    allowed = {
        key: product[key] for key in (
            "id", "sku", "name", "category_id", "unit", "expiry_tracked",
            "active",
        )
    }
    listing = await catalog.staff.get(PRODUCTS, params={
        "q": "café", "category_id": product["category_id"], "active": True,
    })
    detail = await catalog.staff.get(product_url)
    _status(listing, 200)
    _status(detail, 200)
    if listing.json() != [allowed] or detail.json() != allowed:
        pytest.fail("Staff should see only the product picker fields.")
    restricted = await catalog.staff.get(PRODUCTS, params={
        "q": "Owner catalog notes",
    })
    _status(restricted, 200)
    if restricted.json() != []:
        pytest.fail("Search must not match owner-only metadata.")
    _status(await catalog.staff.get(SUPPLIERS), 403)
    _status(await catalog.staff.get(f"{supplier_url}/purchases"), 403)
    _status(await catalog.staff.patch(
        product_url, headers=catalog.staff_csrf, json={"active": False},
    ), 403)
