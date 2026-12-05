"""4단계: 영상 등록·조회·재처리, 사건 영상, 기준 대상(사진·트랙렛), 분석 보조 함수."""
import io
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import select

from app.media import VideoProbe

PT = lambda lon, lat: {"type": "Point", "coordinates": [lon, lat]}  # noqa: E731
START = "2026-11-20T09:00:00+09:00"


@pytest.fixture
def fake_probe(monkeypatch):
    import app.routers.videos as videos

    monkeypatch.setattr(videos, "probe_video", lambda path: VideoProbe(duration_s=60.0, fps=30.0, width=1920, height=1080,
                                                                         format_name="mov,mp4,m4a,3gp,3g2,mj2"))


@pytest.fixture
def setup(as_user, demo_settings, fake_probe):
    admin = as_user("admin", role="admin")
    cam = admin.post("/api/cameras", {"kind": "camera", "name": "C1 정문", "location": PT(126.0, 34.0), "direction_deg": 90,
                                      "field_of_view_deg": 70}).json()["camera"]["camera_id"]
    return admin, cam


def upload(api, cam, data=b"fake-mp4-bytes", name="a.mp4", start=START, idem=None):
    return api.post("/api/videos", files={"file": (name, io.BytesIO(data), "video/mp4")},
                    data={"camera_id": str(cam), "recorded_start_at": start}, idem=idem)


def make_done_video_with_tracklet(video_id, model="person-reidentification-retail-0287", trajectory=None):
    """분석이 끝난 것처럼 트랙렛 하나와 벡터·썸네일을 넣는다."""
    from app.db import session_scope
    from app.media import abs_path
    from app.models import Tracklet, TrackletEmbedding, Video

    with session_scope() as db:
        v = db.get(Video, video_id)
        v.status, v.stage, v.progress = "done", "done", 100
        thumb = f"tracklets/{video_id}/00001/00010.jpg"
        p = abs_path(thumb)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(b"\xff\xd8\xff\xe0fakejpeg")
        t = Tracklet(video_id=video_id, camera_id=v.camera_id, track_no=1,
                     start_at=v.recorded_start_at + timedelta(seconds=10), end_at=v.recorded_start_at + timedelta(seconds=14),
                     trajectory=trajectory or [[10.0, 100, 200, 50, 120], [14.0, 1800, 200, 50, 120]], thumbnail_path=thumb)
        db.add(t)
        db.flush()
        vec = [0.0] * 256
        vec[0] = 1.0
        db.add(TrackletEmbedding(tracklet_id=t.id, model_name=model, embedding=vec))
        return t.id


@pytest.mark.db
def test_upload_video_queues_analysis_and_is_idempotent(setup, sent_tasks):
    admin, cam = setup
    res = upload(admin, cam, idem="k1")
    assert res.status_code == 202, res.text
    body = res.json()
    assert body["status"] == "queued" and body["progress"] == 0 and body["warnings"] == []
    assert sent_tasks[-1]["name"] == "refind.video.analyze.v1" and sent_tasks[-1]["queue"] == "analysis"
    assert sent_tasks[-1]["kwargs"]["video_id"] == body["video_id"]
    again = upload(admin, cam, idem="k1")
    assert again.json() == body  # 같은 파일·같은 키 → 같은 응답, 새 영상 없음
    other = upload(admin, cam, data=b"different", idem="k1")
    assert other.status_code == 409 and other.json()["error"]["code"] == "IDEMPOTENCY_KEY_REUSED"

    v = admin.get(f"/api/videos/{body['video_id']}").json()
    assert v["analysis"]["status"] == "queued" and v["analysis"]["task_id"] == body["task_id"]
    assert v["scope"] == "global" and v["camera_name"] == "C1 정문" and v["playback_url"] is None
    assert v["location"] == PT(126.0, 34.0) and v["duration_s"] == 60.0

    overlap = upload(admin, cam, data=b"second", start="2026-11-20T09:00:30+09:00")
    assert overlap.json()["warnings"][0]["code"] == "RECORDING_OVERLAP"
    assert overlap.json()["warnings"][0]["related_video_ids"] == [body["video_id"]]

    stats = admin.get("/api/videos/stats").json()
    assert stats["total"] == 2 and stats["by_status"]["queued"] == 2 and stats["by_camera"][0]["camera_id"] == cam
    assert [i["video_id"] for i in admin.get("/api/videos").json()["items"]] == [overlap.json()["video_id"], body["video_id"]]


