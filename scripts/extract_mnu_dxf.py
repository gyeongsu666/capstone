#!/usr/bin/env python3
"""2025 국토지리정보원 수치지도 DXF(EPSG:5186)에서 목포대학교 도림캠퍼스 1:1 미터 지형·건물·도로·등고선·식생 데이터를 추출한다.

생성 파일:
  - frontend/src/map/campus3d/campus-geometry.ts
  - backend/app/data/mnu_campus_geometry.json
"""
from __future__ import annotations

import json
import math
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DXF_PATH = ROOT / "MNU_3D_Campus_Local" / "(B010)수치지도_34602038_2025_00000218610294.dxf"
ASSIGNMENTS_PATH = ROOT / "frontend" / "src" / "map" / "campus3d" / "campus-assignments.ts"
OUT_TS = ROOT / "frontend" / "src" / "map" / "campus3d" / "campus-geometry.ts"
OUT_JSON = ROOT / "backend" / "app" / "data" / "mnu_campus_geometry.json"

# 기준 원점(EPSG:5186, 목포대 도림캠퍼스 중앙): 1 scene unit = 1m, +X = 동쪽, -Z = 북쪽
# (절대 변경 금지: 백엔드/프론트엔드 위경도↔씬 변환 원점과 일치)
ORIGIN_X = 148550.0
ORIGIN_Y = 257320.0

# 목포대 도림캠퍼스 + 정문·도림저수지·진입로·동쪽 야산 자락 범위(1120m x 1290m)
# 불필요한 동·남쪽 외곽 빈 여백을 줄이되 캠퍼스 건물·도림저수지·운동장·주변 도로를 모두 안정적으로 감싼다
MIN_X, MAX_X = 147950.0, 149070.0
MIN_Y, MAX_Y = 256590.0, 257880.0

# 캠퍼스 핵심 구역(대학 건물·가로등 판별용)
CAMPUS_CORE_MIN_X, CAMPUS_CORE_MAX_X = 148020.0, 149020.0
CAMPUS_CORE_MIN_Y, CAMPUS_CORE_MAX_Y = 256680.0, 257820.0

SCENE_MIN_X = round(MIN_X - ORIGIN_X, 1)
SCENE_MAX_X = round(MAX_X - ORIGIN_X, 1)
SCENE_MIN_Z = round(-(MAX_Y - ORIGIN_Y), 1)
SCENE_MAX_Z = round(-(MIN_Y - ORIGIN_Y), 1)


def to_xz(x5186: float, y5186: float) -> list[float]:
    return [round(x5186 - ORIGIN_X, 2), round(-(y5186 - ORIGIN_Y), 2)]


def poly_area(pts: list[list[float]]) -> float:
    a = 0.0
    n = len(pts)
    for i in range(n):
        x1, y1 = pts[i]
        x2, y2 = pts[(i + 1) % n]
        a += x1 * y2 - x2 * y1
    return abs(a) * 0.5


def simplify_line(pts: list[list[float]], min_step: float = 0.4) -> list[list[float]]:
    if len(pts) <= 2:
        return pts
    out = [pts[0]]
    for p in pts[1:-1]:
        if math.hypot(p[0] - out[-1][0], p[1] - out[-1][1]) >= min_step:
            out.append(p)
    if math.hypot(pts[-1][0] - out[-1][0], pts[-1][1] - out[-1][1]) >= 0.05 or len(out) == 1:
        out.append(pts[-1])
    return out


def _clip_segment(
    x0: float,
    z0: float,
    x1: float,
    z1: float,
    xmin: float,
    zmin: float,
    xmax: float,
    zmax: float,
) -> tuple[list[float], list[float]] | None:
    """Liang-Barsky 2D 직사각형 선분 클리핑."""
    dx = x1 - x0
    dz = z1 - z0
    t0, t1 = 0.0, 1.0
    for p, q in (
        (-dx, x0 - xmin),
        (dx, xmax - x0),
        (-dz, z0 - zmin),
        (dz, zmax - z0),
    ):
        if abs(p) < 1e-9:
            if q < 0:
                return None
        else:
            r = q / p
            if p < 0:
                if r > t1:
                    return None
                if r > t0:
                    t0 = r
            else:
                if r < t0:
                    return None
                if r < t1:
                    t1 = r
    return (
        [round(x0 + t0 * dx, 2), round(z0 + t0 * dz, 2)],
        [round(x0 + t1 * dx, 2), round(z0 + t1 * dz, 2)],
    )


