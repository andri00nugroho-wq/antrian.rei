"""drop foreign keys to users.id for stateless Monitor-CS JWT users"""

from collections.abc import Sequence

from alembic import op

revision: str = "q16a5b9c3d24"
down_revision: str | None = "p05f4a8b2c13"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _drop_user_fk(table_name: str, column_name: str) -> None:
    op.execute(
        f"""
        DO $$
        DECLARE
            fk_name text;
        BEGIN
            FOR fk_name IN
                SELECT con.conname
                FROM pg_constraint con
                JOIN pg_class rel ON rel.oid = con.conrelid
                JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = ANY(con.conkey)
                WHERE con.contype = 'f'
                  AND rel.relname = '{table_name}'
                  AND att.attname = '{column_name}'
                  AND con.confrelid = 'users'::regclass
            LOOP
                EXECUTE format('ALTER TABLE %I DROP CONSTRAINT IF EXISTS %I', '{table_name}', fk_name);
            END LOOP;
        END $$;
        """
    )


def upgrade() -> None:
    _drop_user_fk("media_assets", "uploaded_by")
    _drop_user_fk("tickets", "served_by")
    _drop_user_fk("activity_logs", "actor_id")


def downgrade() -> None:
    op.create_foreign_key(
        "fk_media_assets_uploaded_by_users",
        "media_assets",
        "users",
        ["uploaded_by"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_foreign_key(
        "fk_tickets_served_by_users",
        "tickets",
        "users",
        ["served_by"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_foreign_key(
        "fk_activity_logs_actor_id_users",
        "activity_logs",
        "users",
        ["actor_id"],
        ["id"],
        ondelete="SET NULL",
    )
