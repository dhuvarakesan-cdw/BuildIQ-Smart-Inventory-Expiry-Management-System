"""Read reconciliation history from the stock ledger and count records."""

from collections.abc import Iterator
from sqlite3 import Connection

from domain.costs import decimal_string
from domain.stock import Response


def count_history(conn: Connection) -> Iterator[Response]:
    """Project submitted counts, decisions, and any posted adjustment."""
    rows = conn.execute(
        """SELECT count.id, scope.product_id, product.sku,
                  product.name AS product_name,
                  CASE WHEN product.expiry_tracked THEN scope.id END
                      AS batch_id,
                  scope.normalized_batch_code AS batch_code,
                  scope.printed_expiry_date AS expiry_date,
                  count.recorded_quantity, count.observed_quantity,
                  count.actor_id, actor.display_name AS actor_name,
                  count.submitted_at, count.decision, count.decided_by,
                  reviewer.display_name AS decided_by_name, count.decided_at,
                  movement.id AS movement_id
           FROM stock_count AS count
           JOIN stock_scope AS scope ON scope.id = count.scope_id
           JOIN product ON product.id = scope.product_id
           JOIN user_account AS actor ON actor.id = count.actor_id
           LEFT JOIN user_account AS reviewer ON reviewer.id = count.decided_by
           LEFT JOIN stock_movement AS movement ON movement.count_id = count.id
           ORDER BY count.submitted_at DESC, count.id DESC""",
    )
    for row in rows:
        recorded = row["recorded_quantity"]
        observed = row["observed_quantity"]
        yield dict(row) | {
            "recorded_quantity": decimal_string(recorded),
            "observed_quantity": decimal_string(observed),
            "variance": decimal_string(observed - recorded),
            "status": row["decision"] or "pending",
        }
