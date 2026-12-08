"""Maintain supplier identities and expose owner-only purchase history."""

from datetime import datetime
from decimal import Decimal
from sqlite3 import Connection, Row
from typing import Self

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field, model_validator

from api.auth import Auth, CurrentUser
from api.catalog import CatalogInput, CatalogOwner, Nonblank, RecordId
from db.connection import read_snapshot, write_transaction
from domain.costs import decimal_string

router = APIRouter(prefix="/api/v1/suppliers", tags=["Suppliers"])


class SupplierWrite(CatalogInput):
    """Accept supplier metadata independently of receipt history."""

    name: Nonblank
    contact: str = Field(default="", max_length=500)
    address: str = Field(default="", max_length=1000)


class SupplierEdit(CatalogInput):
    """Patch the supplied supplier fields without changing the ID."""

    name: Nonblank | None = None
    contact: str | None = Field(default=None, max_length=500)
    address: str | None = Field(default=None, max_length=1000)

    @model_validator(mode="after")
    def validate_updates(self) -> Self:
        """Reject empty patches and explicit nulls."""
        if not self.model_fields_set or any(
            getattr(self, field) is None for field in self.model_fields_set
        ):
            raise ValueError("Supply at least one valid supplier field.")
        return self


class SupplierOption(BaseModel):
    """Expose only the data needed to select a receipt supplier."""

    id: int
    name: str


class SupplierView(SupplierOption):
    """Expose the owner's supplier contact record."""

    contact: str
    address: str


class SupplierPurchase(BaseModel):
    """Describe one posted receipt line from the supplier-ledger join."""

    sku: str
    batch: str | None
    quantity: Decimal
    unit_cost: Decimal
    posted_at: datetime
    reference: str | None


def _supplier(conn: Connection, id: int) -> Row:
    row = conn.execute(
        "SELECT id, name, contact, address FROM supplier WHERE id = ?", (id,),
    ).fetchone()
    if row is None:
        raise HTTPException(status_code=404)
    return row


@router.get("", response_model=list[SupplierView])
def list_suppliers(_owner: CatalogOwner, auth: Auth) -> list[SupplierView]:
    """List the supplier directory for owners only."""
    with read_snapshot(auth.database) as conn:
        rows = conn.execute(
            "SELECT id, name, contact, address FROM supplier "
            "ORDER BY name COLLATE NOCASE, id",
        )
        return [SupplierView.model_validate(dict(row)) for row in rows]


@router.get("/options", response_model=list[SupplierOption])
def list_supplier_options(
    _current: CurrentUser, auth: Auth,
) -> list[SupplierOption]:
    """Allow staff to choose a supplier without seeing private details."""
    with read_snapshot(auth.database) as conn:
        rows = conn.execute(
            "SELECT id, name FROM supplier ORDER BY name COLLATE NOCASE, id",
        )
        return [SupplierOption.model_validate(dict(row)) for row in rows]


@router.post("", status_code=201, response_model=SupplierView)
def add_supplier(
    payload: SupplierWrite, _owner: CatalogOwner, auth: Auth,
) -> SupplierView:
    """Create a supplier independently of product or receipt links."""
    with write_transaction(auth.database) as conn:
        row = conn.execute(
            "INSERT INTO supplier (name, contact, address) "
            "VALUES (:name, :contact, :address) "
            "RETURNING id, name, contact, address",
            payload.model_dump(),
        ).fetchone()
        return SupplierView.model_validate(dict(row))


@router.patch("/{id}", response_model=SupplierView)
def patch_supplier(
    id: RecordId, payload: SupplierEdit, _owner: CatalogOwner, auth: Auth,
) -> SupplierView:
    """Update supplier metadata in place so all foreign keys remain valid."""
    with write_transaction(auth.database) as conn:
        values = dict(_supplier(conn, id)) | payload.model_dump(
            exclude_unset=True,
        )
        row = conn.execute(
            "UPDATE supplier SET name = :name, contact = :contact, "
            "address = :address WHERE id = :id "
            "RETURNING id, name, contact, address",
            values,
        ).fetchone()
        return SupplierView.model_validate(dict(row))


@router.get("/{id}/purchases", response_model=list[SupplierPurchase])
def list_purchases(
    id: RecordId, _owner: CatalogOwner, auth: Auth,
) -> list[SupplierPurchase]:
    """Return posted receipts linked directly to this supplier."""
    with read_snapshot(auth.database) as conn:
        _supplier(conn, id)
        rows = conn.execute(
            """SELECT product.sku, scope.normalized_batch_code AS batch,
                      movement.quantity_delta, movement.unit_cost,
                      movement.posted_at,
                      COALESCE(movement.source_ref, movement.id) AS reference
               FROM stock_movement AS movement
               JOIN stock_scope AS scope ON scope.id = movement.scope_id
               JOIN product ON product.id = scope.product_id
               WHERE movement.supplier_id = ? AND movement.type = 'receipt'
               ORDER BY movement.posted_at DESC, movement.sequence DESC""",
            (id,),
        )
        return [SupplierPurchase.model_validate(dict(row) | {
            "quantity": decimal_string(row["quantity_delta"]),
            "unit_cost": decimal_string(row["unit_cost"]),
        }) for row in rows]
