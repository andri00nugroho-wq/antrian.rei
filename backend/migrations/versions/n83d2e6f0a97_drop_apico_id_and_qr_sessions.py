"""drop legacy apico_id columns and qr_tokens / wa_sessions tables

Revision ID: n83d2e6f0a97
Revises: m72c1d5e9f86
Create Date: 2026-12-10 10:35:00.000000
"""

import sqlalchemy as sa
from alembic import op

revision = "n83d2e6f0a97"
down_revision = "m72c1d5e9f86"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name == "postgresql":
        op.execute("ALTER TABLE wa_messages DROP COLUMN IF EXISTS session_id")
        op.execute("DROP TABLE IF EXISTS wa_sessions")
        op.execute("DROP TABLE IF EXISTS qr_tokens")
    else:
        with op.batch_alter_table("wa_messages") as batch_op:
            batch_op.drop_column("session_id")
        op.drop_table("wa_sessions")
        op.drop_table("qr_tokens")

    for col in (
        "apico_id_enabled",
        "apico_id_api_base_url",
        "apico_id_auth_token",
        "apico_id_wa_number",
        "apico_id_phone_number_id",
        "apico_id_webhook_secret",
    ):
        op.drop_column("branches", col)


def downgrade() -> None:
    op.add_column("branches", sa.Column("apico_id_webhook_secret", sa.Text(), nullable=True))
    op.add_column("branches", sa.Column("apico_id_phone_number_id", sa.String(length=160), server_default="", nullable=False))
    op.add_column("branches", sa.Column("apico_id_wa_number", sa.String(length=32), server_default="", nullable=False))
    op.add_column("branches", sa.Column("apico_id_auth_token", sa.Text(), nullable=True))
    op.add_column(
        "branches",
        sa.Column(
            "apico_id_api_base_url",
            sa.String(length=500),
            server_default="https://chat.api.co.id/api/v1/public",
            nullable=False,
        ),
    )
    op.add_column("branches", sa.Column("apico_id_enabled", sa.Boolean(), server_default=sa.false(), nullable=False))
    op.add_column("wa_messages", sa.Column("session_id", sa.Uuid(), nullable=True))
