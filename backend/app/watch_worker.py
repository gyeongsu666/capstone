"""알고리즘 H: 실시간 감시 워커(compose의 watch 서비스, `python -m app.watch_worker`).

1. 5초마다 DB에서 감시 중인 사건(기준 벡터·유사도 기준·마지막 확정 장면)과 스트림 카메라를 읽는다(Redis 알림이 오면 바로)
2. 카메라마다 스레드가 스트림을 읽어(file://은 끝나면 처음부터 반복) 초당 몇 장만 YOLO + ByteTrack으로 추적
   시연용 실시간 영상(cameras.live_*)은 시작 시각 전에는 대기, 그 뒤로는 (지금 - 시작 시각) 위치를 실시간 속도로 읽고,
   끝나면 멈춘다(반복 없음 → 같은 사람 알림이 되풀이되지 않는다)
3. 트랙마다 가장 좋은 사람 이미지를 Intel Re-ID로 인코딩해 각 사건 기준 벡터와 코사인 비교
4. 유사도 기준 이상이면 알림(높음 기준 이상 high, 아니면 mid). 같은 트랙은 사건마다 한 번만(DB 고유 제약)
5. 마지막 확정 지점에서 그 카메라까지 시간상 갈 수 있는지(B와 같은 방식)를 근거로 남긴다
카메라 상태는 Redis 심박(watch:camera:<id>, 30초 만료)으로 API에 알린다.
감시 중(watching)인 동안은 사건별로 그 카메라를 본 시간대를 watch_coverage에 남긴다(현재 위치 범위의 부재 근거).
"""
import json
import logging
import math
import threading
import time
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from uuid import uuid4

from sqlalchemy import func, or_, select
from sqlalchemy.dialects.postgresql import insert

from app.config import get_settings
from app.constants import DEFAULT_WALK_SPEED_MPS, WATCH_CONFIG_CHANNEL, watch_heartbeat_key
from app.db import session_scope
from app.errors import ApiError
from app.media import abs_path, rel_path
from app.models import Camera, Case, Decision, Node, RoadEdge, RouteEdge, SystemSettings, WatchAlert, WatchCoverage
from app.search_algo import minutes

log = logging.getLogger("watch")
SAMPLE_FPS = 4.0
EVAL_AFTER_FRAMES = 3  # 트랙이 이만큼 보이면 한 번 평가
HEARTBEAT_TTL = 30
COVERAGE_EVERY_S = 10.0  # 감시 시간대 기록을 늘리는 간격
COVERAGE_GAP_S = 20.0  # 이보다 오래 끊기면 새 구간(그 사이는 본 시간에서 빠진다)
RUNNER_JOIN_TIMEOUT_S = 5.0
RUNNER_BACKOFF_BASE_S = 5.0
RUNNER_BACKOFF_MAX_S = 60.0


def restart_backoff_s(fail_count: int) -> float:
    """A8: 감시 스레드 연속 실패 횟수에 따른 지수 백오프(5s → 10s → 20s → 40s → 최대 60s)."""
    if fail_count <= 0:
        return 0.0
    return min(RUNNER_BACKOFF_MAX_S, RUNNER_BACKOFF_BASE_S * (2 ** (fail_count - 1)))


# ---------------------------------------------------------------- 순수 함수(테스트 대상)
def classify_level(score: float, threshold: float, high: float | None) -> str | None:
    """유사도 기준 미만이면 알림 없음. 높음 기준 이상 high, 그 밖 mid."""
    if score < threshold:
        return None
    return "high" if high is not None and score >= high else "mid"


def alert_reason(score: float, threshold: float, model_name: str, *, min_travel_s: float | None,
                 available_s: float | None) -> dict:
    feasible = None if min_travel_s is None or available_s is None else available_s >= min_travel_s
    codes = ["APPEARANCE_MATCH"]
    if feasible is True:
        codes.append("TIME_FEASIBLE")
        summary = f"마지막 확정 지점에서 도보 최소 {minutes(min_travel_s)}, {minutes(available_s)} 뒤 나타남"
    elif feasible is False:
        codes.append("TIME_REVIEW_REQUIRED")
        summary = f"도보 최소 {minutes(min_travel_s)}인데 {minutes(available_s)} 만에 나타남(확인 필요)"
    else:
        codes += ["ROUTE_UNKNOWN", "MANUAL_REVIEW_REQUIRED"]
        summary = "이동 시간을 판단할 기준이 없음(직접 확인)"
    return {"similarity": score, "threshold": threshold, "model_name": model_name, "time_feasible": feasible,
            "minimum_travel_time_s": None if min_travel_s is None else round(min_travel_s, 1),
            "available_time_s": None if available_s is None else round(available_s, 1), "reason_codes": codes, "summary": summary}


