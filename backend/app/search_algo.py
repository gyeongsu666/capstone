"""알고리즘 B·C·D: 시공간 제약 필터, R5 포함 규칙, 경로 일관성 검사.

B 시공간 필터: 기준점(마지막 확정 장면 또는 최초 목격)에서 카메라까지 도보 최단 유효 거리 d,
  최소 이동 시간 = d / 유형별 최대 보행 속도. 앞으로 검색이면 기준 시각 이후, 뒤로 검색이면 이전 장면만.
  가용 시간(기준 시각과 장면 시각의 차) ≥ 최소 이동 시간이면 time_feasible=true.
C R5 포함 규칙(모든 후보는 사건 유사도 기준 이상):
  true → 포함 / false → 모자란 시간이 시계 오차 여유(CLOCK_TOLERANCE_S) 안이면 포함(TIME_REVIEW_REQUIRED, 카메라 시계가
  수십 초 틀려도 같은 사람이 빠지지 않게), 그보다 크면 out_of_filter_threshold가 있고 max(기준, 예외 기준) 이상일 때만
  / null(경로 정보 없음) → 포함(MANUAL_REVIEW_REQUIRED, ROUTE_UNKNOWN)
D 경로 일관성: 기준 장면의 이탈 노드·후보의 진입 노드(앞으로) 또는 후보의 이탈 노드·기준 장면의 진입 노드(뒤로)가
  최단 경로 위에 있는지. 어긋나면 순위만 낮춘다(전용 코드 없음, summary에 적음).
순서: 동선 순서(기준 시각에서 가까운 장면부터). 유사도가 높은 나중 장면을 먼저 확정해
  중간 카메라를 건너뛰지 않게 한다. 같은 시각이면 점수(유사도 - 감점) 높은 순.
모든 시간대(all, 첫 검색): 기준(직접 고른 장면, 사진이면 최초 목격) 뒤 장면은 앞으로, 앞 장면은 뒤로 같은 방식으로 따지고,
  전체를 장면 시작 시각 순으로 둔다. 직접 고른 장면 자신도 후보에 남기고 표시한다(is_query_scene).
"""
from dataclasses import dataclass, replace
from datetime import datetime

from app.walkgraph import Graph, first_road_branch_node, path_matches_direction, path_nodes

ROUTE_MISMATCH_PENALTY = 0.05
TIME_REVIEW_PENALTY = 0.02
CLOCK_TOLERANCE_S = 60.0  # 카메라 시계 오차 여유. 최소 이동 시간보다 이만큼 덜 걸려도 빼지 않고 '시간 확인 필요'로 둔다


@dataclass
class Anchor:
    node_id: int
    time: datetime  # 앞으로: 떠난 시각(장면 끝), 뒤로: 도착 시각(장면 시작), all: 기준 장면 끝
    direction: str  # forward | backward | all
    extra_m: float = 0.0  # 최초 목격 위치 → 가장 가까운 노드까지(직선)
    exit_node_id: int | None = None
    entry_node_id: int | None = None
    tracklet_id: int | None = None  # 기준 판단의 장면(후보에서 뺀다)
    start_time: datetime | None = None  # all: 기준 장면 시작(사진 기준이면 time과 같다)
    query_tracklet_id: int | None = None  # all: 직접 고른 장면(후보에 남기고 표시)


@dataclass
class CandidateRow:
    tracklet_id: int
    camera_id: int
    start_at: datetime
    end_at: datetime
    entry_node_id: int | None
    exit_node_id: int | None
    similarity: float


@dataclass
class Scored:
    row: CandidateRow
    time_feasible: bool | None
    minimum_travel_time_s: float | None
    available_time_s: float | None
    route_consistent: bool | None
    reason_codes: list[str]
    summary: str
    score: float
    is_query_scene: bool = False


def minutes(seconds: float) -> str:
    """사람이 읽는 시간: 45초, 2.5분, 12분."""
    if seconds < 60:
        return f"{round(seconds)}초"
    m = seconds / 60
    if m >= 10:
        return f"{round(m)}분"
    text = f"{m:.1f}"
    return (text[:-2] if text.endswith(".0") else text) + "분"


