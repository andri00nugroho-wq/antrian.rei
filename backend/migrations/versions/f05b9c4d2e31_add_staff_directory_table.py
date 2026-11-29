"""add staff_directory table

Revision ID: f05b9c4d2e31
Revises: e94a8b3c1d20
Create Date: 2026-11-29 00:04:30.000000

"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "f05b9c4d2e31"
down_revision: str | None = "e94a8b3c1d20"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "staff_directory",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("nip", sa.String(length=64), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("branch_label", sa.String(length=120), nullable=False, server_default=""),
        sa.Column("company", sa.String(length=160), nullable=False, server_default=""),
        sa.Column("sub_division", sa.String(length=160), nullable=False, server_default=""),
        sa.Column("position", sa.String(length=160), nullable=False, server_default=""),
        sa.Column("employment_status", sa.String(length=80), nullable=False, server_default=""),
        sa.Column("phone", sa.String(length=32), nullable=False, server_default=""),
        sa.Column("email", sa.String(length=255), nullable=False, server_default=""),
        sa.Column("synced_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("nip", name="uq_staff_directory_nip"),
    )
    op.create_index("ix_staff_directory_nip", "staff_directory", ["nip"], unique=True)
    op.create_index("ix_staff_directory_branch_label", "staff_directory", ["branch_label"], unique=False)
    op.create_index("ix_staff_directory_email", "staff_directory", ["email"], unique=False)


def downgrade() -> None:
    op.drop_index("ix_staff_directory_email", table_name="staff_directory")
    op.drop_index("ix_staff_directory_branch_label", table_name="staff_directory")
    op.drop_index("ix_staff_directory_nip", table_name="staff_directory")
    op.drop_table("staff_directory")