@pytest.mark.db
def test_upload_validation(setup):
    admin, cam = setup
    bad_ext = upload(admin, cam, name="a.txt")
    assert bad_ext.status_code == 422 and bad_ext.json()["error"]["code"] == "UNSUPPORTED_VIDEO_FORMAT"
    no_cam = upload(admin, 999)
    assert no_cam.status_code == 422 and no_cam.json()["error"]["code"] == "CAMERA_NOT_FOUND"
    future = upload(admin, cam, start="2099-01-01T00:00:00+09:00")
    assert future.json()["error"]["code"] == "INVALID_RECORDED_START_AT"


@pytest.mark.db
def test_retry_only_failed(setup, sent_tasks):
    from app.db import session_scope
    from app.models import Video

    admin, cam = setup
    vid = upload(admin, cam).json()["video_id"]
    busy = admin.post(f"/api/videos/{vid}/analysis", {"reason": "다시"})
    assert busy.status_code == 409
    with session_scope() as db:
        v = db.get(Video, vid)
        v.status, v.stage, v.error_code = "failed", "failed", "TRANSCODE_FAILED"
    ok = admin.post(f"/api/videos/{vid}/analysis", {"reason": "다시"})
    assert ok.status_code == 202, ok.text
    v = admin.get(f"/api/videos/{vid}").json()["analysis"]
    assert v["seq"] == 2 and v["status"] == "queued" and v["error_code"] is None and v["task_id"] == ok.json()["task_id"]
    make_done_video_with_tracklet(vid)
    done = admin.post(f"/api/videos/{vid}/analysis", {"reason": "또"})
    assert done.json()["error"]["code"] == "ANALYSIS_ALREADY_DONE"


@pytest.mark.db
def test_delete_video_removes_results_and_files(setup, as_user):
    from app.db import session_scope
    from app.media import abs_path
    from sqlalchemy import func, select

    from app.models import Case, Tracklet, TrackletEmbedding, Video

    admin, cam = setup
    vid = upload(admin, cam).json()["video_id"]
    tid = make_done_video_with_tracklet(vid)
    user = as_user("user1")
    assert user.delete(f"/api/videos/{vid}").status_code == 403  # 관리자만

    # 사건 기준 대상으로 쓰는 장면이 있으면 거절
    case = user.post("/api/cases", {"title": "t", "person_type": "child", "person_name": "김민준",
                                    "last_seen_at": "2026-11-20T08:00:00+09:00", "last_seen_location": PT(126.0, 34.0)}).json()
    q = user.post(f"/api/cases/{case['case_id']}/query/tracklet", {"tracklet_id": str(tid), "expected_query_version": 1})
    assert q.status_code == 200, q.text
    ref = admin.delete(f"/api/videos/{vid}")
    assert ref.status_code == 409 and ref.json()["error"]["code"] == "RESULT_REFERENCED"
    with session_scope() as db:
        db.get(Case, int(case["case_id"])).query_tracklet_id = None

    # 분석 중(워커 신호가 살아 있음)이면 거절, 5분 넘게 끊겼으면 지울 수 있다
    with session_scope() as db:
        v = db.get(Video, vid)
        v.status, v.heartbeat_at = "running", datetime.now(timezone.utc)
    assert admin.delete(f"/api/videos/{vid}").json()["error"]["code"] == "VIDEO_ANALYSIS_IN_PROGRESS"
    with session_scope() as db:
        db.get(Video, vid).heartbeat_at = datetime.now(timezone.utc) - timedelta(minutes=10)

    ok = admin.delete(f"/api/videos/{vid}")
    assert ok.status_code == 200 and ok.json() == {"id": str(vid), "deleted": True}
    with session_scope() as db:
        assert db.get(Video, vid) is None and db.get(Tracklet, tid) is None
        assert db.scalar(select(func.count()).select_from(TrackletEmbedding).where(TrackletEmbedding.tracklet_id == tid)) == 0
    assert not abs_path(f"videos/{vid}").exists() and not abs_path(f"tracklets/{vid}").exists()
    assert admin.get(f"/api/videos/{vid}").status_code == 404
    assert admin.delete(f"/api/videos/{vid}").status_code == 404


