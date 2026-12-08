"""app/models.py로 PostgreSQL 초기 DDL(0001 기준)을 생성해 검증한다.

테스트(tests/test_foundation.py)에서 모델과 초기 마이그레이션(0001_initial.sql)이
일치하는지 비교할 때 쓴다. 이미 적용된 0001_initial.sql을 직접 덮어쓰지 말고,
스키마 변경은 반드시 새 Alembic 리비전(alembic/versions/000N_*.py)으로 추가한다.
미리보기: python tools/dump_schema_sql.py
"""
import sys
from pathlib import Path

from sqlalchemy.dialects import postgresql
from sqlalchemy.schema import AddConstraint, CreateIndex, CreateTable

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.models import Base  # noqa: E402

HEADER = """-- LEFT 초기 스키마(openapi 1.1.0 기준, 20개 테이블). tools/dump_schema_sql.py로 생성.
-- 이후 변경은 이 파일을 고치지 말고 새 Alembic 리비전으로 추가한다.
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS vector;
"""

FOOTER = """
-- 설정 두 테이블은 한 줄짜리. 숫자 기준값은 미정(null)으로 시작하고 관리자가 정한다.
-- 보행 속도 4개·범위 비율 3개는 응답 모양상 항상 있어야 해서 Front 시나리오의 임시값을 넣는다(팀 확정값 아님).
INSERT INTO system_settings (id, walking_speed_presets, area_level_ratios) VALUES (1,
  '[{"person_type":"adult","speed_mps":1.2,"max_speed_mps":1.8},{"person_type":"child","speed_mps":1.0,"max_speed_mps":1.6},{"person_type":"elderly","speed_mps":0.8,"max_speed_mps":1.2},{"person_type":"other","speed_mps":1.0,"max_speed_mps":1.6}]',
  '[0.5,0.8,1]');
INSERT INTO retention_policy (id) VALUES (1);
"""


# 0001 이후 마이그레이션이 만든 테이블(각 마이그레이션의 .sql에 있다). 0001 출력에서는 뺀다
LATER_TABLES = {"road_nodes", "road_edges", "watch_coverage"}  # 0002_road_graph, 0006_watch_coverage
# 0001 이후 마이그레이션이 기존 테이블에 더한 열. 0001 출력에서는 뺀다
LATER_COLUMNS = {
    "cameras": {"live_video_path", "live_starts_at", "live_duration_s"},  # 0003_live_video
    "system_settings": {"road_map_bbox"},  # 0005_road_bbox
}
# 0001 이후 마이그레이션이 추가한 테이블 제약(이름 기준). 0001 출력에서는 뺀다
LATER_CONSTRAINTS = {
    "cameras": {"cameras_live_video_check"},  # 0003_live_video
}
# 0001 이후 마이그레이션이 추가한 인덱스(이름 기준). 0001 출력에서는 뺀다
LATER_INDEXES = {
    "ix_decisions_tracklet_id",  # 0007_tracklet_fk_indexes
    "ix_search_candidates_tracklet_id",  # 0007_tracklet_fk_indexes
}
# 0001 이후 마이그레이션이 바꾼 CHECK·FK 구문. 0001 출력에는 바꾸기 전 모양을 쓴다(지금 모양 → 0001 모양)
LATER_CHECKS = {
    "direction IN ('forward','backward','all')": "direction IN ('forward','backward')",  # 0004_search_all
    "(source_type='alert' AND tracklet_id IS NULL AND search_id IS NULL)": (
        "(source_type='alert' AND alert_id IS NOT NULL AND tracklet_id IS NULL AND search_id IS NULL)"
    ),  # 0008_fk_and_owner_integrity
    "FOREIGN KEY(case_id) REFERENCES cases (id) ON DELETE RESTRICT": (
        "FOREIGN KEY(case_id) REFERENCES cases (id) ON DELETE CASCADE"
    ),  # 0008_fk_and_owner_integrity
    "FOREIGN KEY(alert_id, case_id) REFERENCES watch_alerts (id, case_id) ON DELETE SET NULL (alert_id)": (
        "FOREIGN KEY(alert_id, case_id) REFERENCES watch_alerts (id, case_id)"
    ),  # 0008_fk_and_owner_integrity
}


def render() -> str:
    # named 파라미터 방식이면 CHECK 안의 % 를 %% 로 바꾸지 않는다
    dialect = postgresql.dialect(paramstyle="named")
    parts = [HEADER]
    tables = [t for t in Base.metadata.sorted_tables if t.name not in LATER_TABLES]
    for table in tables:
        ddl = str(CreateTable(table).compile(dialect=dialect)).strip()
        later = LATER_COLUMNS.get(table.name, set())
        later_constraints = LATER_CONSTRAINTS.get(table.name, set())
        lines = []
        for line in ddl.split("\n"):
            tokens = line.strip().split(" ")
            if tokens[0] in later:
                continue
            if len(tokens) >= 2 and tokens[0] == "CONSTRAINT" and tokens[1] in later_constraints:
                continue
            lines.append(line)
        # 마지막 제약 줄을 뺐을 때 직전 줄 끝의 쉼표가 남지 않도록 정리한다
        if len(lines) >= 2 and lines[-1].strip() == ")" and lines[-2].endswith(","):
            lines[-2] = lines[-2][:-1]
        ddl = "\n".join(lines)
        for now, first in LATER_CHECKS.items():
            ddl = ddl.replace(now, first)
        parts.append(ddl + ";")
        for index in sorted(table.indexes, key=lambda i: i.name):
            if index.name in LATER_INDEXES:
                continue
            parts.append(str(CreateIndex(index).compile(dialect=dialect)).strip() + ";")
    for table in tables:
        for fk in sorted(table.foreign_key_constraints, key=lambda c: c.name or ""):
            if fk.use_alter:
                parts.append(str(AddConstraint(fk).compile(dialect=dialect)).strip() + ";")
    parts.append(FOOTER)
    return "\n\n".join(parts).replace("\t", "  ") + "\n"


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stdout.write(render())
