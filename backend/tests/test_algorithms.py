"""5단계 알고리즘 단위 테스트(DB 없음): A 도보 그래프, B·C·D 검색 판정, G 범위, H 알림 분류, 경로 제공자."""
from datetime import datetime, timedelta, timezone

import pytest

from app.search_algo import Anchor, CandidateRow, evaluate, minutes, route_consistency
from app.walkgraph import EdgeInfo, Graph, dijkstra, path_line, path_nodes, raw_distance

T0 = datetime(2026, 11, 20, 9, 0, tzinfo=timezone.utc)


def line_graph() -> Graph:
    """1 ─120m─ 2 ─80m─ 3, 그리고 1 ─300m─ 3(돌아가는 길). 경도 0.001 ≈ 91m(위도 34)."""
    g = Graph()
    g.nodes = {1: (126.0, 34.0), 2: (126.0013, 34.0), 3: (126.0022, 34.0), 4: (126.0, 34.002)}
    g.kinds = {1: "camera", 2: "waypoint", 3: "camera", 4: "camera"}
    g.add_edge(EdgeInfo(10, 1, 2, 120.0, 120.0, 100.0, [(126.0, 34.0), (126.0013, 34.0)]))
    g.add_edge(EdgeInfo(11, 2, 3, 80.0, 80.0, 66.0, [(126.0022, 34.0), (126.0013, 34.0)]))  # 반대 방향으로 저장된 선
    g.add_edge(EdgeInfo(12, 1, 3, 300.0, 300.0, 250.0, None))
    return g


# ---------------------------------------------------------------- A
def test_dijkstra_takes_shorter_two_hop_route_and_respects_correction():
    g = line_graph()
    dist, prev = dijkstra(g, 1)
    assert dist[3] == 200.0 and path_nodes(prev, 3) == [1, 2, 3]
    assert 4 not in dist and path_nodes(prev, 4) is None  # 이어지지 않은 노드
    g.edge(2, 3).effective_m = 500.0  # 관리자 보정 계수로 늘린 구간
    dist, prev = dijkstra(g, 1)
    assert dist[3] == 300.0 and path_nodes(prev, 3) == [1, 3]


def test_path_line_orients_and_joins_edges():
    g = line_graph()
    coords = path_line(g, [1, 2, 3])
    assert coords == [(126.0, 34.0), (126.0013, 34.0), (126.0022, 34.0)]  # 뒤집혀 저장된 선도 바르게
    assert raw_distance(g, [1, 2, 3]) == 200.0


# ---------------------------------------------------------------- B·C·D
def row(tid, cam, start_s, sim, entry=None, exit_=None):
    return CandidateRow(tid, cam, T0 + timedelta(seconds=start_s), T0 + timedelta(seconds=start_s + 5), entry, exit_, sim)


def run(rows, oof=None, **anchor_kw):
    g = line_graph()
    anchor = Anchor(node_id=1, time=T0, direction=anchor_kw.pop("direction", "forward"), **anchor_kw)
    dist, prev = dijkstra(g, 1)
    paths = {c: path_nodes(prev, c) for c in (1, 2, 3, 4)}
    return evaluate(rows, anchor, dist, paths, max_speed_mps=2.0, threshold=0.6, out_of_filter_threshold=oof)


def test_time_feasibility_uses_max_speed_minimum_travel_time():
    # 카메라 3까지 200m, 최대 2m/s → 최소 100초
    out = run([row(1, 3, 150, 0.7), row(2, 3, 30, 0.7)])
    assert [s.row.tracklet_id for s in out] == [1]  # 30초 만에(70초 모자람, 시계 오차 여유 60초 밖) 나타난 후보는 빠진다
    s = out[0]
    assert s.time_feasible is True and s.minimum_travel_time_s == 100.0 and s.available_time_s == 150.0
    assert s.reason_codes == ["APPEARANCE_MATCH", "TIME_FEASIBLE"]
    assert "도보 최소 1.7분" in s.summary and "2.5분 뒤" in s.summary