@pytest.mark.db
def test_update_video_moves_results(setup, as_user):
    from app.db import session_scope
    from app.models import Case, SearchCandidate, SearchRun, Tracklet, Video

    admin, cam = setup
    cam2 = admin.post("/api/cameras", {"kind": "camera", "name": "C2 후문", "location": PT(126.001, 34.0), "direction_deg": 0,
                                       "field_of_view_deg": 70}).json()["camera"]["camera_id"]
    vid = upload(admin, cam).json()["video_id"]
    tid = make_done_video_with_tracklet(vid)
    user = as_user("user1")
    assert user.patch(f"/api/videos/{vid}", {"recorded_start_at": "2026-11-20T10:00:00+09:00"}).status_code == 403
    assert admin.patch(f"/api/videos/{vid}", {}).status_code == 422
    assert admin.patch(f"/api/videos/{vid}", {"camera_id": 999999}).json()["error"]["code"] == "CAMERA_NOT_FOUND"

    # 이 영상 장면이 후보였던 검색은 고친 뒤 낡은 검색이 된다
    case = user.post("/api/cases", {"title": "t", "person_type": "child", "person_name": "김민준",
                                    "last_seen_at": "2026-11-20T08:00:00+09:00", "last_seen_location": PT(126.0, 34.0)}).json()
    with session_scope() as db:
        c = db.get(Case, int(case["case_id"]))
        run = SearchRun(case_id=c.id, query_version=1, conditions_version=1, case_version=c.version,
                        similarity_threshold=0.6, created_by=c.owner_id, status="done")
        db.add(run)
        db.flush()
        db.add(SearchCandidate(search_id=run.id, tracklet_id=tid, rank=1, similarity=0.9, clip_start_s=5, clip_end_s=19))
        run_id = run.id

    res = admin.patch(f"/api/videos/{vid}", {"recorded_start_at": "2026-11-20T10:00:00+09:00", "camera_id": cam2})
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["camera_id"] == cam2 and body["camera_name"] == "C2 후문"
    assert datetime.fromisoformat(body["recorded_start_at"]) == datetime.fromisoformat("2026-11-20T10:00:00+09:00")
    with session_scope() as db:
        t = db.get(Tracklet, tid)
        assert t.camera_id == cam2
        assert t.start_at == datetime.fromisoformat("2026-11-20T10:00:10+09:00")  # 영상 안 10초 위치는 그대로
        assert t.end_at == datetime.fromisoformat("2026-11-20T10:00:14+09:00")
        assert db.get(SearchRun, run_id).invalidated_at is not None
    scene = admin.get(f"/api/tracklets/{tid}").json()
    assert scene["media"]["clip_start_s"] == 5.0 and scene["trajectory"][0]["offset_s"] == 10.0

    # 같은 값이면 그대로, 기준 대상으로 쓰는 장면이 있으면 거절
    assert admin.patch(f"/api/videos/{vid}", {"camera_id": cam2}).status_code == 200
    q = user.post(f"/api/cases/{case['case_id']}/query/tracklet", {"tracklet_id": str(tid), "expected_query_version": 1})
    assert q.status_code == 200, q.text
    ref = admin.patch(f"/api/videos/{vid}", {"recorded_start_at": START})
    assert ref.status_code == 409 and ref.json()["error"]["code"] == "RESULT_REFERENCED"
    with session_scope() as db:
        db.get(Case, int(case["case_id"])).query_tracklet_id = None
        v = db.get(Video, vid)
        v.status, v.heartbeat_at = "running", datetime.now(timezone.utc)
    assert admin.patch(f"/api/videos/{vid}", {"recorded_start_at": START}).json()["error"]["code"] == "VIDEO_ANALYSIS_IN_PROGRESS"