def live_position(starts_at: datetime, duration_s: float, now: datetime) -> tuple[str, float]:
    """시연용 실시간 영상의 지금 상태. ("waiting", 시작까지 남은 초) / ("live", 재생 위치 초) / ("ended", 0)."""
    offset = (now - starts_at).total_seconds()
    if offset < 0:
        return "waiting", -offset
    if offset >= duration_s:
        return "ended", 0.0
    return "live", offset


def extend_coverage(db, case_ids: list[int], camera_id: int, now: datetime, gap_s: float = COVERAGE_GAP_S) -> None:
    """사건마다 이 카메라의 마지막 구간이 gap_s 안에 끝났으면 now까지 늘리고, 아니면 새 구간을 연다."""
    for case_id in case_ids:
        last = db.scalars(select(WatchCoverage).where(WatchCoverage.case_id == case_id, WatchCoverage.camera_id == camera_id)
                          .order_by(WatchCoverage.ended_at.desc()).limit(1)).first()
        if last is not None and last.ended_at <= now and (now - last.ended_at).total_seconds() <= gap_s:
            last.ended_at = now
        else:
            db.add(WatchCoverage(case_id=case_id, camera_id=camera_id, started_at=now, ended_at=now))


def cosine(a, b) -> float:
    num = sum(x * y for x, y in zip(a, b))
    den = math.sqrt(sum(x * x for x in a)) * math.sqrt(sum(y * y for y in b))
    return num / den if den else 0.0


# ---------------------------------------------------------------- 감시 설정
@dataclass
class WatchCase:
    case_id: int
    query: list[float]
    threshold: float
    max_speed: float
    last_camera: int | None
    last_time: datetime | None


@dataclass(frozen=True)
class Source:
    """카메라 입력. live면 url은 올린 영상의 절대 경로이고 starts_at·duration_s가 있다."""
    url: str
    starts_at: datetime | None = None
    duration_s: float | None = None

    @property
    def live(self) -> bool:
        return self.starts_at is not None


@dataclass
class Config:
    cases: list[WatchCase] = field(default_factory=list)
    cameras: dict[int, Source] = field(default_factory=dict)  # 카메라 id → 입력(시연용 영상이 스트림 주소보다 먼저)
    high: float | None = None
    dist: dict[tuple[int, int, int], float] = field(default_factory=dict)  # (사건 id, 출발 노드, 카메라) → 유효 거리


def _max_speed_for(settings: SystemSettings, person_type: str) -> float:
    from app.tracking_common import walking_preset

    try:
        _, max_speed = walking_preset(settings, person_type)
        return max_speed
    except ApiError:
        presets = settings.walking_speed_presets or []
        for p in presets:
            if p.get("person_type") == "adult" and p.get("max_speed_mps"):
                return float(p["max_speed_mps"])
        if presets and presets[0].get("max_speed_mps"):
            return float(presets[0]["max_speed_mps"])
        return DEFAULT_WALK_SPEED_MPS * 1.5  # 성인 기본 최대 속도(1.8 m/s)