def test_r5_out_of_filter_exception_needs_both_thresholds():
    rows = [row(1, 3, 30, 0.84), row(2, 3, 30, 0.86)]  # 70초 모자람(시계 오차 여유 밖)
    assert [s.row.tracklet_id for s in run(rows, oof=0.85)] == [2]
    s = run(rows, oof=0.85)[0]
    assert s.time_feasible is False and "TIME_REVIEW_REQUIRED" in s.reason_codes
    assert run(rows, oof=None) == []  # null = 예외 허용 안 함


def test_unknown_route_is_included_for_manual_review():
    s = run([row(1, 4, 30, 0.65)])[0]
    assert s.time_feasible is None and s.minimum_travel_time_s is None
    assert s.reason_codes == ["APPEARANCE_MATCH", "ROUTE_UNKNOWN", "MANUAL_REVIEW_REQUIRED"]


def test_threshold_direction_and_anchor_self_are_filtered():
    rows = [row(1, 3, 150, 0.59), row(2, 3, -60, 0.9), row(3, 1, 10, 0.9)]
    assert [s.row.tracklet_id for s in run(rows, tracklet_id=3)] == []
    back = run([row(5, 3, -400, 0.8)], direction="backward")  # 기준보다 395초 전에 끝남
    assert back[0].time_feasible is True and back[0].available_time_s == 395.0


def test_route_consistency_lowers_rank_only():
    path = [1, 2, 3]
    a = Anchor(node_id=1, time=T0, direction="forward", exit_node_id=2)
    assert route_consistency(a, path, row(1, 3, 0, 0.7, entry=2)) is True
    assert route_consistency(a, path, row(1, 3, 0, 0.7, entry=4)) is False
    assert route_consistency(Anchor(1, T0, "forward"), path, row(1, 3, 0, 0.7)) is None
    assert route_consistency(a, [3], row(1, 3, 0, 0.7, entry=2)) is None  # 같은 카메라
    out = run([row(1, 3, 150, 0.72, entry=4), row(2, 3, 150, 0.70, entry=2)], exit_node_id=2)
    assert [s.row.tracklet_id for s in out] == [2, 1]  # 같은 시각이면 0.72지만 방향이 어긋난 후보가 뒤로
    assert out[1].route_consistent is False and "방향이 경로와 다름" in out[1].summary


def test_candidates_follow_route_order_not_similarity():
    # 2(120m)를 지나 3(200m)으로 간다. 유사도가 높은 3의 장면보다 먼저 지나간 2의 장면이 앞에 온다.
    out = run([row(1, 3, 300, 0.9), row(2, 2, 120, 0.65), row(3, 2, 400, 0.95)])
    assert [s.row.tracklet_id for s in out] == [2, 1, 3]
    # 뒤로 검색은 기준 바로 앞 장면부터
    back = run([row(4, 3, -900, 0.9), row(5, 2, -300, 0.7)], direction="backward")
    assert [s.row.tracklet_id for s in back] == [5, 4]


def test_minutes_text():
    assert [minutes(45), minutes(90), minutes(120), minutes(900)] == ["45초", "1.5분", "2분", "15분"]


