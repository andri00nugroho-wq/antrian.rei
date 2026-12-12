"""drop staff_directory table since staff directory now uses API + Redis cache"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "o94e3f7a1b02"
down_revision: str | None = "n83d2e6f0a97"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("DROP TABLE IF EXISTS staff_directory CASCADE")


def downgrade() -> None:
    op.create_table(
        "staff_directory",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("nip", sa.String(length=64), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("region", sa.String(length=32), server_default="jawa", nullable=False),
        sa.Column("branch_label", sa.String(length=120), server_default="", nullable=False),
        sa.Column("company", sa.String(length=160), server_default="", nullable=False),
        sa.Column("sub_division", sa.String(length=160), server_default="", nullable=False),
        sa.Column("position", sa.String(length=160), server_default="", nullable=False),
        sa.Column("employment_status", sa.String(length=80), server_default="", nullable=False),
        sa.Column("phone", sa.String(length=32), server_default="", nullable=False),
        sa.Column("email", sa.String(length=255), server_default="", nullable=False),
        sa.Column("synced_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.PrimaryKeyConstraint("id", name="pk_staff_directory"),
    )
    op.create_index("ix_staff_directory_nip", "staff_directory", ["nip"], unique=True)
    op.create_index("ix_staff_directory_region", "staff_directory", ["region"], unique=False)
    op.create_index("ix_staff_directory_branch_label", "staff_directory", ["branch_label"], unique=False)
    op.create_index("ix_staff_directory_email", "staff_directory", ["email"], unique=False)
