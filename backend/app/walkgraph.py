"""알고리즘 A: 도보 그래프와 최단 경로.

두 가지 방식:
- 길 지도 방식(road_edges가 있을 때): OpenStreetMap 길 지도(교차점 = 노드)에 카메라·보조지점을
  가장 가까운 길 위의 점으로 붙인다. 가까우면(ATTACH_ON_ROAD_M) 길을 카메라에서 둘로 나눠 카메라가 길 위에 놓이고,
  조금 떨어져 있으면(SNAP_MAX_M) 길 위 점까지 짧은 직선으로 잇는다. 관리자가 넣은 manual route_edges도 더한다.
  카메라 쌍 직통 경로(api route_edges)는 쓰지 않는다.
- 카메라 쌍 방식(길 지도가 없을 때): 노드 = 카메라·보조지점, 간선 = route_edges 중 status='ok'.
검색·범위 계산의 거리는 유효 거리 = distance_m × correction_factor(관리자 보정, 1회 적용).
길 지도는 캠퍼스 규모(간선 수백 개)라 매 요청 DB에서 읽어 메모리에서 붙이고 Dijkstra를 돈다.
길 지도 노드·가상 노드의 id는 음수(카메라·보조지점 id와 겹치지 않게), kinds는 'road'.
"""
import heapq
import math
import threading
from dataclasses import dataclass, field

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.campus_buildings import (
    find_detour_around_buildings_lonlat,
    geometry_mtime_ns,
    get_campus_buildings,
    in_campus_bounds,
    polyline_hits_building,
    segment_hits_building_lonlat,
    snap_outside_building_lonlat,
)
from app.constants import DEFAULT_WALK_SPEED_MPS
from app.geo import as_geojson, haversine_m, local_xy_scale, lon_lat, parse_geojson
from app.models import Camera, Node, RoadEdge, RoadNode, RouteEdge, SystemSettings

INF = float("inf")
WALK_SPEED_MPS = DEFAULT_WALK_SPEED_MPS  # 길 지도 구간의 duration_s(참고값). 검색·범위는 사건 보행 속도로 다시 계산한다
ATTACH_ON_ROAD_M = 30.0  # 이보다 가까우면 카메라를 길 위의 점으로 본다(길을 카메라에서 나눔; 부재 차단 상한도 동일)
SNAP_MAX_M = 150.0  # 이보다 멀면 길에 붙이지 않는다(관리자가 manual 구간으로 잇는다)


@dataclass
class EdgeInfo:
    edge_id: int
    a: int
    b: int
    distance_m: float
    effective_m: float
    duration_s: float
    coords: list[tuple[float, float]] | None  # a→b 방향이 아닐 수 있다(oriented_coords로 맞춘다)


