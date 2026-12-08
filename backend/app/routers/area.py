"""현재 위치 범위(SYS02-006): GET할 때마다 지금(as_of) 기준으로 다시 계산한다(recalculate API 없음)."""
from datetime import datetime, timedelta

from fastapi import APIRouter, Depends, Query
from sqlalchemy import exists, func, select
from sqlalchemy.orm import Session

from app import schemas_gen as S
from app import tracking_common as tc
from app.area_algo import Hazard, compute_area, data_edge_nodes, penalized_distances
from app.auth import AuthContext, load_case, require_user, utcnow
from app.db import get_db
from app.errors import ApiError
from app.geo import as_geojson, haversine_m, lon_lat, parse_geojson
from app.models import (
    Case, Decision, HazardZone, Node, SystemSettings, Tracklet, TrackletEmbedding, Video, WatchAlert, WatchCoverage,
)
from app.serializers import dump
from app.walkgraph import camera_block_nodes, dijkstra, load_graph

router = APIRouter(tags=["동선·범위"])
LONG_ELAPSED_S = 6 * 3600


def _parse_as_of(as_of: str | None) -> datetime:
    if as_of is None:
        return utcnow()
    try:
        value = datetime.fromisoformat(as_of.replace("Z", "+00:00"))
    except ValueError:
        raise ApiError(422, "INVALID_AS_OF", "기준 시각 형식이 올바르지 않아요(RFC3339).") from None
    if value.tzinfo is None:
        raise ApiError(422, "INVALID_AS_OF", "기준 시각에는 시간대가 있어야 해요.")
    return value


def silent_cameras(db: Session, case: Case, graph, dist: dict[int, float], basis_time: datetime, as_of: datetime,
                   max_speed: float, basis_node: int) -> set[int]:
    """기준 이후 지나갔다면 찍혔어야 할 카메라.
    그 시간대(도착 가능 시각 ~ 지금)를 분석된 녹화 영상이나 실시간 감시(watch_coverage)가 덮었는데,
    비슷한 장면도 감시 알림도 없는 카메라.
    카메라별 반복 쿼리 대신 후보 카메라 전체에 대해 최대 4회 일괄 조회한다."""
    if case.query_embedding is None:
        return set()
    arrivals: dict[int, datetime] = {}
    for n, k in graph.kinds.items():
        if k != "camera" or n == basis_node or n not in dist:
            continue
        arrive = basis_time + timedelta(seconds=dist[n] / max_speed)
        if arrive < as_of:
            arrivals[n] = arrive
    if not arrivals:
        return set()

    cand_ids = list(arrivals)
    min_arrive = min(arrivals.values())

    # 1) 분석 완료된 녹화 영상이 도착 가능 시각~기준 시각을 덮는지 일괄 확인
    covered: set[int] = set()
    video_end = Video.recorded_start_at + func.make_interval(0, 0, 0, 0, 0, 0, Video.duration_s)
    for cam_id, end_at in db.execute(
        select(Video.camera_id, video_end).where(
            Video.camera_id.in_(cand_ids),
            Video.status == "done",
            Video.lifecycle == "active",
            Video.recorded_start_at <= as_of,
            video_end >= min_arrive,
            (Video.case_id.is_(None)) | (Video.case_id == case.id),
        )
    ).all():
        if end_at is not None and end_at >= arrivals[cam_id]:
            covered.add(cam_id)

    # 2) 녹화 영상이 없는 카메라만 실시간 감시(watch_coverage) 일괄 확인
    uncovered = [c for c in cand_ids if c not in covered]
    if uncovered:
        for cam_id, ended_at in db.execute(
            select(WatchCoverage.camera_id, WatchCoverage.ended_at).where(
                WatchCoverage.case_id == case.id,
                WatchCoverage.camera_id.in_(uncovered),
                WatchCoverage.started_at <= as_of,
                WatchCoverage.ended_at >= min_arrive,
            )
        ).all():
            if ended_at >= arrivals[cam_id]:
                covered.add(cam_id)
    if not covered:
        return set()

    cov_ids = list(covered)
    cov_min_arrive = min(arrivals[c] for c in cov_ids)

    # 3) 실시간 감시 알림이 이미 뜬 카메라 제외
    alerted: set[int] = set()
    for cam_id, detected_at in db.execute(
        select(WatchAlert.camera_id, WatchAlert.detected_at).where(
            WatchAlert.case_id == case.id,
            WatchAlert.camera_id.in_(cov_ids),
            WatchAlert.status != "rejected",
            WatchAlert.detected_at >= cov_min_arrive,
            WatchAlert.detected_at <= as_of,
        )
    ).all():
        if detected_at >= arrivals[cam_id]:
            alerted.add(cam_id)

    remaining = [c for c in cov_ids if c not in alerted]
    if not remaining:
        return set()

    # 4) 도착 가능 시각 이후 기준 유사도 이상 트랙렛('아니오' 제외)이 없는 카메라만 부재로 본다
    rem_min_arrive = min(arrivals[c] for c in remaining)
    rejected = exists().where(
        Decision.case_id == case.id,
        Decision.tracklet_id == Tracklet.id,
        Decision.status == "active",
        Decision.verdict == "rejected",
    )
    has_similar_embedding = exists().where(
        TrackletEmbedding.tracklet_id == Tracklet.id,
        TrackletEmbedding.model_name == case.query_model_name,
        (1 - TrackletEmbedding.embedding.cosine_distance(case.query_embedding)) >= case.similarity_threshold,
    )
    similar: set[int] = set()
    for cam_id, start_at in db.execute(
        select(Tracklet.camera_id, Tracklet.start_at).where(
            Tracklet.camera_id.in_(remaining),
            Tracklet.start_at >= rem_min_arrive,
            Tracklet.start_at <= as_of,
            ~rejected,
            has_similar_embedding,
        )
    ).all():
        if start_at >= arrivals[cam_id]:
            similar.add(cam_id)

    return {c for c in remaining if c not in similar}


