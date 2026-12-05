"""OpenStreetMap 길 지도 가져오기(관리 명령 `python -m app.cli import-osm`).

1. Overpass API(또는 미리 받은 JSON 파일)에서 범위 안 `highway` 길을 받는다
2. 걸을 수 있는 길만 남긴다(차 전용·출입 금지 제외)
3. 길이 만나는 점과 길 끝만 노드로 남기고, 사이 점은 구간 경로선(coords)에 넣는다
4. 총 길이가 MIN_COMPONENT_M보다 짧은 떨어진 조각은 버린다(카메라가 짧은 조각에 붙어 길이 끊기지 않게).
   큰 덩어리는 여러 개여도 모두 남긴다(예: 캠퍼스 길과 바깥 산책로가 OSM에서 서로 안 이어진 경우)
5. road_nodes·road_edges의 OSM 출처 행을 모두 바꾼다(손으로 넣은 manual 행은 둔다)

길 지도 데이터 © OpenStreetMap contributors, ODbL.
"""
from __future__ import annotations

import json
from collections import defaultdict
from dataclasses import dataclass, field

import httpx
from sqlalchemy import delete, select

from app.geo import haversine_m

OVERPASS_URL = "https://overpass-api.de/api/interpreter"
# 보행자가 다닐 수 있는 길. motorway·trunk(자동차 전용)는 넣지 않는다
WALKABLE = {
    "footway", "path", "pedestrian", "steps", "living_street", "residential", "service", "unclassified",
    "tertiary", "tertiary_link", "secondary", "secondary_link", "primary", "primary_link", "track", "cycleway",
    "corridor", "road",
}
BLOCKED_ACCESS = {"no", "private"}
MIN_COMPONENT_M = 200.0
DEFAULT_MARGIN_M = 400.0  # 범위를 안 주면 카메라·보조지점 바깥으로 이만큼


@dataclass
class RoadGraphData:
    nodes: dict[int, tuple[float, float]] = field(default_factory=dict)  # OSM 노드 id → (경도, 위도)
    edges: list[dict] = field(default_factory=list)  # {a, b, way_id, highway, name, coords, distance_m}
    dropped_edges: int = 0  # 짧은 떨어진 조각이라 버린 구간 수
    components: int = 0  # 남긴 연결 덩어리 수


def walkable(tags: dict) -> bool:
    if tags.get("highway") not in WALKABLE:
        return False
    if tags.get("foot") == "no":
        return False
    if tags.get("access") in BLOCKED_ACCESS and tags.get("foot") not in ("yes", "designated", "permissive"):
        return False
    if tags.get("area") == "yes":  # 광장 테두리 같은 면은 길이 아니다
        return False
    return True


def line_length(coords: list[tuple[float, float]]) -> float:
    return sum(haversine_m(p, q) for p, q in zip(coords, coords[1:]))


def build_road_graph(osm: dict) -> RoadGraphData:
    """Overpass JSON(`out body; >; out skel qt;` 형식, way와 node 요소) → 교차점 노드와 구간."""
    points: dict[int, tuple[float, float]] = {}
    ways: list[dict] = []
    for el in osm.get("elements", []):
        if el.get("type") == "node" and "lon" in el and "lat" in el:
            points[el["id"]] = (float(el["lon"]), float(el["lat"]))
        elif el.get("type") == "way" and walkable(el.get("tags") or {}):
            ways.append(el)

    use = defaultdict(int)
    for w in ways:
        refs = [r for r in w.get("nodes", []) if r in points]
        for r in refs:
            use[r] += 1
        if refs:  # 길 끝도 노드
            use[refs[0]] += 1
            use[refs[-1]] += 1

    edges: list[dict] = []
    for w in ways:
        refs = [r for r in w.get("nodes", []) if r in points]
        if len(refs) < 2:
            continue
        tags = w.get("tags") or {}
        start = 0
        for i in range(1, len(refs)):
            if use[refs[i]] >= 2 or i == len(refs) - 1:
                seg = refs[start:i + 1]
                coords = [points[r] for r in seg]
                if seg[0] != seg[-1] and len(set(coords)) >= 2:
                    edges.append({"a": seg[0], "b": seg[-1], "way_id": w["id"], "highway": tags.get("highway"),
                                  "name": tags.get("name"), "coords": coords, "distance_m": round(line_length(coords), 1)})
                start = i

    # 짧은 떨어진 조각(총 길이 기준)은 버린다
    parent: dict[int, int] = {}

    def find(x: int) -> int:
        parent.setdefault(x, x)
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for e in edges:
        ra, rb = find(e["a"]), find(e["b"])
        if ra != rb:
            parent[ra] = rb
    size: dict[int, float] = defaultdict(float)
    for e in edges:
        size[find(e["a"])] += e["distance_m"]
    out = RoadGraphData()
    keep = {root for root, total in size.items() if total >= MIN_COMPONENT_M}
    out.components = len(keep)
    for e in edges:
        if find(e["a"]) not in keep:
            out.dropped_edges += 1
            continue
        out.edges.append(e)
        out.nodes[e["a"]] = points[e["a"]]
        out.nodes[e["b"]] = points[e["b"]]
    return out


