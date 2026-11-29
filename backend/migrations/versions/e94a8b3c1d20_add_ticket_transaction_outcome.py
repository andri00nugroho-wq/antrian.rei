"""add ticket transaction_outcome

Revision ID: e94a8b3c1d20
Revises: b7e4a9c21d63
Create Date: 2026-11-28 21:35:00.000000

"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "e94a8b3c1d20"
down_revision: str | None = "b7e4a9c21d63"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("tickets", sa.Column("transaction_outcome", sa.String(length=32), nullable=True))


def downgrade() -> None:
    op.drop_column("tickets", "transaction_outcome")
