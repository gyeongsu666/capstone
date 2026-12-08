"""알고리즘 G: 현재 위치 3단계 범위, 위험 지역 겹침, 우선 수색 구역.

1. 도달 거리 R = 경과 시간 × 유형별 평소 보행 속도. 단계 k의 거리 = R × area_level_ratios[k](누적: r1 < r2 < r3 = 1)
2. 기준 노드에서 도보 그래프 최단 유효 거리 → 간선마다 양 끝에서 남은 거리만큼 경로선을 잘라 모은다(길을 따라 퍼짐, 동심원 아님)
3. 이탈 방향이 아닌 쪽은 거리를 늘린다(벌점). 찍혔어야 할 카메라에 나타나지 않았으면 높음·중간 단계는
   그 카메라 지점을 막고 다시 잰 거리(strict_dist)를 쓰고(샛길은 남음), 낮음 단계만 벌점 거리로 그 너머를 남긴다
4. 모은 선을 area_buffer_m만큼 버퍼·합집합 → 단계별 면. 위험 지역과 겹침 판정, 우선 구역 순위
5. 길 지도를 가져온 범위 밖의 막다른 길 끝(그 너머 길을 안 가져와서 끊긴 곳)에 닿고도 거리가 남으면
   data_edges로 알려 준다(그 너머는 범위에 넣지 않는다). 범위 안의 막다른 길(건물 앞 등)은 실제 끝이라 알리지 않는다
좌표는 기준점 주변 평면(m)으로 바꿔 계산하고 다시 경위도로 돌린다(캠퍼스 규모라 오차가 작다).
"""
import math
from collections.abc import Callable
from dataclasses import dataclass, field

from shapely.geometry import LineString, MultiPolygon, Point, Polygon, mapping, shape
from shapely.ops import substring, transform, unary_union

from app.geo import local_xy_scale
from app.walkgraph import Graph, first_road_branch_node, path_nodes

DIRECTION_PENALTY = 1.5  # 이탈 방향이 아닌 쪽 거리 배수
ABSENCE_PENALTY = 1.5  # 나타나지 않은 카메라 너머 거리 배수
LEVEL_LABELS = {1: "높음", 2: "중간", 3: "낮음"}
SEVERITY_ORDER = {"high": 0, "medium": 1, "low": 2}


def projector(lon0: float, lat0: float) -> tuple[Callable, Callable]:
    kx, ky = local_xy_scale(lat0)

    def fwd(x, y, z=None):
        return (x - lon0) * kx, (y - lat0) * ky

    def inv(x, y, z=None):
        return x / kx + lon0, y / ky + lat0

    return fwd, inv


def penalized_distances(
    dist: dict[int, float], prev: dict[int, int | None], source: int, *,
    exit_node: int | None = None, silent_cameras: set[int] = frozenset(),
    graph: Graph | None = None,
) -> dict[int, float]:
    """이탈 방향이 아닌 쪽, 나타나지 않은 카메라를 지나야 닿는 노드는 거리를 늘린다.
    Dijkstra 최단 경로 트리(prev)를 루트(source)에서 O(V)로 한 번만 전파한다.
    길 지도 방식(road_mode)에서는 이탈 노드 방향의 첫 도로 분기 노드를 기준으로 판정하고,
    이탈 노드가 그래프에 연결되지 않아 판정할 수 없으면 방향 벌점을 걸지 않는다."""
    if source not in dist:
        return dict(dist)

    children: dict[int, list[int]] = {}
    for node, parent in prev.items():
        if parent is not None and node in dist:
            children.setdefault(parent, []).append(node)

    exit_branch: int | None = None
    spur_anchor: int | None = None
    if exit_node is not None:
        if graph is not None and graph.road_mode:
            ref_path = path_nodes(prev, exit_node)
            if ref_path is not None and len(ref_path) >= 2:
                exit_branch = first_road_branch_node(graph, ref_path)
                if len(ref_path) >= 3 and exit_branch == ref_path[2]:
                    spur_anchor = ref_path[1]
        else:
            exit_branch = exit_node

    out: dict[int, float] = {source: dist[source]}
    stack: list[tuple[int, bool, bool]] = [(source, False, False)]
    while stack:
        u, dir_pen, abs_pen = stack.pop()
        for v in children.get(u, ()):
            if exit_branch is None:
                c_dir = False
            elif u == source:
                c_dir = False if (spur_anchor is not None and v == spur_anchor) else (v != exit_branch)
            elif spur_anchor is not None and u == spur_anchor:
                c_dir = (v != exit_branch)
            else:
                c_dir = dir_pen
            c_abs = abs_pen or (v in silent_cameras and v != source)
            factor = (DIRECTION_PENALTY if c_dir else 1.0) * (ABSENCE_PENALTY if c_abs else 1.0)
            out[v] = dist[v] * factor
            stack.append((v, c_dir, c_abs))

    # prev 트리에 연결되지 않은 예외 노드가 있다면 원본 거리 유지
    if len(out) < len(dist):
        for node, d in dist.items():
            if node not in out:
                out[node] = d
    return out


