"""add performance indexes for scale

Revision ID: k50a9b3c7d64
Revises: j49f8a2b6c53
Create Date: 2026-12-09 21:32:00.000000
"""

from alembic import op

revision = "k50a9b3c7d64"
down_revision = "j49f8a2b6c53"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return

    op.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm")
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_crm_customers_phone_norm_trgm "
        "ON crm_customers USING gin (phone_normalized gin_trgm_ops) "
        "WHERE phone_normalized IS NOT NULL"
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_crm_customers_name_trgm "
        "ON crm_customers USING gin (name gin_trgm_ops)"
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_tickets_phone_trgm "
        "ON tickets USING gin (phone gin_trgm_ops) "
        "WHERE phone IS NOT NULL"
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_tickets_active_queue "
        "ON tickets (branch_id, ticket_date, service_id, queue_number) "
        "WHERE status IN ('waiting', 'called', 'serving')"
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_tickets_ticket_date_brin "
        "ON tickets USING brin (ticket_date)"
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_activity_logs_created_brin "
        "ON activity_logs USING brin (created_at)"
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_wa_messages_created_brin "
        "ON wa_messages USING brin (created_at)"
    )


def downgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return

    op.execute("DROP INDEX IF EXISTS ix_wa_messages_created_brin")
    op.execute("DROP INDEX IF EXISTS ix_activity_logs_created_brin")
    op.execute("DROP INDEX IF EXISTS ix_tickets_ticket_date_brin")
    op.execute("DROP INDEX IF EXISTS ix_tickets_active_queue")
    op.execute("DROP INDEX IF EXISTS ix_tickets_phone_trgm")
    op.execute("DROP INDEX IF EXISTS ix_crm_customers_name_trgm")
    op.execute("DROP INDEX IF EXISTS ix_crm_customers_phone_norm_trgm")
