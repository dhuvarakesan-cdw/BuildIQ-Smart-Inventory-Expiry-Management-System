"""Maintain the catalog and expose a restricted staff product picker."""

from decimal import Decimal
from sqlite3 import Connection, Row
from typing import Annotated, Self

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    StringConstraints,
    model_validator,
)

from api.auth import Auth, CurrentUser
from api.errors import ApiError, ErrorBody
from db.connection import read_snapshot, write_transaction
from domain.auth import PermissionDenied, SessionView
from domain.costs import InvalidAmount, scaled

router = APIRouter(prefix="/api/v1", tags=["Catalog"])
Nonblank = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)
]
RecordId = Annotated[int, Field(gt=0, le=2**63 - 1)]
ReferenceId = Annotated[RecordId, Field(strict=True)]
ExactNumber = Annotated[
    Decimal, Field(ge=0, max_digits=18, allow_inf_nan=False)
]


def require_catalog_owner(current: CurrentUser) -> SessionView:
    """Allow catalog administration only for an authenticated owner."""
    if current.user.role != "owner":
        raise PermissionDenied
    return current


CatalogOwner = Annotated[SessionView, Depends(require_catalog_owner)]


class CatalogInput(BaseModel):
    """Reject unknown fields, including immutable IDs on writes."""

    model_config = ConfigDict(extra="forbid")


class CategoryWrite(CatalogInput):
    """Accept the name for a new or renamed category."""

    name: Nonblank


class CategoryView(BaseModel):
    """Represent a persisted category."""

    id: int
    name: str


class ProductWrite(CatalogInput):
    """Accept product metadata and nonnegative exact decimal amounts."""

    sku: Nonblank
    name: Nonblank
    category_id: ReferenceId
    description: str = Field(default="", max_length=4000)
    unit: Nonblank
    min_stock: ExactNumber
    purchase_price: ExactNumber
    selling_price: ExactNumber
    expiry_tracked: StrictBool
    active: StrictBool = True
    preferred_supplier_id: ReferenceId | None = None


class ProductEdit(CatalogInput):
    """Patch only supplied fields; the preferred supplier can be cleared."""

    sku: Nonblank | None = None
    name: Nonblank | None = None
    category_id: ReferenceId | None = None
    description: str | None = Field(default=None, max_length=4000)
    unit: Nonblank | None = None
    min_stock: ExactNumber | None = None
    purchase_price: ExactNumber | None = None
    selling_price: ExactNumber | None = None
    expiry_tracked: StrictBool | None = None
    active: StrictBool | None = None
    preferred_supplier_id: ReferenceId | None = None

    @model_validator(mode="after")
    def validate_updates(self) -> Self:
        """Reject empty patches and nulls for mandatory fields."""
        if not self.model_fields_set or any(
            getattr(self, field) is None
            for field in self.model_fields_set - {"preferred_supplier_id"}
        ):
            raise ValueError("Supply at least one valid product field.")
        return self


class ProductPicker(BaseModel):
    """Expose only what staff need to identify an inventory item."""

    id: int
    sku: str
    name: str
    category_id: int
    unit: str
    expiry_tracked: bool
    active: bool


class ProductDetail(ProductPicker):
    """Expose the owner's full catalog record, with decimals as strings."""

    description: str
    min_stock: Decimal
    purchase_price: Decimal
    selling_price: Decimal
    preferred_supplier_id: int | None
    category_name: str
    preferred_supplier_name: str | None


ProductView = ProductDetail | ProductPicker
HISTORY_LOCKED_FIELDS = ("sku", "unit", "expiry_tracked")
_OWNER_PRODUCT_QUERY = """
    SELECT product.*, category.name AS category_name,
           supplier.name AS preferred_supplier_name
    FROM product
    JOIN category ON category.id = product.category_id
    LEFT JOIN supplier ON supplier.id = product.preferred_supplier_id
"""
_PICKER_PRODUCT_QUERY = """
    SELECT id, sku, name, category_id, unit, expiry_tracked, active
    FROM product
"""


def _field_error(
    status: int, code: str, field: str, message: str,
) -> ApiError:
    return ApiError(status, ErrorBody(
        code=code, message=message, field_errors={field: [message]},
    ))


def _project(row: Row, *, owner: bool) -> ProductView:
    model = ProductDetail if owner else ProductPicker
    return model.model_validate(dict(row))