@dataclass
class Graph:
    nodes: dict[int, tuple[float, float]] = field(default_factory=dict)  # id → (경도, 위도)
    kinds: dict[int, str] = field(default_factory=dict)
    edge_maps: dict[int, dict] = field(default_factory=dict)  # 카메라 id → 가장자리→인접 노드
    adj: dict[int, list[tuple[int, EdgeInfo]]] = field(default_factory=dict)
    needs_manual: int = 0
    road_mode: bool = False
    unattached: list[int] = field(default_factory=list)  # 길 지도 방식에서 길과 너무 멀어 못 붙인 노드
    spurs: set[int] = field(default_factory=set)  # 카메라 → 길 위 점 연결선(다른 카메라가 여기에 붙지 않게)
    road_anchors: dict[int, tuple[float, float]] = field(default_factory=dict)  # 길 위에 분할 부착된 노드의 길 위 좌표
    attach_legs: dict[int, list[tuple[float, float]]] = field(default_factory=dict)  # 시작/끝 카메라 외벽 → 길 위 점 연결선
    road_bbox: tuple[float, float, float, float] | None = None  # 길 지도를 가져온 범위(남, 서, 북, 동)
    fingerprint: tuple = ()  # 캐시·동선 무효화용 지문
    _next_virtual: int = -1_000_000_000
    _edges_cache: list[EdgeInfo] | None = field(default=None, repr=False)

    def add_edge(self, e: EdgeInfo) -> None:
        self.adj.setdefault(e.a, []).append((e.b, e))
        self.adj.setdefault(e.b, []).append((e.a, e))
        self._edges_cache = None

    def remove_edge(self, e: EdgeInfo) -> None:
        for n in (e.a, e.b):
            self.adj[n] = [(w, x) for w, x in self.adj.get(n, []) if x.edge_id != e.edge_id]
        self._edges_cache = None

    def virtual_id(self) -> int:
        self._next_virtual -= 1
        return self._next_virtual

    def edge(self, u: int, v: int) -> EdgeInfo | None:
        """u-v 사이 다중 간선이 있으면 Dijkstra와 동일하게 effective_m이 가장 짧은 간선을 돌려준다."""
        matches = [e for w, e in self.adj.get(u, []) if w == v]
        if not matches:
            return None
        if len(matches) == 1:
            return matches[0]
        return min(matches, key=lambda e: (e.effective_m, e.distance_m, e.edge_id))

    @property
    def edges(self) -> list[EdgeInfo]:
        if self._edges_cache is not None:
            return self._edges_cache
        seen, out = set(), []
        for lst in self.adj.values():
            for _, e in lst:
                if e.edge_id not in seen:
                    seen.add(e.edge_id)
                    out.append(e)
        self._edges_cache = out
        return out


_GLOBAL_GRAPH_LOCK = threading.Lock()
_GLOBAL_GRAPH_CACHE: dict[bool, tuple[tuple, Graph]] = {}
_LAST_GEOM_MTIME_NS: int = -1


def invalidate_graph_cache() -> None:
    """프로세스 내 도보 그래프 캐시를 비운다(테스트·수동 갱신용)."""
    with _GLOBAL_GRAPH_LOCK:
        _GLOBAL_GRAPH_CACHE.clear()


def _global_graph_fingerprint(db: Session, include_manual_routes: bool) -> tuple:
    """전역 지도 데이터 및 캠퍼스 건물 JSON 변경 여부를 확인하는 경량 지문."""
    row = db.execute(
        select(
            select(func.count()).select_from(Node).where(Node.scope == "global").scalar_subquery(),
            select(func.max(Node.id)).where(Node.scope == "global").scalar_subquery(),
            select(func.sum(Node.version)).where(Node.scope == "global").scalar_subquery(),
            select(func.max(Node.updated_at)).where(Node.scope == "global").scalar_subquery(),
            select(func.count()).select_from(RoadNode).scalar_subquery(),
            select(func.max(RoadNode.id)).scalar_subquery(),
            select(func.count()).select_from(RoadEdge).scalar_subquery(),
            select(func.max(RoadEdge.id)).scalar_subquery(),
            select(func.count()).select_from(RouteEdge).scalar_subquery(),
            select(func.max(RouteEdge.id)).scalar_subquery(),
            select(func.sum(RouteEdge.version)).scalar_subquery(),
            select(func.max(RouteEdge.updated_at)).scalar_subquery(),
            select(SystemSettings.road_map_bbox).where(SystemSettings.id == 1).scalar_subquery(),
        )
    ).one()
    bbox = tuple(float(v) for v in row[12]) if row[12] and len(row[12]) == 4 else None
    return (include_manual_routes, *row[:12], bbox, geometry_mtime_ns())


