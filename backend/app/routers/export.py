"""확정 동선 내려받기: ZIP 만들기 접수(202) → GET /api/tasks/{id} 폴링 → 파일 받기. 사건 담당자·관리자만."""
from datetime import timedelta
from uuid import UUID

from fastapi import APIRouter, Depends, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from app import schemas_gen as S
from app.auth import AuthContext, load_case, require_user, utcnow
from app.common import Idempotency, record_audit, request_fingerprint
from app.db import get_db
from app.errors import ApiError
from app.export_worker import KST, export_path
from app.media import abs_path, file_response
from app.models import Task
from app.queue import new_task, publish, task_accepted
from app.serializers import dump
from app.tracking_common import active_route_decisions

router = APIRouter()


@router.post("/api/cases/{case_id}/exports", status_code=202, response_model=S.TaskAccepted, tags=["동선·범위"],
             summary="확정 동선 내려받기 파일 만들기")
def create_export(case_id: int, request: Request, auth: AuthContext = Depends(require_user), db: Session = Depends(get_db)):
    """종료된 사건도 된다. 내가 이미 만들고 있으면 새로 만들지 않고 그 작업을 돌려준다."""
    idem = Idempotency.begin(db, request, auth.user, f"create_export:{case_id}", request_fingerprint({}))
    if idem.replay:
        return idem.replay
    case = load_case(db, auth, case_id)
    if not active_route_decisions(db, case.id):
        raise ApiError(409, "ROUTE_EMPTY", "확정한 장면이 없어 내려받을 동선이 없어요.")
    task = db.scalar(select(Task).where(
        Task.kind == "case_export", Task.case_id == case.id, Task.created_by == auth.user.id, Task.status.in_(("queued", "running")),
        Task.updated_at > utcnow() - timedelta(minutes=5)).order_by(Task.created_at.desc()).limit(1))
    created = task is None
    if created:
        task = new_task(db, "case_export", created_by=auth.user.id, case_id=case.id)
    response = idem.complete(202, dump(S.TaskAccepted, task_accepted(task)))
    db.commit()
    if created:
        publish(db, task, {"case_id": case.id})
    return response


@router.get("/api/cases/{case_id}/exports/{task_id}/file", tags=["파일 제공"], summary="확정 동선 내려받기 파일(ZIP)")
def get_export_file(case_id: int, task_id: UUID, request: Request, auth: AuthContext = Depends(require_user),
                    db: Session = Depends(get_db)):
    case = load_case(db, auth, case_id)
    task = db.get(Task, task_id)
    if task is None or task.kind != "case_export" or task.case_id != case.id:
        raise ApiError(404, "RESOURCE_NOT_FOUND", "내려받기 파일을 찾을 수 없어요.")
    rel = export_path(case.id, task.id)
    if task.status != "done" or not abs_path(rel).is_file():
        raise ApiError(404, "MEDIA_NOT_FOUND", "내려받기 파일이 없어요. 다시 만들어 주세요.")
    record_audit(db, request, auth.user, "CASE_EXPORT", "case", case.id, case_id=case.id)
    db.commit()
    res = file_response(rel, "application/zip", download_name=f"LEFT_사건{case.id}_동선_{task.created_at.astimezone(KST):%Y%m%d-%H%M}.zip")
    res.headers["Cache-Control"] = "no-store"
    return res
