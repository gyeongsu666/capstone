"""비동기 작업(Task) 정체 판정 및 안전한 복구 헬퍼.

- `running` 작업은 워커의 주기적 `heartbeat_at` 갱신 여부를 기준으로 크래시를 판정한다.
- `queued` 작업은 동일 Celery 큐에 살아 있는 선행 `running` 작업이 실행 중이면
  정상 대기 중으로 보고 오판하지 않는다.
"""
from __future__ import annotations

import logging
from datetime import datetime, timedelta
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Task

logger = logging.getLogger(__name__)

# Celery broker visibility_timeout(8시간)에 맞춘 최대 큐 대기 상한
DEFAULT_QUEUED_MAX_AGE = timedelta(hours=8)

_QUEUE_KINDS: dict[str, tuple[str, ...]] = {
    "analysis": ("video_analysis",),
    "default": ("query_embedding", "walk_graph_recalculation"),
}
_KIND_TO_QUEUE: dict[str, str] = {
    "video_analysis": "analysis",
    "query_embedding": "default",
    "walk_graph_recalculation": "default",
}


def has_live_running_in_queue(
    db: Session,
    kind: str,
    *,
    now: datetime,
    running_timeout: timedelta,
    exclude_task_id: UUID | None = None,
) -> bool:
    """같은 Celery 큐에 심박이 살아 있는 선행 running 작업이 있는지 확인한다."""
    queue_name = _KIND_TO_QUEUE.get(kind, "default")
    same_kinds = _QUEUE_KINDS.get(queue_name, (kind,))
    stmt = select(Task).where(Task.kind.in_(same_kinds), Task.status == "running")
    if exclude_task_id is not None:
        stmt = stmt.where(Task.id != exclude_task_id)
    for other in db.scalars(stmt).all():
        last_touch = other.heartbeat_at or other.updated_at or other.created_at
        if last_touch is not None and (now - last_touch) < running_timeout:
            return True
    return False


def is_task_stale(
    db: Session,
    task: Task | None,
    *,
    now: datetime,
    running_timeout: timedelta,
    queued_idle_timeout: timedelta | None = None,
    queued_max_age: timedelta = DEFAULT_QUEUED_MAX_AGE,
    fallback_status: str | None = None,
    fallback_last_touch: datetime | None = None,
) -> bool:
    """작업이 실제로 멈춘 정체 상태인지 판정한다(정상 queued 대기 오판 방지)."""
    if task is None:
        if fallback_status == "running" and fallback_last_touch is not None:
            return (now - fallback_last_touch) >= running_timeout
        return True
    if task.status in ("failed", "done"):
        return True
    if task.status == "running":
        last_touch = task.heartbeat_at or task.updated_at or task.created_at
        return last_touch is None or (now - last_touch) >= running_timeout
    if task.status == "queued":
        anchor = task.updated_at or task.created_at
        if anchor is None:
            return True
        age = now - anchor
        if age >= queued_max_age:
            return True
        idle_limit = queued_idle_timeout if queued_idle_timeout is not None else running_timeout
        if age < idle_limit:
            return False
        # 선행 작업이 같은 큐에서 심박을 찍으며 정상 실행 중이면 대기 중인 정상 queued 작업이다
        return not has_live_running_in_queue(
            db,
            task.kind,
            now=now,
            running_timeout=running_timeout,
            exclude_task_id=task.id,
        )
    return False


def best_effort_revoke(task_id: UUID | str | None) -> None:
    """정체 복구로 failed 전환한 작업의 브로커 실행을 최선 노력으로 취소한다(실패 무시)."""
    if not task_id:
        return
    try:
        from app.worker import celery_app

        celery_app.control.revoke(str(task_id), terminate=False)
    except Exception:
        logger.debug("Best-effort Celery revoke skipped for task=%s", task_id, exc_info=True)
