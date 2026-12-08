"""Add the account, session, backup designation, and audit schema."""

from pathlib import Path

from alembic import op

revision = "20261208_identity"
down_revision = "20261208_baseline"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Apply static SQL without committing the outer migration transaction."""
    source = Path(__file__).resolve().parents[1] / "001_identity.sql"
    connection = op.get_bind()
    for statement in source.read_text(encoding="utf-8").split(";"):
        if statement.strip():
            connection.exec_driver_sql(statement)


def downgrade() -> None:
    """Remove identity tables in foreign-key order."""
    op.drop_table("identity_audit")
    op.drop_table("backup_designation")
    op.drop_table("identity_session")
    op.drop_table("user_account")