@pytest.mark.db
def test_tracklets_scene_thumbnail_and_stream(setup, as_user):
    from app.db import session_scope
    from app.media import abs_path
    from app.models import Video

    admin, cam = setup
    vid = upload(admin, cam).json()["video_id"]
    user = as_user("user1")
    not_ready = user.get(f"/api/videos/{vid}/tracklets")
    assert not_ready.status_code == 409 and not_ready.json()["error"]["code"] == "VIDEO_NOT_READY"
    tid = make_done_video_with_tracklet(vid)
    items = user.get(f"/api/videos/{vid}/tracklets").json()["items"]
    assert items[0]["tracklet_id"] == str(tid) and items[0]["embedding_dimension"] == 256
    assert items[0]["thumbnail_url"] == f"/api/tracklets/{tid}/thumbnail"
    scene = user.get(f"/api/tracklets/{tid}").json()
    assert scene["media"]["clip_start_s"] == 5.0 and scene["media"]["clip_end_s"] == 19.0  # 10~14초 ± 5초
    assert scene["trajectory"][0] == {"offset_s": 10.0, "x_px": 100.0, "y_px": 200.0, "width_px": 50.0, "height_px": 120.0}
    assert scene["source_width_px"] == 1920 and scene["media"]["highlight_status"] == "not_available"
    thumb = user.get(f"/api/tracklets/{tid}/thumbnail")
    assert thumb.status_code == 200 and thumb.headers["content-type"] == "image/jpeg"
    assert user.get(f"/api/videos/{vid}/stream").json()["error"]["code"] == "VIDEO_NOT_READY"
    p = abs_path(f"videos/{vid}/playback.mp4")
    p.write_bytes(b"0123456789")
    with session_scope() as db:
        db.get(Video, vid).playback_path = f"videos/{vid}/playback.mp4"
    part = user.get(f"/api/videos/{vid}/stream", headers={"Range": "bytes=2-5"})
    assert part.status_code == 206 and part.content == b"2345"  # 구간 재생
    assert user.get(f"/api/tracklets/{tid}/highlight").status_code == 501


@pytest.mark.db
def test_case_video_creates_case_only_camera(setup, as_user, sent_tasks):
    admin, cam = setup
    owner, stranger = as_user("owner"), as_user("stranger")
    cid = owner.post("/api/cases", {"title": "t", "person_type": "adult", "person_name": "홍길동",
                                    "last_seen_at": "2026-11-20T08:00:00+09:00", "last_seen_location": PT(126.0, 34.0)}).json()["case_id"]
    res = owner.post(f"/api/cases/{cid}/videos", files={"file": ("b.mov", io.BytesIO(b"cctv"), "video/quicktime")},
                     data={"longitude": "126.002", "latitude": "34.001", "direction_deg": "45",
                           "recorded_start_at": START, "camera_name": "편의점 CCTV"})
    assert res.status_code == 202, res.text
    names = [t["name"] for t in sent_tasks]
    assert "refind.video.analyze.v1" in names and names.count("left.walk.recalculate") >= 2
    vid = res.json()["video_id"]
    video = owner.get(f"/api/videos/{vid}").json()
    assert video["scope"] == "case" and video["case_id"] == cid and video["direction_deg"] == 45
    assert stranger.get(f"/api/videos/{vid}").status_code == 404
    assert [v["video_id"] for v in owner.get(f"/api/cases/{cid}/videos").json()["items"]] == [vid]
    global_names = [c["name"] for c in owner.get("/api/cameras").json()["items"]]
    case_names = [c["name"] for c in owner.get("/api/cameras", params={"case_id": cid}).json()["items"]]
    assert "편의점 CCTV" not in global_names and "편의점 CCTV" in case_names
    assert admin.get("/api/videos/stats").json()["total"] == 0  # 사건 전용 영상은 전역 집계에서 제외


