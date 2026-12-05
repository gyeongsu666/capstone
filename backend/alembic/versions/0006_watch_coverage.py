"""실시간 감시 시간대 기록. 내용은 같은 폴더의 0006_watch_coverage.sql.

Revision ID: 0006_watch_coverage
Revises: 0005_road_bbox
Create Date: 2026-12-05
"""
from pathlib import Path

from alembic import op

revision = "0006_watch_coverage"
down_revision = "0005_road_bbox"
branch_labels = None
depends_on = None

SQL_FILE = Path(__file__).with_name("0006_watch_coverage.sql")


def upgrade() -> None:
    sql = SQL_FILE.read_text(encoding="utf-8")
    if op.get_context().as_sql:
        op.get_context().impl.static_output(sql)
        return
    op.get_bind().connection.driver_connection.cursor().execute(sql)


def downgrade() -> None:
    op.execute("DROP TABLE watch_coverage")
