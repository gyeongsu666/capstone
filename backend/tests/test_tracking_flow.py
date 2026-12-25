"""5단계 전체 흐름(실제 PostgreSQL): 검색 → 판단 → 동선 → 기준 검색 → 번복(R3) → 범위 → 감시·출현 알림."""
import math
from datetime import datetime, timedelta, timezone

import pytest

pytestmark = pytest.mark.db

PT = lambda lon, lat: {"type": "Point", "coordinates": [lon, lat]}  # noqa: E731
T0 = datetime(2026, 11, 20, 0, 0, tzinfo=timezone.utc)
MODEL = "person-reidentification-retail-0287"


def vec(sim: float) -> list[float]:
    """기준 벡터 e0와 코사인 유사도가 sim인 256차원 단위 벡터."""
    v = [0.0] * 256
    v[0], v[1] = sim, math.sqrt(max(0.0, 1 - sim * sim))
    return v


@pytest.fixture
def world(as_user, demo_settings):
    """C1(정문) ─120m─ WP ─80m─ C2(후문). 두 카메라에 분석 끝난 영상과 트랙렛."""
    from sqlalchemy import update

    from app.db import session_scope
    from app.models import RouteEdge, Task, Tracklet, TrackletEmbedding, Video

    admin = as_user("admin", role="admin")
    c1 = admin.post("/api/cameras", {"kind": "camera", "name": "C1 정문", "location": PT(126.0, 34.0), "direction_deg": 90,
                                     "field_of_view_deg": 70}).json()["camera"]["node_id"]
    wp = admin.post("/api/cameras", {"kind": "waypoint", "name": "갈림길", "location": PT(126.0013, 34.0)}).json()["camera"]["node_id"]
    c2 = admin.post("/api/cameras", {"kind": "camera", "name": "C2 후문", "location": PT(126.0022, 34.0), "direction_deg": 270,
                                     "field_of_view_deg": 70,
                                     "edge_node_map": {"top": None, "right": None, "bottom": None, "left": wp}}).json()["camera"]["node_id"]
    ids = {}
    with session_scope() as db:
        db.execute(update(Task).values(status="done", stage="done", progress=100))
        db.add(RouteEdge(from_node_id=c1, to_node_id=wp, distance_m=120, duration_s=100, source="manual", status="ok",
                         path="SRID=4326;LINESTRING(126.0 34.0, 126.0013 34.0)"))
        db.flush()  # 한 번에 여러 줄을 넣으면 ::geography 형변환이 붙는데, 테스트용 DB(PostGIS 없음)에는 그 타입이 없다
        db.add(RouteEdge(from_node_id=wp, to_node_id=c2, distance_m=80, duration_s=66, source="manual", status="ok",
                         path="SRID=4326;LINESTRING(126.0013 34.0, 126.0022 34.0)"))
        db.flush()
        videos = {}
        for cam in (c1, c2):
            v = Video(camera_id=cam, file_path=f"videos/x{cam}.mp4", playback_path=f"videos/x{cam}.mp4", recorded_start_at=T0,
                      duration_s=1200, fps=30, width_px=1920, height_px=1080, status="done", stage="done", progress=100)
            db.add(v)
            db.flush()
            videos[cam] = v.id
        # (이름, 카메라, 시작 초, 유사도, 진입 노드)
        for name, cam, start, sim, entry in [("anchor", c1, 10, 1.0, None), ("good", c2, 220, 0.9, wp),
                                             ("fast", c2, 40, 0.95, wp), ("low", c2, 300, 0.5, wp), ("mid", c2, 400, 0.7, None)]:
            t = Tracklet(video_id=videos[cam], camera_id=cam, track_no=len(ids) + 1, start_at=T0 + timedelta(seconds=start),
                         end_at=T0 + timedelta(seconds=start + 5), entry_node_id=entry, thumbnail_path="tracklets/x.jpg",
                         trajectory=[[start, 10, 10, 50, 100]])
            db.add(t)
            db.flush()
            db.add(TrackletEmbedding(tracklet_id=t.id, model_name=MODEL, embedding=vec(sim)))
            ids[name] = t.id
    user = as_user("user1")
    case = user.post("/api/cases", {"title": "t", "person_type": "adult", "person_name": "홍길동",
                                    "last_seen_at": T0.isoformat(), "last_seen_location": PT(126.0, 34.0)}).json()
    q = user.post(f"/api/cases/{case['case_id']}/query/tracklet", {"tracklet_id": str(ids["anchor"]), "expected_query_version": 1})
    assert q.status_code == 200, q.text
    return admin, user, case["case_id"], ids, (c1, wp, c2)


