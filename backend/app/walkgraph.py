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
from collections.abc import Callable
from dataclasses import dataclass, field

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.geo import as_geojson, haversine_m, lon_lat, parse_geojson
from app.models import Camera, Node, RoadEdge, RoadNode, RouteEdge, SystemSettings

INF = float("inf")
WALK_SPEED_MPS = 1.2  # 길 지도 구간의 duration_s(참고값). 검색·범위는 사건 보행 속도로 다시 계산한다
ATTACH_ON_ROAD_M = 30.0  # 이보다 가까우면 카메라를 길 위의 점으로 본다(길을 카메라에서 나눔)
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
    road_bbox: tuple[float, float, float, float] | None = None  # 길 지도를 가져온 범위(남, 서, 북, 동)
    _next_virtual: int = -1_000_000_000

    def add_edge(self, e: EdgeInfo) -> None:
        self.adj.setdefault(e.a, []).append((e.b, e))
        self.adj.setdefault(e.b, []).append((e.a, e))

    def remove_edge(self, e: EdgeInfo) -> None:
        for n in (e.a, e.b):
            self.adj[n] = [(w, x) for w, x in self.adj.get(n, []) if x.edge_id != e.edge_id]

    def virtual_id(self) -> int:
        self._next_virtual -= 1
        return self._next_virtual

    def edge(self, u: int, v: int) -> EdgeInfo | None:
        return next((e for w, e in self.adj.get(u, []) if w == v), None)

    @property
    def edges(self) -> list[EdgeInfo]:
        seen, out = set(), []
        for lst in self.adj.values():
            for _, e in lst:
                if e.edge_id not in seen:
                    seen.add(e.edge_id)
                    out.append(e)
        return out