def _clone_graph(src: Graph) -> Graph:
    """사건 전용 노드 추가 부착을 위한 얕은 복제본(원본 전역 캐시를 오염시키지 않는다)."""
    return Graph(
        nodes=dict(src.nodes),
        kinds=dict(src.kinds),
        edge_maps=dict(src.edge_maps),
        adj={k: list(v) for k, v in src.adj.items()},
        needs_manual=src.needs_manual,
        road_mode=src.road_mode,
        unattached=list(src.unattached),
        spurs=set(src.spurs),
        road_anchors=dict(src.road_anchors),
        attach_legs=dict(src.attach_legs),
        road_bbox=src.road_bbox,
        fingerprint=src.fingerprint,
        _next_virtual=src._next_virtual,
    )


def _add_route_edges(g: Graph, rows) -> None:
    for e, path in rows:
        if e.from_node_id not in g.nodes or e.to_node_id not in g.nodes:
            continue
        if g.road_mode and e.source != "manual":
            continue  # 길 지도가 있으면 카메라 쌍 직통 경로는 쓰지 않는다(관리자 보정 구간만)
        if e.status != "ok":
            g.needs_manual += 1
            continue
        coords = [tuple(p) for p in parse_geojson(path)["coordinates"]] if path else None
        if g.road_mode and coords and len(coords) <= 2 and polyline_hits_building(coords):
            # 거리·시간만 수동 보정해 2점 직선이 남은 구간이 건물을 관통하면 길 지도(건물 회피) 경로를 우선한다
            continue
        g.add_edge(EdgeInfo(e.id, e.from_node_id, e.to_node_id, float(e.distance_m), float(e.distance_m) * float(e.correction_factor),
                            float(e.duration_s), coords))


def _build_global_graph(db: Session, *, include_manual_routes: bool, fingerprint: tuple) -> Graph:
    g = Graph(fingerprint=fingerprint)
    for nid, kind, loc, edge_map in db.execute(
        select(Node.id, Node.kind, as_geojson(Node.location), Camera.edge_node_map)
        .outerjoin(Camera, Camera.node_id == Node.id)
        .where(Node.scope == "global")
        .order_by(Node.id)
    ).all():
        g.nodes[nid] = lon_lat(parse_geojson(loc))
        g.kinds[nid] = kind
        if edge_map:
            g.edge_maps[nid] = edge_map
    roads = db.execute(select(RoadEdge.id, RoadEdge.from_road_node_id, RoadEdge.to_road_node_id, RoadEdge.distance_m,
                              RoadEdge.coords)).all()
    if roads:
        g.road_mode = True
        point_nodes = list(g.nodes)
        g.road_bbox = road_bbox(db, [g.nodes[n] for n in point_nodes])
        for rid, lon, lat in db.execute(select(RoadNode.id, RoadNode.lon, RoadNode.lat)).all():
            g.nodes[-rid], g.kinds[-rid] = (float(lon), float(lat)), "road"
        for rid, a, b, d, coords in roads:
            g.add_edge(EdgeInfo(-rid, -a, -b, float(d), float(d), float(d) / WALK_SPEED_MPS,
                                [(float(x), float(y)) for x, y in coords]))
        for nid in point_nodes:
            if not attach_to_road(g, nid):
                g.unattached.append(nid)
    if not include_manual_routes and g.road_mode:
        return g
    _add_route_edges(g, db.execute(select(RouteEdge, as_geojson(RouteEdge.path)).order_by(RouteEdge.id)).all())
    return g