def search(user, cid, **extra):
    c = user.get(f"/api/cases/{cid}").json()
    body = {"direction": "forward", "expected_query_version": c["query"]["query_version"],
            "expected_conditions_version": c["search_conditions"]["version"], **extra}
    res = user.post(f"/api/cases/{cid}/searches", body)
    assert res.status_code == 201, res.text
    return res.json()


def decide(user, cid, search_id, tid, verdict):
    version = user.get(f"/api/cases/{cid}").json()["version"]
    return user.post(f"/api/cases/{cid}/decisions", {"tracklet_id": str(tid), "search_id": search_id, "verdict": verdict,
                                                     "expected_case_version": version})


def test_search_applies_spatiotemporal_filter_and_reasons(world):
    admin, user, cid, ids, (c1, wp, c2) = world
    run = search(user, cid)
    assert run["status"] == "done" and run["stale"] is False and run["candidate_count"] == 3
    page = user.get(f"/api/cases/{cid}/candidates", params={"search_id": run["search_id"]}).json()
    got = [(i["tracklet"]["tracklet_id"], round(i["similarity"], 2)) for i in page["items"]]
    # fast: 200m를 최대 1.8m/s로 최소 111초인데 40초 만에 → 예외 기준 없음(null)이라 제외 / low: 유사도 기준 미만
    assert got == [(str(ids["anchor"]), 1.0), (str(ids["good"]), 0.9), (str(ids["mid"]), 0.7)]
    good = page["items"][1]["reason"]
    assert good["time_feasible"] is True and good["minimum_travel_time_s"] == pytest.approx(111.1, abs=0.2)
    assert good["reason_codes"] == ["APPEARANCE_MATCH", "TIME_FEASIBLE"] and good["threshold"] == pytest.approx(0.6)
    assert page["items"][1]["decision"] is None and page["search"]["search_id"] == run["search_id"]
    case = user.get(f"/api/cases/{cid}").json()
    assert case["latest_search"]["search_id"] == run["search_id"] and case["summary"]["pending_count"] == 3


def test_out_of_filter_threshold_includes_fast_candidate(world):
    admin, user, cid, ids, _ = world
    s = admin.get("/api/settings").json()
    admin.patch("/api/settings", {"out_of_filter_threshold": 0.93, "expected_version": s["version"]})
    run = search(user, cid)
    items = user.get(f"/api/cases/{cid}/candidates", params={"search_id": run["search_id"]}).json()["items"]
    fast = next(i for i in items if i["tracklet"]["tracklet_id"] == str(ids["fast"]))
    assert fast["reason"]["time_feasible"] is False and "TIME_REVIEW_REQUIRED" in fast["reason"]["reason_codes"]