def reachable_lines(g: Graph, dist: dict[int, float], budget: float, fwd: Callable) -> list:
    """간선 양 끝에서 남은 거리만큼 경로선을 자른 조각들(평면 좌표)."""
    from app.walkgraph import oriented_coords

    pieces = []
    for e in g.edges:
        du, dv = dist.get(e.a, math.inf), dist.get(e.b, math.inf)
        if min(du, dv) >= budget or e.effective_m <= 0:
            continue
        line = transform(fwd, LineString(oriented_coords(g, e, e.a)))
        fu = max(0.0, min(1.0, (budget - du) / e.effective_m)) if du < budget else 0.0
        fv = max(0.0, min(1.0, (budget - dv) / e.effective_m)) if dv < budget else 0.0
        if fu + fv >= 1.0:
            pieces.append(line)
            continue
        if fu > 0:
            pieces.append(substring(line, 0.0, fu, normalized=True))
        if fv > 0:
            pieces.append(substring(line, 1.0 - fv, 1.0, normalized=True))
    return pieces


def data_edge_nodes(g: Graph) -> list[int]:
    """길 지도를 가져온 범위 밖에 있는 막다른 길 끝. 그 너머 길을 안 가져와서 끊긴 곳이다."""
    if not g.road_mode or g.road_bbox is None:
        return []
    s, w, n, e = g.road_bbox
    out = []
    for nid, kind in g.kinds.items():
        if kind != "road" or len(g.adj.get(nid, [])) != 1:
            continue
        lon, lat = g.nodes[nid]
        if not (s <= lat <= n and w <= lon <= e):
            out.append(nid)
    return sorted(out)


def to_geojson(geom, inv: Callable) -> dict | None:
    if geom is None or geom.is_empty:
        return None
    geom = transform(inv, geom)
    if isinstance(geom, Polygon | MultiPolygon):
        data = mapping(geom)
    else:  # 면이 아닌 조각만 남으면 면만 추린다
        polys = [g for g in getattr(geom, "geoms", []) if isinstance(g, Polygon)]
        if not polys:
            return None
        data = mapping(MultiPolygon(polys))

    def r(c):
        return [round(c[0], 7), round(c[1], 7)]

    def walk(obj):
        if isinstance(obj, tuple | list) and obj and isinstance(obj[0], int | float):
            return r(obj)
        return [walk(o) for o in obj]

    return {"type": data["type"], "coordinates": walk(data["coordinates"])}


@dataclass
class Hazard:
    zone_id: int
    name: str
    severity: str
    geometry: dict


@dataclass
class AreaResult:
    levels: list[dict] = field(default_factory=list)
    hazard_overlaps: list[dict] = field(default_factory=list)
    priority_areas: list[dict] = field(default_factory=list)
    data_edges: list[dict] = field(default_factory=list)