def _product(conn: Connection, id: int, *, owner: bool) -> Row:
    selection = _OWNER_PRODUCT_QUERY if owner else _PICKER_PRODUCT_QUERY
    row = conn.execute(selection + "WHERE product.id = ?", (id,)).fetchone()
    if row is None:
        raise HTTPException(status_code=404)
    return row


def _validate_product(
    conn: Connection, data: ProductWrite, id: int | None = None,
) -> None:
    if conn.execute(
        "SELECT 1 FROM category WHERE id = ?", (data.category_id,),
    ).fetchone() is None:
        raise _field_error(
            422, "invalid_reference", "category_id", "Category not found.",
        )
    if data.preferred_supplier_id is not None and conn.execute(
        "SELECT 1 FROM supplier WHERE id = ?", (data.preferred_supplier_id,),
    ).fetchone() is None:
        raise _field_error(
            422, "invalid_reference", "preferred_supplier_id",
            "Preferred supplier not found.",
        )
    duplicate = conn.execute(
        "SELECT id FROM product WHERE sku_key = ?", (data.sku.casefold(),),
    ).fetchone()
    if duplicate is not None and duplicate["id"] != id:
        raise _field_error(409, "duplicate_sku", "sku", "SKU already exists.")


def _stored_values(data: ProductWrite) -> dict[str, str | int | None]:
    values = data.model_dump()
    for field in ("min_stock", "purchase_price", "selling_price"):
        value = getattr(data, field)
        values[field] = format(value.normalize(), "f") if value else "0"
    return values | {
        "sku_key": data.sku.casefold(), "name_key": data.name.casefold(),
    }


def _validate_purchase_price(price: Decimal) -> None:
    try:
        scaled(price)
    except InvalidAmount as error:
        raise _field_error(
            422, "invalid_input", "purchase_price", str(error),
        ) from error


def _check_history_lock(
    conn: Connection, existing: Row, updates: dict[str, object],
) -> None:
    changed = [
        field for field in HISTORY_LOCKED_FIELDS
        if field in updates and updates[field] != existing[field]
    ]
    if changed and conn.execute(
        "SELECT 1 FROM product_history_lock WHERE product_id = :product_id "
        "UNION ALL SELECT 1 FROM stock_product_history_lock "
        "WHERE product_id = :product_id LIMIT 1",
        {"product_id": existing["id"]},
    ).fetchone():
        message = "This field cannot change after inventory history exists."
        raise ApiError(409, ErrorBody(
            code="product_history_locked", message=message,
            field_errors={field: [message] for field in changed},
        ))


def lock_product_history(conn: Connection, product_id: int) -> None:
    """Latch scope metadata in the transaction that records ledger history."""
    conn.execute(
        "INSERT INTO product_history_lock (product_id) VALUES (?) "
        "ON CONFLICT (product_id) DO NOTHING",
        (product_id,),
    )


@router.get("/products", response_model=list[ProductView])
def list_products(
    current: CurrentUser,
    auth: Auth,
    q: Annotated[str, Query(max_length=160)] = "",
    category_id: RecordId | None = None,
    active: bool | None = None,
) -> list[ProductView]:
    """Search SKU and name, optionally filtering by category and status."""
    owner = current.user.role == "owner"
    term = q.strip().casefold()
    selection = _OWNER_PRODUCT_QUERY if owner else _PICKER_PRODUCT_QUERY
    filters = (
        "WHERE (instr(product.sku_key, :term) > 0 "
        "OR instr(product.name_key, :term) > 0) "
        "AND (:category IS NULL OR product.category_id = :category) "
        "AND (:active IS NULL OR product.active = :active) "
        "ORDER BY product.name_key, product.id"
    )
    with read_snapshot(auth.database) as conn:
        rows = conn.execute(
            selection + filters,
            {"term": term, "category": category_id, "active": active},
        )
        return [_project(row, owner=owner) for row in rows]


@router.get("/products/{id}", response_model=ProductView)
def get_product(id: RecordId, current: CurrentUser, auth: Auth) -> ProductView:
    """Return the role-appropriate representation of a stable product ID."""
    owner = current.user.role == "owner"
    with read_snapshot(auth.database) as conn:
        return _project(_product(conn, id, owner=owner), owner=owner)