def test_decide_route_anchor_reverse_flow(world):
    admin, user, cid, ids, (c1, wp, c2) = world
    run1 = search(user, cid)
    d_anchor = decide(user, cid, run1["search_id"], ids["anchor"], "confirmed")
    assert d_anchor.status_code == 201, d_anchor.text
    dup = decide(user, cid, run1["search_id"], ids["anchor"], "rejected")
    assert dup.status_code == 409 and dup.json()["error"]["code"] == "ALREADY_DECIDED" and "USER1님" in dup.json()["error"]["message"]
    stale_version = user.post(f"/api/cases/{cid}/decisions", {"tracklet_id": str(ids["good"]), "search_id": run1["search_id"],
                                                              "verdict": "confirmed", "expected_case_version": 1})
    assert stale_version.json()["error"]["code"] == "VERSION_CONFLICT"

    # 확정 장면을 기준으로 다음 구간 검색 → 기준 장면 자신은 후보에서 빠지고, 판단은 그 기준에 의존
    run2 = search(user, cid, anchor_decision_id=d_anchor.json()["decision_id"])
    items = user.get(f"/api/cases/{cid}/candidates", params={"search_id": run2["search_id"]}).json()["items"]
    assert str(ids["anchor"]) not in [i["tracklet"]["tracklet_id"] for i in items]
    d_good = decide(user, cid, run2["search_id"], ids["good"], "confirmed").json()
    assert d_good["depends_on_decision_id"] == d_anchor.json()["decision_id"]

    route = user.get(f"/api/cases/{cid}/route").json()
    assert [s["scene_id"] for s in route["scenes"]] == [f"tracklet:{ids['anchor']}", f"tracklet:{ids['good']}"]
    seg = route["segments"][0]
    assert seg["status"] == "estimated" and seg["distance_m"] == 200.0 and len(seg["geometry"]["coordinates"]) == 3
    assert seg["estimated_duration_s"] == pytest.approx(200 / 1.2, abs=0.2)  # 평소 속도
    scene = user.get(f"/api/cases/{cid}/scenes/tracklet:{ids['good']}").json()
    assert scene["scene"]["camera_name"] == "C2 후문" and scene["media"]["clip_start_s"] == 215.0
    assert user.get(f"/api/cases/{cid}").json()["summary"]["confirmed_count"] == 2

    # '예' 번복(사유 없이, 8초 되돌리기) → 후속 장면 재확인 필요, 검색 모두 무효화
    a = user.get(f"/api/cases/{cid}/decisions", params={"verdict": "confirmed"}).json()["items"]
    target = next(d for d in a if d["decision_id"] == d_anchor.json()["decision_id"])
    rev = user.post(f"/api/cases/{cid}/decisions/{target['decision_id']}/reverse", {"expected_version": target["version"]})
    assert rev.status_code == 200, rev.text
    body = rev.json()
    assert body["decision"]["status"] == "reversed" and body["decision"]["reversal_reason"] is None
    assert [s["decision_id"] for s in body["affected_scenes"]] == [d_good["decision_id"]]
    assert set(body["invalidated_search_ids"]) == {run1["search_id"], run2["search_id"]}
    assert user.get(f"/api/cases/{cid}/route").json()["scenes"] == []  # 재확인 필요 장면은 동선에서 빠진다
    assert user.get(f"/api/cases/{cid}/searches/{run2['search_id']}").json()["stale"] is True
    blocked = decide(user, cid, run2["search_id"], ids["mid"], "confirmed")
    assert blocked.status_code == 409 and blocked.json()["error"]["code"] == "SEARCH_STALE"
    again = user.post(f"/api/cases/{cid}/decisions/{target['decision_id']}/reverse", {"expected_version": target["version"] + 1})
    assert again.json()["error"]["code"] == "DECISION_ALREADY_REVERSED"
    recon = user.get(f"/api/cases/{cid}/decisions", params={"needs_reconfirmation": True}).json()["items"]
    assert [d["decision_id"] for d in recon] == [d_good["decision_id"]]


