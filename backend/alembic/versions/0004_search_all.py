"""후보 검색 방향 all(모든 시간대). 내용은 같은 폴더의 0004_search_all.sql.

Revision ID: 0004_search_all
Revises: 0003_live_video
Create Date: 2026-12-05
"""
from pathlib import Path

from alembic import op

revision = "0004_search_all"
down_revision = "0003_live_video"
branch_labels = None
depends_on = None

SQL_FILE = Path(__file__).with_name("0004_search_all.sql")


def upgrade() -> None:
    sql = SQL_FILE.read_text(encoding="utf-8")
    if op.get_context().as_sql:
        op.get_context().impl.static_output(sql)
        return
    op.get_bind().connection.driver_connection.cursor().execute(sql)


def downgrade() -> None:
    op.execute("DELETE FROM search_runs WHERE direction = 'all'")
    op.execute("ALTER TABLE search_runs DROP CONSTRAINT search_runs_direction_check")
    op.execute("ALTER TABLE search_runs ADD CONSTRAINT search_runs_direction_check CHECK (direction IN ('forward','backward'))")
