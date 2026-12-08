"""국립목포대학교 도림캠퍼스 2025 수치지도 DXF(EPSG:5186, 1:1 실제 미터) 기반 보행로 그래프 구축 및 DB 반영.

수치지도 DXF에서 추출한 도로 중심선(A002*), 도로 경계·보행로선(A001*), 건물 외곽 보행로, 광장(plazas)을 결합하고
건물(1.0m 버퍼)·담장(fences)·옹벽/사면(slopes)·수계(water)를 장애물로 차단해
실제 도로 기반의 1:1 미터 보행 네트워크를 생성하고 road_nodes·road_edges에 벌크 저장한다.
"""
from __future__ import annotations

import json
import math
from collections import defaultdict
from pathlib import Path
from typing import Any

from shapely.geometry import LineString, Point, Polygon
from shapely.ops import unary_union
from shapely.prepared import prep
from sqlalchemy import delete, insert

from app.campus_geo import CAMPUS_GEOMETRY_FILE, scene_to_lonlat, verify_geometry_origin
from app.geo import haversine_m

DATA_FILE = CAMPUS_GEOMETRY_FILE
BUILDING_BUFFER_M = 1.0  # 건물 외벽 스침 방지 여유
FENCE_BUFFER_M = 0.4  # 담장 교차 차단 폭
SLOPE_BUFFER_M = 0.4  # 옹벽·사면 교차 차단 폭
WATER_BUFFER_M = 0.8  # 수계(저수지·수로) 교차 차단 폭
LOCAL_STITCH_MAX_M = 20.0  # 인접 도로·외곽 보행로 교차 연결 최대 거리(격자화 방지)
BRIDGE_STITCH_MAX_M = 48.0  # 분리된 컴포넌트 최소 연결 최대 거리


def _build_obstacles(data: dict[str, Any]):
    """건물·담장·옹벽·수계 장애물 합집합을 만든다. (raw_footprints, b_prep, obs_prep)."""
    raw_footprints: list[tuple[dict[str, Any], Polygon]] = []
    building_polys = []
    for foot in data.get("footprints", []):
        pts = foot.get("points") or []
        if len(pts) >= 3:
            poly = Polygon(pts)
            if not poly.is_valid:
                poly = poly.buffer(0)
            if not poly.is_empty:
                raw_footprints.append((foot, poly))
                building_polys.append(poly.buffer(BUILDING_BUFFER_M))

    extra_obstacles = []
    for line in data.get("fences", []):
        if len(line) >= 2:
            ls = LineString(line)
            if ls.length >= 0.5:
                extra_obstacles.append(ls.buffer(FENCE_BUFFER_M))

    for line in data.get("slopes", []):
        if len(line) >= 2:
            ls = LineString(line)
            if ls.length >= 0.5:
                extra_obstacles.append(ls.buffer(SLOPE_BUFFER_M))

    for pts in data.get("water", []):
        if len(pts) < 2:
            continue
        if len(pts) >= 4 and math.hypot(pts[0][0] - pts[-1][0], pts[0][1] - pts[-1][1]) <= 2.0:
            poly = Polygon(pts)
            if not poly.is_valid:
                poly = poly.buffer(0)
            if not poly.is_empty and poly.area > 10.0:
                extra_obstacles.append(poly.buffer(WATER_BUFFER_M))
                continue
        ls = LineString(pts)
        if ls.length >= 0.5:
            extra_obstacles.append(ls.buffer(WATER_BUFFER_M))

    b_union = unary_union(building_polys) if building_polys else Polygon()
    obs_union = unary_union(building_polys + extra_obstacles) if (building_polys or extra_obstacles) else b_union
    return raw_footprints, prep(b_union), prep(obs_union)