def test_deferred_reversal_keeps_search_valid(world):
    admin, user, cid, ids, _ = world
    run = search(user, cid)
    d = decide(user, cid, run["search_id"], ids["mid"], "deferred").json()
    rev = user.post(f"/api/cases/{cid}/decisions/{d['decision_id']}/reverse", {"expected_version": d["version"], "reason": "다시 보기"})
    assert rev.json()["invalidated_search_ids"] == [] and rev.json()["decision"]["reversal_reason"] == "다시 보기"
    assert user.get(f"/api/cases/{cid}/searches/{run['search_id']}").json()["stale"] is False
    again = decide(user, cid, run["search_id"], ids["mid"], "confirmed")  # 같은 검색에서 바로 다시 판단(R3)
    assert again.status_code == 201
    blank = user.post(f"/api/cases/{cid}/decisions/{again.json()['decision_id']}/reverse", {"expected_version": 1, "reason": "   "})
    assert blank.status_code == 422


def test_search_area_levels_from_origin_and_from_decision(world):
    admin, user, cid, ids, (c1, wp, c2) = world
    as_of = (T0 + timedelta(seconds=100)).isoformat()
    area = user.get(f"/api/cases/{cid}/search-area", params={"as_of": as_of})
    assert area.status_code == 200, area.text
    a = area.json()
    assert a["basis_decision_id"] is None and a["walking_speed_mps"] == pytest.approx(1.2)
    assert [l["max_travel_time_s"] for l in a["levels"]] == [50.0, 80.0, 100.0]
    assert all(l["geometry"]["type"] in ("Polygon", "MultiPolygon") for l in a["levels"])
    run = search(user, cid)
    decide(user, cid, run["search_id"], ids["good"], "confirmed")
    a2 = user.get(f"/api/cases/{cid}/search-area", params={"as_of": (T0 + timedelta(seconds=600)).isoformat()}).json()
    assert a2["basis_decision_id"] is not None and a2["basis_location"] == PT(126.0022, 34.0)
    assert user.get(f"/api/cases/{cid}/search-area", params={"as_of": "2026-11-20T00:00:00"}).json()["error"]["code"] == "INVALID_AS_OF"


def test_watch_and_alert_decision(world):
    from app.db import session_scope
    from app.models import WatchAlert

    admin, user, cid, ids, (c1, wp, c2) = world
    version = user.get(f"/api/cases/{cid}").json()["version"]
    no_stream = user.put(f"/api/cases/{cid}/watch", {"enabled": True, "expected_case_version": version})
    assert no_stream.status_code == 409 and no_stream.json()["error"]["code"] == "NO_STREAM_CAMERA"
    cam = admin.get("/api/cameras").json()["items"]
    c2_version = next(c["version"] for c in cam if c["node_id"] == c2)
    admin.patch(f"/api/cameras/{c2}", {"stream_url": "file:///data/media/demo/c2.mp4", "expected_version": c2_version})
    on = user.put(f"/api/cases/{cid}/watch", {"enabled": True, "expected_case_version": version})
    assert on.status_code == 200, on.text
    assert on.json()["enabled"] is True and on.json()["status"] == "starting" and on.json()["cameras"][0]["camera_id"] == c2

    with session_scope() as db:
        alert = WatchAlert(case_id=cid, camera_id=c2, detected_at=T0 + timedelta(minutes=30), score=0.84, level="high",
                           snapshot_path="alerts/x.jpg", reason={"threshold": 0.6, "model_name": MODEL, "time_feasible": True,
                                                                 "reason_codes": ["APPEARANCE_MATCH", "TIME_FEASIBLE"], "summary": "s"})
        db.add(alert)
        db.flush()
        aid = alert.id
    items = user.get(f"/api/cases/{cid}/alerts", params={"status": "pending"}).json()["items"]
    assert [i["alert_id"] for i in items] == [str(aid)] and items[0]["camera_name"] == "C2 후문"
    assert user.get("/api/alerts/pending-count").json()["count"] == 1
    res = user.post(f"/api/cases/{cid}/alerts/{aid}/decision", {"decision": "confirmed", "expected_version": 1})
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["alert"]["status"] == "confirmed" and body["decision"]["source_type"] == "alert"
    assert body["alert"]["decided_by"]["username"] == "user1"
    twice = user.post(f"/api/cases/{cid}/alerts/{aid}/decision", {"decision": "rejected", "expected_version": 2})
    assert twice.json()["error"]["code"] == "ALERT_ALREADY_DECIDED"
    assert user.get("/api/alerts/pending-count").json()["count"] == 0
    route = user.get(f"/api/cases/{cid}/route").json()
    assert route["scenes"][-1]["scene_id"] == f"alert:{aid}"
    scene = user.get(f"/api/cases/{cid}/scenes/alert:{aid}").json()
    assert scene["media"] is None and scene["media_unavailable_reason"] == "LIVE_ALERT_SNAPSHOT_ONLY"
    # 알림 판단 번복 → 알림은 다시 대기
    d = body["decision"]
    user.post(f"/api/cases/{cid}/decisions/{d['decision_id']}/reverse", {"expected_version": d["version"]})
    assert user.get(f"/api/cases/{cid}/alerts/{aid}").json()["status"] == "pending"
    off_version = user.get(f"/api/cases/{cid}").json()["version"]
    off = user.put(f"/api/cases/{cid}/watch", {"enabled": False, "expected_case_version": off_version})
    assert off.json()["status"] == "stopped"


