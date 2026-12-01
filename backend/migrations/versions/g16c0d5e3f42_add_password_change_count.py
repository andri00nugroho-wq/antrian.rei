"""add password_change_count to users

Revision ID: g16c0d5e3f42
Revises: f05b9c4d2e31
Create Date: 2026-12-01 20:48:00.000000

"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "g16c0d5e3f42"
down_revision: str | None = "f05b9c4d2e31"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "users",
        sa.Column("password_change_count", sa.Integer(), nullable=False, server_default="0"),
    )


def downgrade() -> None:
    op.drop_column("users", "password_change_count")