# ---------------------------------------------------------------- G
def test_area_follows_roads_and_levels_are_nested():
    from shapely.geometry import shape

    from app.area_algo import Hazard, compute_area, penalized_distances

    g = line_graph()
    dist, prev = dijkstra(g, 1)
    pond = {"type": "Polygon", "coordinates": [[[126.0015, 33.9998], [126.0018, 33.9998], [126.0018, 34.0002], [126.0015, 33.9998]]]}
    res = compute_area(g, 1, g.nodes[1], dist=penalized_distances(dist, prev, 1), reach_m=200.0, extra_m=0.0,
                       ratios=[0.5, 0.8, 1.0], buffer_m=10.0, elapsed_s=200.0,
                       hazards=[Hazard(7, "연못", "high", pond)])
    assert [l["label"] for l in res.levels] == ["높음", "중간", "낮음"]
    assert [l["max_travel_time_s"] for l in res.levels] == [100.0, 160.0, 200.0]
    shapes = [shape(l["geometry"]) for l in res.levels]
    assert shapes[0].area < shapes[1].area < shapes[2].area and shapes[2].buffer(1e-6).contains(shapes[0])  # 좌표 반올림(약 1cm) 여유
    # 길(동서 방향)을 따라 길게 퍼진다: 남북 폭은 버퍼(10m) 수준
    minx, miny, maxx, maxy = shapes[2].bounds
    assert (maxx - minx) * 92_000 > 150 and (maxy - miny) * 110_000 < 40
    assert res.hazard_overlaps[0]["zone_id"] == 7 and res.hazard_overlaps[0]["level"] == 2  # 길 따라 137~164m: 2단계(160m)부터 닿음
    assert res.priority_areas[0]["rank"] == 1 and res.priority_areas[1]["hazard_zone_ids"] == [7]


def test_penalties_for_exit_direction_and_absence():
    from app.area_algo import penalized_distances

    g = line_graph()
    g.add_edge(EdgeInfo(13, 1, 4, 100.0, 100.0, 80.0, None))
    dist, prev = dijkstra(g, 1)
    p = penalized_distances(dist, prev, 1, exit_node=2)
    assert p[2] == 120.0 and p[4] == 150.0  # 이탈 방향(2)이 아닌 4 쪽은 1.5배
    p = penalized_distances(dist, prev, 1, silent_cameras={2})
    assert p[3] == 300.0  # 나타나지 않은 2를 지나야 닿는 3은 1.5배


# ---------------------------------------------------------------- H·경로 제공자·쌍 고르기
def test_watch_alert_level_and_reason():
    from app.watch_worker import alert_reason, classify_level, cosine

    assert classify_level(0.55, 0.6, 0.8) is None
    assert classify_level(0.7, 0.6, 0.8) == "mid" and classify_level(0.85, 0.6, 0.8) == "high"
    r = alert_reason(0.85, 0.6, "m", min_travel_s=120, available_s=600)
    assert r["time_feasible"] is True and r["reason_codes"] == ["APPEARANCE_MATCH", "TIME_FEASIBLE"]
    assert alert_reason(0.85, 0.6, "m", min_travel_s=None, available_s=60)["time_feasible"] is None
    assert cosine([1, 0], [1, 0]) == pytest.approx(1.0) and cosine([1, 0], [0, 1]) == pytest.approx(0.0)


def test_tmap_parse_and_straight_estimate():
    from app.walk_route import parse_tmap, straight_route

    data = {"features": [
        {"geometry": {"type": "Point", "coordinates": [126.0, 34.0]}, "properties": {"totalDistance": 215, "totalTime": 180}},
        {"geometry": {"type": "LineString", "coordinates": [[126.0, 34.0], [126.001, 34.0]]}, "properties": {}},
        {"geometry": {"type": "LineString", "coordinates": [[126.001, 34.0], [126.002, 34.0005]]}, "properties": {}},
    ]}
    r = parse_tmap(data)
    assert r.ok and r.distance_m == 215 and r.duration_s == 180 and len(r.coords) == 3
    assert not parse_tmap({"features": []}).ok
    s = straight_route((126.0, 34.0), (126.001, 34.0))
    assert s.ok and s.error_code == "STRAIGHT_LINE_ESTIMATE" and 115 < s.distance_m < 125  # 92m × 1.3


def test_pairs_skip_case_to_case_links():
    from app.walk_worker import pairs_to_compute

    nodes = {1: ("global", None), 2: ("global", None), 5: ("case", 9), 6: ("case", 10)}
    assert pairs_to_compute(nodes, node_ids=None, edge_pairs=None) == [(1, 2), (1, 5), (1, 6), (2, 5), (2, 6)]
    assert pairs_to_compute(nodes, node_ids=[5], edge_pairs=None) == [(1, 5), (2, 5)]
    assert pairs_to_compute(nodes, node_ids=None, edge_pairs=[(2, 1)]) == [(1, 2)]