def load_graph(db: Session, case_id: int | None = None, *, include_manual_routes: bool = True) -> Graph:
    """전역 노드 + (있으면) 그 사건 전용 노드. 전역 그래프는 프로세스 메모리에 캐시한다."""
    global _LAST_GEOM_MTIME_NS
    fp = _global_graph_fingerprint(db, include_manual_routes)
    geom_mtime = fp[-1]
    with _GLOBAL_GRAPH_LOCK:
        if _LAST_GEOM_MTIME_NS != -1 and geom_mtime != _LAST_GEOM_MTIME_NS:
            get_campus_buildings.cache_clear()
            _GLOBAL_GRAPH_CACHE.clear()
        _LAST_GEOM_MTIME_NS = geom_mtime
        cached = _GLOBAL_GRAPH_CACHE.get(include_manual_routes)
    if cached is not None and cached[0] == fp:
        base = cached[1]
    else:
        base = _build_global_graph(db, include_manual_routes=include_manual_routes, fingerprint=fp)
        with _GLOBAL_GRAPH_LOCK:
            _GLOBAL_GRAPH_CACHE[include_manual_routes] = (fp, base)

    if case_id is None:
        return base

    case_nodes = db.execute(
        select(Node.id, Node.kind, as_geojson(Node.location), Camera.edge_node_map, Node.version, Node.updated_at)
        .outerjoin(Camera, Camera.node_id == Node.id)
        .where(Node.scope == "case", Node.case_id == case_id)
        .order_by(Node.id)
    ).all()
    if not case_nodes:
        return base

    g = _clone_graph(base)
    case_ids = []
    for nid, kind, loc, edge_map, _, _ in case_nodes:
        g.nodes[nid] = lon_lat(parse_geojson(loc))
        g.kinds[nid] = kind
        if edge_map:
            g.edge_maps[nid] = edge_map
        case_ids.append(nid)
    if g.road_mode:
        for nid in case_ids:
            if not attach_to_road(g, nid):
                g.unattached.append(nid)
    if include_manual_routes or not g.road_mode:
        edge_rows = db.execute(
            select(RouteEdge, as_geojson(RouteEdge.path))
            .where(or_(RouteEdge.from_node_id.in_(case_ids), RouteEdge.to_node_id.in_(case_ids)))
            .order_by(RouteEdge.id)
        ).all()
        _add_route_edges(g, edge_rows)
    g.fingerprint = (fp, tuple((nid, ver, upd) for nid, _, _, _, ver, upd in case_nodes))
    return g


def road_bbox(db: Session, points: list[tuple[float, float]]) -> tuple[float, float, float, float] | None:
    """길 지도를 가져온 범위. 저장된 값이 없으면(0005 이전에 가져온 길 지도) 가져오기 기본값과 같은 범위
    (카메라·보조지점 + 400m)로 본다."""
    from app.osm_import import DEFAULT_MARGIN_M, bbox_around

    saved = db.scalar(select(SystemSettings.road_map_bbox).where(SystemSettings.id == 1))
    if saved and len(saved) == 4:
        return tuple(float(v) for v in saved)
    return bbox_around(points, DEFAULT_MARGIN_M) if points else None


def _local_xy(origin: tuple[float, float]):
    kx, ky = local_xy_scale(origin[1])
    return lambda p: ((p[0] - origin[0]) * kx, (p[1] - origin[1]) * ky)


