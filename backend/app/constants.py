"""프로세스(api · worker-cpu · worker-gpu · watch) 간 공유 상수 및 고정 도메인 규칙.

- Re-ID 모델명과 임베딩 차원은 DB 스키마(vector(256)) 및 모델 가중치와 결합된 고정 규칙이므로
  환경변수로 변경하지 않고 여기서 단일 정의한다.
- Redis 키·Pub/Sub 채널·Celery 큐·태스크 이름도 한곳에서 관리해 프로세스 간 불일치를 막는다.
"""
from __future__ import annotations

# Re-ID 고정 도메인 상수(모델벤치 IntelEncoder 및 DB vector(256)와 일치)
REID_MODEL_NAME = "person-reidentification-retail-0287"
REID_EMBEDDING_DIM = 256

# 기본 보행 속도(m/s)
DEFAULT_WALK_SPEED_MPS = 1.2

# 실시간 감시 Redis 키 · Pub/Sub 채널
WATCH_HEARTBEAT_KEY = "watch:camera:{camera_id}"
WATCH_CONFIG_CHANNEL = "watch.config_changed"

# Celery 큐 · 태스크 이름
QUEUE_DEFAULT = "default"
QUEUE_ANALYSIS = "analysis"
TASK_SYSTEM_PING = "left.system.ping"
TASK_VIDEO_ANALYSIS = "refind.video.analyze.v1"
TASK_QUERY_EMBED = "left.query.embed"
TASK_WALK_RECALCULATE = "left.walk.recalculate"


def watch_heartbeat_key(camera_id: int) -> str:
    return WATCH_HEARTBEAT_KEY.format(camera_id=camera_id)
