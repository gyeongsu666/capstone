"""외래키 삭제 정책 보강(RESTRICT/SET NULL) 및 주 담당자 일치 보장 트리거 추가.

Revision ID: 0008_fk_and_owner_integrity
Revises: 0007_tracklet_fk_indexes
Create Date: 2026-12-08
"""
from pathlib import Path

from alembic import op

revision = "0008_fk_and_owner_integrity"
down_revision = "0007_tracklet_fk_indexes"
branch_labels = None
depends_on = None

SQL_FILE = Path(__file__).with_name("0008_fk_and_owner_integrity.sql")


def upgrade() -> None:
    sql = SQL_FILE.read_text(encoding="utf-8")
    if op.get_context().as_sql:
        op.get_context().impl.static_output(sql)
        return
    op.get_bind().connection.driver_connection.cursor().execute(sql)


def downgrade() -> None:
    op.execute("DROP TRIGGER IF EXISTS case_assignees_owner_sync_trg ON case_assignees")
    op.execute("DROP TRIGGER IF EXISTS cases_owner_assignee_sync_trg ON cases")
    op.execute("DROP FUNCTION IF EXISTS check_case_owner_assignee_sync()")
    op.execute("ALTER TABLE decisions DROP CONSTRAINT IF EXISTS decisions_source_ref_check")
    op.execute(
        "ALTER TABLE decisions ADD CONSTRAINT decisions_source_ref_check CHECK ("
        "(source_type = 'tracklet' AND tracklet_id IS NOT NULL AND alert_id IS NULL) OR "
        "(source_type = 'alert' AND alert_id IS NOT NULL AND tracklet_id IS NULL AND search_id IS NULL))"
    )
    op.execute("ALTER TABLE decisions DROP CONSTRAINT IF EXISTS decisions_alert_fkey")
    op.execute(
        "ALTER TABLE decisions ADD CONSTRAINT decisions_alert_fkey "
        "FOREIGN KEY (alert_id, case_id) REFERENCES watch_alerts (id, case_id)"
    )
    op.execute("ALTER TABLE decisions DROP CONSTRAINT IF EXISTS decisions_case_id_fkey")
    op.execute(
        "ALTER TABLE decisions ADD CONSTRAINT decisions_case_id_fkey "
        "FOREIGN KEY (case_id) REFERENCES cases (id) ON DELETE CASCADE"
    )
    op.execute("ALTER TABLE watch_coverage DROP CONSTRAINT IF EXISTS watch_coverage_camera_id_fkey")
    op.execute(
        "ALTER TABLE watch_coverage ADD CONSTRAINT watch_coverage_camera_id_fkey "
        "FOREIGN KEY (camera_id) REFERENCES cameras (node_id) ON DELETE CASCADE"
    )
