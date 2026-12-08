"""Establish the schema version before adding business tables."""

revision = "20261208_baseline"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Record the baseline revision without creating domain tables."""


def downgrade() -> None:
    """Remove the baseline revision without changing domain tables."""
