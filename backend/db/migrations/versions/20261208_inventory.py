"""Install the stock ledger, count locks, and store policy."""

from pathlib import Path
from sqlite3 import complete_statement

from alembic import op

revision = "20261208_inventory"
down_revision = "20261208_catalog"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Apply complete SQL statements without committing the migration."""
    source = Path(__file__).resolve().parents[1] / "003_inventory.sql"
    connection = op.get_bind()
    statement = ""
    for line in source.read_text(encoding="utf-8").splitlines(keepends=True):
        statement += line
        if complete_statement(statement):
            connection.exec_driver_sql(statement)
            statement = ""
    if statement.strip():
        raise ValueError("Incomplete inventory migration statement.")


def downgrade() -> None:
    """Remove inventory objects in foreign-key order."""
    op.execute("DROP VIEW stock_movement_detail")
    for table in (
        "store_policy", "store_policy_verification", "store_policy_revision",
        "stock_request", "stock_allocation", "stock_layer", "stock_movement",
        "stock_count", "stock_scope", "stock_product_history_lock",
    ):
        op.drop_table(table)