def nearest_on_roads(
    g: Graph,
    point: tuple[float, float],
    *,
    check_buildings: bool = True,
    allow_passage: bool = False,
    max_dist_m: float = SNAP_MAX_M,
) -> tuple[EdgeInfo, int, float, tuple[float, float], float] | None:
    """길 지도 간선 중 점에서 가장 가까운 곳: (간선, 선분 번호, 선분 안 비율 t, 길 위 점, 거리 m).
    check_buildings=True이면 max_dist_m 이내 후보를 거리순 정렬해 건물을 관통하지 않는 첫 번째 지점을 반환한다."""
    xy = _local_xy(point)
    use_bldg = check_buildings and in_campus_bounds(point[0], point[1])
    if not use_bldg:
        best = None
        for e in g.edges:
            if e.edge_id >= 0 or e.edge_id in g.spurs:
                continue  # 길(또는 길에서 나뉜) 구간에만 붙인다. manual 구간·연결선은 제외
            coords = e.coords or [g.road_anchors.get(e.a, g.nodes[e.a]), g.road_anchors.get(e.b, g.nodes[e.b])]
            for i, (p, q) in enumerate(zip(coords, coords[1:])):
                (x1, y1), (x2, y2) = xy(p), xy(q)
                dx, dy = x2 - x1, y2 - y1
                seg2 = dx * dx + dy * dy
                t = 0.0 if seg2 == 0 else max(0.0, min(1.0, -(x1 * dx + y1 * dy) / seg2))
                px, py = x1 + t * dx, y1 + t * dy
                d = (px * px + py * py) ** 0.5
                if best is None or d < best[4]:
                    proj = (p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1]))
                    best = (e, i, t, proj, d)
        return best

    cands: list[tuple[float, EdgeInfo, int, float, tuple[float, float]]] = []
    max_d2 = max_dist_m * max_dist_m
    for e in g.edges:
        if e.edge_id >= 0 or e.edge_id in g.spurs:
            continue
        coords = e.coords or [g.road_anchors.get(e.a, g.nodes[e.a]), g.road_anchors.get(e.b, g.nodes[e.b])]
        for i, (p, q) in enumerate(zip(coords, coords[1:])):
            (x1, y1), (x2, y2) = xy(p), xy(q)
            dx, dy = x2 - x1, y2 - y1
            seg2 = dx * dx + dy * dy
            t = 0.0 if seg2 == 0 else max(0.0, min(1.0, -(x1 * dx + y1 * dy) / seg2))
            px, py = x1 + t * dx, y1 + t * dy
            d2 = px * px + py * py
            if d2 > max_d2:
                continue
            proj = (p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1]))
            cands.append((d2 ** 0.5, e, i, t, proj))
    cands.sort(key=lambda item: item[0])
    for d, e, i, t, proj in cands:
        if not segment_hits_building_lonlat(point, proj, allow_passage=allow_passage):
            return (e, i, t, proj, d)
    return None


def _length(coords: list[tuple[float, float]]) -> float:
    return sum(haversine_m(p, q) for p, q in zip(coords, coords[1:]))


def _split(g: Graph, e: EdgeInfo, i: int, t: float, at: int, proj: tuple[float, float]) -> None:
    """간선 e를 선분 i의 비율 t 지점(proj)에서 노드 at으로 나눈다.
    도로 구간 좌표는 순수 도로선(proj)만 유지해 다른 카메라가 건물 안 좌표에 붙거나
    지나가는 경로가 건물 쪽으로 꺾이지 않도록 한다."""
    a_pt = g.road_anchors.get(e.a, g.nodes[e.a])
    b_pt = g.road_anchors.get(e.b, g.nodes[e.b])
    coords = e.coords or [a_pt, b_pt]
    # coords가 a→b 방향이 아닐 수 있다
    if haversine_m(coords[0], a_pt) > haversine_m(coords[-1], a_pt):
        coords = coords[::-1]
        i, t = len(coords) - 2 - i, 1.0 - t
    first = list(coords[:i + 1])
    if first[-1] != proj:
        first.append(proj)
    second = list(coords[i + 1:])
    if second[0] != proj:
        second = [proj] + second
    g.road_anchors[at] = proj
    g.remove_edge(e)
    for u, v, part in ((e.a, at, first), (at, e.b, second)):
        d = _length(part)
        g.add_edge(EdgeInfo(g.virtual_id(), u, v, d, d * (e.effective_m / e.distance_m if e.distance_m else 1.0),
                            d / WALK_SPEED_MPS, part))