def test_alert_clip_is_played_in_confirmed_scene(world, as_user):
    """1.10.0: 알림을 확정하면 앞뒤 영상과 인물 박스를 준다. 만드는 중·못 만든 경우도 구분한다."""
    from datetime import datetime, timezone

    from app.db import session_scope
    from app.media import abs_path
    from app.models import WatchAlert

    admin, user, cid, ids, (c1, wp, c2) = world
    now = datetime.now(timezone.utc)
    with session_scope() as db:
        alert = WatchAlert(case_id=cid, camera_id=c2, detected_at=now, score=0.84, level="high", snapshot_path="alerts/x.jpg",
                           clip_started_at=now - timedelta(seconds=5),
                           reason={"threshold": 0.6, "model_name": MODEL, "time_feasible": True, "reason_codes": ["APPEARANCE_MATCH"], "summary": "s"})
        db.add(alert)
        db.flush()
        aid = alert.id
    url = f"/api/cases/{cid}/alerts/{aid}"
    assert user.get(f"{url}/clip").json()["error"]["code"] == "MEDIA_NOT_FOUND"
    assert user.post(f"{url}/decision", {"decision": "confirmed", "expected_version": 1}).status_code == 200
    get = lambda: user.get(f"/api/cases/{cid}/scenes/alert:{aid}").json()  # noqa: E731
    assert get()["media"] is None and get()["media_unavailable_reason"] == "LIVE_CLIP_PREPARING"

    path = abs_path(f"alerts/{cid}/clip.mp4")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"0123456789")
    with session_scope() as db:
        a = db.get(WatchAlert, aid)
        a.clip_path, a.clip_duration_s, a.clip_width, a.clip_height = f"alerts/{cid}/clip.mp4", 10.0, 1280, 720
        a.clip_trajectory = [[4.5, 100, 50, 40, 120], [5.0, 110, 50, 40, 120]]
    scene = get()
    assert scene["media"]["playback_url"] == f"{url}/clip" and scene["media"]["video_id"] is None
    assert (scene["media"]["clip_start_s"], scene["media"]["clip_end_s"]) == (0, 10) and scene["media_unavailable_reason"] is None
    assert (scene["source_width_px"], scene["source_height_px"]) == (1280, 720)
    assert scene["trajectory"][0] == {"offset_s": 4.5, "x_px": 100, "y_px": 50, "width_px": 40, "height_px": 120}
    part = user.get(f"{url}/clip", headers={"Range": "bytes=2-4"})
    assert part.status_code == 206 and part.content == b"234" and part.headers["content-type"] == "video/mp4"
    assert as_user("other").get(f"{url}/clip").status_code == 404  # 맡지 않은 사건

    with session_scope() as db:
        a = db.get(WatchAlert, aid)
        a.clip_path, a.detected_at = None, now - timedelta(minutes=5)
    assert get()["media_unavailable_reason"] == "LIVE_ALERT_SNAPSHOT_ONLY"


