"""Add the persistent product, category, and supplier catalog."""

from pathlib import Path

from alembic import op

revision = "20261208_catalog"
down_revision = "20261208_identity"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Apply the SQL in the enclosing migration transaction."""
    source = Path(__file__).resolve().parents[1] / "002_catalog.sql"
    connection = op.get_bind()
    for statement in source.read_text(encoding="utf-8").split(";"):
        if statement.strip():
            connection.exec_driver_sql(statement)


def downgrade() -> None:
    """Remove catalog tables in foreign-key order."""
    op.drop_table("product_history_lock")
    op.drop_table("product")
    op.drop_table("supplier")
    op.drop_table("category")