def test_find_route_reuses_open_tmap_client(monkeypatch):
    """walk_worker는 client 하나를 열어 모든 쌍에 쓴다. 두 번째 쌍에서 RuntimeError가 나면 안 된다(2026-12-05 서버 오류)."""
    import httpx

    from app import walk_route

    class FakeSettings:
        walk_route_provider = "tmap"
        tmap_app_key = "test-key"

    monkeypatch.setattr(walk_route, "get_settings", lambda: FakeSettings())
    body = {"features": [
        {"geometry": {"type": "Point", "coordinates": [126.0, 34.0]}, "properties": {"totalDistance": 150, "totalTime": 120}},
        {"geometry": {"type": "LineString", "coordinates": [[126.0, 34.0], [126.0005, 34.0005], [126.001, 34.0]]}, "properties": {}},
    ]}
    calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.headers["appKey"])
        return httpx.Response(200, json=body)

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        first = walk_route.find_route((126.0, 34.0), (126.001, 34.0), client)
        second = walk_route.find_route((126.0, 34.0), (126.002, 34.0), client)
        assert not client.is_closed  # 부른 쪽 client를 닫지 않는다
    assert first.ok and second.ok and len(calls) == 2
    assert first.distance_m == 150 and len(first.coords) == 3


def test_all_direction_checks_both_sides_and_keeps_query_scene():
    # 기준 장면: 카메라 1, T0~T0+5초. 카메라 3까지 200m, 최소 100초
    rows = [row(12, 3, 150, 0.7), row(11, 1, 0, 0.9), row(10, 3, -300, 0.8), row(13, 3, -40, 0.8)]
    g = line_graph()
    anchor = Anchor(node_id=1, time=T0 + timedelta(seconds=5), direction="all", start_time=T0, query_tracklet_id=11)
    dist, prev = dijkstra(g, 1)
    paths = {c: path_nodes(prev, c) for c in (1, 2, 3, 4)}
    out = evaluate(rows, anchor, dist, paths, max_speed_mps=2.0, threshold=0.6, out_of_filter_threshold=None)
    assert [s.row.tracklet_id for s in out] == [10, 11, 12]  # 35초 전에 끝난 13은 65초 모자라 빠지고, 시각 순
    before, query, after = out
    assert before.time_feasible is True and before.available_time_s == 295.0 and "기준 4.9분 전" in before.summary
    assert query.is_query_scene is True and query.summary.startswith("기준 장면")
    assert after.available_time_s == 145.0 and not after.is_query_scene and not before.is_query_scene


def test_area_reports_road_data_edges_outside_import_bbox_only():
    from app.area_algo import compute_area, data_edge_nodes

    g = Graph(road_mode=True, road_bbox=(33.99, 125.99, 34.01, 126.002))
    g.nodes = {1: (126.0, 34.0), -1: (126.0013, 34.0), -2: (126.0022, 34.0), -3: (126.0013, 34.0005)}
    g.kinds = {1: "camera", -1: "road", -2: "road", -3: "road"}
    g.add_edge(EdgeInfo(1, 1, -1, 120.0, 120.0, 100.0, [(126.0, 34.0), (126.0013, 34.0)]))
    g.add_edge(EdgeInfo(2, -1, -2, 80.0, 80.0, 66.0, [(126.0013, 34.0), (126.0022, 34.0)]))  # 범위(동 126.002) 밖에서 끊김
    g.add_edge(EdgeInfo(3, -1, -3, 55.0, 55.0, 46.0, [(126.0013, 34.0), (126.0013, 34.0005)]))  # 범위 안 막다른 길
    assert data_edge_nodes(g) == [-2]
    assert data_edge_nodes(Graph()) == []  # 길 지도가 없으면 없음
    dist, _ = dijkstra(g, 1)
    res = compute_area(g, 1, g.nodes[1], dist=dist, reach_m=300.0, extra_m=0.0, ratios=[0.5, 0.8, 1.0], buffer_m=10.0,
                       elapsed_s=250.0, hazards=[], edge_nodes=data_edge_nodes(g))
    # 200m 지점: 1단계(150m)에는 못 닿고 2단계(240m)부터 닿음, 3단계(300m) 기준 100m 남음
    assert res.data_edges == [{"location": {"type": "Point", "coordinates": [126.0022, 34.0]}, "level": 2, "remaining_m": 100.0}]
    short = compute_area(g, 1, g.nodes[1], dist=dist, reach_m=150.0, extra_m=0.0, ratios=[0.5, 0.8, 1.0], buffer_m=10.0,
                         elapsed_s=125.0, hazards=[], edge_nodes=[-2])
    assert short.data_edges == []


