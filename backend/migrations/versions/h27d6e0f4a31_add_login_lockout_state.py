"""add persistent login lockout state to users

Revision ID: h27d6e0f4a31
Revises: g16c0d5e3f42
Create Date: 2026-12-02 15:25:00.000000

"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "h27d6e0f4a31"
down_revision: str | None = "g16c0d5e3f42"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("users", sa.Column("login_failed_attempts", sa.Integer(), nullable=False, server_default="0"))
    op.add_column("users", sa.Column("login_locked_until", sa.DateTime(timezone=True), nullable=True))
    op.add_column("users", sa.Column("login_blocked", sa.Boolean(), nullable=False, server_default=sa.false()))


def downgrade() -> None:
    op.drop_column("users", "login_blocked")
    op.drop_column("users", "login_locked_until")
    op.drop_column("users", "login_failed_attempts")
