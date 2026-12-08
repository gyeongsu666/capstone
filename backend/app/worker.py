"""Celery 앱. 큐는 둘: analysis(GPU 사전 분석), default(CPU: 사진 질의·검색·도보 경로·변환)."""
import logging

from celery import Celery
from celery.signals import worker_ready

from app.config import get_settings
from app.constants import QUEUE_ANALYSIS, QUEUE_DEFAULT, TASK_VIDEO_ANALYSIS

logger = logging.getLogger(__name__)
settings = get_settings()

celery_app = Celery("left", broker=settings.redis_url, backend=settings.redis_url, include=["app.tasks"])
celery_app.conf.update(
    task_default_queue=QUEUE_DEFAULT,
    task_routes={TASK_VIDEO_ANALYSIS: {"queue": QUEUE_ANALYSIS}},
    task_acks_late=True,  # 워커가 죽으면 다시 받는다. 작업은 DB 상태로 중복 실행을 막는다
    broker_transport_options={"visibility_timeout": 8 * 3600},  # 최대 ffmpeg(6h)+분석 여유보다 길게 명시(기본 1h 재전달 방지)
    worker_prefetch_multiplier=1,
    task_track_started=True,
    result_expires=3600,
    timezone="Asia/Seoul",
    enable_utc=True,
    broker_connection_retry_on_startup=True,
)


@worker_ready.connect
def _check_weights_on_startup(**_kwargs) -> None:
    """워커 기동 시 YOLO 가중치 존재·SHA-256을 미리 확인해 누락/LFS 포인터를 조기에 알린다."""
    from app.analysis import verify_yolo_weights

    try:
        path, digest = verify_yolo_weights()
        logger.info("Verified YOLO weights at %s (sha256=%s...)", path, digest[:12])
    except Exception:
        logger.exception("YOLO weights verification failed at worker startup")
