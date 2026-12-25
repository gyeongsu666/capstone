"""작업 종류에 확정 동선 내려받기(case_export) 추가. 내용은 같은 폴더의 0009_case_export.sql.

Revision ID: 0009_case_export
Revises: 0008_alert_clip
Create Date: 2026-12-25
"""
from pathlib import Path

from alembic import op

revision = "0009_case_export"
down_revision = "0008_alert_clip"
branch_labels = None
depends_on = None

SQL_FILE = Path(__file__).with_name("0009_case_export.sql")


def upgrade() -> None:
    sql = SQL_FILE.read_text(encoding="utf-8")
    if op.get_context().as_sql:
        op.get_context().impl.static_output(sql)
        return
    op.get_bind().connection.driver_connection.cursor().execute(sql)


def downgrade() -> None:
    op.execute("DELETE FROM tasks WHERE kind = 'case_export'")
    op.execute("ALTER TABLE tasks DROP CONSTRAINT tasks_kind_check")
    op.execute("ALTER TABLE tasks ADD CONSTRAINT tasks_kind_check CHECK "
               "(kind IN ('video_analysis','query_embedding','candidate_search','walk_graph_recalculation'))")
