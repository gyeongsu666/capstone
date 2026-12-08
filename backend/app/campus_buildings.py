"""국립목포대학교 캠퍼스 2025 수치지도 건물 윤곽 기반 충돌 판정·외벽 보정 유틸리티.

- 도보 그래프(walkgraph)에서 카메라를 길에 붙이거나 경로선을 조합할 때 건물을 관통하지 않도록 검사한다.
- 캠퍼스 경계 밖 좌표(예: 단위 테스트의 임의 좌표)는 O(1) 경계 체크로 바로 통과해 기존 동작을 깨뜨리지 않는다.
"""
from __future__ import annotations

import heapq
import json
import logging
import math
from dataclasses import dataclass
from functools import lru_cache

from shapely.geometry import LineString, Point, Polygon
from shapely.ops import nearest_points, unary_union
from shapely.prepared import PreparedGeometry, prep
from shapely.strtree import STRtree

from app.campus_geo import CAMPUS_GEOMETRY_FILE, latlng_to_scene, scene_to_lonlat, verify_geometry_origin
from app.geo import local_xy_scale

logger = logging.getLogger(__name__)

DATA_FILE = CAMPUS_GEOMETRY_FILE
# 건물 관통 판정 공통 허용 오차(m): 외벽 스침(접점) 노이즈는 허용하고 실제 관통만 차단
BUILDING_HIT_TOLERANCE_M = 0.15
# 캠퍼스 경계 바깥 여유 반경(m): 경계 인근 카메라·우회선 판정 포함
CAMPUS_BOUNDS_MARGIN_M = 200.0
# B0014116: 수치지도 가건물/연결통로/캐노피/필로티.
# 기본 회피 대상에는 포함하되, 사방이 건물+연결통로로 둘러싸인 중정(예: 인문대학 중정)에서
# 빠져나오는 최후 폴백에서만 통과를 허용한다.
PASSAGE_LAYER = "B0014116"


def geometry_mtime_ns() -> int:
    """캠퍼스 지오메트리 JSON 수정 시각(ns). 파일이 없으면 0."""
    try:
        return DATA_FILE.stat().st_mtime_ns
    except OSError:
        return 0


@dataclass(frozen=True)
class CampusBuildings:
    raw_polys: tuple[Polygon, ...]
    raw_tree: STRtree
    solid_polys: tuple[Polygon, ...]
    solid_tree: STRtree
    raw_union: object
    raw_prep: PreparedGeometry
    solid_union: object
    solid_prep: PreparedGeometry
    lon_min: float
    lat_min: float
    lon_max: float
    lat_max: float


@lru_cache(maxsize=1)
def get_campus_buildings() -> CampusBuildings | None:
    if not DATA_FILE.exists():
        logger.warning("Campus geometry file not found (%s); building avoidance is disabled", DATA_FILE)
        return None
    data = json.loads(DATA_FILE.read_text(encoding="utf-8"))
    verify_geometry_origin(data)
    raw_polys: list[Polygon] = []
    solid_polys: list[Polygon] = []
    for foot in data.get("footprints", []):
        pts = foot.get("points") or []
        if len(pts) < 3:
            continue
        poly = Polygon(pts)
        if not poly.is_valid:
            poly = poly.buffer(0)
        if poly.is_empty:
            continue
        raw_polys.append(poly)
        if foot.get("layer") != PASSAGE_LAYER:
            solid_polys.append(poly)
    if not raw_polys:
        return None
    raw_tuple = tuple(raw_polys)
    solid_tuple = tuple(solid_polys) if solid_polys else raw_tuple
    raw_union = unary_union(raw_tuple)
    solid_union = unary_union(solid_tuple) if solid_polys else raw_union

    boundary = data.get("boundary") or []
    if boundary:
        ll_pts = [scene_to_lonlat(float(p[0]), float(p[1])) for p in boundary]
        lons = [p[0] for p in ll_pts]
        lats = [p[1] for p in ll_pts]
    else:
        minx, minz, maxx, maxz = raw_union.bounds
        corners = [
            scene_to_lonlat(minx, minz),
            scene_to_lonlat(maxx, minz),
            scene_to_lonlat(maxx, maxz),
            scene_to_lonlat(minx, maxz),
        ]
        lons = [p[0] for p in corners]
        lats = [p[1] for p in corners]

    mid_lat = (min(lats) + max(lats)) * 0.5
    kx, ky = local_xy_scale(mid_lat)
    dlon = CAMPUS_BOUNDS_MARGIN_M / kx
    dlat = CAMPUS_BOUNDS_MARGIN_M / ky

    return CampusBuildings(
        raw_polys=raw_tuple,
        raw_tree=STRtree(raw_tuple),
        solid_polys=solid_tuple,
        solid_tree=STRtree(solid_tuple),
        raw_union=raw_union,
        raw_prep=prep(raw_union),
        solid_union=solid_union,
        solid_prep=prep(solid_union),
        lon_min=min(lons) - dlon,
        lat_min=min(lats) - dlat,
        lon_max=max(lons) + dlon,
        lat_max=max(lats) + dlat,
    )