def attach_to_road(g: Graph, nid: int) -> bool:
    """카메라·보조지점 nid를 건물을 관통하지 않고 가장 가까운 길에 붙인다. 너무 멀면 False."""
    raw_point = g.nodes[nid]
    ext_point = snap_outside_building_lonlat(raw_point, margin=1.2)
    leg: list[tuple[float, float]] | None = None

    # 1) 건물(연결통로 포함)을 관통하지 않는 가장 가까운 길 위 점 탐색
    hit = nearest_on_roads(g, ext_point, check_buildings=True, allow_passage=False)
    if hit is not None and hit[4] <= SNAP_MAX_M:
        leg = [ext_point, hit[3]] if ext_point != hit[3] else [ext_point]
    else:
        # 2) 직선 가시 길이 없으면 로컬 건물 우회(A*) 또는 중정 연결통로(B0014116) 폴백 탐색
        hit_any = nearest_on_roads(g, ext_point, check_buildings=False)
        if hit_any is None or hit_any[4] > SNAP_MAX_M:
            return False
        detour = find_detour_around_buildings_lonlat(ext_point, hit_any[3], allow_passage=False)
        if detour is not None and _length(detour) <= SNAP_MAX_M:
            hit = (hit_any[0], hit_any[1], hit_any[2], hit_any[3], _length(detour))
            leg = detour
        else:
            hit_pass = nearest_on_roads(g, ext_point, check_buildings=True, allow_passage=True)
            if hit_pass is not None and hit_pass[4] <= SNAP_MAX_M:
                hit = hit_pass
                leg = [ext_point, hit_pass[3]] if ext_point != hit_pass[3] else [ext_point]
            else:
                detour_pass = find_detour_around_buildings_lonlat(ext_point, hit_any[3], allow_passage=True)
                if detour_pass is not None and _length(detour_pass) <= SNAP_MAX_M:
                    hit = (hit_any[0], hit_any[1], hit_any[2], hit_any[3], _length(detour_pass))
                    leg = detour_pass
                else:
                    # A6: 건물 관통 직선으로 강제 부착하지 않고 미부착(unattached)으로 남긴다
                    return False

    e, i, t, proj, d = hit
    a_pt = g.road_anchors.get(e.a, g.nodes[e.a])
    b_pt = g.road_anchors.get(e.b, g.nodes[e.b])
    coords = e.coords or [a_pt, b_pt]
    # A3: 길 끝(교차점)에 붙는 경우 순수 도로 노드(kind=='road')일 때만 직접 잇는다.
    # 끝점이 다른 카메라·보조지점이면 가상 도로 노드를 끼워 두 카메라가 서로 붙지 않게 분리한다.
    at_endpoint = (i == 0 and t == 0.0) or (i == len(coords) - 2 and t == 1.0)
    if at_endpoint:
        cand_end = e.a if haversine_m(proj, a_pt) <= haversine_m(proj, b_pt) else e.b
        if g.kinds.get(cand_end) == "road":
            _spur(g, nid, cand_end, coords=leg)
            return True
        vid = g.virtual_id()
        g.nodes[vid], g.kinds[vid] = proj, "road"
        _split(g, e, i, t, vid, proj)
        _spur(g, nid, vid, coords=leg)
        return True
    if d <= ATTACH_ON_ROAD_M and len(leg) <= 2:
        _split(g, e, i, t, nid, proj)  # 카메라가 길 위에 놓인다(이 길로 지나가면 카메라를 지난다)
        if len(leg) >= 2 and haversine_m(leg[0], leg[-1]) >= 0.3:
            g.attach_legs[nid] = leg
        return True
    vid = g.virtual_id()
    g.nodes[vid], g.kinds[vid] = proj, "road"
    _split(g, e, i, t, vid, proj)
    _spur(g, nid, vid, coords=leg)
    return True


def _spur(g: Graph, nid: int, road_node: int, *, coords: list[tuple[float, float]] | None = None) -> None:
    target_pt = g.road_anchors.get(road_node, g.nodes[road_node])
    spur_coords = list(coords) if coords and len(coords) >= 2 else [snap_outside_building_lonlat(g.nodes[nid], margin=1.2), target_pt]
    if spur_coords[-1] != target_pt:
        spur_coords.append(target_pt)
    d = _length(spur_coords)
    e = EdgeInfo(g.virtual_id(), nid, road_node, d, d, d / WALK_SPEED_MPS, spur_coords)
    g.spurs.add(e.edge_id)
    g.add_edge(e)


