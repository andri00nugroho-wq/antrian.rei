"""add queue concurrency indexes

Revision ID: b41c2e7a9d10
Revises: 17fc6cc70a22
Create Date: 2026-11-26 11:20:00
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "b41c2e7a9d10"
down_revision: str | None = "17fc6cc70a22"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        """
        UPDATE qr_tokens
        SET used_at = CURRENT_TIMESTAMP
        WHERE used_at IS NULL
          AND id NOT IN (
              SELECT DISTINCT ON (kiosk_id) id
              FROM qr_tokens
              WHERE used_at IS NULL
              ORDER BY kiosk_id, created_at DESC, id DESC
          )
        """
    )
    op.create_index(
        "uq_tickets_active_counter",
        "tickets",
        ["counter_id"],
        unique=True,
        postgresql_where=sa.text("status IN ('called', 'serving') AND counter_id IS NOT NULL"),
    )
    op.create_index(
        "uq_qr_tokens_active_kiosk",
        "qr_tokens",
        ["kiosk_id"],
        unique=True,
        postgresql_where=sa.text("used_at IS NULL"),
    )


def downgrade() -> None:
    op.drop_index("uq_qr_tokens_active_kiosk", table_name="qr_tokens")
    op.drop_index("uq_tickets_active_counter", table_name="tickets")