def config_fingerprint() -> tuple:
    """감시 설정(사건·확정 판단·카메라·도보 그래프·시스템 설정) 변경 여부를 1회 경량 쿼리로 확인."""
    with session_scope() as db:
        watched = (Case.status == "open") & Case.watch_enabled & (Case.query_status == "ready")
        row = db.execute(
            select(
                select(func.count()).select_from(Case).where(watched).scalar_subquery(),
                select(func.sum(Case.version)).where(watched).scalar_subquery(),
                select(func.max(Case.updated_at)).where(watched).scalar_subquery(),
                select(func.count()).select_from(Decision).where(
                    Decision.status == "active", Decision.verdict == "confirmed"
                ).scalar_subquery(),
                select(func.max(Decision.id)).where(
                    Decision.status == "active", Decision.verdict == "confirmed"
                ).scalar_subquery(),
                select(func.count()).select_from(Node).scalar_subquery(),
                select(func.sum(Node.version)).scalar_subquery(),
                select(func.max(Node.updated_at)).scalar_subquery(),
                select(func.count()).select_from(RoadEdge).scalar_subquery(),
                select(func.max(RoadEdge.id)).scalar_subquery(),
                select(func.count()).select_from(RouteEdge).scalar_subquery(),
                select(func.sum(RouteEdge.version)).scalar_subquery(),
                select(SystemSettings.version).where(SystemSettings.id == 1).scalar_subquery(),
                select(SystemSettings.updated_at).where(SystemSettings.id == 1).scalar_subquery(),
            )
        ).one()
        return tuple(row)


def load_config() -> Config:
    from app.tracking_common import active_route_decisions
    from app.walkgraph import dijkstra, load_graph

    cfg = Config()
    with session_scope() as db:
        settings = db.get(SystemSettings, 1)
        cfg.high = settings.alert_high_threshold
        for cam in db.scalars(select(Camera).join(Node, Node.id == Camera.node_id).where(
                Node.scope == "global", or_(Camera.stream_url.is_not(None), Camera.live_video_path.is_not(None)))).all():
            if cam.live_video_path:
                cfg.cameras[cam.node_id] = Source(str(abs_path(cam.live_video_path)), cam.live_starts_at, cam.live_duration_s)
            else:
                cfg.cameras[cam.node_id] = Source(cam.stream_url)
        for case in db.scalars(select(Case).where(Case.status == "open", Case.watch_enabled, Case.query_status == "ready")).all():
            max_speed = _max_speed_for(settings, case.person_type)
            route = active_route_decisions(db, case.id)
            last = route[-1] if route else None
            wc = WatchCase(case.id, [float(x) for x in case.query_embedding], case.similarity_threshold,
                           max_speed, last.camera_id if last else case.origin_node_id,
                           last.observed_end_at if last else case.last_seen_at)
            # A9: 사건별 그래프를 불러 사건 전용 최초 목격 노드·카메라까지 포함한다(전역 그래프는 메모리 캐시 재사용)
            graph = load_graph(db, case.id)
            if wc.last_camera in graph.nodes:
                dist, _ = dijkstra(graph, wc.last_camera)
                for cam in cfg.cameras:
                    if cam in dist:
                        cfg.dist[(case.id, wc.last_camera, cam)] = dist[cam]
            cfg.cases.append(wc)
    return cfg


def save_alert(wc: WatchCase, camera_id: int, session_id, track_no: int, score: float, level: str, crop, cv2, high,
               cfg: Config, model_name: str) -> None:
    now = datetime.now(timezone.utc)
    d = cfg.dist.get((wc.case_id, wc.last_camera, camera_id))
    min_travel = None if d is None else d / wc.max_speed
    available = None if wc.last_time is None else (now - wc.last_time).total_seconds()
    reason = alert_reason(score, wc.threshold, model_name, min_travel_s=min_travel, available_s=available)
    path = abs_path(f"alerts/{wc.case_id}/{uuid4().hex}.jpg")
    path.parent.mkdir(parents=True, exist_ok=True)
    cv2.imwrite(str(path), crop)
    try:
        with session_scope() as db:
            result = db.execute(insert(WatchAlert).values(
                case_id=wc.case_id, camera_id=camera_id, detected_at=now, score=round(score, 4), level=level,
                snapshot_path=rel_path(path), reason=reason, stream_session_id=session_id, stream_track_no=track_no,
            ).on_conflict_do_nothing(constraint="watch_alerts_track_key"))
            if result.rowcount == 0:
                path.unlink(missing_ok=True)
            else:
                log.info("alert case=%s camera=%s score=%.3f level=%s", wc.case_id, camera_id, score, level)
    except Exception:
        path.unlink(missing_ok=True)
        log.exception("알림 DB 저장 실패로 스냅샷을 정리했어요(case=%s camera=%s)", wc.case_id, camera_id)


