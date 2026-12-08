"""OSM 길 지도: 가져오기(교차점·구간), 카메라 붙이기, 길 지도 방식 그래프(DB)."""
import json
import os
import tempfile

import pytest

from app.osm_import import build_road_graph, walkable
from app.walkgraph import (
    ATTACH_ON_ROAD_M, EdgeInfo, Graph, attach_to_road, dijkstra, path_line, path_nodes,
)

# 위도 34 근처: 경도 0.001 ≈ 91m, 위도 0.001 ≈ 111m
LON0, LAT0 = 126.0, 34.0


def osm(ways, nodes):
    els = [{"type": "node", "id": i, "lon": lon, "lat": lat} for i, (lon, lat) in nodes.items()]
    els += [{"type": "way", "id": wid, "nodes": refs, "tags": tags} for wid, refs, tags in ways]
    return {"elements": els}


# 십자 길: 가로 길(1-2-3-4)과 세로 길(5-2-6)이 2에서 만난다. 2-3 사이 점 3은 교차점이 아니다.
NODES = {
    1: (LON0, LAT0), 2: (LON0 + 0.001, LAT0), 3: (LON0 + 0.0015, LAT0), 4: (LON0 + 0.002, LAT0),
    5: (LON0 + 0.001, LAT0 + 0.001), 6: (LON0 + 0.001, LAT0 - 0.001),
    7: (LON0 + 0.01, LAT0 + 0.01), 8: (LON0 + 0.0101, LAT0 + 0.01),  # 떨어진 조각
    9: (LON0 - 0.001, LAT0), 10: (LON0 - 0.002, LAT0),  # 자동차 전용 길
}
WAYS = [
    (100, [1, 2, 3, 4], {"highway": "service"}),
    (101, [5, 2, 6], {"highway": "footway", "name": "보행로"}),
    (102, [7, 8], {"highway": "path"}),
    (103, [1, 9, 10], {"highway": "motorway"}),
]


def test_walkable_filter():
    assert walkable({"highway": "footway"})
    assert not walkable({"highway": "motorway"})
    assert not walkable({"highway": "service", "access": "private"})
    assert walkable({"highway": "service", "access": "private", "foot": "yes"})
    assert not walkable({"highway": "path", "foot": "no"})


def test_build_road_graph_splits_at_intersections_and_drops_islands():
    data = build_road_graph(osm(WAYS, NODES))
    pairs = sorted(tuple(sorted((e["a"], e["b"]))) for e in data.edges)
    # 가로 길은 교차점 2에서 둘로(1-2, 2-4), 세로 길도 둘로(5-2, 2-6). 3은 노드가 아니라 경로선 중간 점
    assert pairs == [(1, 2), (2, 4), (2, 5), (2, 6)]
    assert set(data.nodes) == {1, 2, 4, 5, 6}
    e24 = next(e for e in data.edges if {e["a"], e["b"]} == {2, 4})
    assert len(e24["coords"]) == 3 and 85 < e24["distance_m"] < 98
    assert data.dropped_edges == 1  # 떨어진 조각(7-8)은 버림, 자동차 전용 길은 처음부터 제외


def road_graph() -> Graph:
    """build_road_graph 결과를 load_graph와 같은 방식(음수 id, kinds='road')으로 올린 그래프."""
    data = build_road_graph(osm(WAYS, NODES))
    g = Graph(road_mode=True)
    for oid, p in data.nodes.items():
        g.nodes[-oid], g.kinds[-oid] = p, "road"
    for k, e in enumerate(data.edges, 1):
        g.add_edge(EdgeInfo(-k, -e["a"], -e["b"], e["distance_m"], e["distance_m"], e["distance_m"] / 1.2, e["coords"]))
    return g


def test_camera_near_road_is_placed_on_the_road():
    g = road_graph()
    cam = 11
    g.nodes[cam], g.kinds[cam] = (LON0 + 0.0005, LAT0 + 0.0001), "camera"  # 가로 길 1-2 가운데에서 약 11m 위
    assert attach_to_road(g, cam)
    # 1-2 구간이 카메라에서 둘로 나뉘어, 1에서 2로 가는 최단 경로가 카메라를 지난다
    _, prev = dijkstra(g, -1)
    assert path_nodes(prev, -2) == [-1, cam, -2]
    dist, _ = dijkstra(g, cam)
    assert 40 < dist[-1] < 60 and 40 < dist[-2] < 60


def test_two_cameras_on_same_road_both_split_it():
    g = road_graph()
    g.nodes[11], g.kinds[11] = (LON0 + 0.0003, LAT0), "camera"
    g.nodes[12], g.kinds[12] = (LON0 + 0.0007, LAT0), "camera"
    assert attach_to_road(g, 11) and attach_to_road(g, 12)
    _, prev = dijkstra(g, -1)
    assert path_nodes(prev, -2) == [-1, 11, 12, -2]
    # 경로선이 길을 따라 이어진다
    line = path_line(g, [-1, 11, 12, -2])
    assert line[0] == NODES[1] and line[-1] == NODES[2]


