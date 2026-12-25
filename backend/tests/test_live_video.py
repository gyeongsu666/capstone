"""시연용 실시간 영상: 카메라에 영상 업로드 + 시작 시각, 감시 대상·상태, 워커의 재생 위치."""
import io
from datetime import datetime, timedelta, timezone

import pytest

from app.media import VideoProbe
from app.watch_worker import CameraRunner, PendingClip, Source, clip_boxes, clip_range, live_position

PT = lambda lon, lat: {"type": "Point", "coordinates": [lon, lat]}  # noqa: E731


def test_live_position_waits_plays_then_ends():
    start = datetime(2026, 12, 5, 15, 30, tzinfo=timezone.utc)
    assert live_position(start, 60, start - timedelta(seconds=20)) == ("waiting", 20)
    assert live_position(start, 60, start + timedelta(seconds=15)) == ("live", 15)
    assert live_position(start, 60, start + timedelta(seconds=60)) == ("ended", 0.0)


def test_clip_range_and_boxes():
    assert clip_range(20, 60) == (15, 25)
    assert clip_range(2, 60) == (0, 7) and clip_range(58, 60) == (53, 60)
    assert clip_range(20, None) == (15, 25)
    boxes = [(14.9, 1, 1, 1, 1), (15.0, 10, 20, 30, 40), (25.0, 11, 20, 30, 40), (25.1, 1, 1, 1, 1)]
    assert clip_boxes(boxes, 15, 25) == [[0, 10, 20, 30, 40], [10, 11, 20, 30, 40]]


def test_runner_saves_clip_after_padding(monkeypatch):
    """뒤쪽 5초가 지나야 자르고, 박스는 앞 5초부터. 영상이 끝나면 기다리던 것을 바로 자른다."""
    import threading

    import app.watch_worker as ww

    saved, done = [], threading.Semaphore(0)
    monkeypatch.setattr(ww, "save_clip", lambda *a: (saved.append(a), done.release()))
    r = CameraRunner(1, Source("/data/live.mp4", datetime.now(timezone.utc), 60.0), {}, None, None)
    r.frame_size = (1280, 720)
    for i in range(0, 41):  # 0~20초, 0.5초마다
        r.remember_boxes(i / 2, [(7, (i, 0, 10, 20))])
    assert r.boxes[7][0][0] == 15.0  # 최근 5초만 남는다
    r.clips.append(PendingClip(3, 9, 7, 15.0, 25.0))
    for i in range(41, 51):
        r.flush_clips(i / 2 - 0.5)
        r.remember_boxes(i / 2, [(7, (i, 0, 10, 20))])
    assert not saved and r.boxes[7][0][0] == 15.0
    r.flush_clips(25.0)
    assert done.acquire(timeout=5)
    clip, src, boxes, size = saved[0]
    assert (clip.alert_id, src, size) == (3, "/data/live.mp4", (1280, 720)) and (boxes[0][0], boxes[-1][0]) == (0, 10) and not r.clips
    r.clips.append(PendingClip(4, 9, 7, 20.0, 30.0))
    r.flush_clips()
    assert done.acquire(timeout=5) and saved[1][0].alert_id == 4
    assert CameraRunner(1, Source("rtsp://cam/1"), {}, None, None).can_clip() is False


@pytest.fixture
def live_setup(as_user, demo_settings, monkeypatch):
    import app.analysis
    import app.routers.map_admin as map_admin

    monkeypatch.setattr(map_admin, "probe_video", lambda path: VideoProbe(duration_s=42.5, fps=30.0, width=1280, height=720,
                                                                            format_name="mov,mp4,m4a,3gp,3g2,mj2"))
    monkeypatch.setattr(app.analysis, "transcode", lambda src, dst: dst.write_bytes(b"h264-mp4"))
    admin = as_user("admin", role="admin")
    cam = admin.post("/api/cameras", {"kind": "camera", "name": "C9 감시", "location": PT(126.0, 34.0), "direction_deg": 90,
                                      "field_of_view_deg": 70}).json()["camera"]
    return admin, cam


def put_live(api, cam_id, version, starts_at, name="watch.mov"):
    return api.put(f"/api/cameras/{cam_id}/live-video", files={"file": (name, io.BytesIO(b"raw-video"), "video/quicktime")},
                   data={"starts_at": starts_at, "expected_version": str(version)})


