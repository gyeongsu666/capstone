"""확정 동선 내려받기: 표·이름·박스 규칙, ZIP 내용, 접수·권한·이용 기록."""
import csv
import io
import os
import time
import zipfile
from datetime import datetime, timedelta, timezone

import pytest

import app.export_worker as ew
from tests.test_tracking_flow import T0, decide, search, world  # noqa: F401 (world는 픽스처)

AT = datetime(2026, 12, 16, 5, 45, 39, tzinfo=timezone.utc)


def scene(order=1, camera="C4 자연과학대학", **kw):
    base = dict(order=order, camera=camera, lat=34.91, lon=126.437, start_at=AT, end_at=AT + timedelta(seconds=9), similarity=0.7149,
                live=False, decided_by="김수색", decided_at=AT + timedelta(hours=1), image=None, clip=None)
    return ew.ExportScene(**{**base, **kw})


def data_of(scenes, legs=()):
    return ew.ExportData(7, "실종 사건", "홍길동 (성인)", "빨간 상의", AT, "정문", "김수색", AT, list(scenes), list(legs))


def test_video_name_is_safe_and_in_korean_time():
    assert ew.video_file_name(scene()) == "01_C4_자연과학대학_20261216-144539.mp4"
    assert ew.video_file_name(scene(12, 'a/b:c*?"<>|..')) == "12_a_b_c_20261216-144539.mp4"
    assert ew.video_file_name(scene(1, "../..")).startswith("01_camera_")


def test_csv_opens_in_excel_and_has_no_formula():
    raw = ew.route_csv(data_of([scene(video_name="01.mp4"), scene(2, "=1+1", similarity=None, live=True)]))
    assert raw.startswith(b"\xef\xbb\xbf")
    rows = list(csv.reader(io.StringIO(raw.decode("utf-8-sig"))))
    assert rows[0] == ew.CSV_COLUMNS
    assert rows[1] == ["1", "C4 자연과학대학", "34.910000", "126.437000", "2026-12-16 14:45:39", "2026-12-16 14:45:48", "0.71", "녹화 영상",
                       "김수색", "2026-12-16 15:45:39", "01.mp4"]
    assert rows[2][1] == "'=1+1" and rows[2][6] == "" and rows[2][7] == "실시간" and rows[2][10] == ""


def test_box_follows_player_rule():
    boxes = [[1.0, 0, 0, 10, 20], [2.0, 10, 0, 10, 20], [6.0, 50, 0, 10, 20]]
    assert ew.box_at(boxes, 1.5) == (5, 0, 10, 20)
    assert ew.box_at(boxes, 0.8) == (0, 0, 10, 20) and ew.box_at(boxes, 0.5) is None and ew.box_at(boxes, 6.5) is None
    assert ew.box_at(boxes, 2.4) == (10, 0, 10, 20) and ew.box_at(boxes, 4) is None and ew.box_at(boxes, 5.7) == (50, 0, 10, 20)
    assert ew.box_at([], 1) is None


@pytest.mark.parametrize("n", [1, 2, 25])
def test_report_makes_pages(n):
    """장면 하나, 같은 카메라 연속, 여러 쪽 모두 그려진다."""
    scenes = [scene(i + 1, lat=34.91 + (i // 2) * 0.001) for i in range(n)]
    legs = [([], 0.0, 0.0) if i % 2 == 0 else ([], None, None) for i in range(n - 1)]
    pages = ew.report_pages(data_of(scenes, legs))
    assert len(pages) == (1 if n < 4 else len(pages)) and (n < 25 or len(pages) >= 4)
    assert ew.report_pdf(data_of(scenes, legs)).startswith(b"%PDF")


@pytest.mark.db
def test_export_flow(world, as_user, monkeypatch):  # noqa: F811
    from sqlalchemy import select

    import app.routers.export as export_router
    from app.db import session_scope
    from app.media import abs_path
    from app.models import AuditLog

    admin, user, cid, ids, (c1, wp, c2) = world
    sent = []
    monkeypatch.setattr(export_router, "publish", lambda db, task, kwargs: sent.append((str(task.id), kwargs)))
    empty = user.post(f"/api/cases/{cid}/exports", {})
    assert empty.status_code == 409 and empty.json()["error"]["code"] == "ROUTE_EMPTY"

    run = search(user, cid)
    assert decide(user, cid, run["search_id"], ids["good"], "confirmed").status_code == 201
    run = search(user, cid)
    assert decide(user, cid, run["search_id"], ids["mid"], "confirmed").status_code == 201
    res = user.post(f"/api/cases/{cid}/exports", {})
    assert res.status_code == 202, res.text
    tid = res.json()["task_id"]
    assert user.post(f"/api/cases/{cid}/exports", {}).json()["task_id"] == tid and len(sent) == 1  # 만드는 중이면 같은 작업
    url = f"/api/cases/{cid}/exports/{tid}/file"
    assert user.get(url).json()["error"]["code"] == "MEDIA_NOT_FOUND"

    clips = []

    def fake_clip(clip, dst):
        clips.append(clip)
        if len(clips) == 2:
            raise ValueError("깨진 영상")
        dst.write_bytes(b"mp4")

    monkeypatch.setattr(ew, "write_clip", fake_clip)
    old = abs_path("exports/999/old.zip")
    old.parent.mkdir(parents=True, exist_ok=True)
    old.write_bytes(b"x")
    os.utime(old, (time.time() - 4000,) * 2)
    assert ew.run_case_export(tid, cid) == {"case_id": cid}
    assert not old.exists()  # 한 시간 지난 파일은 정리
    task = user.get(f"/api/tasks/{tid}").json()
    assert (task["kind"], task["status"], task["progress"]) == ("case_export", "done", 100)
    assert (clips[0].start_s, clips[0].end_s, clips[0].size, clips[0].boxes) == (215, 230, (1920, 1080), [[220, 10, 10, 50, 100]])

    got = user.get(url)
    assert got.status_code == 200 and got.headers["content-type"] == "application/zip" and got.headers["cache-control"] == "no-store"
    z = zipfile.ZipFile(io.BytesIO(got.content))
    start = (T0 + timedelta(seconds=220)).astimezone(ew.KST)
    video = f"01_C2_후문_{start:%Y%m%d-%H%M%S}.mp4"
    assert sorted(z.namelist()) == sorted([f"영상/{video}", "동선.csv", "보고서.pdf"]) and z.testzip() is None
    rows = list(csv.reader(io.StringIO(z.read("동선.csv").decode("utf-8-sig"))))
    assert [r[0] for r in rows[1:]] == ["1", "2"] and [r[10] for r in rows[1:]] == [video, ""]  # 실패한 장면은 표에만
    assert [r[6] for r in rows[1:]] == ["0.90", "0.70"]

    other = as_user("other")
    assert other.get(url).status_code == 404 and other.post(f"/api/cases/{cid}/exports", {}).status_code == 404
    with session_scope() as db:
        logs = db.scalars(select(AuditLog).where(AuditLog.action == "CASE_EXPORT")).all()
        assert [(a.case_id, a.result) for a in logs] == [(cid, "success")]
    assert ew.run_case_export(tid, cid) == {"skipped": True}  # 큐가 다시 보내도 한 번만
    assert user.post(f"/api/cases/{cid}/exports", {}).json()["task_id"] != tid  # 끝난 뒤에는 새로 만든다
