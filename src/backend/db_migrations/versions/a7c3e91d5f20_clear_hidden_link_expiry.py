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
    # Only the hidden default: a date set by hand in the database stays.
    op.execute(
        """
        UPDATE recruitment_links SET expires_at = NULL
        WHERE expires_at BETWEEN created_at + interval '89 days'
                             AND created_at + interval '91 days'
        """
    )


def downgrade() -> None:
    """No-op: the dates are gone, and restoring them would kill live links."""
