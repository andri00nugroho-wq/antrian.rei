"""add message dedupe key

Revision ID: c52d8f9e1b22
Revises: b41c2e7a9d10
Create Date: 2026-11-26 12:10:00
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "c52d8f9e1b22"
down_revision: str | None = "b41c2e7a9d10"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("wa_messages") as batch:
        batch.add_column(sa.Column("dedupe_key", sa.String(length=180), nullable=True))
        batch.create_unique_constraint("wa_messages_dedupe_key_key", ["dedupe_key"])


def downgrade() -> None:
    with op.batch_alter_table("wa_messages") as batch:
        batch.drop_constraint("wa_messages_dedupe_key_key", type_="unique")
        batch.drop_column("dedupe_key")