def overpass_query(bbox: tuple[float, float, float, float]) -> str:
    s, w, n, e = bbox
    return f'[out:json][timeout:60];way["highway"]({s},{w},{n},{e});out body;>;out skel qt;'


def fetch_overpass(bbox: tuple[float, float, float, float], *, timeout: float = 90) -> dict:
    res = httpx.post(OVERPASS_URL, data={"data": overpass_query(bbox)}, timeout=timeout,
                     headers={"User-Agent": "left-walk-graph-import"})
    res.raise_for_status()
    return res.json()


def bbox_around(points: list[tuple[float, float]], margin_m: float) -> tuple[float, float, float, float]:
    """(경도, 위도) 점들을 감싸는 범위 + 여유(m). Overpass 순서(남, 서, 북, 동)."""
    lons, lats = [p[0] for p in points], [p[1] for p in points]
    dlat = margin_m / 110_540.0
    import math

    dlon = margin_m / (111_320.0 * math.cos(math.radians(sum(lats) / len(lats))))
    return (min(lats) - dlat, min(lons) - dlon, max(lats) + dlat, max(lons) + dlon)


def write_road_graph(db, data: RoadGraphData) -> dict:
    """OSM 출처 길 지도를 통째로 바꾼다. manual 행은 그대로 둔다."""
    from app.models import RoadEdge, RoadNode

    db.execute(delete(RoadEdge).where(RoadEdge.source == "osm"))
    db.execute(delete(RoadNode).where(RoadNode.source == "osm"))
    ids: dict[int, int] = {}
    for osm_id, (lon, lat) in data.nodes.items():
        n = RoadNode(osm_node_id=osm_id, lon=lon, lat=lat, source="osm")
        db.add(n)
        db.flush()
        ids[osm_id] = n.id
    for e in data.edges:
        db.add(RoadEdge(from_road_node_id=ids[e["a"]], to_road_node_id=ids[e["b"]], osm_way_id=e["way_id"],
                        highway=(e["highway"] or "")[:30] or None, name=(e["name"] or "")[:200] or None,
                        distance_m=e["distance_m"], coords=[[round(x, 7), round(y, 7)] for x, y in e["coords"]],
                        source="osm"))
    db.flush()
    total = round(sum(e["distance_m"] for e in data.edges))
    return {"nodes": len(data.nodes), "edges": len(data.edges), "total_m": total, "dropped_edges": data.dropped_edges,
            "components": data.components}


def import_osm(db, *, bbox: tuple[float, float, float, float] | None = None, margin_m: float = DEFAULT_MARGIN_M,
               file: str | None = None) -> dict:
    """범위를 안 주면 전역 카메라·보조지점을 감싸는 범위 + margin_m."""
    from app.geo import as_geojson, lon_lat, parse_geojson
    from app.models import Node

    if bbox is None:
        pts = [lon_lat(parse_geojson(g)) for g in db.scalars(select(as_geojson(Node.location)).where(Node.scope == "global"))]
        if not pts:
            raise ValueError("카메라가 없어 범위를 정할 수 없어요. --bbox로 범위를 주세요.")
        bbox = bbox_around(pts, margin_m)
    if file:
        with open(file, encoding="utf-8") as f:
            osm = json.load(f)
    else:
        osm = fetch_overpass(bbox)
    data = build_road_graph(osm)
    if not data.edges:
        raise ValueError("범위 안에 걸을 수 있는 길이 없어요.")
    stats = write_road_graph(db, data)
    from app.models import SystemSettings

    settings = db.get(SystemSettings, 1)
    if settings is not None:  # 범위 계산에서 '이 너머 길 정보 없음' 길 끝을 찾을 때 쓴다
        settings.road_map_bbox = [round(v, 7) for v in bbox]
    return {**stats, "bbox": [round(v, 6) for v in bbox]}