def dijkstra(g: Graph, source: int, *, extra: dict[int, float] | None = None,
             blocked: set[int] | frozenset = frozenset()) -> tuple[dict[int, float], dict[int, int | None]]:
    """source에서 각 노드까지 유효 거리(m)와 직전 노드. extra는 노드에 들어갈 때 더할 벌점(m).
    blocked 노드에는 들어가지 않는다(안 찍힌 카메라 지점 등)."""
    dist: dict[int, float] = {source: 0.0}
    prev: dict[int, int | None] = {source: None}
    heap = [(0.0, source)]
    while heap:
        d, u = heapq.heappop(heap)
        if d > dist.get(u, INF):
            continue
        for v, e in g.adj.get(u, []):
            if v in blocked:
                continue
            nd = d + e.effective_m + (extra or {}).get(v, 0.0)
            if nd < dist.get(v, INF):
                dist[v], prev[v] = nd, u
                heapq.heappush(heap, (nd, v))
    return dist, prev


def camera_block_nodes(g: Graph, cameras: set[int]) -> set[int]:
    """카메라를 '지나가면 찍히는' 지점들. 길 위에 놓인 카메라는 그 노드,
    짧은 연결선(ATTACH_ON_ROAD_M 이하)으로 붙은 카메라는 연결선이 닿는 순수 도로 노드(kind=='road')도 막는다."""
    out = set(cameras)
    for c in cameras:
        for v, e in g.adj.get(c, []):
            if e.edge_id in g.spurs and g.kinds.get(v) == "road" and e.distance_m <= ATTACH_ON_ROAD_M:
                out.add(v)
    return out


def first_road_branch_node(g: Graph, path: list[int] | None) -> int | None:
    """출발 노드에서 도로망으로 나가는 첫 분기 노드(단일 스퍼 끝의 도로 교차점은 한 단계 더 진행)."""
    if not path or len(path) < 2:
        return None
    if len(path) >= 3:
        e0 = g.edge(path[0], path[1])
        if e0 is not None and e0.edge_id in g.spurs and g.kinds.get(path[1]) == "road":
            return path[2]
    return path[1]


def _direction_cosine(origin: tuple[float, float], target: tuple[float, float], step_pt: tuple[float, float]) -> float | None:
    xy = _local_xy(origin)
    tx, ty = xy(target)
    sx, sy = xy(step_pt)
    tn = math.hypot(tx, ty)
    sn = math.hypot(sx, sy)
    if tn < 1.0 or sn < 1.0:
        return None
    return (tx * sx + ty * sy) / (tn * sn)


def _sample_point_along_path(g: Graph, path: list[int], target_dist_m: float = 20.0) -> tuple[float, float] | None:
    """path[0]에서 출발해 target_dist_m 지점(또는 경로 끝)의 좌표를 구한다."""
    if len(path) < 2:
        return None
    origin = g.road_anchors.get(path[0], g.nodes[path[0]])
    traveled = 0.0
    prev_pt = origin
    for u, v in zip(path, path[1:]):
        e = g.edge(u, v)
        pts = oriented_coords(g, e, u) if e else [g.road_anchors.get(u, g.nodes[u]), g.road_anchors.get(v, g.nodes[v])]
        for pt in pts:
            seg = haversine_m(prev_pt, pt)
            if seg <= 1e-6:
                continue
            if traveled + seg >= target_dist_m:
                ratio = (target_dist_m - traveled) / seg
                return (prev_pt[0] + ratio * (pt[0] - prev_pt[0]), prev_pt[1] + ratio * (pt[1] - prev_pt[1]))
            traveled += seg
            prev_pt = pt
    return prev_pt if traveled >= 1.0 else None