def test_absent_camera_blocks_high_and_mid_but_side_path_and_low_remain():
    from shapely.geometry import Point, shape

    from app.area_algo import compute_area, penalized_distances
    from app.walkgraph import camera_block_nodes

    # 1 ─91m─ 3(안 찍힌 카메라) ─91m─ 5, 돌아가는 샛길 1 ─ 4 ─ 5(카메라 없음)
    g = Graph()
    g.nodes = {1: (126.0, 34.0), 3: (126.001, 34.0), 5: (126.002, 34.0), 4: (126.001, 34.001)}
    g.kinds = {1: "camera", 3: "camera", 5: "waypoint", 4: "waypoint"}
    g.add_edge(EdgeInfo(1, 1, 3, 91.0, 91.0, 76.0, [g.nodes[1], g.nodes[3]]))
    g.add_edge(EdgeInfo(2, 3, 5, 91.0, 91.0, 76.0, [g.nodes[3], g.nodes[5]]))
    g.add_edge(EdgeInfo(3, 1, 4, 143.0, 143.0, 119.0, [g.nodes[1], g.nodes[4]]))
    g.add_edge(EdgeInfo(4, 4, 5, 143.0, 143.0, 119.0, [g.nodes[4], g.nodes[5]]))
    silent = {3}
    assert camera_block_nodes(g, silent) == {3}
    dist, prev = dijkstra(g, 1)
    soft = penalized_distances(dist, prev, 1, silent_cameras=silent)
    bdist, bprev = dijkstra(g, 1, blocked=camera_block_nodes(g, silent))
    assert 3 not in bdist and bdist[5] == 286.0  # 카메라를 피해 샛길로만
    strict = penalized_distances(bdist, bprev, 1)
    soft = {n: min(d, strict.get(n, d)) for n, d in soft.items()}
    res = compute_area(g, 1, g.nodes[1], dist=soft, strict_dist=strict, reach_m=400.0, extra_m=0.0,
                       ratios=[0.5, 0.8, 1.0], buffer_m=5.0, elapsed_s=330.0, hazards=[])
    shapes = [shape(l["geometry"]) for l in res.levels]
    beyond = Point(126.0012, 34.0)  # 카메라 3 바로 너머(5 쪽)
    assert not shapes[0].contains(beyond) and not shapes[1].contains(beyond) and shapes[2].contains(beyond)
    assert shapes[1].contains(Point(126.0005, 34.0005))  # 샛길(1→4)은 중간 단계에도 남는다
    assert shapes[2].buffer(1e-6).contains(shapes[1])  # 낮음이 중간을 감싼다


def test_clock_tolerance_keeps_slightly_early_scene_for_review():
    # 최소 100초인데 50초 만에: 50초 모자람 → 시계 오차 여유(60초) 안이라 예외 기준 없이도 '시간 확인 필요'로 남는다
    out = run([row(1, 3, 50, 0.7), row(2, 3, 39, 0.7)])  # 39초: 61초 모자람 → 빠짐
    assert [s.row.tracklet_id for s in out] == [1]
    s = out[0]
    assert s.time_feasible is False and "TIME_REVIEW_REQUIRED" in s.reason_codes
    assert "카메라 시계 오차일 수 있음" in s.summary and "50초 차이" in s.summary
    # 같은 시각의 시간이 맞는 후보보다는 뒤(감점)
    both = run([row(3, 3, 50, 0.7), row(4, 3, 50, 0.69)], direction="forward")
    assert all(x.time_feasible is False for x in both)