@router.get("/api/cases/{case_id}/search-area", response_model=S.SearchArea, summary="현재 위치 3단계 범위·위험 중첩·우선 구역")
def get_search_area(case_id: int, as_of: str | None = Query(None), auth: AuthContext = Depends(require_user),
                    db: Session = Depends(get_db)):
    case = load_case(db, auth, case_id)
    now = _parse_as_of(as_of)
    settings = db.get(SystemSettings, 1)
    speed, max_speed = tc.walking_preset(settings, case.person_type)
    ratios = settings.area_level_ratios or []
    if settings.area_buffer_m is None or len(ratios) != 3:
        raise ApiError(409, "SETTINGS_NOT_CONFIGURED", "관리자가 범위 설정(버퍼·단계 비율)을 먼저 정해야 해요.")

    # 기준점: 마지막 유효 확정 장면, 없으면 사건의 최초 목격
    route = tc.active_route_decisions(db, case.id)
    basis = route[-1] if route else None
    extra_m, exit_node = 0.0, None
    if basis:
        node_id, basis_time = basis.camera_id, basis.observed_end_at
        location = parse_geojson(db.scalar(select(as_geojson(Node.location)).where(Node.id == node_id)))
        if basis.tracklet_id:
            exit_node = db.scalar(select(Tracklet.exit_node_id).where(Tracklet.id == basis.tracklet_id))
    else:
        if case.origin_node_id is None:
            raise ApiError(409, "ORIGIN_MISSING", "기준 위치가 없어 범위를 계산할 수 없어요.")
        node_id, basis_time = case.origin_node_id, case.last_seen_at
        location = parse_geojson(db.scalar(select(as_geojson(Case.last_seen_location)).where(Case.id == case.id)))
        node_point = lon_lat(parse_geojson(db.scalar(select(as_geojson(Node.location)).where(Node.id == node_id))))
        extra_m = haversine_m(lon_lat(location), node_point)

    graph = load_graph(db, case.id)
    if node_id not in graph.nodes or not graph.adj.get(node_id):
        raise ApiError(409, "ROUTE_UNAVAILABLE", "기준 지점에서 이어지는 도보 경로가 없어 범위를 계산할 수 없어요.")
    dist, prev = dijkstra(graph, node_id)
    silent = silent_cameras(db, case, graph, dist, basis_time, now, max_speed, node_id)
    pdist = penalized_distances(dist, prev, node_id, exit_node=exit_node, silent_cameras=silent, graph=graph)
    # 높음·중간: 안 찍힌 카메라 지점을 막고 다시 계산(카메라를 지나지 않는 샛길은 남는다). 낮음: 감점만(피해 갔을 가능성)
    strict = pdist
    if silent:
        bdist, bprev = dijkstra(graph, node_id, blocked=camera_block_nodes(graph, silent))
        strict = penalized_distances(bdist, bprev, node_id, exit_node=exit_node, graph=graph)
        pdist = {n: min(d, strict.get(n, d)) for n, d in pdist.items()}  # 낮음이 높음·중간을 항상 감싸게

    elapsed = max(0.0, (now - basis_time).total_seconds())
    hazards = [Hazard(z.id, z.name, z.severity, parse_geojson(gj))
               for z, gj in db.execute(select(HazardZone, as_geojson(HazardZone.area)).order_by(HazardZone.id)).all()]
    result = compute_area(graph, node_id, lon_lat(location), dist=pdist, strict_dist=strict, reach_m=elapsed * speed, extra_m=extra_m,
                          ratios=ratios, buffer_m=settings.area_buffer_m, elapsed_s=elapsed, hazards=hazards,
                          exit_known=exit_node is not None, edge_nodes=data_edge_nodes(graph))

    warnings = []
    if graph.needs_manual:
        warnings.append({"code": "ROUTE_PARTIAL", "message": f"보정이 필요한 도보 구간 {graph.needs_manual}개는 계산에서 빠졌어요.",
                         "related_video_ids": []})
    names = dict(db.execute(select(Node.id, Node.name).where(Node.id.in_(silent))).all()) if silent else {}
    if silent:
        warnings.append({"code": "ABSENCE_APPLIED",
                         "message": f"{', '.join(sorted(names.values()))}에 나타나지 않아 그 너머는 낮음 범위에만 넣었어요.",
                         "related_video_ids": []})
    if result.data_edges:
        warnings.append({"code": "ROUTE_DATA_EDGE",
                         "message": f"길 지도가 끝나는 곳 {len(result.data_edges)}군데까지 닿았어요. 그 너머는 길 정보가 없어 범위에 넣지 못했어요.",
                         "related_video_ids": []})
    if elapsed > LONG_ELAPSED_S:
        warnings.append({"code": "ELAPSED_LONG", "message": "마지막 목격 뒤 오래 지나 범위가 넓어요.", "related_video_ids": []})
    return dump(S.SearchArea, {
        "case_id": case.id, "case_version": case.version, "calculated_at": utcnow(), "as_of": now,
        "basis_decision_id": str(basis.id) if basis else None, "basis_location": location, "basis_observed_at": basis_time,
        "walking_speed_mps": speed, "levels": result.levels, "hazard_overlaps": result.hazard_overlaps,
        "priority_areas": result.priority_areas, "data_edges": result.data_edges,
        "absent_cameras": [{"camera_id": c, "name": names[c]} for c in sorted(silent, key=lambda c: (names[c], c))],
        "warnings": warnings,
    })