def test_watch_worker_attaches_clip_to_alert(world, monkeypatch):
    """감시 워커 한 바퀴(가짜 모델): 알림 저장 → 5초 뒤 영상·박스가 그 알림에 붙는다. 같은 트랙은 한 번만."""
    import threading
    from types import SimpleNamespace as NS

    import numpy as np

    import app.watch_worker as ww
    from app.db import session_scope
    from app.media import abs_path
    from app.models import WatchAlert

    admin, user, cid, ids, (c1, wp, c2) = world
    cuts = []

    def fake_cut(src, dst, start_s, duration_s):
        cuts.append((src.name, start_s, duration_s))
        dst.write_bytes(b"mp4")

    monkeypatch.setattr(ww, "cut_clip", fake_cut)
    arr = lambda v: NS(cpu=lambda: NS(numpy=lambda: np.array(v, dtype=np.float32)))  # noqa: E731
    yolo = NS(track=lambda *a, **k: [NS(boxes=NS(id=arr([7]), xyxy=arr([[100, 50, 140, 170]]), conf=arr([0.9])))])
    models = {"yolo": yolo, "device": "cpu", "encoder": NS(embed=lambda crop: np.array(vec(0.9)), model_id=MODEL),
              "cv2": NS(imwrite=lambda p, crop: open(p, "wb").write(b"jpg"))}
    case = ww.WatchCase(cid, vec(1.0), 0.6, 1.8, None, None)
    runner = ww.CameraRunner(c2, ww.Source("/data/live.mp4", datetime.now(timezone.utc), 12.0),
                             {"config": ww.Config(cases=[case], high=0.8)}, None, None)
    frame = np.zeros((720, 1280, 3), dtype=np.uint8)
    for i in range(48, 97):  # 6초부터 12초(영상 끝)까지 초당 8장
        runner.process(models, frame, "tracker", i / 8)
        runner.flush_clips(i / 8)
    for th in [t for t in threading.enumerate() if t.name.startswith("clip-")]:
        th.join(5)
    with session_scope() as db:
        alerts = db.query(WatchAlert).filter_by(case_id=cid, camera_id=c2).all()
        assert len(alerts) == 1
        a = alerts[0]
        assert cuts == [("live.mp4", 1.25, 10.0)] and abs_path(a.clip_path).read_bytes() == b"mp4"
        assert (a.clip_duration_s, a.clip_width, a.clip_height) == (10.0, 1280, 720)
        assert (a.detected_at - a.clip_started_at).total_seconds() == pytest.approx(5.0)
        assert a.clip_trajectory[0] == [4.75, 100.0, 50.0, 40.0, 120.0] and a.clip_trajectory[-1][0] <= 10.0


