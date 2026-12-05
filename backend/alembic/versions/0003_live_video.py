"""시연용 실시간 영상(cameras.live_video_path, live_starts_at, live_duration_s). 내용은 같은 폴더의 0003_live_video.sql.

Revision ID: 0003_live_video
Revises: 0002_road_graph
Create Date: 2026-12-05
"""
from pathlib import Path

from alembic import op

revision = "0003_live_video"
down_revision = "0002_road_graph"
branch_labels = None
depends_on = None

SQL_FILE = Path(__file__).with_name("0003_live_video.sql")


def upgrade() -> None:
    sql = SQL_FILE.read_text(encoding="utf-8")
    if op.get_context().as_sql:
        op.get_context().impl.static_output(sql)
        return
    op.get_bind().connection.driver_connection.cursor().execute(sql)


def downgrade() -> None:
    op.execute("ALTER TABLE cameras DROP CONSTRAINT IF EXISTS cameras_live_video_check")
    for col in ("live_duration_s", "live_starts_at", "live_video_path"):
        op.execute(f"ALTER TABLE cameras DROP COLUMN IF EXISTS {col}")
