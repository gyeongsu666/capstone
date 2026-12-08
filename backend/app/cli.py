"""운영 명령. 컨테이너 안에서 `python -m app.cli <명령>`으로 실행한다(scripts/left.sh가 감싼다).

  create-admin <아이디> <이름>   첫 관리자 계정 생성. 임시 비밀번호를 한 번만 출력한다
  seed-demo-settings             시연용 임시 설정값 입력(팀 확정값이 아님, 비어 있을 때만)
  check-workers                  CPU·GPU 워커 왕복 확인
  import-osm [--bbox 남,서,북,동] [--margin 400] [--file x.json]
                                 OpenStreetMap 길 지도 가져오기(범위를 안 주면 카메라 주변 + 여유 m).
                                 가져오면 도보 그래프가 길 지도 방식으로 바뀐다(카메라 쌍 직통 경로는 안 씀)
  import-campus-roads            목포대 수치지도 기반 보행로 그래프 가져오기(기존 도로망 교체)
  recover-stuck-tasks [--minutes 10]
                                 오래 정체된 queued/running 작업·사건 기준사진·영상 상태를 failed로 복구
  cleanup-expired                만료된 sessions·idempotency_keys 행 정리
"""
import argparse
import sys
from datetime import timedelta

from sqlalchemy import delete, func, or_, select, update

from app.auth import utcnow
from app.db import session_scope
from app.models import Case, IdempotencyKey, RetentionPolicy, SystemSettings, Task, User, UserSession, Video
from app.security import hash_password, temporary_password

# Front docs/mock-scenario.md의 임시값과 같다. 팀이 정하면 관리자 화면에서 바꾼다.
DEMO_SETTINGS = {
    "walking_speed_presets": [
        {"person_type": "adult", "speed_mps": 1.2, "max_speed_mps": 1.8},
        {"person_type": "child", "speed_mps": 1.0, "max_speed_mps": 1.6},
        {"person_type": "elderly", "speed_mps": 0.8, "max_speed_mps": 1.2},
        {"person_type": "other", "speed_mps": 1.0, "max_speed_mps": 1.6},
    ],
    "default_similarity_threshold": 0.6,
    "alert_high_threshold": 0.8,
    "out_of_filter_threshold": None,  # R5 초기값은 null(예외 허용 안 함)
    "area_level_ratios": [0.5, 0.8, 1],
    "area_buffer_m": 30,
    "max_upload_bytes": 2_000_000_000,
}
DEMO_RETENTION = {
    "video_retention_days": 90,
    "closed_case_retention_days": 30,
    "alert_retention_days": 90,
    "audit_retention_days": 365,
}


def create_admin(username: str, display_name: str) -> int:
    username = username.strip()
    if not (1 <= len(username) <= 100) or not (1 <= len(display_name.strip()) <= 100):
        print("아이디와 이름은 1~100자여야 합니다.", file=sys.stderr)
        return 2
    password = temporary_password()
    with session_scope() as db:
        if db.scalar(select(User.id).where(User.username == username)):
            print(f"이미 있는 아이디입니다: {username}", file=sys.stderr)
            return 1
        db.add(
            User(
                username=username,
                display_name=display_name.strip(),
                password_hash=hash_password(password),
                role="admin",
                must_change_password=True,
            )
        )
    print(f"관리자 계정을 만들었습니다: {username}")
    print(f"임시 비밀번호(지금만 표시): {password}")
    print("첫 로그인 때 새 비밀번호(10자 이상)로 바꿔야 합니다.")
    return 0


def seed_demo_settings() -> int:
    with session_scope() as db:
        current = db.get(SystemSettings, 1)
        if current is None:
            print("system_settings가 없습니다. 먼저 migrate를 실행하세요.", file=sys.stderr)
            return 1
        if current.default_similarity_threshold is not None or current.alert_high_threshold is not None:
            print("이미 설정값이 있어 바꾸지 않았습니다(관리자 화면에서 수정).")
            return 0
        db.execute(update(SystemSettings).where(SystemSettings.id == 1).values(**DEMO_SETTINGS))
        db.execute(update(RetentionPolicy).where(RetentionPolicy.id == 1).values(**DEMO_RETENTION))
    print("시연용 임시 설정값을 넣었습니다(팀 확정값 아님).")
    return 0


def check_workers(timeout: float) -> int:
    from app.tasks import ping

    failed = False
    for queue in ("default", "analysis"):
        try:
            result = ping.apply_async(queue=queue).get(timeout=timeout)
            print(f"[{queue}] OK {result}")
        except Exception as e:
            failed = True
            print(f"[{queue}] 응답 없음: {type(e).__name__} {e}", file=sys.stderr)
    return 1 if failed else 0


def import_osm_cmd(bbox: str | None, margin: float, file: str | None) -> int:
    from app.osm_import import import_osm

    box = None
    if bbox:
        try:
            box = tuple(float(v) for v in bbox.split(","))
            assert len(box) == 4 and box[0] < box[2] and box[1] < box[3]
        except (ValueError, AssertionError):
            print("--bbox는 남,서,북,동(위도,경도,위도,경도) 숫자 4개예요.", file=sys.stderr)
            return 2
    try:
        with session_scope() as db:
            stats = import_osm(db, bbox=box, margin_m=margin, file=file)
    except ValueError as e:
        print(str(e), file=sys.stderr)
        return 1
    print(f"길 지도를 가져왔습니다: 교차점 {stats['nodes']}개, 구간 {stats['edges']}개, 총 {stats['total_m']}m"
          f", 덩어리 {stats['components']}개(짧은 조각 구간 {stats['dropped_edges']}개 제외), 범위 {stats['bbox']}")
    print("데이터 © OpenStreetMap contributors (ODbL)")
    return 0


