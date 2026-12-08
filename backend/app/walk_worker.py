"""도보 경로 다시 계산(CPU 워커, default 대기열). 노드 쌍마다 경로 제공자를 불러 route_edges를 채운다."""
import time
from uuid import UUID

import httpx
from celery.exceptions import SoftTimeLimitExceeded
from sqlalchemy import or_, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert

from app.auth import utcnow
from app.config import get_settings
from app.db import session_scope
from app.geo import as_geojson, haversine_m, lon_lat, parse_geojson
from app.models import Case, Node, RoadEdge, RouteEdge, SystemSettings, Task
from app.walk_route import RouteResult, find_route
from app.walkgraph import WALK_SPEED_MPS, dijkstra, load_graph, path_line, path_nodes, raw_distance


def _configured_walk_speed(db) -> float:
    """시스템 설정의 성인(adult) 평소 보행 속도(m/s). 없으면 기본값 1.2 m/s."""
    settings = db.get(SystemSettings, 1)
    presets = (settings.walking_speed_presets if settings else None) or []
    for p in presets:
        if p.get("person_type") == "adult" and p.get("speed_mps"):
            return float(p["speed_mps"])
    for p in presets:
        if p.get("speed_mps"):
            return float(p["speed_mps"])
    return WALK_SPEED_MPS


def pairs_to_compute(nodes: dict[int, tuple[str, int | None]], *, node_ids: list[int] | None,
                     edge_pairs: list[tuple[int, int]] | None) -> list[tuple[int, int]]:
    """계산할 (작은 id, 큰 id) 쌍. 사건 전용 노드는 전역 노드하고만 잇는다(다른 사건과는 잇지 않음).

    nodes: id → (scope, case_id)
    """
    def linkable(a: int, b: int) -> bool:
        # 사건 전용 노드끼리는 잇지 않는다(전역 노드를 거쳐 통한다)
        return not (nodes[a][0] == "case" and nodes[b][0] == "case")

    if edge_pairs:
        return sorted({(min(a, b), max(a, b)) for a, b in edge_pairs if a in nodes and b in nodes})
    ids = sorted(nodes)
    targets = set(node_ids) & set(ids) if node_ids else set(ids)
    out = set()
    for a in targets:
        for b in ids:
            if a != b and linkable(a, b):
                out.add((min(a, b), max(a, b)))
    return sorted(out)


def _progress(task_id: UUID, done: int, total: int, **extra) -> bool:
    now = utcnow()
    with session_scope() as db:
        res = db.execute(
            update(Task)
            .where(Task.id == task_id, Task.status == "running")
            .values(progress=min(99, int(99 * done / total)) if total else 0, heartbeat_at=now, updated_at=now, **extra)
        )
    return (res.rowcount or 0) > 0


def run_walk_recalculation(task_id: str, node_ids: list[int] | None = None, edge_ids: list[int] | None = None,
                           include_manual: bool = False) -> dict:
    """예상 못 한 오류나 시간 초과로 멈추면 작업을 failed로 남긴다(running으로 두면 화면이 끝없이 기다린다)."""
    try:
        return _recalculate(task_id, node_ids, edge_ids, include_manual)
    except SoftTimeLimitExceeded:
        with session_scope() as db:
            db.execute(update(Task).where(Task.id == UUID(task_id), Task.status.in_(("queued", "running"))).values(
                status="failed", stage="failed", updated_at=utcnow(),
                error={"code": "TASK_TIMEOUT", "message": "도보 경로 계산 시간이 초과됐어요. 다시 시도해 주세요.",
                       "retryable": True}))
        raise
    except Exception:
        with session_scope() as db:
            db.execute(update(Task).where(Task.id == UUID(task_id), Task.status.in_(("queued", "running"))).values(
                status="failed", stage="failed", updated_at=utcnow(),
                error={"code": "WALK_RECALC_FAILED", "message": "도보 경로 계산 중 오류가 났어요. 다시 시도해 주세요.",
                       "retryable": True}))
        raise