def clip_polyline_to_scene(
    pts: list[list[float]],
    pad: float = 2.0,
) -> list[list[list[float]]]:
    """폴리라인을 캠퍼스 대지 경계 안쪽으로 잘라 여러 조각으로 반환한다."""
    xmin = SCENE_MIN_X + pad
    xmax = SCENE_MAX_X - pad
    zmin = SCENE_MIN_Z + pad
    zmax = SCENE_MAX_Z - pad

    pieces: list[list[list[float]]] = []
    cur: list[list[float]] = []
    for a, b in zip(pts, pts[1:]):
        clipped = _clip_segment(a[0], a[1], b[0], b[1], xmin, zmin, xmax, zmax)
        if clipped is None:
            if len(cur) >= 2:
                pieces.append(cur)
            cur = []
            continue
        p0, p1 = clipped
        if not cur:
            cur = [p0, p1]
        elif math.hypot(cur[-1][0] - p0[0], cur[-1][1] - p0[1]) <= 0.15:
            if math.hypot(cur[-1][0] - p1[0], cur[-1][1] - p1[1]) > 0.05:
                cur.append(p1)
        else:
            if len(cur) >= 2:
                pieces.append(cur)
            cur = [p0, p1]
    if len(cur) >= 2:
        pieces.append(cur)
    return pieces


def parse_dxf_entities(path: Path) -> list[dict]:
    lines = path.read_bytes().decode("cp949", errors="replace").splitlines()
    ent_idx = next(
        i + 2
        for i in range(0, len(lines) - 1, 2)
        if lines[i].strip() == "2" and lines[i + 1].strip() == "ENTITIES"
    )
    entities: list[dict] = []
    cur: dict | None = None
    xp: float | None = None
    for i in range(ent_idx, len(lines) - 1, 2):
        code, val = lines[i].strip(), lines[i + 1].strip()
        if code == "0":
            if cur is not None:
                entities.append(cur)
            if val == "ENDSEC":
                break
            cur = {"type": val, "layer": "", "handle": "", "pts": [], "closed": False, "elev": None}
            xp = None
        elif cur is not None:
            if code == "5":
                cur["handle"] = val.upper()
            elif code == "8":
                cur["layer"] = val
            elif code == "38":
                try:
                    cur["elev"] = float(val)
                except ValueError:
                    pass
            elif code == "70":
                try:
                    cur["closed"] = bool(int(val) & 1)
                except ValueError:
                    pass
            elif code == "10":
                try:
                    xp = float(val)
                except ValueError:
                    xp = None
            elif code == "20" and xp is not None:
                try:
                    cur["pts"].append((xp, float(val)))
                except ValueError:
                    pass
                xp = None
    return entities


def extract_assigned_handles() -> set[str]:
    text = ASSIGNMENTS_PATH.read_text(encoding="utf-8")
    out: set[str] = set()
    for block in re.findall(r"\[([0-9A-Za-z'\",\s]+)\]", text):
        for h in re.findall(r"'([0-9A-Fa-f]{2,6})'", block):
            out.add(h.upper())
    return out