# ---------------------------------------------------------------- 카메라 스레드
class CameraRunner(threading.Thread):
    def __init__(self, camera_id: int, source: Source, shared: dict, models_factory, redis_client):
        super().__init__(daemon=True, name=f"camera-{camera_id}")
        self.camera_id, self.src, self.shared = camera_id, source, shared
        self.url = source.url
        self.models_factory, self.redis = models_factory, redis_client
        self.stop_event = threading.Event()
        self.session_id = uuid4()
        self.seq = 0
        self.evaluated: set[int] = set()
        self.seen: dict[int, int] = {}
        self.best: dict[int, tuple[float, object]] = {}
        self.last_coverage = 0.0
        self.failed = False
        self.started_at = time.monotonic()

    def heartbeat(self, status: str, reason: str | None = None, last_frame: datetime | None = None) -> None:
        self.seq += 1
        if status == "watching":
            self.record_coverage()
        payload = {"stream_session_id": str(self.session_id), "seq": self.seq, "status": status, "reason_code": reason,
                   "heartbeat_at": datetime.now(timezone.utc).isoformat(),
                   "last_frame_at": last_frame.isoformat() if last_frame else None}
        try:
            self.redis.set(watch_heartbeat_key(self.camera_id), json.dumps(payload), ex=HEARTBEAT_TTL)
        except Exception:
            pass

    def record_coverage(self) -> None:
        """감시 중인 사건마다 이 카메라를 본 시간대를 늘린다(실패해도 감시는 계속)."""
        now_m = time.monotonic()
        if now_m - self.last_coverage < COVERAGE_EVERY_S:
            return
        self.last_coverage = now_m
        case_ids = [wc.case_id for wc in self.shared["config"].cases]
        if not case_ids:
            return
        try:
            with session_scope() as db:
                extend_coverage(db, case_ids, self.camera_id, datetime.now(timezone.utc))
        except Exception:
            log.exception("감시 시간대를 기록하지 못했어요(카메라 %s)", self.camera_id)

    def source(self) -> str:
        return self.url[len("file://"):] if self.url.startswith("file://") else self.url

    def process(self, m: dict, frame, tracker_cfg) -> None:
        """한 장: 사람 추적 → 트랙마다 몇 장 본 뒤 한 번 Re-ID → 사건마다 비교해 알림."""
        cfg: Config = self.shared["config"]
        if not cfg.cases:
            return
        result = m["yolo"].track(frame, persist=True, tracker=str(tracker_cfg), classes=[0], conf=.25,
                                 device=m["device"], verbose=False)[0]
        if result.boxes is None or result.boxes.id is None:
            return
        h, w = frame.shape[:2]
        for no, xyxy, conf in zip(result.boxes.id.cpu().numpy(), result.boxes.xyxy.cpu().numpy(), result.boxes.conf.cpu().numpy()):
            no = int(no)
            if no in self.evaluated:
                continue
            x1, y1, x2, y2 = map(int, xyxy)
            x1, x2, y1, y2 = max(0, x1), min(w, x2), max(0, y1), min(h, y2)
            if x2 - x1 < 16 or y2 - y1 < 32:
                continue
            area = float(conf) * math.sqrt((x2 - x1) * (y2 - y1))
            if area > self.best.get(no, (-1, None))[0]:
                self.best[no] = (area, frame[y1:y2, x1:x2].copy())
            self.seen[no] = self.seen.get(no, 0) + 1
            if self.seen[no] < EVAL_AFTER_FRAMES:
                continue
            self.evaluated.add(no)
            crop = self.best.pop(no)[1]
            vector = [float(x) for x in m["encoder"].embed(crop)]
            for wc in cfg.cases:
                score = cosine(vector, wc.query)
                level = classify_level(score, wc.threshold, cfg.high)
                if level:
                    save_alert(wc, self.camera_id, self.session_id, no, score, level, crop, m["cv2"], cfg.high, cfg,
                               m["encoder"].model_id)

    def run(self) -> None:
        reason: str | None = None
        try:
            m = self.models_factory()
            tracker_cfg = abs_path(f"watch/bytetrack-{self.camera_id}.yaml")
            tracker_cfg.parent.mkdir(parents=True, exist_ok=True)
            tracker_cfg.write_text(json.dumps(dict(tracker_type="bytetrack", track_high_thresh=.25, track_low_thresh=.1,
                                                   new_track_thresh=.25, track_buffer=60, match_thresh=.8, fuse_score=True)))
            if self.src.live:
                self.run_live(m, tracker_cfg)
            else:
                self.run_stream(m, tracker_cfg)
        except Exception:
            self.failed = True
            reason = "RUNNER_ERROR"
            log.exception("감시 스레드 오류로 종료됐어요(카메라 %s)", self.camera_id)
        finally:
            self.heartbeat("stopped", reason)

    def run_stream(self, m: dict, tracker_cfg) -> None:
        cv2 = m["cv2"]
        while not self.stop_event.is_set():
            cap = cv2.VideoCapture(self.source())
            if not cap.isOpened():
                cap.release()
                self.heartbeat("reconnecting", "STREAM_OPEN_FAILED")
                self.stop_event.wait(5)
                continue
            try:
                fps = cap.get(cv2.CAP_PROP_FPS) or 25.0
                step = max(1, round(fps / SAMPLE_FPS))
                frame_no, last_beat = 0, 0.0
                while not self.stop_event.is_set():
                    ok, frame = cap.read()
                    if not ok:
                        break  # 파일이면 처음부터 다시(반복 재생), 스트림이면 재연결
                    frame_no += 1
                    if frame_no % step:
                        continue
                    now = time.monotonic()
                    if now - last_beat > 2:
                        self.heartbeat("watching", last_frame=datetime.now(timezone.utc))
                        last_beat = now
                    self.process(m, frame, tracker_cfg)
            finally:
                cap.release()
            if not self.source().startswith(("rtsp", "http")):
                # 반복 재생마다 새 세션(같은 트랙 번호 재사용 대비)
                self.session_id, self.evaluated, self.seen, self.best = uuid4(), set(), {}, {}

    def run_live(self, m: dict, tracker_cfg) -> None:
        """시연용 실시간 영상: 시작 전 대기 → (지금 - 시작) 위치를 실시간 속도로 → 끝나면 멈춤."""
        cv2, src = m["cv2"], self.src
        done = False
        while not self.stop_event.is_set():
            state, value = live_position(src.starts_at, src.duration_s, datetime.now(timezone.utc))
            if state == "waiting":
                self.heartbeat("waiting", "LIVE_NOT_STARTED")
                self.stop_event.wait(min(2.0, value))
                continue
            if state == "ended" or done:
                self.heartbeat("ended", "LIVE_ENDED")
                self.stop_event.wait(5)
                continue
            cap = cv2.VideoCapture(self.source())
            if not cap.isOpened():
                cap.release()
                self.heartbeat("reconnecting", "STREAM_OPEN_FAILED")
                self.stop_event.wait(5)
                continue
            try:
                cap.set(cv2.CAP_PROP_POS_MSEC, value * 1000)
                next_sample, last_beat = value, 0.0
                while not self.stop_event.is_set():
                    target = (datetime.now(timezone.utc) - src.starts_at).total_seconds()
                    pos = cap.get(cv2.CAP_PROP_POS_MSEC) / 1000  # 다음에 읽을 장면의 영상 안 시각
                    if pos > target:  # 실시간보다 앞서면 기다린다
                        self.stop_event.wait(min(pos - target, 0.5))
                        continue
                    if target - pos > 1.0:  # 처리가 밀리면 장면을 풀지 않고 건너뛴다
                        if not cap.grab():
                            break
                        continue
                    ok, frame = cap.read()
                    if not ok:
                        break
                    if pos < next_sample:
                        continue
                    next_sample = pos + 1 / SAMPLE_FPS
                    now = time.monotonic()
                    if now - last_beat > 2:
                        self.heartbeat("watching", last_frame=src.starts_at + timedelta(seconds=pos))
                        last_beat = now
                    self.process(m, frame, tracker_cfg)
            finally:
                cap.release()
            done = not self.stop_event.is_set()  # 영상을 끝까지 읽었다 → 반복하지 않는다


