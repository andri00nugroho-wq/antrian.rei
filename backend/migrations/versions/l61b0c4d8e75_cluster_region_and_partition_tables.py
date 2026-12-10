"""cluster branches by region/province and partition staff_directory and activity_logs

Revision ID: l61b0c4d8e75
Revises: k50a9b3c7d64
Create Date: 2026-12-10 10:08:00.000000
"""

import sqlalchemy as sa
from alembic import op

revision = "l61b0c4d8e75"
down_revision = "k50a9b3c7d64"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "branches",
        sa.Column("region", sa.String(length=32), server_default="jawa", nullable=False),
    )
    op.add_column(
        "branches",
        sa.Column("province", sa.String(length=80), server_default="", nullable=False),
    )
    op.create_index("ix_branches_region", "branches", ["region"])
    op.create_index("ix_branches_province", "branches", ["province"])
    op.create_index("ix_branches_region_province", "branches", ["region", "province", "code"])

    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        op.add_column(
            "staff_directory",
            sa.Column("region", sa.String(length=32), server_default="jawa", nullable=False),
        )
        op.create_index("ix_staff_directory_region", "staff_directory", ["region"])
        return

    # 1. Partition staff_directory by LIST (region)
    op.execute("ALTER TABLE staff_directory RENAME TO staff_directory_legacy")
    op.execute(
        """
        CREATE TABLE staff_directory (
            id UUID NOT NULL,
            nip VARCHAR(64) NOT NULL,
            name VARCHAR(120) NOT NULL,
            region VARCHAR(32) NOT NULL DEFAULT 'jawa',
            branch_label VARCHAR(120) NOT NULL DEFAULT '',
            company VARCHAR(160) NOT NULL DEFAULT '',
            sub_division VARCHAR(160) NOT NULL DEFAULT '',
            position VARCHAR(160) NOT NULL DEFAULT '',
            employment_status VARCHAR(80) NOT NULL DEFAULT '',
            phone VARCHAR(32) NOT NULL DEFAULT '',
            email VARCHAR(255) NOT NULL DEFAULT '',
            synced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            PRIMARY KEY (id, region),
            UNIQUE (nip, region)
        ) PARTITION BY LIST (region)
        """
    )
    for part_name, region_val in (
        ("staff_directory_pusat", "pusat"),
        ("staff_directory_jawa", "jawa"),
        ("staff_directory_sumatera", "sumatera"),
        ("staff_directory_kalimantan", "kalimantan"),
        ("staff_directory_sulawesi", "sulawesi"),
        ("staff_directory_bali_nusra", "bali_nusra"),
        ("staff_directory_maluku_papua", "maluku_papua"),
    ):
        op.execute(f"CREATE TABLE {part_name} PARTITION OF staff_directory FOR VALUES IN ('{region_val}')")
    op.execute("CREATE TABLE staff_directory_default PARTITION OF staff_directory DEFAULT")

    op.execute("CREATE INDEX ix_staff_directory_part_region ON staff_directory (region)")
    op.execute("CREATE INDEX ix_staff_directory_part_branch_label ON staff_directory (branch_label)")
    op.execute("CREATE INDEX ix_staff_directory_part_email ON staff_directory (email)")
    op.execute(
        """
        INSERT INTO staff_directory (
            id, nip, name, region, branch_label, company, sub_division,
            position, employment_status, phone, email, synced_at, created_at, updated_at
        )
        SELECT
            id, nip, name, 'jawa', branch_label, company, sub_division,
            position, employment_status, phone, email, synced_at, created_at, updated_at
        FROM staff_directory_legacy
        """
    )
    op.execute("DROP TABLE staff_directory_legacy")

    # 2. Partition activity_logs by RANGE (created_at)
    op.execute("ALTER TABLE activity_logs RENAME TO activity_logs_legacy")
    op.execute(
        """
        CREATE TABLE activity_logs (
            id UUID NOT NULL,
            branch_id UUID REFERENCES branches(id) ON DELETE SET NULL,
            actor_id UUID REFERENCES users(id) ON DELETE SET NULL,
            actor_name VARCHAR(120) NOT NULL,
            actor_email VARCHAR(255),
            actor_role VARCHAR(32),
            action VARCHAR(80) NOT NULL,
            entity_type VARCHAR(60) NOT NULL,
            entity_id VARCHAR(160),
            summary TEXT NOT NULL,
            metadata JSON NOT NULL DEFAULT '{}'::json,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            PRIMARY KEY (id, created_at)
        ) PARTITION BY RANGE (created_at)
        """
    )
    op.execute(
        "CREATE TABLE activity_logs_2026 PARTITION OF activity_logs "
        "FOR VALUES FROM ('2026-01-01 00:00:00+00') TO ('2027-01-01 00:00:00+00')"
    )
    op.execute(
        "CREATE TABLE activity_logs_2027 PARTITION OF activity_logs "
        "FOR VALUES FROM ('2027-01-01 00:00:00+00') TO ('2028-01-01 00:00:00+00')"
    )
    op.execute("CREATE TABLE activity_logs_default PARTITION OF activity_logs DEFAULT")

    op.execute("CREATE INDEX ix_activity_logs_part_branch_created ON activity_logs (branch_id, created_at)")
    op.execute("CREATE INDEX ix_activity_logs_part_actor_created ON activity_logs (actor_id, created_at)")
    op.execute("CREATE INDEX ix_activity_logs_part_entity ON activity_logs (entity_type, entity_id)")
    op.execute("CREATE INDEX ix_activity_logs_part_action ON activity_logs (action)")
    op.execute("CREATE INDEX ix_activity_logs_part_created_brin ON activity_logs USING brin (created_at)")
    op.execute(
        """
        INSERT INTO activity_logs (
            id, branch_id, actor_id, actor_name, actor_email, actor_role,
            action, entity_type, entity_id, summary, metadata, created_at
        )
        SELECT
            id, branch_id, actor_id, actor_name, actor_email, actor_role,
            action, entity_type, entity_id, summary, metadata, created_at
        FROM activity_logs_legacy
        """
    )
    op.execute("DROP TABLE activity_logs_legacy")

    # 3. Physically cluster branches table by (region, province, code)
    op.execute("CLUSTER branches USING ix_branches_region_province")


def downgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name == "postgresql":
        op.execute("ALTER TABLE activity_logs RENAME TO activity_logs_part")
        op.execute(
            """
            CREATE TABLE activity_logs (
                id UUID PRIMARY KEY,
                branch_id UUID REFERENCES branches(id) ON DELETE SET NULL,
                actor_id UUID REFERENCES users(id) ON DELETE SET NULL,
                actor_name VARCHAR(120) NOT NULL,
                actor_email VARCHAR(255),
                actor_role VARCHAR(32),
                action VARCHAR(80) NOT NULL,
                entity_type VARCHAR(60) NOT NULL,
                entity_id VARCHAR(160),
                summary TEXT NOT NULL,
                metadata JSON NOT NULL DEFAULT '{}'::json,
                created_at TIMESTAMPTZ NOT NULL DEFAULT now()
            )
            """
        )
        op.execute("INSERT INTO activity_logs SELECT * FROM activity_logs_part")
        op.execute("DROP TABLE activity_logs_part")

        op.execute("ALTER TABLE staff_directory RENAME TO staff_directory_part")
        op.execute(
            """
            CREATE TABLE staff_directory (
                id UUID PRIMARY KEY,
                nip VARCHAR(64) NOT NULL UNIQUE,
                name VARCHAR(120) NOT NULL,
                branch_label VARCHAR(120) NOT NULL DEFAULT '',
                company VARCHAR(160) NOT NULL DEFAULT '',
                sub_division VARCHAR(160) NOT NULL DEFAULT '',
                position VARCHAR(160) NOT NULL DEFAULT '',
                employment_status VARCHAR(80) NOT NULL DEFAULT '',
                phone VARCHAR(32) NOT NULL DEFAULT '',
                email VARCHAR(255) NOT NULL DEFAULT '',
                synced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
            )
            """
        )
        op.execute(
            """
            INSERT INTO staff_directory (
                id, nip, name, branch_label, company, sub_division,
                position, employment_status, phone, email, synced_at, created_at, updated_at
            )
            SELECT
                id, nip, name, branch_label, company, sub_division,
                position, employment_status, phone, email, synced_at, created_at, updated_at
            FROM staff_directory_part
            """
        )
        op.execute("DROP TABLE staff_directory_part")
    else:
        op.drop_index("ix_staff_directory_region", table_name="staff_directory")
        op.drop_column("staff_directory", "region")

    op.drop_index("ix_branches_region_province", table_name="branches")
    op.drop_index("ix_branches_province", table_name="branches")
    op.drop_index("ix_branches_region", table_name="branches")
    op.drop_column("branches", "province")
    op.drop_column("branches", "region")