def in_campus_bounds(lon: float, lat: float) -> bool:
    cb = get_campus_buildings()
    if cb is None:
        return False
    return cb.lon_min <= lon <= cb.lon_max and cb.lat_min <= lat <= cb.lat_max


def snap_outside_building_scene(x: float, z: float, margin: float = 1.2) -> tuple[float, float]:
    """점이 건물 윤곽 안이거나 외벽에 바짝 붙어 있으면(< 0.4m) 가장 가까운 외벽 바깥(margin m)으로 민다."""
    cb = get_campus_buildings()
    if cb is None:
        return (x, z)
    pt = Point(x, z)
    inside = cb.raw_prep.contains(pt)
    if not inside and cb.raw_union.distance(pt) >= 0.4:
        return (x, z)

    _, bnd = nearest_points(pt, cb.raw_union.boundary)
    dx, dz = bnd.x - x, bnd.y - z
    norm = math.hypot(dx, dz)
    if norm < 1e-6:
        # 정확히 경계 위: 12방향 중 건물 바깥인 점 선택
        for m in (margin, 0.8, 0.4, 0.2):
            for deg in range(0, 360, 30):
                rad = math.radians(deg)
                cx = x + m * math.cos(rad)
                cz = z + m * math.sin(rad)
                if not cb.raw_prep.contains(Point(cx, cz)):
                    return (cx, cz)
        return (x, z)

    # 내부면 경계 방향(+dx,+dz), 외부 근접이면 경계 반대 방향(-dx,-dz)으로 밀어낸다
    if not inside:
        dx, dz = -dx, -dz
    ux, uz = dx / norm, dz / norm
    for m in (margin, 0.8, 0.4, 0.2):
        cx = bnd.x + ux * m
        cz = bnd.y + uz * m
        if not cb.raw_prep.contains(Point(cx, cz)):
            return (cx, cz)
    return (bnd.x, bnd.y)


def snap_outside_building_lonlat(point: tuple[float, float], margin: float = 1.2) -> tuple[float, float]:
    """WGS84 (경도, 위도) 좌표가 캠퍼스 건물 내부/외벽에 걸쳐 있으면 바깥으로 보정한다."""
    lon, lat = point
    if not in_campus_bounds(lon, lat):
        return point
    sx, sz = latlng_to_scene(lat, lon)
    nx, nz = snap_outside_building_scene(sx, sz, margin=margin)
    if abs(nx - sx) < 1e-4 and abs(nz - sz) < 1e-4:
        return point
    return scene_to_lonlat(nx, nz)


def _geom_hits(cb: CampusBuildings, geom, *, allow_passage: bool, tolerance: float) -> bool:
    tree = cb.solid_tree if allow_passage else cb.raw_tree
    polys = cb.solid_polys if allow_passage else cb.raw_polys
    idxs = tree.query(geom, predicate="intersects")
    if len(idxs) == 0:
        return False
    total = 0.0
    for idx in idxs:
        inter = geom.intersection(polys[int(idx)])
        if not inter.is_empty:
            total += inter.length
            if total > tolerance:
                return True
    return False


def segment_hits_building_scene(
    p1: tuple[float, float],
    p2: tuple[float, float],
    *,
    allow_passage: bool = False,
    tolerance: float = BUILDING_HIT_TOLERANCE_M,
) -> bool:
    """두 씬 좌표 직선이 건물을 tolerance(m) 초과해 관통하는지 STRtree로 빠르게 판정한다."""
    cb = get_campus_buildings()
    if cb is None:
        return False
    if math.hypot(p2[0] - p1[0], p2[1] - p1[1]) < 0.05:
        return False
    return _geom_hits(cb, LineString([p1, p2]), allow_passage=allow_passage, tolerance=tolerance)


def segment_hits_building_lonlat(
    a: tuple[float, float],
    b: tuple[float, float],
    *,
    allow_passage: bool = False,
    tolerance: float = BUILDING_HIT_TOLERANCE_M,
) -> bool:
    """두 WGS84 (경도, 위도) 좌표 직선이 캠퍼스 건물을 관통하는지 판정한다."""
    if not (in_campus_bounds(a[0], a[1]) or in_campus_bounds(b[0], b[1])):
        return False
    p1 = latlng_to_scene(a[1], a[0])
    p2 = latlng_to_scene(b[1], b[0])
    return segment_hits_building_scene(p1, p2, allow_passage=allow_passage, tolerance=tolerance)


def polyline_hits_building(
    coords: list[tuple[float, float]],
    *,
    allow_passage: bool = False,
    tolerance: float = BUILDING_HIT_TOLERANCE_M,
) -> bool:
    """WGS84 (경도, 위도) 경로선이 캠퍼스 건물을 관통하는지 판정한다."""
    if len(coords) < 2:
        return False
    if not any(in_campus_bounds(x, y) for x, y in coords):
        return False
    cb = get_campus_buildings()
    if cb is None:
        return False
    spts = [latlng_to_scene(y, x) for x, y in coords]
    return _geom_hits(cb, LineString(spts), allow_passage=allow_passage, tolerance=tolerance)


