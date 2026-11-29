"""add branch isolation and superadmin role

Revision ID: d83f7c2a9e10
Revises: c52d8f9e1b22
Create Date: 2026-11-27 09:00:00
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "d83f7c2a9e10"
down_revision: str | None = "c52d8f9e1b22"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

DEFAULT_BRANCH_ID = "00000000-0000-0000-0000-000000000001"


def upgrade() -> None:
    op.create_table(
        "branches",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("code", sa.String(length=24), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("active", sa.Boolean(), nullable=False),
        sa.Column("gold_karat_region", sa.String(length=80), nullable=False),
        sa.Column("gold_buyback_region", sa.String(length=80), nullable=False),
        sa.Column("apico_id_enabled", sa.Boolean(), nullable=False),
        sa.Column("apico_id_api_base_url", sa.String(length=500), nullable=False),
        sa.Column("apico_id_auth_token", sa.Text(), nullable=True),
        sa.Column("apico_id_wa_number", sa.String(length=32), nullable=False),
        sa.Column("apico_id_phone_number_id", sa.String(length=160), nullable=False),
        sa.Column("apico_id_webhook_secret", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("code"),
    )
    op.create_table(
        "branch_settings",
        sa.Column("branch_id", sa.Uuid(), nullable=False),
        sa.Column("key", sa.String(length=80), nullable=False),
        sa.Column("value", sa.JSON(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.ForeignKeyConstraint(["branch_id"], ["branches.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("branch_id", "key"),
    )
    op.create_table(
        "media_assets",
        sa.Column("filename", sa.String(length=48), nullable=False),
        sa.Column("branch_id", sa.Uuid(), nullable=True),
        sa.Column("uploaded_by", sa.Uuid(), nullable=True),
        sa.Column("content_type", sa.String(length=32), nullable=False),
        sa.Column("size_bytes", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.ForeignKeyConstraint(["branch_id"], ["branches.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["uploaded_by"], ["users.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("filename"),
    )
    op.execute(
        f"""
        INSERT INTO branches (
            id, code, name, active, gold_karat_region, gold_buyback_region,
            apico_id_enabled, apico_id_api_base_url, apico_id_wa_number,
            apico_id_phone_number_id
        ) VALUES (
            '{DEFAULT_BRANCH_ID}', 'PUSAT', 'Cabang Pusat', TRUE, 'jawa', 'jawa',
            FALSE, 'https://chat.api.co.id/api/v1/public', '', ''
        )
        """
    )

    branch_tables = (
        "services",
        "counters",
        "users",
        "tickets",
        "qr_tokens",
        "wa_sessions",
        "wa_messages",
        "jobs",
        "webhook_events",
        "bookings",
    )
    for table in branch_tables:
        op.add_column(
            table,
            sa.Column("branch_id", sa.Uuid(), sa.ForeignKey("branches.id", ondelete="RESTRICT"), nullable=True),
        )
        op.execute(f"UPDATE {table} SET branch_id = '{DEFAULT_BRANCH_ID}'")
        nullable = table == "users"
        op.alter_column(table, "branch_id", existing_type=sa.Uuid(), nullable=nullable)
        op.create_index(f"ix_{table}_branch_id", table, ["branch_id"])

    op.alter_column(
        "users",
        "role",
        existing_type=sa.Enum("admin", "staff", name="userrole", native_enum=False),
        type_=sa.Enum("superadmin", "admin", "staff", name="userrole", native_enum=False),
    )

    op.execute("UPDATE services SET name = 'JUAL', sort_order = 2 WHERE code = 'A'")
    op.execute("UPDATE services SET name = 'CEK BARANG', sort_order = 3 WHERE code = 'B'")
    op.execute("UPDATE services SET name = 'BELI', sort_order = 1 WHERE code = 'C'")
    op.execute(
        f"""
        INSERT INTO services (id, branch_id, code, name, avg_duration_minutes, active, sort_order)
        SELECT gen_random_uuid(), '{DEFAULT_BRANCH_ID}', 'D', 'TANYA HARGA', 6, TRUE, 4
        WHERE NOT EXISTS (SELECT 1 FROM services WHERE branch_id = '{DEFAULT_BRANCH_ID}' AND code = 'D')
        """
    )
    op.execute("UPDATE services SET name = 'TANYA HARGA' WHERE code = 'D'")

    op.drop_constraint("services_code_key", "services", type_="unique")
    op.create_unique_constraint("uq_service_code_branch", "services", ["branch_id", "code"])
    op.drop_constraint("counters_name_key", "counters", type_="unique")
    op.create_unique_constraint("uq_counter_name_branch", "counters", ["branch_id", "name"])

    op.drop_constraint("uq_ticket_number_daily", "tickets", type_="unique")
    op.create_unique_constraint(
        "uq_ticket_number_daily", "tickets", ["branch_id", "ticket_date", "service_id", "queue_number"]
    )
    op.drop_constraint("uq_ticket_code_daily", "tickets", type_="unique")
    op.create_unique_constraint("uq_ticket_code_daily", "tickets", ["branch_id", "ticket_date", "ticket_code"])
    op.create_index("ix_tickets_branch_date_status", "tickets", ["branch_id", "ticket_date", "status"])

    op.drop_index("ix_qr_tokens_kiosk_active", table_name="qr_tokens")
    op.drop_index("uq_qr_tokens_active_kiosk", table_name="qr_tokens")
    op.create_index("ix_qr_tokens_branch_kiosk_active", "qr_tokens", ["branch_id", "kiosk_id", "used_at", "expires_at"])
    op.create_index(
        "uq_qr_tokens_active_kiosk",
        "qr_tokens",
        ["branch_id", "kiosk_id"],
        unique=True,
        postgresql_where=sa.text("used_at IS NULL"),
    )
    op.create_index("ix_wa_sessions_branch_phone_expires", "wa_sessions", ["branch_id", "phone", "expires_at"])

    op.drop_constraint("wa_messages_dedupe_key_key", "wa_messages", type_="unique")
    op.create_unique_constraint("uq_wa_message_dedupe_branch", "wa_messages", ["branch_id", "dedupe_key"])
    op.drop_constraint("jobs_unique_key_key", "jobs", type_="unique")
    op.create_unique_constraint("uq_job_unique_branch", "jobs", ["branch_id", "unique_key"])
    op.drop_constraint("webhook_events_provider_event_id_key", "webhook_events", type_="unique")
    op.create_unique_constraint("uq_webhook_event_branch", "webhook_events", ["branch_id", "provider_event_id"])

    op.drop_constraint("uq_booking_slot_phone", "bookings", type_="unique")
    op.create_unique_constraint(
        "uq_booking_slot_phone",
        "bookings",
        ["branch_id", "service_id", "booking_date", "booking_time", "phone"],
    )
    op.create_index("ix_bookings_branch_date_status", "bookings", ["branch_id", "booking_date", "status"])


def downgrade() -> None:
    connection = op.get_bind()
    branch_count = connection.scalar(sa.text("SELECT COUNT(*) FROM branches"))
    superadmin_count = connection.scalar(sa.text("SELECT COUNT(*) FROM users WHERE role = 'superadmin'"))
    if branch_count > 1 or superadmin_count:
        raise RuntimeError("Downgrade tidak aman setelah digunakan beberapa cabang atau SUPERADMIN")

    op.drop_index("ix_bookings_branch_date_status", table_name="bookings")
    op.drop_constraint("uq_booking_slot_phone", "bookings", type_="unique")
    op.create_unique_constraint(
        "uq_booking_slot_phone", "bookings", ["service_id", "booking_date", "booking_time", "phone"]
    )
    op.drop_constraint("uq_webhook_event_branch", "webhook_events", type_="unique")
    op.create_unique_constraint("webhook_events_provider_event_id_key", "webhook_events", ["provider_event_id"])
    op.drop_constraint("uq_job_unique_branch", "jobs", type_="unique")
    op.create_unique_constraint("jobs_unique_key_key", "jobs", ["unique_key"])
    op.drop_constraint("uq_wa_message_dedupe_branch", "wa_messages", type_="unique")
    op.create_unique_constraint("wa_messages_dedupe_key_key", "wa_messages", ["dedupe_key"])
    op.drop_index("ix_wa_sessions_branch_phone_expires", table_name="wa_sessions")
    op.drop_index("uq_qr_tokens_active_kiosk", table_name="qr_tokens")
    op.drop_index("ix_qr_tokens_branch_kiosk_active", table_name="qr_tokens")
    op.create_index("ix_qr_tokens_kiosk_active", "qr_tokens", ["kiosk_id", "used_at", "expires_at"])
    op.create_index(
        "uq_qr_tokens_active_kiosk",
        "qr_tokens",
        ["kiosk_id"],
        unique=True,
        postgresql_where=sa.text("used_at IS NULL"),
    )
    op.drop_index("ix_tickets_branch_date_status", table_name="tickets")
    op.drop_constraint("uq_ticket_code_daily", "tickets", type_="unique")
    op.create_unique_constraint("uq_ticket_code_daily", "tickets", ["ticket_date", "ticket_code"])
    op.drop_constraint("uq_ticket_number_daily", "tickets", type_="unique")
    op.create_unique_constraint(
        "uq_ticket_number_daily", "tickets", ["ticket_date", "service_id", "queue_number"]
    )
    op.drop_constraint("uq_counter_name_branch", "counters", type_="unique")
    op.create_unique_constraint("counters_name_key", "counters", ["name"])
    op.drop_constraint("uq_service_code_branch", "services", type_="unique")
    op.create_unique_constraint("services_code_key", "services", ["code"])

    for table in (
        "bookings",
        "webhook_events",
        "jobs",
        "wa_messages",
        "wa_sessions",
        "qr_tokens",
        "tickets",
        "users",
        "counters",
        "services",
    ):
        op.drop_column(table, "branch_id")
    op.drop_table("media_assets")
    op.drop_table("branch_settings")
    op.drop_table("branches")
