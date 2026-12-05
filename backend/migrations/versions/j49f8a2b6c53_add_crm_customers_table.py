"""add crm_customers table

Revision ID: j49f8a2b6c53
Revises: i38e7f1a5b42
Create Date: 2026-12-05 11:16:00.000000

"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "j49f8a2b6c53"
down_revision: str | None = "i38e7f1a5b42"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "crm_customers",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("crm_id", sa.BigInteger(), nullable=False),
        sa.Column("name", sa.String(length=180), nullable=False),
        sa.Column("phone", sa.String(length=32), nullable=True),
        sa.Column("phone_normalized", sa.String(length=24), nullable=True),
        sa.Column("email", sa.String(length=255), nullable=True),
        sa.Column("gender", sa.String(length=32), nullable=True),
        sa.Column("religion", sa.String(length=64), nullable=True),
        sa.Column("birth_date", sa.Date(), nullable=True),
        sa.Column("is_google_maps_reviewed", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("crm_created_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("synced_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("crm_id", name="uq_crm_customers_crm_id"),
    )
    op.create_index("ix_crm_customers_crm_id", "crm_customers", ["crm_id"], unique=True)
    op.create_index("ix_crm_customers_name", "crm_customers", ["name"], unique=False)
    op.create_index("ix_crm_customers_phone", "crm_customers", ["phone"], unique=False)
    op.create_index("ix_crm_customers_phone_normalized", "crm_customers", ["phone_normalized"], unique=False)
    op.create_index("ix_crm_customers_email", "crm_customers", ["email"], unique=False)


def downgrade() -> None:
    op.drop_index("ix_crm_customers_email", table_name="crm_customers")
    op.drop_index("ix_crm_customers_phone_normalized", table_name="crm_customers")
    op.drop_index("ix_crm_customers_phone", table_name="crm_customers")
    op.drop_index("ix_crm_customers_name", table_name="crm_customers")
    op.drop_index("ix_crm_customers_crm_id", table_name="crm_customers")
    op.drop_table("crm_customers")