def import_campus_roads_cmd() -> int:
    from app.campus_road_import import import_campus_roads

    with session_scope() as db:
        stats = import_campus_roads(db)
    print(f"캠퍼스 수치지도 보행로를 저장했습니다: 교차점 {stats['nodes']}개, 구간 {stats['edges']}개, "
          f"총 {stats['total_m']}m, 범위 {stats['bbox']}")
    return 0


def recover_stuck_tasks_cmd(minutes: int, queued_minutes: int = 480) -> int:
    """오래 멈춘 running 작업과 선행 실행 없이 고립된 queued 작업만 failed로 복구한다."""
    from app.task_stale import best_effort_revoke, is_task_stale

    if minutes < 1 or queued_minutes < 1:
        print("--minutes와 --queued-minutes는 1 이상이어야 합니다.", file=sys.stderr)
        return 2
    now = utcnow()
    running_timeout = timedelta(minutes=minutes)
    queued_max_age = timedelta(minutes=queued_minutes)
    err_code = "TASK_STALE_TIMEOUT"
    err_msg = "작업이 오래 멈춰 실패로 전환했어요. 다시 시도해 주세요."
    task_count = case_count = video_count = 0
    revoked_ids: list = []
    with session_scope() as db:
        active_tasks = db.scalars(select(Task).where(Task.status.in_(("queued", "running")))).all()
        # running을 먼저 평가해야 죽은 running이 뒤따르는 queued를 잘못 보호하지 않는다
        active_tasks.sort(key=lambda t: (0 if t.status == "running" else 1, t.created_at))
        for t in active_tasks:
            if is_task_stale(
                db,
                t,
                now=now,
                running_timeout=running_timeout,
                queued_max_age=queued_max_age,
            ):
                t.status, t.stage, t.updated_at = "failed", "failed", now
                t.error = {"code": err_code, "message": err_msg, "retryable": True}
                task_count += 1
                revoked_ids.append(t.id)
        db.flush()

        stuck_cases = db.scalars(select(Case).where(Case.query_status.in_(("queued", "running")))).all()
        for c in stuck_cases:
            t = db.get(Task, c.query_task_id) if c.query_task_id else None
            if is_task_stale(
                db,
                t,
                now=now,
                running_timeout=running_timeout,
                queued_max_age=queued_max_age,
                fallback_status=c.query_status,
                fallback_last_touch=c.query_updated_at,
            ):
                code = (t.error.get("code") if t and isinstance(t.error, dict) and t.error.get("code") else None) or err_code
                c.query_status = "failed"
                c.query_error_code = str(code)
                c.query_updated_at = now
                case_count += 1

        stuck_videos = db.scalars(select(Video).where(Video.status.in_(("queued", "running")))).all()
        for v in stuck_videos:
            t = db.get(Task, v.task_id) if v.task_id else None
            last_touch = v.heartbeat_at or v.updated_at or v.created_at
            if is_task_stale(
                db,
                t,
                now=now,
                running_timeout=running_timeout,
                queued_max_age=queued_max_age,
                fallback_status=v.status,
                fallback_last_touch=last_touch,
            ):
                code = (t.error.get("code") if t and isinstance(t.error, dict) and t.error.get("code") else None) or err_code
                msg = (t.error.get("message") if t and isinstance(t.error, dict) and t.error.get("message") else None) or err_msg
                v.status, v.stage = "failed", "failed"
                v.error_code, v.error_message = str(code), str(msg)
                v.updated_at = now
                video_count += 1
    for tid in revoked_ids:
        best_effort_revoke(tid)
    print(
        f"정체 작업 복구 완료(running={minutes}분, queued상한={queued_minutes}분): "
        f"tasks={task_count}, cases={case_count}, videos={video_count}"
    )
    return 0


def cleanup_expired_cmd() -> int:
    """만료된 sessions와 idempotency_keys 행을 삭제한다."""
    now = utcnow()
    with session_scope() as db:
        del_sessions = db.execute(
            delete(UserSession).where(or_(UserSession.expires_at < now, UserSession.absolute_expires_at < now))
        ).rowcount or 0
        del_idem = db.execute(delete(IdempotencyKey).where(IdempotencyKey.expires_at < now)).rowcount or 0
    print(f"만료 데이터 정리 완료: sessions={del_sessions}, idempotency_keys={del_idem}")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m app.cli", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    a = sub.add_parser("create-admin")
    a.add_argument("username")
    a.add_argument("display_name")
    sub.add_parser("seed-demo-settings")
    w = sub.add_parser("check-workers")
    w.add_argument("--timeout", type=float, default=30)
    o = sub.add_parser("import-osm")
    o.add_argument("--bbox")
    o.add_argument("--margin", type=float, default=400)
    o.add_argument("--file")
    sub.add_parser("import-campus-roads")
    rs = sub.add_parser("recover-stuck-tasks")
    rs.add_argument("--minutes", type=int, default=10)
    rs.add_argument("--queued-minutes", type=int, default=480)
    sub.add_parser("cleanup-expired")
    args = parser.parse_args(argv)
    if args.command == "create-admin":
        return create_admin(args.username, args.display_name)
    if args.command == "seed-demo-settings":
        return seed_demo_settings()
    if args.command == "import-osm":
        return import_osm_cmd(args.bbox, args.margin, args.file)
    if args.command == "import-campus-roads":
        return import_campus_roads_cmd()
    if args.command == "recover-stuck-tasks":
        return recover_stuck_tasks_cmd(args.minutes, args.queued_minutes)
    if args.command == "cleanup-expired":
        return cleanup_expired_cmd()
    return check_workers(args.timeout)


if __name__ == "__main__":
    sys.exit(main())