def route_consistency(
    anchor: Anchor,
    path: list[int] | None,
    row: CandidateRow,
    *,
    graph: Graph | None = None,
    ref_branch: int | None = None,
) -> bool | None:
    """최단 경로(기준 노드 → 후보 카메라) 위에 진입·이탈 노드가 있는지. 판단할 정보가 없으면 None.
    길 지도 방식(road_mode)에서는 출발·도착 직후 도로 분기/진행 방향으로 판정한다."""
    if not path or len(path) < 2:
        return None
    if graph is not None and graph.road_mode:
        checks: list[bool] = []
        if anchor.direction == "forward":
            if anchor.exit_node_id is not None:
                res = path_matches_direction(graph, path, anchor.exit_node_id, ref_branch=ref_branch, from_end=False)
                if res is not None:
                    checks.append(res)
            if row.entry_node_id is not None:
                res = path_matches_direction(graph, path, row.entry_node_id, from_end=True)
                if res is not None:
                    checks.append(res)
        else:
            if row.exit_node_id is not None:
                res = path_matches_direction(graph, path, row.exit_node_id, from_end=True)
                if res is not None:
                    checks.append(res)
            if anchor.entry_node_id is not None:
                res = path_matches_direction(graph, path, anchor.entry_node_id, ref_branch=ref_branch, from_end=False)
                if res is not None:
                    checks.append(res)
        return all(checks) if checks else None

    on_path = set(path[:-1]) if anchor.direction == "forward" else set(path[1:])
    checks = []
    if anchor.direction == "forward":
        if anchor.exit_node_id is not None:
            checks.append(anchor.exit_node_id in set(path[1:]))  # 기준 장면에서 나간 쪽이 경로 첫 방향
        if row.entry_node_id is not None:
            checks.append(row.entry_node_id in on_path)  # 후보가 들어온 쪽이 경로 마지막 방향
    else:
        if row.exit_node_id is not None:
            checks.append(row.exit_node_id in set(path[:-1]))  # 후보가 나간 쪽이 기준 노드 방향
        if anchor.entry_node_id is not None:
            checks.append(anchor.entry_node_id in set(path[1:]))
    if not checks:
        return None
    return all(checks)