def test_watch_threshold_is_separate_from_case_threshold(world):
    """1.9.0: 실시간 기준은 사건 기준과 따로. 생략하면 그대로, null이면 사건 기준, 높음 기준 이상이면 409."""
    from app.db import session_scope
    from app.models import Case

    admin, user, cid, ids, (c1, wp, c2) = world
    cam = admin.get("/api/cameras").json()["items"]
    admin.patch(f"/api/cameras/{c2}", {"stream_url": "file:///data/media/demo/c2.mp4",
                                        "expected_version": next(c["version"] for c in cam if c["node_id"] == c2)})
    v = lambda: user.get(f"/api/cases/{cid}").json()["version"]  # noqa: E731
    st = user.get(f"/api/cases/{cid}/watch").json()
    assert st["similarity_threshold"] == 0.6 and st["similarity_threshold_custom"] is False
    # 끈 상태에서 기준만 바꿀 수 있다
    r = user.put(f"/api/cases/{cid}/watch", {"enabled": False, "expected_case_version": v(), "similarity_threshold": 0.4})
    assert r.status_code == 200, r.text
    assert r.json()["similarity_threshold"] == 0.4 and r.json()["similarity_threshold_custom"] is True and not r.json()["enabled"]
    # 켤 때 생략하면 따로 정한 기준이 그대로
    on = user.put(f"/api/cases/{cid}/watch", {"enabled": True, "expected_case_version": v()}).json()
    assert on["enabled"] and on["similarity_threshold"] == 0.4
    with session_scope() as db:
        c = db.get(Case, cid)
        assert c.similarity_threshold == 0.6 and c.watch_similarity_threshold == 0.4  # 동선 추적 기준은 그대로
    # 높음 기준(0.8) 이상은 안 된다
    bad = user.put(f"/api/cases/{cid}/watch", {"enabled": True, "expected_case_version": v(), "similarity_threshold": 0.85})
    assert bad.status_code == 409 and bad.json()["error"]["code"] == "THRESHOLD_INVALID"
    # null이면 사건 기준으로 돌아간다
    back = user.put(f"/api/cases/{cid}/watch", {"enabled": True, "expected_case_version": v(), "similarity_threshold": None}).json()
    assert back["similarity_threshold"] == 0.6 and back["similarity_threshold_custom"] is False
    # 같은 값을 다시 보내면 버전이 오르지 않는다
    before = v()
    user.put(f"/api/cases/{cid}/watch", {"enabled": True, "expected_case_version": before, "similarity_threshold": None})
    assert v() == before


def test_decision_audit_has_id_and_absence_ignores_unconfirmed_lookalikes(world):
    """6단계에서 고친 것: 판단 이용 기록에 판단 번호, 비슷한 사람이 찍힌 카메라는 '나타나지 않음'으로 치지 않음."""
    from sqlalchemy import select

    from app.db import session_scope
    from app.models import AuditLog

    admin, user, cid, ids, (c1, wp, c2) = world
    run = search(user, cid)
    d = decide(user, cid, run["search_id"], ids["anchor"], "confirmed").json()
    with session_scope() as db:
        rid = db.scalar(select(AuditLog.resource_id).where(AuditLog.action == "DECISION"))
    assert rid == d["decision_id"]
    area = user.get(f"/api/cases/{cid}/search-area", params={"as_of": (T0 + timedelta(minutes=15)).isoformat()}).json()
    # C2에는 기준 이상 비슷한 사람(good·mid)이 찍혀 있으므로 부재 경고가 없어야 한다
    assert all(w["code"] != "ABSENCE_APPLIED" for w in area["warnings"])


def test_first_search_all_times_keeps_query_scene_and_orders_by_time(world):
    from app.db import session_scope
    from app.models import Tracklet, TrackletEmbedding

    admin, user, cid, ids, (c1, wp, c2) = world
    with session_scope() as db:  # 기준 장면(10초)보다 3분쯤 앞에 C2에서 찍힌 장면
        video_id = db.get(Tracklet, ids["good"]).video_id
        t = Tracklet(video_id=video_id, camera_id=c2, track_no=99, start_at=T0 - timedelta(seconds=200),
                     end_at=T0 - timedelta(seconds=195), thumbnail_path="tracklets/x.jpg", trajectory=[[0, 10, 10, 50, 100]])
        db.add(t)
        db.flush()
        db.add(TrackletEmbedding(tracklet_id=t.id, model_name=MODEL, embedding=vec(0.8)))
        early = t.id
    run = search(user, cid, direction="all")
    items = user.get(f"/api/cases/{cid}/candidates", params={"search_id": run["search_id"]}).json()["items"]
    got = [(i["tracklet"]["tracklet_id"], i["is_query_scene"]) for i in items]
    assert got == [(str(early), False), (str(ids["anchor"]), True), (str(ids["good"]), False), (str(ids["mid"]), False)]
    assert items[0]["reason"]["time_feasible"] is True and "기준" in items[0]["reason"]["summary"]
    # 앞으로 검색에서도 직접 고른 장면은 표시된다
    fwd = search(user, cid)
    flags = {i["tracklet"]["tracklet_id"]: i["is_query_scene"]
             for i in user.get(f"/api/cases/{cid}/candidates", params={"search_id": fwd["search_id"]}).json()["items"]}
    assert flags[str(ids["anchor"])] is True and flags[str(ids["good"])] is False