def build_campus_road_graph(geom_path: Path = DATA_FILE) -> dict[str, Any]:
    """1:1 미터 수치지도 DXF 도로·건물·담장·옹벽·수계 기반으로 실제 길 중심 보행 네트워크를 생성한다."""
    data = json.loads(geom_path.read_text(encoding="utf-8"))
    verify_geometry_origin(data)

    raw_footprints, b_prep, obs_prep = _build_obstacles(data)
    campus_poly = Polygon(data["boundary"]).buffer(5.0)
    campus_prep = prep(campus_poly)

    nodes: list[tuple[float, float]] = []
    edges: list[tuple[int, int, float, list[list[float]]]] = []
    edge_set: set[tuple[int, int]] = set()

    cell_size = 20.0
    grid: dict[tuple[int, int], list[int]] = defaultdict(list)

    def cell_key(x: float, z: float) -> tuple[int, int]:
        return (int(math.floor(x / cell_size)), int(math.floor(z / cell_size)))

    def add_node(x: float, z: float, snap: float = 5.5) -> int:
        snap2 = snap * snap
        cx, cz = cell_key(x, z)
        rad = max(1, int(math.ceil(snap / cell_size)))
        for gx in range(cx - rad, cx + rad + 1):
            for gz in range(cz - rad, cz + rad + 1):
                for idx in grid.get((gx, gz), ()):
                    nx, nz = nodes[idx]
                    if (nx - x) ** 2 + (nz - z) ** 2 <= snap2:
                        return idx
        idx = len(nodes)
        nodes.append((x, z))
        grid[(cx, cz)].append(idx)
        return idx

    def add_edge(u: int, v: int, coords_xz: list[tuple[float, float]]) -> None:
        if u == v:
            return
        key = (min(u, v), max(u, v))
        if key in edge_set:
            return
        edge_set.add(key)
        ll = [list(scene_to_lonlat(x, z)) for x, z in coords_xz]
        d = sum(haversine_m((a[0], a[1]), (b[0], b[1])) for a, b in zip(ll, ll[1:]))
        if d >= 1.0:
            edges.append((u, v, round(d, 1), ll))

    def _add_polyline_nodes(line: list, *, min_len: float, spacing: float, snap: float) -> None:
        if len(line) < 2:
            return
        ls = LineString(line)
        if ls.length < min_len:
            return
        n_parts = max(1, int(ls.length / spacing))
        prev_u: int | None = None
        for k in range(n_parts + 1):
            pt = ls.interpolate(k / n_parts, normalized=True)
            if obs_prep.contains(pt):
                prev_u = None
                continue
            u = add_node(pt.x, pt.y, snap=snap)
            if prev_u is not None and prev_u != u:
                seg = LineString([nodes[prev_u], nodes[u]])
                if not obs_prep.intersects(seg):
                    add_edge(prev_u, u, [nodes[prev_u], nodes[u]])
            prev_u = u

    # 1) 수치지도 DXF 도로 중심선(A0023210 / A0023119) — 최우선 캠퍼스 간선 도로망
    for line in data.get("roadCenterlines", []):
        _add_polyline_nodes(line, min_len=4.0, spacing=18.0, snap=5.5)

    # 2) 수치지도 DXF 도로 경계·보행로선(A0013110/3112/3117/3118)
    for line in data.get("roads", []):
        _add_polyline_nodes(line, min_len=10.0, spacing=24.0, snap=7.5)

    # 2.5) 캠퍼스 건물 외곽 보행로(건물 외벽에서 2.5m 바깥 둘레)
    for foot, poly in raw_footprints:
        if not foot.get("campus") or poly.area < 40.0:
            continue
        ring_poly = poly.buffer(2.5, join_style=2).simplify(2.5, preserve_topology=True)
        rings = [ring_poly.exterior] if isinstance(ring_poly, Polygon) else [g.exterior for g in ring_poly.geoms]
        for ring in rings:
            coords = list(ring.coords)
            prev_u = None
            for a, b in zip(coords, coords[1:]):
                seg_ls = LineString([a, b])
                n_sub = max(1, int(seg_ls.length / 20.0))
                for k in range(n_sub + 1):
                    pt = seg_ls.interpolate(k / n_sub, normalized=True)
                    if not campus_prep.contains(pt) or obs_prep.contains(pt):
                        prev_u = None
                        continue
                    u = add_node(pt.x, pt.y, snap=8.0)
                    if prev_u is not None and prev_u != u:
                        seg = LineString([nodes[prev_u], nodes[u]])
                        if not obs_prep.intersects(seg):
                            add_edge(prev_u, u, [nodes[prev_u], nodes[u]])
                    prev_u = u

    # 3) 실제 보행 광장(plazas) 내부 연결 노드(캠퍼스 전역 임의 격자 대신 실제 광장 면 내부에만 배치)
    plaza_step = 20.0
    for pts in data.get("plazas", []):
        if len(pts) < 3:
            continue
        ppoly = Polygon(pts)
        if not ppoly.is_valid:
            ppoly = ppoly.buffer(0)
        if ppoly.is_empty or ppoly.area < 80.0:
            continue
        pprep = prep(ppoly)
        min_x, min_z, max_x, max_z = ppoly.bounds
        x = min_x + plaza_step * 0.5
        while x <= max_x:
            z = min_z + plaza_step * 0.5
            while z <= max_z:
                pt = Point(x, z)
                if pprep.contains(pt) and not obs_prep.contains(pt):
                    add_node(x, z, snap=12.0)
                z += plaza_step
            x += plaza_step

    # 4) 인접 도로·외곽 보행로 교차 연결(최대 20m, 4방향, 건물·담장·옹벽·수계 비관통)
    max_link_r2 = LOCAL_STITCH_MAX_M * LOCAL_STITCH_MAX_M
    search_rad = max(1, int(math.ceil(LOCAL_STITCH_MAX_M / cell_size)))
    for i, (xi, zi) in enumerate(nodes):
        cx, cz = cell_key(xi, zi)
        cands: list[tuple[float, int]] = []
        for gx in range(cx - search_rad, cx + search_rad + 1):
            for gz in range(cz - search_rad, cz + search_rad + 1):
                for j in grid.get((gx, gz), ()):
                    if i == j:
                        continue
                    xj, zj = nodes[j]
                    d2 = (xi - xj) ** 2 + (zi - zj) ** 2
                    if d2 <= max_link_r2:
                        cands.append((d2, j))
        cands.sort()
        seen_sectors: set[int] = set()
        for _, j in cands:
            if len(seen_sectors) >= 4:
                break
            xj, zj = nodes[j]
            sec = int((math.atan2(zj - zi, xj - xi) + math.pi) / (math.pi / 2.0)) % 4
            if sec in seen_sectors:
                continue
            key = (min(i, j), max(i, j))
            if key in edge_set:
                seen_sectors.add(sec)
                continue
            seg = LineString([(xi, zi), (xj, zj)])
            if not obs_prep.intersects(seg):
                add_edge(i, j, [(xi, zi), (xj, zj)])
                seen_sectors.add(sec)

    # 5) 분리된 보행로 덩어리(컴포넌트)끼리 장애물을 피하는 최단 가시 다리(최대 48m)로 최소 연결
    parent = list(range(len(nodes)))

    def find(a: int) -> int:
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    def union(a: int, b: int) -> bool:
        ra, rb = find(a), find(b)
        if ra == rb:
            return False
        parent[ra] = rb
        return True

    for u, v, _, _ in edges:
        union(u, v)

    bridge_r2 = BRIDGE_STITCH_MAX_M * BRIDGE_STITCH_MAX_M
    bridge_rad = max(1, int(math.ceil(BRIDGE_STITCH_MAX_M / cell_size)))
    bridge_cands: list[tuple[float, int, int]] = []
    for i, (xi, zi) in enumerate(nodes):
        ri = find(i)
        cx, cz = cell_key(xi, zi)
        for gx in range(cx - bridge_rad, cx + bridge_rad + 1):
            for gz in range(cz - bridge_rad, cz + bridge_rad + 1):
                for j in grid.get((gx, gz), ()):
                    if j <= i or find(j) == ri:
                        continue
                    xj, zj = nodes[j]
                    d2 = (xi - xj) ** 2 + (zi - zj) ** 2
                    if d2 <= bridge_r2:
                        bridge_cands.append((d2, i, j))
    bridge_cands.sort()
    for _, i, j in bridge_cands:
        if find(i) == find(j):
            continue
        seg = LineString([nodes[i], nodes[j]])
        if not obs_prep.intersects(seg):
            add_edge(i, j, [nodes[i], nodes[j]])
            union(i, j)

    # 6) 가장 큰 연결 컴포넌트만 유지
    counts: dict[int, int] = {}
    for i in range(len(nodes)):
        r = find(i)
        counts[r] = counts.get(r, 0) + 1
    main_root = max(counts, key=lambda r: counts[r])
    keep = {i for i in range(len(nodes)) if find(i) == main_root}

    kept_nodes = {i: scene_to_lonlat(*nodes[i]) for i in keep}
    kept_edges = [e for e in edges if e[0] in keep and e[1] in keep]
    lons = [p[0] for p in kept_nodes.values()]
    lats = [p[1] for p in kept_nodes.values()]
    bbox = [round(min(lats), 7), round(min(lons), 7), round(max(lats), 7), round(max(lons), 7)]
    return {"nodes": kept_nodes, "edges": kept_edges, "bbox": bbox}


