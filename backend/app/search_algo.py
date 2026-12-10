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
from collections.abc import Callable
from dataclasses import dataclass, replace
from datetime import datetime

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


def route_consistency(anchor: Anchor, path: list[int] | None, row: CandidateRow,
                      step: Callable[[int, int], int | None] | None = None) -> bool | None:
    """최단 경로(기준 노드 → 후보 카메라)와 진입·이탈 방향이 맞는지. 판단할 정보가 없으면 None.

    step(a, b)가 있으면 방향으로 본다: a에서 b로 가는 최단 경로의 첫 걸음이 경로의 첫 걸음과 같은지.
    길 지도에서는 이웃 카메라가 경로 위에 놓이지 않을 수 있어(길가에 붙은 카메라) 노드가 경로에 있는지로는 못 본다."""
    if not path or len(path) < 2:
        return None
    if step is not None:
        a, c = path[0], path[-1]
        pairs = []  # (출발, 진입·이탈 노드, 경로의 그쪽 첫 걸음)
        if anchor.direction == "forward":
            if anchor.exit_node_id is not None:
                pairs.append((a, anchor.exit_node_id, path[1]))  # 기준 장면에서 나간 쪽 = 후보로 가는 쪽
            if row.entry_node_id is not None:
                pairs.append((c, row.entry_node_id, path[-2]))  # 후보가 들어온 쪽 = 기준에서 오는 쪽
        else:
            if row.exit_node_id is not None:
                pairs.append((c, row.exit_node_id, path[-2]))  # 후보가 나간 쪽 = 기준으로 가는 쪽
            if anchor.entry_node_id is not None:
                pairs.append((a, anchor.entry_node_id, path[1]))
        got = [(step(src, node), want) for src, node, want in pairs]
        checks = [s == want for s, want in got if s is not None]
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
    step: Callable[[int, int], int | None] | None = None,
) -> list[Scored]:
    """후보를 판정·필터링하고 동선 순서로 정렬한다. step은 route_consistency 참고."""
    out: list[Scored] = []
    whole = anchor.direction == "all"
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
            # 기준 뒤 장면은 앞으로, 앞 장면은 뒤로 따진다. 기준과 시간이 겹치면 가용 시간 0(다른 카메라면 시간 확인 필요)
            if row.start_at >= anchor.time:
                side = replace(anchor, direction="forward")
            elif row.end_at <= (anchor.start_time or anchor.time):
                side = replace(anchor, direction="backward", time=anchor.start_time or anchor.time)
            else:
                side = replace(anchor, direction="forward", time=row.start_at)
        if side.direction == "forward":
            available = (row.start_at - side.time).total_seconds()
        else:
            available = (side.time - row.end_at).total_seconds()
        if available < 0:
            continue  # 반대 방향 시간대
        d = dist.get(row.camera_id)
        if d is None:
            feasible, min_travel = None, None
        else:
            min_travel = (d + anchor.extra_m) / max_speed_mps
            feasible = available >= min_travel
        clock = feasible is False and available + CLOCK_TOLERANCE_S >= min_travel  # 시계 오차 여유 안
        if feasible is False and not clock:
            limit = None if out_of_filter_threshold is None else max(threshold, out_of_filter_threshold)
            if limit is None or row.similarity < limit:
                continue
        consistent = route_consistency(side, paths.get(row.camera_id), row, step)

        codes = ["APPEARANCE_MATCH"]
        before = side.direction == "backward"
        if feasible is True:
            codes.append("TIME_FEASIBLE")
            text = (f"도보 최소 {minutes(min_travel)}, 기준 {minutes(available)} 전" if before
                    else f"도보 최소 {minutes(min_travel)}, {minutes(available)} 뒤 나타남")
        elif feasible is False:
            codes.append("TIME_REVIEW_REQUIRED")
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
    if whole:  # 모든 시간대: 장면 시작 시각 순 → 확정해 나가면 동선 진행 방향이 그대로 그려진다
        out.sort(key=lambda s: (s.row.start_at, -s.score, s.row.tracklet_id))
    else:  # 앞으로: 기준 뒤 먼저 나타난 장면부터 / 뒤로: 기준 바로 앞 장면부터(available_s가 작은 순)
        out.sort(key=lambda s: (s.available_time_s, -s.score, s.row.tracklet_id))
    return out