def _png(w=64, h=128):
    from PIL import Image

    buf = io.BytesIO()
    Image.new("RGB", (w, h), (200, 30, 30)).save(buf, "PNG")
    return buf.getvalue()


@pytest.mark.db
def test_query_photo_flow(setup, as_user, sent_tasks, tmp_path):
    admin, cam = setup
    user = as_user("user1")
    case = user.post("/api/cases", {"title": "t", "person_type": "child", "person_name": "김민준",
                                    "last_seen_at": "2026-11-20T08:00:00+09:00", "last_seen_location": PT(126.0, 34.0)}).json()
    cid, v = case["case_id"], case["query"]["query_version"]
    bad = user.post(f"/api/cases/{cid}/query/photo", files={"photo": ("x.png", io.BytesIO(b"not-image"), "image/png")},
                    data={"expected_query_version": str(v)})
    assert bad.status_code == 422 and bad.json()["error"]["code"] == "INVALID_IMAGE"
    from PIL import Image

    from app.media import check_image

    mpo = tmp_path / "iphone.jpg"
    frame = Image.new("RGB", (64, 128), (10, 20, 30))
    frame.save(mpo, "MPO", save_all=True, append_images=[frame])
    assert check_image(mpo) == (".jpg", 64, 128)  # 아이폰 MPO도 JPEG로 받는다
    ok = user.post(f"/api/cases/{cid}/query/photo", files={"photo": ("x.png", io.BytesIO(_png()), "image/png")},
                   data={"expected_query_version": str(v)})
    assert ok.status_code == 202, ok.text
    assert ok.json()["query_version"] == v + 1 and sent_tasks[-1]["name"] == "left.query.embed"
    assert sent_tasks[-1]["kwargs"] == {"task_id": ok.json()["task_id"], "case_id": cid, "query_version": v + 1}
    c = user.get(f"/api/cases/{cid}").json()
    assert c["query"]["status"] == "queued" and c["query"]["source_type"] == "photo"
    assert c["query"]["photo_url"] == f"/api/cases/{cid}/query/photo"
    busy = user.post(f"/api/cases/{cid}/query/photo", files={"photo": ("x.png", io.BytesIO(_png()), "image/png")},
                     data={"expected_query_version": str(v + 1)})
    assert busy.status_code == 409 and busy.json()["error"]["code"] == "QUERY_UPDATE_IN_PROGRESS"
    stale = user.post(f"/api/cases/{cid}/query/photo", files={"photo": ("x.png", io.BytesIO(_png()), "image/png")},
                      data={"expected_query_version": str(v)})
    assert stale.json()["error"]["code"] == "QUERY_VERSION_CONFLICT"
    img = user.get(f"/api/cases/{cid}/query/photo")
    assert img.status_code == 200 and img.headers["content-type"] == "image/jpeg" and img.content[:2] == b"\xff\xd8"