def test_camera_a_bit_away_gets_connector_and_far_camera_is_not_attached():
    g = road_graph()
    g.nodes[13], g.kinds[13] = (LON0 + 0.0005, LAT0 + 0.0006), "camera"  # 길에서 약 67m
    assert attach_to_road(g, 13)
    assert any(e.edge_id in g.spurs for _, e in g.adj[13])
    dist, _ = dijkstra(g, 13)
    assert dist[-1] > ATTACH_ON_ROAD_M
    g.nodes[14], g.kinds[14] = (LON0 + 0.005, LAT0 + 0.005), "camera"  # 수백 m
    assert not attach_to_road(g, 14)


@pytest.mark.db
def test_load_graph_uses_road_map_and_ignores_camera_pair_edges(db_clean):
    from app.db import session_scope

    with session_scope() as db:
        _road_mode_flow(db)


def _road_mode_flow(db):
    from app.models import Camera, Node, RouteEdge
    from app.osm_import import write_road_graph
    from app.walkgraph import load_graph

    a = Node(kind="camera", name="A", location=f"SRID=4326;POINT({LON0 + 0.0002} {LAT0 + 0.00005})")
    b = Node(kind="camera", name="B", location=f"SRID=4326;POINT({LON0 + 0.001} {LAT0 + 0.0008})")
    for n in (a, b):  # 한 행씩(여러 행 한꺼번에 넣으면 테스트 DB에서 geography 형 변환이 붙는다)
        db.add(n)
        db.flush()
    db.add_all([Camera(node_id=a.id, heading_deg=0, fov_deg=90), Camera(node_id=b.id, heading_deg=0, fov_deg=90)])
    db.add(RouteEdge(from_node_id=a.id, to_node_id=b.id, source="api", status="ok", distance_m=5, duration_s=4,
                     path=f"SRID=4326;LINESTRING({LON0 + 0.0002} {LAT0 + 0.00005}, {LON0 + 0.001} {LAT0 + 0.0008})"))
    db.flush()
    assert not load_graph(db).road_mode

    stats = write_road_graph(db, build_road_graph(osm(WAYS, NODES)))
    assert stats["edges"] == 4 and stats["nodes"] == 5
    g = load_graph(db)
    assert g.road_mode and not g.unattached
    dist, prev = dijkstra(g, a.id)
    path = path_nodes(prev, b.id)
    # 직통 5m 구간 대신 길(가로 길 → 교차점 → 세로 길)로 간다
    assert path[0] == a.id and path[-1] == b.id and len(path) >= 3
    assert 150 < dist[b.id] < 200

    # 가져온 범위: 저장 전에는 가져오기 기본값(카메라 + 400m), import_osm이 저장하면 그 값
    from app.models import SystemSettings
    from app.osm_import import import_osm
    assert g.road_bbox is not None and g.road_bbox[0] < LAT0 < g.road_bbox[2]
    if db.get(SystemSettings, 1) is None:
        db.add(SystemSettings(id=1))
        db.flush()
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False, encoding="utf-8") as f:
        json.dump(osm(WAYS, NODES), f)
    try:
        import_osm(db, bbox=(33.999, 125.999, 34.0011, 126.0021), file=f.name)
    finally:
        os.unlink(f.name)
    db.flush()
    assert db.get(SystemSettings, 1).road_map_bbox == [33.999, 125.999, 34.0011, 126.0021]
    assert load_graph(db).road_bbox == (33.999, 125.999, 34.0011, 126.0021)


def test_campus_road_graph_and_camera_routes_avoid_buildings():
    """캠퍼스 수치지도 보행 그래프와 카메라 부착 경로는 건물을 관통하지 않고 건물 사이 길로 이어진다."""
    from app.campus_buildings import polyline_hits_building
    from app.campus_road_import import build_campus_road_graph
    from app.walkgraph import WALK_SPEED_MPS

    cg = build_campus_road_graph()
    assert len(cg["nodes"]) > 500 and len(cg["edges"]) > 1000
    for _, _, _, coords in cg["edges"]:
        assert not polyline_hits_building([(c[0], c[1]) for c in coords])

    g = Graph(road_mode=True)
    for idx, pt in cg["nodes"].items():
        g.nodes[-(idx + 1)] = pt
        g.kinds[-(idx + 1)] = "road"
    for ei, (u, v, d, coords) in enumerate(cg["edges"], 1):
        g.add_edge(EdgeInfo(-ei, -(u + 1), -(v + 1), d, d, d / WALK_SPEED_MPS, [(c[0], c[1]) for c in coords]))

    # 공과대학4호관 남쪽 외벽(Node 5) ↔ 서쪽 외벽(Node 2, Node 1), 인문대 앞(Node 3)
    cams = {
        1: (126.437748, 34.913019),
        2: (126.437781, 34.912933),
        3: (126.436097, 34.911235),
        5: (126.437703, 34.912433),
    }
    for cid, pt in cams.items():
        g.nodes[cid], g.kinds[cid] = pt, "camera"
        assert attach_to_road(g, cid)

    for a, b in ((3, 5), (5, 2), (2, 1), (5, 1), (3, 2)):
        _, prev = dijkstra(g, a)
        pn = path_nodes(prev, b)
        assert pn is not None and len(pn) >= 2
        line = path_line(g, pn)
        assert len(line) >= 2
        assert not polyline_hits_building(line), f"route {a}->{b} hits a building"