@router.post("/products", status_code=201, response_model=ProductDetail)
def add_product(
    payload: ProductWrite, _owner: CatalogOwner, auth: Auth,
) -> ProductDetail:
    """Link a new product to an existing category and optional supplier."""
    _validate_purchase_price(payload.purchase_price)
    with write_transaction(auth.database) as conn:
        _validate_product(conn, payload)
        row = conn.execute(
            "INSERT INTO product (sku, sku_key, name, name_key, category_id, "
            "description, unit, min_stock, purchase_price, selling_price, "
            "expiry_tracked, active, preferred_supplier_id) "
            "VALUES (:sku, :sku_key, :name, :name_key, :category_id, "
            ":description, :unit, :min_stock, :purchase_price, "
            ":selling_price, "
            ":expiry_tracked, :active, :preferred_supplier_id) RETURNING id",
            _stored_values(payload),
        ).fetchone()
        return ProductDetail.model_validate(dict(
            _product(conn, row["id"], owner=True),
        ))


@router.patch("/products/{id}", response_model=ProductDetail)
def patch_product(
    id: RecordId, payload: ProductEdit, _owner: CatalogOwner, auth: Auth,
) -> ProductDetail:
    """Edit in place, including deactivation without deleting history."""
    if payload.purchase_price is not None:
        _validate_purchase_price(payload.purchase_price)
    with write_transaction(auth.database) as conn:
        existing = _product(conn, id, owner=True)
        updates = payload.model_dump(exclude_unset=True)
        _check_history_lock(conn, existing, updates)
        current = ProductDetail.model_validate(dict(existing)).model_dump(
            exclude={"id", "category_name", "preferred_supplier_name"},
        )
        merged = ProductWrite.model_validate(current | updates)
        _validate_product(conn, merged, id)
        conn.execute(
            "UPDATE product SET sku = :sku, sku_key = :sku_key, name = :name, "
            "name_key = :name_key, category_id = :category_id, "
            "description = :description, unit = :unit, "
            "min_stock = :min_stock, purchase_price = :purchase_price, "
            "selling_price = :selling_price, "
            "expiry_tracked = :expiry_tracked, active = :active, "
            "preferred_supplier_id = :preferred_supplier_id WHERE id = :id",
            _stored_values(merged) | {"id": id},
        )
        return ProductDetail.model_validate(dict(
            _product(conn, id, owner=True),
        ))


def _save_category(
    conn: Connection, payload: CategoryWrite, id: int | None = None,
) -> CategoryView:
    if id is not None and conn.execute(
        "SELECT 1 FROM category WHERE id = ?", (id,),
    ).fetchone() is None:
        raise HTTPException(status_code=404)
    key = payload.name.casefold()
    duplicate = conn.execute(
        "SELECT id FROM category WHERE name_key = ?", (key,),
    ).fetchone()
    if duplicate is not None and duplicate["id"] != id:
        raise _field_error(
            409, "duplicate_category", "name", "Category name already exists.",
        )
    if id is None:
        row = conn.execute(
            "INSERT INTO category (name, name_key) VALUES (?, ?) "
            "RETURNING id, name", (payload.name, key),
        ).fetchone()
    else:
        row = conn.execute(
            "UPDATE category SET name = ?, name_key = ? WHERE id = ? "
            "RETURNING id, name", (payload.name, key, id),
        ).fetchone()
    return CategoryView.model_validate(dict(row))


@router.get("/categories", response_model=list[CategoryView])
def list_categories(_current: CurrentUser, auth: Auth) -> list[CategoryView]:
    """List category names and IDs for product filters."""
    with read_snapshot(auth.database) as conn:
        rows = conn.execute("SELECT id, name FROM category ORDER BY name_key")
        return [CategoryView.model_validate(dict(row)) for row in rows]


@router.post("/categories", status_code=201, response_model=CategoryView)
def add_category(
    payload: CategoryWrite, _owner: CatalogOwner, auth: Auth,
) -> CategoryView:
    """Create a category with a case-insensitively unique name."""
    with write_transaction(auth.database) as conn:
        return _save_category(conn, payload)


@router.patch("/categories/{id}", response_model=CategoryView)
def patch_category(
    id: RecordId, payload: CategoryWrite, _owner: CatalogOwner, auth: Auth,
) -> CategoryView:
    """Rename a category without changing its product links."""
    with write_transaction(auth.database) as conn:
        return _save_category(conn, payload, id)