def test_all_search_rejects_anchor_decision(world):
    admin, user, cid, ids, _ = world
    run = search(user, cid)
    assert decide(user, cid, run["search_id"], ids["good"], "confirmed").status_code in (200, 201)
    c = user.get(f"/api/cases/{cid}").json()
    body = {"direction": "all", "anchor_decision_id": "1", "expected_query_version": c["query"]["query_version"],
            "expected_conditions_version": c["search_conditions"]["version"]}
    assert user.post(f"/api/cases/{cid}/searches", body).status_code == 422


def test_watch_coverage_counts_as_absence_unless_alerted(world):
    from sqlalchemy import update

    from app.db import session_scope
    from app.models import Case, Video, WatchAlert, WatchCoverage
    from app.routers.area import silent_cameras
    from app.walkgraph import dijkstra, load_graph
    from app.watch_worker import extend_coverage

    admin, user, cid, ids, (c1, wp, c2) = world
    as_of = T0 + timedelta(seconds=200)  # C1(최초 목격)→C2 200m, 최대 1.8m/s → 111초 뒤부터 C2에 나타날 수 있음

    def silent(db):
        case = db.get(Case, cid)
        g = load_graph(db, cid)
        dist, _ = dijkstra(g, c1)
        return silent_cameras(db, case, g, dist, T0, as_of, 1.8, c1)

    with session_scope() as db:
        assert silent(db) == {c2}  # 녹화 영상이 덮고 있고 111~200초에 비슷한 장면 없음
        db.execute(update(Video).where(Video.camera_id == c2).values(status="failed"))
        assert silent(db) == set()  # 근거(영상) 없음
        # 감시 기록: 20초 안에 이어지면 한 구간으로 늘고, 끊기면 새 구간
        extend_coverage(db, [cid], c2, T0 + timedelta(seconds=150))
        db.flush()
        extend_coverage(db, [cid], c2, T0 + timedelta(seconds=160))
        db.flush()
        extend_coverage(db, [cid], c2, T0 + timedelta(seconds=190))
        db.flush()
        rows = db.query(WatchCoverage).order_by(WatchCoverage.started_at).all()
        assert [(r.started_at - T0).total_seconds() for r in rows] == [150.0, 190.0]
        assert (rows[0].ended_at - T0).total_seconds() == 160.0
        assert silent(db) == {c2}  # 감시가 봤는데 안 나타남
        db.add(WatchAlert(case_id=cid, camera_id=c2, detected_at=T0 + timedelta(seconds=180), score=0.8, level="mid",
                          snapshot_path="watch/x.jpg"))
        db.flush()
        assert silent(db) == set()  # 감시 알림이 있으면 안 찍힌 게 아니다


def test_search_area_reports_absent_cameras(world):
    admin, user, cid, ids, (c1, wp, c2) = world
    area = user.get(f"/api/cases/{cid}/search-area", params={"as_of": (T0 + timedelta(seconds=200)).isoformat()})
    assert area.status_code == 200, area.text
    body = area.json()
    assert body["absent_cameras"] == [{"camera_id": c2, "name": "C2 후문"}]
    assert any(w["code"] == "ABSENCE_APPLIED" for w in body["warnings"])
