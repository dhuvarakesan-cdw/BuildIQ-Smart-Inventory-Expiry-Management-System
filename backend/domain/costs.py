"""Represent stock quantities and cost basis without binary floats."""

import re
from decimal import Context, Decimal, localcontext
from sqlite3 import Connection

SCALE = 1000
MAX_SCALED = 999_999_999_999_999
_LIMIT = Decimal("999999999999.999")
_DECIMAL = re.compile(r"[+-]?[0-9]+(?:\.[0-9]+)?")
Exact = str | int | Decimal


class InvalidAmount(ValueError):
    """Reject an amount outside the prototype's exact representation."""


class MissingCostBasis(InvalidAmount):
    """Report that neither a recorded nor a usable fallback cost exists."""


def scaled(value: Exact, *, signed: bool = False) -> int:
    """Convert an exact amount, rejecting rounding and out-of-range input."""
    if isinstance(value, str) and _DECIMAL.fullmatch(value):
        amount = Decimal(value)
    elif type(value) is int or isinstance(value, Decimal):
        amount = Decimal(value)
    else:
        raise InvalidAmount("Expected an exact decimal amount.")
    if not amount.is_finite() or not -_LIMIT <= amount <= _LIMIT:
        raise InvalidAmount("Amount is out of range.")
    if not signed and amount < 0:
        raise InvalidAmount("Amount cannot be negative.")
    with localcontext(Context(prec=32)):
        quantized = amount.quantize(Decimal("0.001"))
        if quantized != amount:
            raise InvalidAmount("Amount exceeds three decimal places.")
        return int(quantized * SCALE)


def decimal_string(scaled_amount: int, *, places: int = 3) -> str:
    """Serialize a scaled integer without rounding or exponent notation."""
    whole, fraction = divmod(abs(scaled_amount), 10**places)
    prefix = "-" if scaled_amount < 0 else ""
    if not fraction:
        return f"{prefix}{whole}"
    return f"{prefix}{whole}.{fraction:0{places}d}".rstrip("0")


def resolve_unit_cost(
    movement_type: str, recorded_cost: int | None, purchase_price: Exact,
) -> int:
    """Capture recorded cost or the prototype fallback at posting time."""
    if recorded_cost is not None:
        return recorded_cost
    if movement_type in {"opening", "count_variance"}:
        try:
            return scaled(purchase_price)
        except InvalidAmount as error:
            raise MissingCostBasis("Unusable purchase price.") from error
    raise MissingCostBasis("A receipt requires a recorded unit cost.")


def on_hand_value(conn: Connection, *, product_id: int | None = None) -> str:
    """Value remaining layers, including expired and count-locked stock."""
    rows = conn.execute(
        """SELECT layer.remaining_quantity, movement.unit_cost
           FROM stock_layer AS layer
           JOIN stock_movement AS movement
             ON movement.sequence = layer.source_sequence
           WHERE layer.remaining_quantity > 0
             AND (? IS NULL OR movement.scope_id IN (
                 SELECT id FROM stock_scope WHERE product_id = ?
             ))""",
        (product_id, product_id),
    )
    total = 0
    for remaining, unit_cost in rows:
        if unit_cost is None:
            raise MissingCostBasis("A remaining layer has no cost basis.")
        total += remaining * unit_cost
    return decimal_string(total, places=6)