def find_detour_around_buildings_lonlat(
    start: tuple[float, float],
    goal: tuple[float, float],
    *,
    allow_passage: bool = False,
    grid_step_m: float = 2.5,
    pad_m: float = 25.0,
    max_expansions: int = 800,
) -> list[tuple[float, float]] | None:
    """직선이 건물에 막힌 경우, 로컬 2.5m 격자 A* + 가시성 직선화(string-pulling)로 건물 우회 경로를 찾는다."""
    if not (in_campus_bounds(start[0], start[1]) and in_campus_bounds(goal[0], goal[1])):
        return None
    cb = get_campus_buildings()
    if cb is None:
        return None
    p1 = latlng_to_scene(start[1], start[0])
    p2 = latlng_to_scene(goal[1], goal[0])
    if not segment_hits_building_scene(p1, p2, allow_passage=allow_passage):
        return [start, goal]

    # 직선 거리에 비례해 탐색 확장 한도를 동적으로 늘린다(긴 건물 우회 실패 방지, 상한 4,000회)
    straight_m = math.hypot(p2[0] - p1[0], p2[1] - p1[1])
    expansion_limit = min(4000, max(max_expansions, int((straight_m + 2.0 * pad_m) / grid_step_m) * 40))

    target_prep = cb.solid_prep if allow_passage else cb.raw_prep
    min_x = min(p1[0], p2[0]) - pad_m
    max_x = max(p1[0], p2[0]) + pad_m
    min_z = min(p1[1], p2[1]) - pad_m
    max_z = max(p1[1], p2[1]) + pad_m

    def to_cell(x: float, z: float) -> tuple[int, int]:
        return (round((x - min_x) / grid_step_m), round((z - min_z) / grid_step_m))

    def to_scene(cx: int, cz: int) -> tuple[float, float]:
        return (min_x + cx * grid_step_m, min_z + cz * grid_step_m)

    max_cx = int(math.ceil((max_x - min_x) / grid_step_m))
    max_cz = int(math.ceil((max_z - min_z) / grid_step_m))
    sc = to_cell(*p1)
    gc = to_cell(*p2)

    blocked_cache: dict[tuple[int, int], bool] = {}

    def is_free(c: tuple[int, int]) -> bool:
        if c == sc or c == gc:
            return True
        if c[0] < 0 or c[0] > max_cx or c[1] < 0 or c[1] > max_cz:
            return False
        val = blocked_cache.get(c)
        if val is None:
            sx, sz = to_scene(*c)
            val = target_prep.contains(Point(sx, sz))
            blocked_cache[c] = val
        return not val

    neighbors = [
        (1, 0, 1.0), (-1, 0, 1.0), (0, 1, 1.0), (0, -1, 1.0),
        (1, 1, 1.4142), (1, -1, 1.4142), (-1, 1, 1.4142), (-1, -1, 1.4142),
    ]
    g_score: dict[tuple[int, int], float] = {sc: 0.0}
    prev: dict[tuple[int, int], tuple[int, int] | None] = {sc: None}
    heap: list[tuple[float, tuple[int, int]]] = [(math.hypot(gc[0] - sc[0], gc[1] - sc[1]), sc)]

    found = False
    expansions = 0
    while heap and expansions < expansion_limit:
        _, cur = heapq.heappop(heap)
        expansions += 1
        if cur == gc:
            found = True
            break
        base_g = g_score[cur]
        for dx, dz, cost in neighbors:
            nxt = (cur[0] + dx, cur[1] + dz)
            if not is_free(nxt):
                continue
            # 대각선 이동 시 양옆 코너를 뚫지 않도록 확인
            if dx != 0 and dz != 0 and not (is_free((cur[0] + dx, cur[1])) and is_free((cur[0], cur[1] + dz))):
                continue
            ng = base_g + cost
            if ng < g_score.get(nxt, float("inf")):
                g_score[nxt] = ng
                prev[nxt] = cur
                h = math.hypot(gc[0] - nxt[0], gc[1] - nxt[1])
                heapq.heappush(heap, (ng + h, nxt))

    if not found:
        return None

    cells: list[tuple[int, int]] = []
    cur: tuple[int, int] | None = gc
    while cur is not None:
        cells.append(cur)
        cur = prev[cur]
    cells.reverse()
    pts = [p1] + [to_scene(*c) for c in cells[1:-1]] + [p2]

    # 가시성 직선화(greedy string-pulling)로 불필요한 계단 꺾임 제거(인접 스텝 포함 건물 비관통 검증)
    smoothed = [pts[0]]
    i = 0
    while i < len(pts) - 1:
        best_j = None
        for j in range(len(pts) - 1, i, -1):
            if not segment_hits_building_scene(pts[i], pts[j], allow_passage=allow_passage):
                best_j = j
                break
        if best_j is None:
            return None
        smoothed.append(pts[best_j])
        i = best_j

    out = [start] + [scene_to_lonlat(x, z) for x, z in smoothed[1:-1]] + [goal]
    if polyline_hits_building(out, allow_passage=allow_passage):
        return None
    return out