def _recalculate(task_id: str, node_ids: list[int] | None, edge_ids: list[int] | None, include_manual: bool) -> dict:
    tid = UUID(task_id)
    s = get_settings()
    with session_scope() as db:
        task = db.scalar(select(Task).where(Task.id == tid).with_for_update())
        # A1: 워커 크래시 후 acks_late로 재전달된 running 작업도 동일 task_id이면 이어서 재실행 허용(failed/done은 차단)
        if task is None or task.status not in ("queued", "running"):
            return {"skipped": True}
        now = utcnow()
        task.status, task.stage, task.heartbeat_at, task.updated_at = "running", "analyzing", now, now
        open_cases = set(db.scalars(select(Case.id).where(Case.status == "open")).all())
        rows = db.execute(select(Node.id, Node.scope, Node.case_id, as_geojson(Node.location))
                          .where(or_(Node.scope == "global", Node.case_id.in_(open_cases or {0})))).all()
        nodes = {r[0]: (r[1], r[2]) for r in rows}
        points = {r[0]: lon_lat(parse_geojson(r[3])) for r in rows}
        edge_pairs = None
        if edge_ids:
            edge_pairs = [(a, b) for a, b in db.execute(select(RouteEdge.from_node_id, RouteEdge.to_node_id)
                                                        .where(RouteEdge.id.in_(edge_ids))).all()]
        existing = {(e.from_node_id, e.to_node_id): (e.source, e.id) for e in db.scalars(select(RouteEdge)).all()}
    with session_scope() as db:
        road_mode = db.scalar(select(RoadEdge.id).limit(1)) is not None
        walk_speed_mps = _configured_walk_speed(db)
        road_graph = load_graph(db, include_manual_routes=False) if road_mode else None
    if road_graph is not None:
        from app.walkgraph import attach_to_road

        for nid, pt in points.items():
            if nid not in road_graph.nodes:
                road_graph.nodes[nid] = pt
                road_graph.kinds[nid] = "camera"
                attach_to_road(road_graph, nid)
    pairs = pairs_to_compute(nodes, node_ids=node_ids, edge_pairs=edge_pairs)
    computed = failed = 0
    dijkstra_cache: dict[int, tuple[dict[int, float], dict[int, int | None]]] = {}

    def route_from_road_graph(a: int, b: int) -> RouteResult:
        if road_graph is None or a not in road_graph.nodes or b not in road_graph.nodes:
            return RouteResult(ok=False, error_code="ROUTE_NOT_FOUND")
        if a not in dijkstra_cache:
            dijkstra_cache[a] = dijkstra(road_graph, a)
        dist, prev = dijkstra_cache[a]
        pnodes = path_nodes(prev, b)
        if not pnodes or len(pnodes) < 2 or b not in dist:
            return RouteResult(ok=False, error_code="ROUTE_NOT_FOUND")
        coords = path_line(road_graph, pnodes)
        if len(coords) < 2:
            coords = [points[a], points[b]]
        # 양끝을 정확한 노드 좌표로 맞춘다
        if coords[0] != points[a]:
            coords = [points[a]] + coords
        if coords[-1] != points[b]:
            coords = coords + [points[b]]
        d_m = round(raw_distance(road_graph, pnodes), 1)
        dur_s = round(d_m / walk_speed_mps, 1) if walk_speed_mps > 0 else round(d_m / WALK_SPEED_MPS, 1)
        return RouteResult(ok=True, distance_m=d_m, duration_s=dur_s, coords=coords, error_code="CAMPUS_ROAD_GRAPH")

    last_hb = time.monotonic()
    with httpx.Client() as client:
        for i, (a, b) in enumerate(pairs, 1):
            source, _ = existing.get((a, b), (None, None))
            if source == "manual" and not include_manual:
                continue  # 관리자 보정값은 덮어쓰지 않는다
            result = route_from_road_graph(a, b) if road_mode else find_route(points[a], points[b], client)
            if not road_mode and result.ok and result.distance_m is not None and s.walk_route_provider == "straight":
                result.duration_s = round(result.distance_m / walk_speed_mps, 1)
            straight = haversine_m(points[a], points[b])
            now = utcnow()
            values: dict = {
                "from_node_id": a,
                "to_node_id": b,
                "source": "api",
                "straight_distance_m": round(straight, 1),
                "updated_at": now,
            }
            if result.ok:
                values.update(
                    distance_m=result.distance_m,
                    duration_s=result.duration_s,
                    path="SRID=4326;LINESTRING(" + ", ".join(f"{x!r} {y!r}" for x, y in result.coords) + ")",
                    status="ok",
                    error_code=result.error_code,
                    suspected_detour=bool(straight) and result.distance_m / straight > s.detour_suspect_ratio,
                )
                computed += 1
            else:
                values.update(status="needs_manual", error_code=result.error_code)
                failed += 1

            # A4: CPU 워커 다중 슬롯 동시 실행 시 route_edges_pair_key 충돌을 막기 위한 원자적 UPSERT
            update_set = {k: v for k, v in values.items() if k not in ("from_node_id", "to_node_id")}
            update_set["version"] = RouteEdge.version + 1
            stmt = pg_insert(RouteEdge).values(**values)
            if include_manual:
                stmt = stmt.on_conflict_do_update(constraint="route_edges_pair_key", set_=update_set)
            else:
                stmt = stmt.on_conflict_do_update(
                    constraint="route_edges_pair_key",
                    set_=update_set,
                    where=(RouteEdge.source != "manual"),
                )
            with session_scope() as db:
                db.execute(stmt)
            if i % 5 == 0 or i == len(pairs) or (time.monotonic() - last_hb) >= 15.0:
                last_hb = time.monotonic()
                if not _progress(tid, i, len(pairs)):
                    return {"skipped": True, "computed": computed, "failed": failed}
            if not road_mode and s.walk_route_provider == "tmap":
                time.sleep(0.2)  # 외부 API 요청 간격
    now = utcnow()
    with session_scope() as db:
        db.execute(
            update(Task)
            .where(Task.id == tid, Task.status == "running")
            .values(
                status="done",
                stage="done",
                progress=100,
                heartbeat_at=now,
                updated_at=now,
                result={"route_edge_count": computed},
                **({"error": None} if not failed else {}),
            )
        )
    return {"computed": computed, "failed": failed}
