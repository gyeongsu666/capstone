"""decisions.tracklet_id, search_candidates.tracklet_id 인덱스 추가.

Revision ID: 0007_tracklet_fk_indexes
Revises: 0006_watch_coverage
Create Date: 2026-12-08
"""
from pathlib import Path

from alembic import op

revision = "0007_tracklet_fk_indexes"
down_revision = "0006_watch_coverage"
branch_labels = None
depends_on = None

SQL_FILE = Path(__file__).with_name("0007_tracklet_fk_indexes.sql")


def upgrade() -> None:
    sql = SQL_FILE.read_text(encoding="utf-8")
    if op.get_context().as_sql:
        op.get_context().impl.static_output(sql)
        return
    op.get_bind().connection.driver_connection.cursor().execute(sql)


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS ix_search_candidates_tracklet_id")
    op.execute("DROP INDEX IF EXISTS ix_decisions_tracklet_id")
