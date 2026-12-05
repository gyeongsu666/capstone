"""OSM 길 지도 가져온 범위. 내용은 같은 폴더의 0005_road_bbox.sql.

Revision ID: 0005_road_bbox
Revises: 0004_search_all
Create Date: 2026-12-05
"""
from pathlib import Path

from alembic import op

revision = "0005_road_bbox"
down_revision = "0004_search_all"
branch_labels = None
depends_on = None

SQL_FILE = Path(__file__).with_name("0005_road_bbox.sql")


def upgrade() -> None:
    sql = SQL_FILE.read_text(encoding="utf-8")
    if op.get_context().as_sql:
        op.get_context().impl.static_output(sql)
        return
    op.get_bind().connection.driver_connection.cursor().execute(sql)


def downgrade() -> None:
    op.execute("ALTER TABLE system_settings DROP COLUMN road_map_bbox")
