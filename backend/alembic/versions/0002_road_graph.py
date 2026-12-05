"""OpenStreetMap 길 지도 테이블(road_nodes, road_edges). 내용은 같은 폴더의 0002_road_graph.sql.

Revision ID: 0002_road_graph
Revises: 0001_initial
Create Date: 2026-12-05
"""
from pathlib import Path

from alembic import op

revision = "0002_road_graph"
down_revision = "0001_initial"
branch_labels = None
depends_on = None

SQL_FILE = Path(__file__).with_name("0002_road_graph.sql")


def upgrade() -> None:
    sql = SQL_FILE.read_text(encoding="utf-8")
    if op.get_context().as_sql:
        op.get_context().impl.static_output(sql)
        return
    op.get_bind().connection.driver_connection.cursor().execute(sql)


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS road_edges CASCADE")
    op.execute("DROP TABLE IF EXISTS road_nodes CASCADE")