def path_matches_direction(
    g: Graph,
    path: list[int] | None,
    target_dir_node: int,
    *,
    ref_branch: int | None = None,
    from_end: bool = False,
) -> bool | None:
    """길 지도 방식(road_mode)에서 경로의 출발(또는 도착) 방향이 target_dir_node 쪽과 일치하는지 판정.
    판단할 수 없으면 None을 돌려주어 억지 감점을 피한다."""
    if not path or len(path) < 2 or target_dir_node not in g.nodes:
        return None
    ordered = list(reversed(path)) if from_end else path
    if target_dir_node in set(ordered[1:]):
        return True
    if not g.road_mode:
        return False
    if ref_branch is not None:
        branch = first_road_branch_node(g, ordered)
        if branch is not None and branch == ref_branch:
            return True
    origin = g.road_anchors.get(ordered[0], g.nodes[ordered[0]])
    target = g.road_anchors.get(target_dir_node, g.nodes[target_dir_node])
    step_pt = _sample_point_along_path(g, ordered, target_dist_m=20.0)
    if step_pt is None:
        return None
    cos_val = _direction_cosine(origin, target, step_pt)
    if cos_val is None:
        return None
    if cos_val >= 0.5:  # 60° 이내: 같은 진행 방향
        return True
    if cos_val <= -0.2:  # 약 101° 초과: 반대 진행 방향
        return False
    return None if ref_branch is None else False


def path_nodes(prev: dict[int, int | None], target: int) -> list[int] | None:
    if target not in prev:
        return None
    out, cur = [], target
    while cur is not None:
        out.append(cur)
        cur = prev[cur]
    return out[::-1]


def oriented_coords(g: Graph, e: EdgeInfo, start: int) -> list[tuple[float, float]]:
    """간선 경로선을 start 노드 쪽에서 시작하도록 뒤집는다. 경로선이 없으면 두 노드 직선."""
    if e.edge_id in g.spurs and e.coords:
        return list(e.coords) if start == e.a else list(e.coords[::-1])
    a = g.road_anchors.get(e.a, g.nodes[e.a])
    b = g.road_anchors.get(e.b, g.nodes[e.b])
    coords = e.coords or [a, b]
    near_start = g.road_anchors.get(start, g.nodes[start])
    if haversine_m(coords[0], near_start) > haversine_m(coords[-1], near_start):
        coords = coords[::-1]
    return list(coords)


def path_line(g: Graph, nodes: list[int]) -> list[tuple[float, float]]:
    """노드 순서대로 간선 경로선을 이은 좌표(중복 점 제거).
    시작·끝 노드가 길에서 살짝 떨어져 붙은 경우에만 외벽→길 연결선을 양끝에 붙이고,
    중간에 스쳐 지나가는 카메라는 순수 길 좌표를 그대로 따른다."""
    out: list[tuple[float, float]] = []
    for u, v in zip(nodes, nodes[1:]):
        e = g.edge(u, v)
        part = oriented_coords(g, e, u) if e else [g.road_anchors.get(u, g.nodes[u]), g.road_anchors.get(v, g.nodes[v])]
        out.extend(part if not out else part[1:] if part[0] == out[-1] else part)
    if nodes and out:
        if nodes[0] in g.attach_legs:
            leg = g.attach_legs[nodes[0]]
            if out[0] == leg[-1]:
                out = leg[:-1] + out
            elif out[0] != leg[0]:
                out = leg + out
        if nodes[-1] in g.attach_legs:
            rev = g.attach_legs[nodes[-1]][::-1]
            if out[-1] == rev[0]:
                out = out + rev[1:]
            elif out[-1] != rev[-1]:
                out = out + rev
    return out


def raw_distance(g: Graph, nodes: list[int]) -> float:
    total = sum(g.edge(u, v).distance_m for u, v in zip(nodes, nodes[1:]))
    if len(nodes) >= 2:
        if nodes[0] in g.attach_legs:
            total += _length(g.attach_legs[nodes[0]])
        if nodes[-1] in g.attach_legs:
            total += _length(g.attach_legs[nodes[-1]])
    return total