def import_campus_roads(db) -> dict[str, Any]:
    """수치지도 캠퍼스 보행 네트워크를 road_nodes·road_edges(source='manual')로 일괄 교체 저장한다."""
    from app.models import RoadEdge, RoadNode, SystemSettings

    graph = build_campus_road_graph()
    db.execute(delete(RoadEdge))
    db.execute(delete(RoadNode))

    node_items = list(graph["nodes"].items())
    node_rows = [
        {"osm_node_id": None, "lon": lon, "lat": lat, "source": "manual"}
        for _, (lon, lat) in node_items
    ]
    inserted_ids = list(db.scalars(insert(RoadNode).returning(RoadNode.id), node_rows).all())
    id_map = {idx: db_id for (idx, _), db_id in zip(node_items, inserted_ids)}

    edge_rows = [
        {
            "from_road_node_id": id_map[u],
            "to_road_node_id": id_map[v],
            "osm_way_id": None,
            "highway": "campus_dxf",
            "name": "목포대 수치지도 보행로",
            "distance_m": dist_m,
            "coords": coords,
            "source": "manual",
        }
        for u, v, dist_m, coords in graph["edges"]
    ]
    if edge_rows:
        db.execute(insert(RoadEdge), edge_rows)

    settings = db.get(SystemSettings, 1)
    if settings is not None:
        settings.road_map_bbox = graph["bbox"]

    return {
        "nodes": len(graph["nodes"]),
        "edges": len(graph["edges"]),
        "total_m": round(sum(e[2] for e in graph["edges"])),
        "bbox": graph["bbox"],
    }