@pytest.mark.db
def test_query_photo_iphone_heic_and_rotation_become_upright_jpeg(setup, as_user):
    """아이폰 기본 HEIC와 EXIF 회전값이 있는 JPEG를 받아, 바로 세운 JPEG로 저장한다."""
    from PIL import Image
    from pillow_heif import register_heif_opener

    from app.db import session_scope
    from app.media import abs_path
    from app.models import Case

    register_heif_opener()
    user = as_user("user1")

    def new_case():
        c = user.post("/api/cases", {"title": "t", "person_type": "adult", "person_name": "김민준",
                                     "last_seen_at": "2026-11-20T08:00:00+09:00", "last_seen_location": PT(126.0, 34.0)}).json()
        return c["case_id"], c["query"]["query_version"]

    def stored(cid):
        with session_scope() as db:
            path = abs_path(db.get(Case, cid).query_photo_path)
        with Image.open(path) as im:
            return path.suffix, im.format, im.size, im.getexif().get(0x0112)

    heic = io.BytesIO()
    Image.new("RGB", (64, 128), (10, 120, 30)).save(heic, "HEIF")
    cid, v = new_case()
    res = user.post(f"/api/cases/{cid}/query/photo", files={"photo": ("IMG_0001.HEIC", io.BytesIO(heic.getvalue()), "image/heic")},
                    data={"expected_query_version": str(v)})
    assert res.status_code == 202, res.text
    assert stored(cid) == (".jpg", "JPEG", (64, 128), None)

    # 세로로 찍은 사진: 픽셀은 가로(128×64)로 저장되고 회전값 6(시계 방향 90°)이 붙는다
    rotated = io.BytesIO()
    exif = Image.Exif()
    exif[0x0112] = 6
    Image.new("RGB", (128, 64), (200, 30, 30)).save(rotated, "JPEG", exif=exif)
    cid, v = new_case()
    res = user.post(f"/api/cases/{cid}/query/photo", files={"photo": ("IMG_0002.JPG", io.BytesIO(rotated.getvalue()), "image/jpeg")},
                    data={"expected_query_version": str(v), "person_bbox": "[0, 60, 64, 68]"})
    assert res.status_code == 202, res.text  # 사람 영역은 세운 뒤 크기(64×128) 기준
    assert stored(cid) == (".jpg", "JPEG", (64, 128), None)


@pytest.mark.db
def test_query_tracklet_copies_vector(setup, as_user):
    admin, cam = setup
    vid = upload(admin, cam).json()["video_id"]
    tid = make_done_video_with_tracklet(vid)
    user = as_user("user1")
    case = user.post("/api/cases", {"title": "t", "person_type": "child", "person_name": "김민준",
                                    "last_seen_at": "2026-11-20T08:00:00+09:00", "last_seen_location": PT(126.0, 34.0)}).json()
    res = user.post(f"/api/cases/{case['case_id']}/query/tracklet", {"tracklet_id": str(tid), "expected_query_version": 1})
    assert res.status_code == 200, res.text
    q = res.json()
    assert q["status"] == "ready" and q["source_type"] == "tracklet" and q["tracklet_id"] == str(tid)
    assert q["model_name"] == "person-reidentification-retail-0287" and q["embedding_dimension"] == 256 and q["query_version"] == 2
    vid2 = upload(admin, cam, data=b"v2").json()["video_id"]
    other = make_done_video_with_tracklet(vid2, model="osnet")
    mm = user.post(f"/api/cases/{case['case_id']}/query/tracklet", {"tracklet_id": str(other), "expected_query_version": 2})
    assert mm.status_code == 409 and mm.json()["error"]["code"] == "MODEL_MISMATCH"


# ---------------------------------------------------------------- 분석 보조 함수(DB 없음)
def test_progress_is_floor_99_until_saved():
    from app.analysis import progress_value

    assert progress_value(0, 100) == 0 and progress_value(50, 100) == 49 and progress_value(100, 100) == 99
    assert progress_value(5, None) == 0


def test_entry_exit_nodes_from_frame_edges():
    from app.analysis import entry_exit_nodes, nearest_edge

    assert nearest_edge((0, 400, 100, 300), 1920, 1080) == "left"
    assert nearest_edge((900, 400, 100, 200), 1920, 1080) is None  # 화면 가운데
    traj = [[0.0, 10, 400, 80, 300], [3.0, 1830, 400, 80, 300]]
    assert entry_exit_nodes(traj, {"left": 7, "right": 9}, 1920, 1080) == (7, 9)
    assert entry_exit_nodes(traj, {}, 1920, 1080) == (None, None)


def test_pick_person_rules():
    from app.analysis import AnalysisError
    from app.query_worker import pick_person

    assert pick_person([(1, 2, 30, 80)], None) == (1, 2, 30, 80)
    assert pick_person([], [10, 20, 30, 40]) == (10, 20, 40, 60)
    with pytest.raises(AnalysisError) as e:
        pick_person([(0, 0, 1, 1), (2, 2, 3, 3)], None)
    assert e.value.code == "MULTIPLE_PERSONS"
    with pytest.raises(AnalysisError) as e:
        pick_person([], None)
    assert e.value.code == "NO_PERSON_DETECTED"