def load_graph(db: Session, case_id: int | None = None) -> Graph:
    """전역 노드 + (있으면) 그 사건 전용 노드. 다른 사건의 전용 노드는 넣지 않는다."""
    g = Graph()
    scope = or_(Node.scope == "global", Node.case_id == case_id) if case_id else Node.scope == "global"
    for nid, kind, loc, edge_map in db.execute(
        select(Node.id, Node.kind, as_geojson(Node.location), Camera.edge_node_map)
        .outerjoin(Camera, Camera.node_id == Node.id).where(scope)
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
    for e, path in db.execute(select(RouteEdge, as_geojson(RouteEdge.path))).all():
        if e.from_node_id not in g.nodes or e.to_node_id not in g.nodes:
            continue
        if g.road_mode and e.source != "manual":
            continue  # 길 지도가 있으면 카메라 쌍 직통 경로는 쓰지 않는다(관리자 보정 구간만)
        if e.status != "ok":
            g.needs_manual += 1
            continue
        coords = [tuple(p) for p in parse_geojson(path)["coordinates"]] if path else None
        g.add_edge(EdgeInfo(e.id, e.from_node_id, e.to_node_id, float(e.distance_m), float(e.distance_m) * float(e.correction_factor),
                            float(e.duration_s), coords))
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
    import math

    kx, ky = 111_320.0 * math.cos(math.radians(origin[1])), 110_540.0
    return lambda p: ((p[0] - origin[0]) * kx, (p[1] - origin[1]) * ky)


def nearest_on_roads(g: Graph, point: tuple[float, float]) -> tuple[EdgeInfo, int, float, tuple[float, float], float] | None:
    """길 지도 간선 중 점에서 가장 가까운 곳: (간선, 선분 번호, 선분 안 비율 t, 길 위 점, 거리 m)."""
    xy = _local_xy(point)
    best = None
    for e in g.edges:
        if e.edge_id >= 0 or e.edge_id in g.spurs:
            continue  # 길(또는 길에서 나뉜) 구간에만 붙인다. manual 구간·연결선은 제외
        coords = e.coords or [g.nodes[e.a], g.nodes[e.b]]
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


def _length(coords: list[tuple[float, float]]) -> float:
    return sum(haversine_m(p, q) for p, q in zip(coords, coords[1:]))


def _split(g: Graph, e: EdgeInfo, i: int, t: float, at: int, at_point: tuple[float, float], proj: tuple[float, float]) -> None:
    """간선 e를 선분 i의 비율 t 지점(proj)에서 노드 at으로 나눈다. at_point는 at의 좌표(길 위가 아닐 수 있음)."""
    coords = e.coords or [g.nodes[e.a], g.nodes[e.b]]
    # coords가 a→b 방향이 아닐 수 있다
    if haversine_m(coords[0], g.nodes[e.a]) > haversine_m(coords[-1], g.nodes[e.a]):
        coords = coords[::-1]
        i, t = len(coords) - 2 - i, 1.0 - t
    first = list(coords[:i + 1]) + [proj]
    second = [proj] + list(coords[i + 1:])
    if at_point != proj:
        first, second = first + [at_point], [at_point] + second
    g.remove_edge(e)
    for u, v, part in ((e.a, at, first), (at, e.b, second)):
        d = _length(part)
        g.add_edge(EdgeInfo(g.virtual_id(), u, v, d, d * (e.effective_m / e.distance_m if e.distance_m else 1.0),
                            d / WALK_SPEED_MPS, part))


def attach_to_road(g: Graph, nid: int) -> bool:
    """카메라·보조지점 nid를 가장 가까운 길에 붙인다. 너무 멀면 False."""
    point = g.nodes[nid]
    hit = nearest_on_roads(g, point)
    if hit is None or hit[4] > SNAP_MAX_M:
        return False
    e, i, t, proj, d = hit
    coords = e.coords or [g.nodes[e.a], g.nodes[e.b]]
    # 길 끝(교차점)에 붙는 경우: 나누지 않고 그 노드와 잇는다
    end = None
    if (i == 0 and t == 0.0) or (i == len(coords) - 2 and t == 1.0):
        end = e.a if haversine_m(proj, g.nodes[e.a]) <= haversine_m(proj, g.nodes[e.b]) else e.b
    if end is not None:
        _spur(g, nid, end)
        return True
    if d <= ATTACH_ON_ROAD_M:
        _split(g, e, i, t, nid, point, proj)  # 카메라가 길 위에 놓인다(이 길로 지나가면 카메라를 지난다)
        return True
    vid = g.virtual_id()
    g.nodes[vid], g.kinds[vid] = proj, "road"
    _split(g, e, i, t, vid, proj, proj)
    _spur(g, nid, vid)
    return True


def _spur(g: Graph, nid: int, road_node: int) -> None:
    d = haversine_m(g.nodes[nid], g.nodes[road_node])
    e = EdgeInfo(g.virtual_id(), nid, road_node, d, d, d / WALK_SPEED_MPS, [g.nodes[nid], g.nodes[road_node]])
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
    """카메라를 '지나가면 찍히는' 지점들. 길 위에 놓인 카메라는 그 노드, 짧은 연결선으로 붙은 카메라는
    연결선이 닿는 길 위 점도 막는다(길은 그 점을 지나가므로)."""
    out = set(cameras)
    for c in cameras:
        for v, e in g.adj.get(c, []):
            if e.edge_id in g.spurs:
                out.add(v)
    return out


def path_nodes(prev: dict[int, int | None], target: int) -> list[int] | None:
    if target not in prev:
        return None
    out, cur = [], target
    while cur is not None:
        out.append(cur)
        cur = prev[cur]
    return out[::-1]


def first_step_fn(g: Graph, known: dict[int, dict[int, int | None]] | None = None) -> Callable[[int, int], int | None]:
    """step(a, b): a에서 b로 가는 최단 경로의 첫 걸음(어느 쪽으로 나가는지). 출발점마다 한 번만 계산한다."""
    trees = dict(known or {})

    def step(a: int, b: int) -> int | None:
        if a not in g.nodes or b not in g.nodes:
            return None
        if a not in trees:
            trees[a] = dijkstra(g, a)[1]
        p = path_nodes(trees[a], b)
        return p[1] if p and len(p) >= 2 else None

    return step


def oriented_coords(g: Graph, e: EdgeInfo, start: int) -> list[tuple[float, float]]:
    """간선 경로선을 start 노드 쪽에서 시작하도록 뒤집는다. 경로선이 없으면 두 노드 직선."""
    a, b = g.nodes[e.a], g.nodes[e.b]
    coords = e.coords or [a, b]
    near_start = g.nodes[start]
    if haversine_m(coords[0], near_start) > haversine_m(coords[-1], near_start):
        coords = coords[::-1]
    return list(coords)


def path_line(g: Graph, nodes: list[int]) -> list[tuple[float, float]]:
    """노드 순서대로 간선 경로선을 이은 좌표(중복 점 제거).
    길 가까이 있어 길 위에 놓인 카메라를 지나가면 간선이 '길 위 점 → 카메라 실제 위치 → 같은 길 위 점'으로
    갔다 돌아오므로, 이런 왕복(A, B, A)은 A 하나로 줄인다."""
    out: list[tuple[float, float]] = []
    for u, v in zip(nodes, nodes[1:]):
        e = g.edge(u, v)
        part = oriented_coords(g, e, u) if e else [g.nodes[u], g.nodes[v]]
        for p in (part[1:] if out and part[0] == out[-1] else part):
            if out and p == out[-1]:
                continue
            if len(out) >= 2 and p == out[-2]:
                out.pop()  # 왕복: 방금 넣은 꼭짓점을 빼고 A에 머문다
                continue
            out.append(p)
    return out


def raw_distance(g: Graph, nodes: list[int]) -> float:
    return sum(g.edge(u, v).distance_m for u, v in zip(nodes, nodes[1:]))