def compute_area(
    g: Graph, basis_node: int, basis_point: tuple[float, float], *,
    dist: dict[int, float], reach_m: float, extra_m: float, ratios: list[float], buffer_m: float,
    elapsed_s: float, hazards: list[Hazard], exit_known: bool = False, edge_nodes: list[int] = (),
    strict_dist: dict[int, float] | None = None,
) -> AreaResult:
    """strict_dist가 있으면 높음·중간 단계에 쓴다(안 찍힌 카메라를 막은 거리). 낮음 단계는 항상 dist."""
    fwd, inv = projector(*basis_point)
    level_dist = [strict_dist if strict_dist is not None and k < len(ratios) else dist for k in range(1, len(ratios) + 1)]
    start = Point(fwd(*basis_point))
    result = AreaResult()
    level_shapes = []
    for k, ratio in enumerate(ratios, 1):
        budget = max(0.0, reach_m * ratio - extra_m)
        pieces = reachable_lines(g, level_dist[k - 1], budget, fwd) if budget > 0 else []
        geom = unary_union([p.buffer(buffer_m, quad_segs=6) for p in pieces] + [start.buffer(buffer_m, quad_segs=6)])
        level_shapes.append(geom)
        result.levels.append({"level": k, "label": LEVEL_LABELS[k], "geometry": to_geojson(geom, inv),
                              "max_travel_time_s": round(elapsed_s * ratio, 1)})

    # 길 정보가 끝나는 곳: 처음 닿는 단계와, 가장 넓은 단계 기준 남은 거리
    budgets = [max(0.0, reach_m * ratio - extra_m) for ratio in ratios]
    edges = []
    for nid in edge_nodes:
        level = next((k for k, b in enumerate(budgets, 1) if level_dist[k - 1].get(nid, math.inf) < b), None)
        if level is None:
            continue
        lon, lat = g.nodes[nid]
        edges.append({"location": {"type": "Point", "coordinates": [round(lon, 7), round(lat, 7)]},
                      "level": level, "remaining_m": round(budgets[-1] - dist.get(nid, math.inf), 1)})
    result.data_edges = sorted(edges, key=lambda x: (x["level"], -x["remaining_m"]))

    overlaps = []
    for h in hazards:
        zone = transform(fwd, shape(h.geometry))
        for k, geom in enumerate(level_shapes, 1):
            hit = geom.intersection(zone)
            if not hit.is_empty and hit.area > 0:
                gj = to_geojson(hit, inv)
                if gj:
                    overlaps.append((k, h, hit, gj))
                break
    overlaps.sort(key=lambda o: (o[0], SEVERITY_ORDER.get(o[1].severity, 3), o[1].zone_id))
    result.hazard_overlaps = [{"zone_id": h.zone_id, "name": h.name, "severity": h.severity, "overlap_geometry": gj, "level": k}
                              for k, h, _, gj in overlaps]

    reasons = ["마지막 목격 지점에서 가장 가까운 범위"] + (["이탈 방향 반영"] if exit_known else [])
    near = to_geojson(level_shapes[0], inv)
    priorities = [{"geometry": near, "reasons": reasons, "hazard_zone_ids": []}] if near else []
    for k, h, hit, _ in sorted(overlaps, key=lambda o: (SEVERITY_ORDER.get(o[1].severity, 3), o[0])):
        around = to_geojson(hit.buffer(20).intersection(level_shapes[-1]), inv)
        if around:
            priorities.append({"geometry": around, "reasons": [f"위험 지역 '{h.name}' 겹침(위험도 {h.severity}, {LEVEL_LABELS[k]} 범위)"],
                               "hazard_zone_ids": [h.zone_id]})
    result.priority_areas = [{"rank": i, **p} for i, p in enumerate(priorities[:5], 1)]
    return result