def evaluate(
    rows: list[CandidateRow],
    anchor: Anchor,
    dist: dict[int, float],
    paths: dict[int, list[int] | None],
    *,
    max_speed_mps: float,
    threshold: float,
    out_of_filter_threshold: float | None,
    graph: Graph | None = None,
    prev: dict[int, int | None] | None = None,
    max_candidates: int | None = None,
) -> list[Scored]:
    """후보를 판정·필터링하고(필요 시 점수 상위 max_candidates 선별) 동선 순서로 정렬한다."""
    out: list[Scored] = []
    whole = anchor.direction == "all"
    exit_ref_branch: int | None = None
    entry_ref_branch: int | None = None
    if graph is not None and graph.road_mode and prev is not None:
        if anchor.exit_node_id is not None:
            exit_ref_branch = first_road_branch_node(graph, path_nodes(prev, anchor.exit_node_id))
        if anchor.entry_node_id is not None:
            entry_ref_branch = first_road_branch_node(graph, path_nodes(prev, anchor.entry_node_id))

    for row in rows:
        if row.similarity < threshold:
            continue
        if anchor.tracklet_id is not None and row.tracklet_id == anchor.tracklet_id:
            continue
        if whole and row.tracklet_id == anchor.query_tracklet_id:
            out.append(Scored(row, True, 0.0, 0.0, None, ["APPEARANCE_MATCH"], "기준 장면(직접 고른 장면)",
                              row.similarity, is_query_scene=True))
            continue
        side = anchor
        if whole:
            # 기준 뒤 장면은 앞으로, 앞 장면은 뒤로 따진다. 기준과 시간이 겹치면 겹침 정도(음수~0초)로 일관 평가
            anchor_start = anchor.start_time or anchor.time
            if row.start_at >= anchor.time:
                side = replace(anchor, direction="forward")
            elif row.end_at <= anchor_start:
                side = replace(anchor, direction="backward", time=anchor_start)
            else:
                side = replace(anchor, direction="forward")
        if side.direction == "forward":
            available = (row.start_at - side.time).total_seconds()
        else:
            available = (side.time - row.end_at).total_seconds()
        # A7: 방향 무관하게 60초 시계 오차 여유(-CLOCK_TOLERANCE_S ~ 0)까지 검토 허용, 그 밖은 반대 시간대로 제외
        if available < -CLOCK_TOLERANCE_S:
            continue
        d = dist.get(row.camera_id)
        if d is None:
            feasible, min_travel = None, None
        else:
            min_travel = (d + anchor.extra_m) / max_speed_mps
            feasible = available >= 0 and available >= min_travel
        clock = feasible is False and (available + CLOCK_TOLERANCE_S >= min_travel)  # 시계 오차 여유 안
        if feasible is False and not clock:
            limit = None if out_of_filter_threshold is None else max(threshold, out_of_filter_threshold)
            if limit is None or row.similarity < limit:
                continue
        ref_branch = exit_ref_branch if side.direction == "forward" else entry_ref_branch
        consistent = route_consistency(side, paths.get(row.camera_id), row, graph=graph, ref_branch=ref_branch)

        codes = ["APPEARANCE_MATCH"]
        before = side.direction == "backward"
        if feasible is True:
            codes.append("TIME_FEASIBLE")
            text = (f"도보 최소 {minutes(min_travel)}, 기준 {minutes(available)} 전" if before
                    else f"도보 최소 {minutes(min_travel)}, {minutes(available)} 뒤 나타남")
        elif feasible is False:
            codes.append("TIME_REVIEW_REQUIRED")
            if available < 0:
                text = (f"도보 최소 {minutes(min_travel)}인데 기준보다 {minutes(abs(available))} 늦게 끝남(시간 확인 필요)"
                        if before else
                        f"도보 최소 {minutes(min_travel)}인데 기준보다 {minutes(abs(available))} 앞서 나타남(시간 확인 필요)")
            else:
                text = (f"도보 최소 {minutes(min_travel)}인데 기준 {minutes(available)} 전(시간 확인 필요)" if before
                        else f"도보 최소 {minutes(min_travel)}인데 {minutes(available)} 만에 나타남(시간 확인 필요)")
            if clock:
                text += f" · {minutes(min_travel - available)} 차이라 카메라 시계 오차일 수 있음"
        else:
            codes += ["ROUTE_UNKNOWN", "MANUAL_REVIEW_REQUIRED"]
            text = "도보 경로 정보가 없어 이동 시간을 판단할 수 없음(직접 확인)"
        if consistent is True:
            text += " · 이동 방향 맞음"
        elif consistent is False:
            text += " · 들어오고 나간 방향이 경로와 다름"

        score = row.similarity - (ROUTE_MISMATCH_PENALTY if consistent is False else 0) \
            - (TIME_REVIEW_PENALTY if feasible is False else 0)
        out.append(Scored(row, feasible, None if min_travel is None else round(min_travel, 1), round(available, 1),
                          consistent, codes, text, score))

    # A8: max_candidates 절단은 시간순 정렬 전에 점수(유사도) 상위 N건을 먼저 선별(기준 장면 우선 유지)
    if max_candidates is not None and len(out) > max_candidates:
        out.sort(key=lambda s: (not s.is_query_scene, -s.score, -s.row.similarity, s.row.start_at, s.row.tracklet_id))
        out = out[:max_candidates]

    if whole:  # 모든 시간대: 장면 시작 시각 순 → 확정해 나가면 동선 진행 방향이 그대로 그려진다
        out.sort(key=lambda s: (s.row.start_at, -s.score, s.row.tracklet_id))
    else:  # 앞으로: 기준 뒤 먼저 나타난 장면부터 / 뒤로: 기준 바로 앞 장면부터(available_s가 작은 순)
        out.sort(key=lambda s: (s.available_time_s, -s.score, s.row.tracklet_id))
    return out