def test_walk_route_provider_validation_and_empty_key_fallback(monkeypatch):
    from pydantic import ValidationError

    from app import walk_route
    from app.config import Settings

    try:
        Settings(walk_route_provider="invalid_provider")
        raise AssertionError("Settings should reject unknown walk_route_provider")
    except ValidationError:
        pass

    class EmptyTmapSettings:
        walk_route_provider = "tmap"
        tmap_app_key = ""
        straight_detour_factor = 1.3
        straight_walk_speed_mps = 1.2

    monkeypatch.setattr(walk_route, "get_settings", lambda: EmptyTmapSettings())
    res = walk_route.find_route((126.0, 34.0), (126.001, 34.0))
    assert res.ok and res.error_code == "STRAIGHT_LINE_ESTIMATE"


def test_graph_clone_isolates_case_nodes_from_cached_global_graph():
    from app.walkgraph import _clone_graph

    base = line_graph()
    clone = _clone_graph(base)
    clone.nodes[99] = (126.005, 34.0)
    clone.kinds[99] = "camera"
    clone.add_edge(EdgeInfo(99, 3, 99, 50.0, 50.0, 41.7, [(126.002, 34.0), (126.005, 34.0)]))
    assert 99 not in base.nodes
    assert all(w != 99 for w, _ in base.adj[3])
    assert any(w == 99 for w, _ in clone.adj[3])


def test_clock_tolerance_applies_to_negative_available_time_consistently():
    """A7: 60초 시계 오차 여유가 음수 가용 시간(-60초~0초)에도 방향 무관하게 일관 적용된다."""
    # 카메라 1(같은 카메라, min_travel=0): 기준보다 30초 앞선 장면(-30초)은 시계 오차 여유 안 → TIME_REVIEW_REQUIRED로 포함
    # 기준보다 70초 앞선 장면(-70초)은 여유 밖 → 제외
    out = run([row(1, 1, -30, 0.8), row(2, 1, -70, 0.9)], direction="forward")
    assert [s.row.tracklet_id for s in out] == [1]
    assert out[0].time_feasible is False and "TIME_REVIEW_REQUIRED" in out[0].reason_codes
    assert out[0].available_time_s == -30.0
    assert "앞서 나타남" in out[0].summary

    # 카메라 2(120m, max_speed=4 → min_travel=30s): -25초면 차이 55초 <= 60초 → 포함, -35초면 차이 65초 > 60초 → 제외
    g = line_graph()
    dist, prev = dijkstra(g, 1)
    paths = {c: path_nodes(prev, c) for c in (1, 2, 3)}
    out2 = evaluate([row(3, 2, -25, 0.8), row(4, 2, -35, 0.8)], Anchor(node_id=1, time=T0, direction="forward"),
                    dist, paths, max_speed_mps=4.0, threshold=0.6, out_of_filter_threshold=None)
    assert [s.row.tracklet_id for s in out2] == [3]


def test_max_candidates_keeps_highest_scoring_then_sorts_chronologically():
    """A8: max_candidates 자르기는 시간순 정렬 전에 점수 상위 N건을 먼저 고른 뒤 시간순으로 정렬한다."""
    g = line_graph()
    dist, prev = dijkstra(g, 1)
    paths = {c: path_nodes(prev, c) for c in (1, 2, 3)}
    # 이른 장면(t+60, sim=0.65), 중간 장면(t+120, sim=0.95), 늦은 장면(t+180, sim=0.90) 중 상위 2건 선택
    rows = [row(10, 2, 60, 0.65), row(11, 2, 120, 0.95), row(12, 2, 180, 0.90)]
    anchor = Anchor(node_id=1, time=T0, direction="forward")
    out = evaluate(rows, anchor, dist, paths, max_speed_mps=2.0, threshold=0.6,
                   out_of_filter_threshold=None, max_candidates=2)
    assert [s.row.tracklet_id for s in out] == [11, 12]  # 낮은 유사도(10)가 빠지고 고신뢰(11, 12)가 시간순 유지