def main() -> None:
    entities = parse_dxf_entities(DXF_PATH)
    assigned_handles = extract_assigned_handles()

    footprints: list[dict] = []
    roads: list[list[list[float]]] = []
    road_centerlines: list[list[list[float]]] = []
    road_polygons: list[list[list[float]]] = []
    plazas: list[list[list[float]]] = []
    sports: list[list[list[float]]] = []
    water: list[list[list[float]]] = []
    greens: list[list[list[float]]] = []
    contours: list[dict] = []
    index_contours: list[dict] = []
    slopes: list[list[list[float]]] = []
    fences: list[list[list[float]]] = []
    tree_points: list[list[float]] = []
    light_poles: list[list[float]] = []

    seen_handles: set[str] = set()

    for e in entities:
        etype = e["type"]
        layer = e["layer"]
        pts_raw = e["pts"]
        if not pts_raw:
            continue

        # INSERT 점형 기호(수목 D0015211/D0015212, 가로등·전주 C0285311)
        if etype == "INSERT":
            x, y = pts_raw[0]
            if not (MIN_X <= x <= MAX_X and MIN_Y <= y <= MAX_Y):
                continue
            if layer in ("D0015212", "D0015211"):
                tree_points.append(to_xz(x, y))
            elif layer == "C0285311" and (CAMPUS_CORE_MIN_X <= x <= CAMPUS_CORE_MAX_X and CAMPUS_CORE_MIN_Y <= y <= CAMPUS_CORE_MAX_Y):
                light_poles.append(to_xz(x, y))
            continue

        if etype != "LWPOLYLINE" or len(pts_raw) < 2:
            continue

        xs = [p[0] for p in pts_raw]
        ys = [p[1] for p in pts_raw]
        cx = (min(xs) + max(xs)) * 0.5
        cy = (min(ys) + max(ys)) * 0.5
        in_bbox = not (max(xs) < MIN_X or min(xs) > MAX_X or max(ys) < MIN_Y or min(ys) > MAX_Y)
        handle = e["handle"]

        if not in_bbox and handle not in assigned_handles:
            continue

        pts_xz = [to_xz(x, y) for x, y in pts_raw]
        closed = e["closed"] or (
            len(pts_xz) >= 3 and math.hypot(pts_xz[0][0] - pts_xz[-1][0], pts_xz[0][1] - pts_xz[-1][1]) < 1.0
        )

        # 1) 건물 윤곽(B001*)
        if layer.startswith("B001") and len(pts_xz) >= 3:
            ring = simplify_line(pts_xz, 0.25)
            if ring[0] != ring[-1]:
                ring.append(ring[0])
            area = round(poly_area(ring[:-1]), 1)
            if area < 20.0 and handle not in assigned_handles:
                continue
            rxs = [p[0] for p in ring]
            rzs = [p[1] for p in ring]
            left, right = min(rxs), max(rxs)
            top, bot = min(rzs), max(rzs)
            is_campus = (
                handle in assigned_handles
                or (
                    layer in ("B0014111", "B0014113")
                    and CAMPUS_CORE_MIN_X <= cx <= CAMPUS_CORE_MAX_X
                    and CAMPUS_CORE_MIN_Y <= cy <= CAMPUS_CORE_MAX_Y
                    and area >= 60.0
                )
            )
            footprints.append(
                {
                    "handle": handle,
                    "layer": layer,
                    "campus": is_campus,
                    "points": ring,
                    "x": round((left + right) * 0.5, 2),
                    "z": round((top + bot) * 0.5, 2),
                    "w": round(right - left, 2),
                    "d": round(bot - top, 2),
                    "area": area,
                }
            )
            seen_handles.add(handle)
            continue

        # 2) 도로 경계·보도·캠퍼스 소로(A001*)
        if layer in ("A0013110", "A0013112", "A0013117", "A0013118"):
            for piece in clip_polyline_to_scene(pts_xz):
                line = simplify_line(piece, 0.6)
                if len(line) >= 2:
                    roads.append(line)
            continue

        # 3) 도로 중심선(A002*)
        if layer in ("A0023210", "A0023119"):
            for piece in clip_polyline_to_scene(pts_xz):
                line = simplify_line(piece, 0.6)
                if len(line) >= 2:
                    road_centerlines.append(line)
            continue

        # 4) 포장 도로 면(A0033324)
        if layer == "A0033324" and closed and len(pts_xz) >= 3:
            ring = simplify_line(pts_xz, 0.5)
            if len(ring) >= 3:
                if ring[0] != ring[-1]:
                    ring.append(ring[0])
                if poly_area(ring[:-1]) >= 25.0:
                    road_polygons.append(ring)
            continue

        # 4.5) 주차장·광장·시설 구획 면(A0053326, C0536117)
        if layer in ("A0053326", "C0536117") and closed and len(pts_xz) >= 3:
            ring = simplify_line(pts_xz, 0.5)
            if len(ring) >= 3:
                if ring[0] != ring[-1]:
                    ring.append(ring[0])
                min_area = 25.0 if layer == "A0053326" else 30.0
                if poly_area(ring[:-1]) >= min_area:
                    plazas.append(ring)
            continue

        # 5) 운동장·구기장(C0523121)
        if layer == "C0523121" and len(pts_xz) >= 3:
            ring = simplify_line(pts_xz, 0.5)
            if len(ring) >= 3:
                if ring[0] != ring[-1]:
                    ring.append(ring[0])
                if poly_area(ring[:-1]) >= 18.0:
                    sports.append(ring)
            continue

        # 6) 수계·도림저수지(E0022112, E0052114)
        if layer in ("E0022112", "E0052114") and len(pts_xz) >= 2:
            if layer == "E0052114" and closed:
                ring = simplify_line(pts_xz, 1.0)
                if len(ring) >= 4:
                    if ring[0] != ring[-1]:
                        ring.append(ring[0])
                    water.append(ring)
            else:
                for piece in clip_polyline_to_scene(pts_xz):
                    line = simplify_line(piece, 1.0)
                    if len(line) >= 2:
                        water.append(line)
            continue

        # 7) 녹지·산림·캠퍼스 잔디(D0015112)
        if layer == "D0015112" and closed and len(pts_xz) >= 3:
            ring = simplify_line(pts_xz, 1.2)
            if len(ring) >= 4:
                if ring[0] != ring[-1]:
                    ring.append(ring[0])
                if poly_area(ring[:-1]) >= 80.0:
                    greens.append(ring)
            continue

        # 8) 등고선(F0017111 주곡선 5m, F0017114 계곡선 25m) — 캠퍼스 대지 경계로 클리핑
        if layer in ("F0017111", "F0017114") and len(pts_xz) >= 2:
            elev = round(float(e["elev"]), 1) if e["elev"] is not None else 0.0
            step = 3.0 if layer == "F0017114" else 3.8
            for piece in clip_polyline_to_scene(pts_xz, pad=3.0):
                line = simplify_line(piece, step)
                if len(line) >= 2:
                    item = {"elev": elev, "points": line}
                    if layer == "F0017114":
                        index_contours.append(item)
                    else:
                        contours.append(item)
            continue

        # 9) 옹벽·석축·절성토 사면(F0047224, F0047225, F0037221, F0037223)
        if layer in ("F0047224", "F0047225", "F0037221", "F0037223") and len(pts_xz) >= 2:
            for piece in clip_polyline_to_scene(pts_xz, pad=2.0):
                line = simplify_line(piece, 1.2)
                if len(line) >= 2:
                    slopes.append(line)
            continue

        # 10) 캠퍼스 담장·울타리(B0024120, C0076116)
        if layer in ("B0024120", "C0076116") and len(pts_xz) >= 2:
            for piece in clip_polyline_to_scene(pts_xz, pad=2.0):
                line = simplify_line(piece, 1.0)
                if len(line) >= 2:
                    fences.append(line)
            continue

    missing = sorted(assigned_handles - seen_handles)
    if missing:
        raise RuntimeError(f"Missing assigned DXF handles in extraction: {missing}")

    boundary = [
        [SCENE_MIN_X, SCENE_MIN_Z],
        [SCENE_MAX_X, SCENE_MIN_Z],
        [SCENE_MAX_X, SCENE_MAX_Z],
        [SCENE_MIN_X, SCENE_MAX_Z],
    ]

    payload = {
        "origin": {"epsg": 5186, "x": ORIGIN_X, "y": ORIGIN_Y},
        "boundary": boundary,
        "footprints": footprints,
        "roads": roads,
        "roadCenterlines": road_centerlines,
        "roadPolygons": road_polygons,
        "plazas": plazas,
        "sports": sports,
        "water": water,
        "greens": greens,
        "contours": contours,
        "indexContours": index_contours,
        "slopes": slopes,
        "fences": fences,
        "treePoints": tree_points,
        "lightPoles": light_poles,
        "metadata": {
            "source": "(B010)수치지도_34602038_2025_00000218610294.dxf",
            "crs": "EPSG:5186",
            "unit": "meter (1:1)",
            "scale": 1.0,
        },
    }

    OUT_JSON.parent.mkdir(parents=True, exist_ok=True)
    raw_json = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    OUT_JSON.write_text(raw_json, encoding="utf-8")
    OUT_TS.write_text(f"export const surveyGeometry = {raw_json} as const;\n", encoding="utf-8")

    print(
        f"Extracted 1:1 Dorim Campus DXF:\n"
        f"  boundary={boundary}\n"
        f"  footprints={len(footprints)} (assigned={len(assigned_handles)} matched, 0 missing)\n"
        f"  roads={len(roads)}, centerlines={len(road_centerlines)}, roadPolygons={len(road_polygons)}, plazas={len(plazas)}\n"
        f"  sports={len(sports)}, water={len(water)}, greens={len(greens)}\n"
        f"  contours={len(contours)}, indexContours={len(index_contours)}, slopes={len(slopes)}, fences={len(fences)}\n"
        f"  treePoints={len(tree_points)}, lightPoles={len(light_poles)}\n"
        f"  size={len(raw_json)/1024:.1f} KB"
    )


if __name__ == "__main__":
    main()