def test_clip_window_clamps_to_video():
    from types import SimpleNamespace

    from app.video_view import clip_window

    t0 = datetime(2026, 11, 20, tzinfo=timezone.utc)
    v = SimpleNamespace(recorded_start_at=t0, duration_s=20.0)
    assert clip_window(v, t0 + timedelta(seconds=2), t0 + timedelta(seconds=18)) == (0.0, 20.0)
    assert clip_window(v, t0 + timedelta(seconds=8), t0 + timedelta(seconds=9)) == (3.0, 14.0)


@pytest.mark.db
def test_demo_time_alignment_moves_everything_together(setup, as_user, monkeypatch):
    from app.config import get_settings
    from app.db import session_scope
    from app.models import Case, Decision, Tracklet, Video

    admin, cam = setup
    v1 = upload(admin, cam, data=b"one").json()["video_id"]
    v2 = upload(admin, cam, data=b"two", start="2026-11-20T09:05:00+09:00").json()["video_id"]
    t1, t2 = make_done_video_with_tracklet(v1), make_done_video_with_tracklet(v2)
    user = as_user("user1")
    case = user.post("/api/cases", {"title": "t", "person_type": "child", "person_name": "김민준",
                                    "last_seen_at": "2026-11-20T08:59:00+09:00", "last_seen_location": PT(126.0, 34.0)}).json()
    cid = int(case["case_id"])
    with session_scope() as db:
        c = db.get(Case, cid)
        t = db.get(Tracklet, t2)
        db.add(Decision(case_id=cid, source_type="tracklet", tracklet_id=t2, verdict="confirmed", camera_id=t.camera_id,
                        observed_at=t.start_at, observed_end_at=t.end_at, decided_by=c.owner_id))
        before = {v: db.get(Video, v).recorded_start_at for v in (v1, v2)}
        duration = db.get(Video, v2).duration_s

    # 시연 도구가 꺼져 있으면 거절
    off = admin.post("/api/admin/demo/time-alignment", {"end_offset_s": 60})
    assert off.status_code == 403 and off.json()["error"]["code"] == "DEMO_TOOLS_DISABLED"
    monkeypatch.setenv("DEMO_TOOLS_ENABLED", "true")
    get_settings.cache_clear()
    try:
        assert user.post("/api/admin/demo/time-alignment", {"end_offset_s": 60}).status_code == 403  # 관리자만
        res = admin.post("/api/admin/demo/time-alignment", {"end_offset_s": 60})
    finally:
        monkeypatch.delenv("DEMO_TOOLS_ENABLED")
        get_settings.cache_clear()
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["video_count"] == 2 and body["tracklet_count"] == 2 and body["decision_count"] == 1 and body["case_ids"] == [cid]
    shift = timedelta(seconds=body["shift_s"])
    now = datetime.now(timezone.utc)
    latest_end = datetime.fromisoformat(body["latest_end_at"])
    assert abs((now - timedelta(seconds=60) - latest_end).total_seconds()) < 5
    with session_scope() as db:
        after = {v: db.get(Video, v).recorded_start_at for v in (v1, v2)}
        assert after[v2] - after[v1] == before[v2] - before[v1]  # 카메라 사이 간격 유지
        assert abs((after[v2] + timedelta(seconds=duration) - latest_end).total_seconds()) < 0.01
        assert db.get(Tracklet, t1).start_at == after[v1] + timedelta(seconds=10)
        d = db.scalar(select(Decision).where(Decision.case_id == cid))
        assert d.observed_at == db.get(Tracklet, t2).start_at
        # 응답 shift_s는 0.1초로 반올림
        moved_seen = db.get(Case, cid).last_seen_at - datetime.fromisoformat("2026-11-20T08:59:00+09:00")
        assert abs((moved_seen - shift).total_seconds()) < 0.1
    assert datetime.fromisoformat(body["suggested_last_seen_at"]) == after[v1]