def test_penalized_distances_tree_propagation_matches_reference():
    """B: O(V) 트리 전파 penalized_distances가 기존 경로 역추적 방식과 완전히 일치한다."""
    from app.area_algo import ABSENCE_PENALTY, DIRECTION_PENALTY, penalized_distances

    g = Graph()
    g.nodes = {1: (126.0, 34.0), 2: (126.001, 34.0), 3: (126.002, 34.0), 4: (125.999, 34.0), 5: (125.998, 34.0)}
    g.kinds = {k: "camera" for k in g.nodes}
    for eid, (a, b) in enumerate([(1, 2), (2, 3), (1, 4), (4, 5)], 1):
        g.add_edge(EdgeInfo(eid, a, b, 100.0, 100.0, 80.0, [g.nodes[a], g.nodes[b]]))
    dist, prev = dijkstra(g, 1)
    got = penalized_distances(dist, prev, 1, exit_node=2, silent_cameras={4})
    assert got[1] == 0.0
    assert got[2] == 100.0 and got[3] == 200.0  # 이탈 방향, 부재 없음
    assert got[4] == 100.0 * DIRECTION_PENALTY * ABSENCE_PENALTY  # 반대 방향 + 부재 카메라 자신
    assert got[5] == 200.0 * DIRECTION_PENALTY * ABSENCE_PENALTY  # 반대 방향 + 부재 카메라 너머


def test_celery_visibility_timeout_and_task_time_limits():
    """A2·A3: Redis visibility_timeout(8h)과 작업별 soft_time_limit/time_limit가 명시돼 있다."""
    from app import tasks
    from app.worker import celery_app

    assert celery_app.conf.broker_transport_options.get("visibility_timeout") == 8 * 3600
    assert tasks.analyze_video.soft_time_limit == 7 * 3600 and tasks.analyze_video.time_limit > tasks.analyze_video.soft_time_limit
    assert tasks.recalculate_walk.soft_time_limit == 1800 and tasks.recalculate_walk.time_limit > 1800
    assert tasks.embed_query.soft_time_limit == 300 and tasks.embed_query.time_limit > 300
    assert tasks.ping.soft_time_limit == 30 and tasks.ping.time_limit > 30


def test_watch_runner_backoff_and_finally_cleanup():
    """A8·A10: 감시 스레드 예외 시에도 stopped 심박을 보내고 지수 백오프·join 대기가 동작한다."""
    import json
    from app.watch_worker import CameraRunner, Config, Source, _stop_runner, restart_backoff_s

    assert [restart_backoff_s(i) for i in (0, 1, 2, 3, 4, 5, 6)] == [0.0, 5.0, 10.0, 20.0, 40.0, 60.0, 60.0]

    sent = []

    class FakeRedis:
        def set(self, k, v, ex=None):
            sent.append((k, json.loads(v)))

    def boom():
        raise RuntimeError("model load boom")

    runner = CameraRunner(99, Source("rtsp://example/live"), {"config": Config()}, boom, FakeRedis())
    runner.run()
    assert runner.failed is True
    assert sent and sent[-1][1]["status"] == "stopped" and sent[-1][1]["reason_code"] == "RUNNER_ERROR"

    # A10: _stop_runner는 실행 중인 스레드에 stop_event를 걸고 join으로 종료를 기다린다
    import threading

    class SlowStopRunner(CameraRunner):
        def run(self):
            self.stop_event.wait(2.0)

    slow = SlowStopRunner(98, Source("rtsp://example/live"), {"config": Config()}, boom, FakeRedis())
    slow.start()
    assert slow.is_alive()
    _stop_runner(slow, timeout=2.0)
    assert not slow.is_alive()