@pytest.mark.db
def test_live_video_upload_reschedule_stream_and_clear(live_setup, as_user):
    from app.db import session_scope
    from app.media import abs_path
    from app.models import Camera

    admin, cam = live_setup
    cid = cam["camera_id"]
    assert cam["has_stream"] is False and cam["live_video"] is None

    bad = put_live(admin, cid, cam["version"], "2026-12-05T15:30:00")  # 시간대 없음
    assert bad.status_code == 422
    res = put_live(admin, cid, cam["version"], "2026-12-05T15:30:00+09:00")
    assert res.status_code == 200, res.text
    out = res.json()
    assert out["has_stream"] is True and out["version"] == cam["version"] + 1
    live = out["live_video"]
    assert live["duration_s"] == 42.5 and live["playback_url"] == f"/api/cameras/{cid}/live-video/stream"
    assert datetime.fromisoformat(live["ends_at"]) - datetime.fromisoformat(live["starts_at"]) == timedelta(seconds=42.5)
    with session_scope() as db:
        first = db.get(Camera, cid).live_video_path
    assert first.endswith(".mp4") and abs_path(first).read_bytes() == b"h264-mp4"
    assert not list(abs_path(f"live/{cid}").glob("*.upload*"))  # 올린 원본은 변환 뒤 지운다

    stale = admin.patch(f"/api/cameras/{cid}/live-video", {"starts_at": "2026-12-05T16:00:00+09:00", "expected_version": cam["version"]})
    assert stale.status_code == 409 and stale.json()["error"]["code"] == "VERSION_CONFLICT"
    moved = admin.patch(f"/api/cameras/{cid}/live-video", {"starts_at": "2026-12-05T16:00:00+09:00", "expected_version": out["version"]})
    assert moved.status_code == 200, moved.text
    assert datetime.fromisoformat(moved.json()["live_video"]["starts_at"]) == datetime(2026, 12, 5, 7, 0, tzinfo=timezone.utc)

    user = as_user("user1")
    stream = user.get(f"/api/cameras/{cid}/live-video/stream")
    assert stream.status_code == 200 and stream.headers["content-type"] == "video/mp4" and stream.content == b"h264-mp4"
    listed = next(c for c in user.get("/api/map").json()["cameras"] if c["node_id"] == cid)
    assert listed["live_video"]["duration_s"] == 42.5

    # 다시 올리면 이전 파일은 지운다
    again = put_live(admin, cid, moved.json()["version"], "2026-12-05T17:00:00+09:00", name="watch2.mp4")
    assert again.status_code == 200
    assert not abs_path(first).exists()
    with session_scope() as db:
        second = db.get(Camera, cid).live_video_path

    cleared = admin.delete(f"/api/cameras/{cid}/live-video", params={"expected_version": again.json()["version"]})
    assert cleared.status_code == 200, cleared.text
    assert cleared.json()["live_video"] is None and cleared.json()["has_stream"] is False
    assert not abs_path(second).exists()
    none = admin.patch(f"/api/cameras/{cid}/live-video", {"starts_at": "2026-12-05T16:00:00+09:00",
                                                         "expected_version": cleared.json()["version"]})
    assert none.status_code == 409 and none.json()["error"]["code"] == "LIVE_VIDEO_NOT_SET"


@pytest.mark.db
def test_live_video_rejects_non_video_and_user(live_setup, as_user):
    admin, cam = live_setup
    res = put_live(admin, cam["camera_id"], cam["version"], "2026-12-05T15:30:00+09:00", name="photo.jpg")
    assert res.status_code == 422 and res.json()["error"]["code"] == "UNSUPPORTED_VIDEO_FORMAT"
    user = as_user("user1")
    assert put_live(user, cam["camera_id"], cam["version"], "2026-12-05T15:30:00+09:00").status_code == 403


@pytest.mark.db
def test_live_camera_is_watch_target_and_waiting_counts_as_watching(live_setup, as_user, monkeypatch):
    import app.routers.watch as watch

    admin, cam = live_setup
    cid = cam["camera_id"]
    starts = (datetime.now(timezone.utc) + timedelta(minutes=5)).isoformat()
    assert put_live(admin, cid, cam["version"], starts).status_code == 200
    from app.db import session_scope

    with session_scope() as db:
        assert watch.stream_cameras(db) == [cid]
    monkeypatch.setattr(watch, "read_heartbeats", lambda ids: {cid: {"status": "waiting", "reason_code": "LIVE_NOT_STARTED",
                                                                     "stream_session_id": None, "seq": 1}})
    user = as_user("user1")
    case = user.post("/api/cases", {"title": "t", "person_type": "adult", "person_name": "김민준",
                                    "last_seen_at": "2026-11-20T08:00:00+09:00", "last_seen_location": PT(126.0, 34.0)}).json()
    with session_scope() as db:
        from app.models import Case

        db.get(Case, case["case_id"]).watch_enabled = True
    state = user.get(f"/api/cases/{case['case_id']}/watch").json()
    assert state["status"] == "watching"
    assert state["cameras"] == [{**state["cameras"][0], "camera_id": cid, "status": "waiting", "reason_code": "LIVE_NOT_STARTED"}]
