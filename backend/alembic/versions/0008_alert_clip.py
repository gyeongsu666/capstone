"""출현 알림 앞뒤 영상과 인물 박스. 내용은 같은 폴더의 0008_alert_clip.sql.

Revision ID: 0008_alert_clip
Revises: 0007_watch_threshold
Create Date: 2026-12-25
"""
from pathlib import Path

from alembic import op

revision = "0008_alert_clip"
down_revision = "0007_watch_threshold"
branch_labels = None
depends_on = None

SQL_FILE = Path(__file__).with_name("0008_alert_clip.sql")


def upgrade() -> None:
    sql = SQL_FILE.read_text(encoding="utf-8")
    if op.get_context().as_sql:
        op.get_context().impl.static_output(sql)
        return
    op.get_bind().connection.driver_connection.cursor().execute(sql)


def downgrade() -> None:
    for col in ("clip_trajectory", "clip_height", "clip_width", "clip_duration_s", "clip_path", "clip_started_at"):
        op.execute(f"ALTER TABLE watch_alerts DROP COLUMN {col}")
