"""Clear the 90-day expiry every recruitment link was given without saying so.

Revision ID: a7c3e91d5f20
Revises: b839ce2f641a
"""

from alembic import op

revision = "a7c3e91d5f20"
down_revision = "b839ce2f641a"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Every date: links no longer expire, and no screen shows or edits this one.
    op.execute(
        "UPDATE recruitment_links SET expires_at = NULL WHERE expires_at IS NOT NULL"
    )


def downgrade() -> None:
    """No-op: the dates are gone, and restoring them would kill live links."""
