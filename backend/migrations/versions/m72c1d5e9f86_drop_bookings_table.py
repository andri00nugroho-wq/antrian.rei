"""drop unused bookings table

Revision ID: m72c1d5e9f86
Revises: l61b0c4d8e75
Create Date: 2026-12-10 10:25:00.000000
"""

import sqlalchemy as sa
from alembic import op

revision = "m72c1d5e9f86"
down_revision = "l61b0c4d8e75"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("DROP TABLE IF EXISTS bookings")


def downgrade() -> None:
    op.create_table(
        "bookings",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("branch_id", sa.Uuid(), nullable=False),
        sa.Column("service_id", sa.Uuid(), nullable=False),
        sa.Column("customer_name", sa.String(length=120), nullable=False),
        sa.Column("phone", sa.String(length=32), nullable=False),
        sa.Column("booking_date", sa.Date(), nullable=False),
        sa.Column("booking_time", sa.Time(), nullable=False),
        sa.Column(
            "status",
            sa.Enum("scheduled", "confirmed", "cancelled", "completed", name="bookingstatus", native_enum=False),
            nullable=False,
        ),
        sa.Column("ticket_id", sa.Uuid(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.ForeignKeyConstraint(["branch_id"], ["branches.id"], ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["service_id"], ["services.id"], ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["ticket_id"], ["tickets.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("branch_id", "service_id", "booking_date", "booking_time", "phone", name="uq_booking_slot_phone"),
    )
    op.create_index("ix_bookings_branch_id", "bookings", ["branch_id"])
    op.create_index("ix_bookings_phone", "bookings", ["phone"])
    op.create_index("ix_bookings_booking_date", "bookings", ["booking_date"])
    op.create_index("ix_bookings_date_status", "bookings", ["booking_date", "status"])
    op.create_index("ix_bookings_branch_date_status", "bookings", ["branch_id", "booking_date", "status"])
