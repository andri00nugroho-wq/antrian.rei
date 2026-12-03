"""add gold_price_snapshots table

Revision ID: i38e7f1a5b42
Revises: h27d6e0f4a31
Create Date: 2026-12-03 23:42:00.000000

"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "i38e7f1a5b42"
down_revision: str | None = "h27d6e0f4a31"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "gold_price_snapshots",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("price_date", sa.Date(), nullable=False),
        sa.Column("source_updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("payload", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("price_date", name="uq_gold_price_snapshots_date"),
    )
    op.create_index("ix_gold_price_snapshots_price_date", "gold_price_snapshots", ["price_date"], unique=True)


def downgrade() -> None:
    op.drop_index("ix_gold_price_snapshots_price_date", table_name="gold_price_snapshots")
    op.drop_table("gold_price_snapshots")
