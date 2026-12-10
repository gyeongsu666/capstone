"""실시간 감시 유사도 기준(사건별). 내용은 같은 폴더의 0007_watch_threshold.sql.

Revision ID: 0007_watch_threshold
Revises: 0006_watch_coverage
Create Date: 2026-12-10
"""
from pathlib import Path

from alembic import op

revision = "0007_watch_threshold"
down_revision = "0006_watch_coverage"
branch_labels = None
depends_on = None

SQL_FILE = Path(__file__).with_name("0007_watch_threshold.sql")


def upgrade() -> None:
    sql = SQL_FILE.read_text(encoding="utf-8")
    if op.get_context().as_sql:
        op.get_context().impl.static_output(sql)
        return
    op.get_bind().connection.driver_connection.cursor().execute(sql)


def downgrade() -> None:
    op.execute("ALTER TABLE cases DROP COLUMN watch_similarity_threshold")