def test_colocated_cameras_attach_to_road_independently_and_do_not_block_each_other():
    """A3: 같은 좌표에 카메라 2대가 있어도 서로 직접 붙지 않고 각자 도로 노드에만 붙는다."""
    from app.walkgraph import camera_block_nodes

    g = road_graph()
    same_pt = (LON0 + 0.0005, LAT0)
    g.nodes[1], g.kinds[1] = same_pt, "camera"
    g.nodes[2], g.kinds[2] = same_pt, "camera"
    assert attach_to_road(g, 1) and attach_to_road(g, 2)
    assert all(g.kinds[nbr] == "road" for nbr, _ in g.adj[2])
    blocked = camera_block_nodes(g, {2})
    assert 2 in blocked and 1 not in blocked


def test_parallel_edges_select_shortest_effective_for_distance_and_path_line():
    """A4: 두 노드 사이에 도로 간선과 보정 간선이 함께 있으면 Dijkstra와 raw_distance·path_line이 같은 간선을 쓴다."""
    from app.walkgraph import raw_distance

    g = Graph()
    g.nodes = {1: (LON0, LAT0), 2: (LON0 + 0.001, LAT0)}
    g.kinds = {1: "camera", 2: "camera"}
    road_line = [(LON0, LAT0), (LON0 + 0.0005, LAT0 + 0.0002), (LON0 + 0.001, LAT0)]
    manual_line = [(LON0, LAT0), (LON0 + 0.001, LAT0)]
    g.add_edge(EdgeInfo(-1, 1, 2, 88.8, 88.8, 74.0, road_line))
    g.add_edge(EdgeInfo(10, 1, 2, 60.0, 60.0, 50.0, manual_line))
    dist, prev = dijkstra(g, 1)
    pn = path_nodes(prev, 2)
    assert dist[2] == 60.0
    assert raw_distance(g, pn) == 60.0
    assert path_line(g, pn) == manual_line


def test_long_spur_camera_does_not_block_distant_road_node():
    """A5: 길에서 ATTACH_ON_ROAD_M(30m) 넘게 떨어진 카메라 연결선 끝은 도로 노드를 막지 않는다."""
    from app.walkgraph import camera_block_nodes

    g = road_graph()
    g.nodes[13], g.kinds[13] = (LON0 + 0.0005, LAT0 + 0.0006), "camera"  # 길에서 약 67m
    assert attach_to_road(g, 13)
    blocked = camera_block_nodes(g, {13})
    assert blocked == {13}  # 먼 도로 교차점은 차단하지 않는다


def test_road_mode_direction_consistency_and_area_exit_penalty():
    """A2: 길 지도 방식(음수 도로 노드)에서도 이탈 방향 일치/불일치가 정확히 판정된다."""
    from datetime import datetime, timezone
    from app.area_algo import penalized_distances
    from app.search_algo import Anchor, CandidateRow, route_consistency

    g = road_graph()
    # 교차점(-2) 기준: 중심 카메라 10, 동쪽(-4)에 카메라 20(이탈 방향), 서쪽(-1)에 카메라 30(반대 방향)
    g.nodes[10], g.kinds[10] = (LON0 + 0.001, LAT0), "camera"
    g.nodes[20], g.kinds[20] = (LON0 + 0.0018, LAT0), "camera"
    g.nodes[30], g.kinds[30] = (LON0 + 0.0002, LAT0), "camera"
    assert attach_to_road(g, 10) and attach_to_road(g, 20) and attach_to_road(g, 30)

    dist, prev = dijkstra(g, 10)
    pdist = penalized_distances(dist, prev, 10, exit_node=20, graph=g)
    # 동쪽(20)은 이탈 방향이라 벌점 없음(1.0x), 서쪽(30)은 반대 방향이라 1.5x 벌점
    assert pdist[20] == pytest.approx(dist[20])
    assert pdist[30] == pytest.approx(dist[30] * 1.5)

    t0 = datetime(2026, 1, 1, 10, 0, tzinfo=timezone.utc)
    anchor = Anchor(node_id=10, time=t0, direction="forward", exit_node_id=20)
    from app.walkgraph import first_road_branch_node
    ref_branch = first_road_branch_node(g, path_nodes(prev, 20))
    row_east = CandidateRow(1, 20, t0, t0, None, None, 0.9)
    row_west = CandidateRow(2, 30, t0, t0, None, None, 0.9)
    assert route_consistency(anchor, path_nodes(prev, 20), row_east, graph=g, ref_branch=ref_branch) is True
    assert route_consistency(anchor, path_nodes(prev, 30), row_west, graph=g, ref_branch=ref_branch) is False
    # 그래프에 없는(미연결) 이탈 노드는 억지 False 대신 None
    anchor_unknown = Anchor(node_id=10, time=t0, direction="forward", exit_node_id=9999)
    assert route_consistency(anchor_unknown, path_nodes(prev, 30), row_west, graph=g) is None