def _stop_runner(runner: CameraRunner, timeout: float = RUNNER_JOIN_TIMEOUT_S) -> None:
    """A10: 이전 감시 스레드 종료를 기다린 뒤 교체해 동일 카메라 중복 실행을 막는다."""
    runner.stop_event.set()
    if runner.is_alive():
        runner.join(timeout=timeout)
        if runner.is_alive():
            log.warning("이전 감시 스레드 종료 대기 시간(%.1fs) 초과(카메라 %s)", timeout, runner.camera_id)


def _subscribe_pubsub(redis_client):
    try:
        ps = redis_client.pubsub(ignore_subscribe_messages=True)
        ps.subscribe(WATCH_CONFIG_CHANNEL)
        return ps
    except Exception:
        log.warning("Redis pubsub 구독 실패 — 다음 주기에 재시도합니다", exc_info=True)
        return None


def main() -> None:
    import redis

    from app.analysis import load_models, verify_yolo_weights

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(message)s")
    try:
        wpath, wdigest = verify_yolo_weights()
        log.info("YOLO 가중치 무결성 확인 완료: %s (%s...)", wpath, wdigest[:12])
    except Exception:
        log.exception("감시 워커 시작 시 YOLO 가중치 검증 실패")
    r = redis.Redis.from_url(get_settings().redis_url)
    shared = {"config": Config()}
    runners: dict[int, CameraRunner] = {}
    fail_counts: dict[int, int] = {}
    next_retry_at: dict[int, float] = {}
    pubsub = _subscribe_pubsub(r)
    last_fp: tuple | None = None
    force_reload = True
    while True:
        try:
            fp = config_fingerprint()
            if force_reload or fp != last_fp:
                cfg = load_config()
                shared["config"] = cfg
                last_fp = fp
                force_reload = False
            else:
                cfg = shared["config"]
        except Exception:
            log.exception("감시 설정을 읽지 못했어요")
            time.sleep(5)
            continue
        now_m = time.monotonic()
        wanted = cfg.cameras if cfg.cases else {}
        for cam_id, src in wanted.items():
            runner = runners.get(cam_id)
            if runner is not None and runner.is_alive():
                if runner.src != src:  # 영상·시작 시각이 바뀌면 기존 스레드 종료 대기 후 교체
                    _stop_runner(runner)
                    fail_counts.pop(cam_id, None)
                    next_retry_at.pop(cam_id, None)
                    runners[cam_id] = CameraRunner(cam_id, src, shared, load_models, r)
                    runners[cam_id].start()
                elif now_m - runner.started_at >= 60.0:
                    fail_counts.pop(cam_id, None)
                continue
            if runner is not None:  # 스레드가 비정상/종료된 상태
                runners.pop(cam_id, None)
                if runner.src == src and (runner.failed or not runner.stop_event.is_set()):
                    fail_counts[cam_id] = fail_counts.get(cam_id, 0) + 1
                    delay = restart_backoff_s(fail_counts[cam_id])
                    next_retry_at[cam_id] = now_m + delay
                    log.warning("감시 스레드 재시작 대기 %.0fs(카메라 %s, 연속 실패 %d회)", delay, cam_id, fail_counts[cam_id])
                else:
                    fail_counts.pop(cam_id, None)
                    next_retry_at.pop(cam_id, None)
            if now_m < next_retry_at.get(cam_id, 0.0):
                continue
            runners[cam_id] = CameraRunner(cam_id, src, shared, load_models, r)
            runners[cam_id].start()
        for cam_id in list(runners):
            if cam_id not in wanted:
                _stop_runner(runners.pop(cam_id))
                fail_counts.pop(cam_id, None)
                next_retry_at.pop(cam_id, None)
        # A9: Redis 연결 끊김에도 프로세스가 죽지 않고 재구독하도록 예외 처리
        if pubsub is None:
            pubsub = _subscribe_pubsub(r)
        if pubsub is not None:
            try:
                msg = pubsub.get_message(timeout=5.0)
                if msg is not None:
                    force_reload = True
            except Exception:
                log.warning("Redis pubsub 수신 오류 — 재구독을 시도합니다", exc_info=True)
                try:
                    pubsub.close()
                except Exception:
                    pass
                pubsub = None
                time.sleep(5.0)
        else:
            time.sleep(5.0)


if __name__ == "__main__":
    main()
