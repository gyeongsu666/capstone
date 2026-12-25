"""알고리즘 H: 실시간 감시 워커(compose의 watch 서비스, `python -m app.watch_worker`).

1. 5초마다 DB에서 감시 중인 사건(기준 벡터·유사도 기준·마지막 확정 장면)과 스트림 카메라를 읽는다(Redis 알림이 오면 바로)
2. 카메라마다 스레드가 스트림을 읽어(file://은 끝나면 처음부터 반복) 초당 몇 장만 YOLO + ByteTrack으로 추적
   시연용 실시간 영상(cameras.live_*)은 시작 시각 전에는 대기, 그 뒤로는 (지금 - 시작 시각) 위치를 실시간 속도로 읽고,
   끝나면 멈춘다(반복 없음 → 같은 사람 알림이 되풀이되지 않는다)
3. 트랙마다 가장 좋은 사람 이미지를 Intel Re-ID로 인코딩해 각 사건 기준 벡터와 코사인 비교
4. 유사도 기준 이상이면 알림(높음 기준 이상 high, 아니면 mid). 같은 트랙은 사건마다 한 번만(DB 고유 제약)
5. 마지막 확정 지점에서 그 카메라까지 시간상 갈 수 있는지(B와 같은 방식)를 근거로 남긴다
6. 파일로 재생하는 카메라(시연용 실시간 영상·file://)는 출현 앞뒤 5초를 잘라 인물 박스와 함께 알림에 붙인다
   (동선에 확정하면 타임라인에서 재생). rtsp·http 스트림은 지난 장면을 갖고 있지 않아 스냅샷만 남는다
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
from pathlib import Path
from uuid import uuid4

from sqlalchemy import or_, select, update
from sqlalchemy.dialects.postgresql import insert

from app.config import get_settings
from app.db import session_scope
from app.media import abs_path, cut_clip, rel_path
from app.models import Camera, Case, Node, SystemSettings, WatchAlert, WatchCoverage
from app.search_algo import minutes

log = logging.getLogger("watch")
# 초당 8장: 4장이면 옆으로 빨리 걷는 사람이 장면 사이에 몸 폭만큼 움직여 추적기가 같은 사람으로 잇지 못하고
# (새 트랙이 확정되지 않음) 화면을 거의 다 지나갈 때쯤에야 잡혔다(6번 실시간 영상에서 8초 늦음)
SAMPLE_FPS = 8.0
# 트랙이 이만큼 보일 때마다 그사이 가장 잘 찍힌 장면으로 다시 평가(처음 몇 장이 흐릿해도 놓치지 않게).
# 3장째부터 2장(0.25초)마다, 약 10초(81장)까지 본다. 기준을 넘는 순간 바로 알린다.
# 알림은 트랙마다 한 번(watch_alerts_track_key)이라 기준을 넘은 뒤에는 더 보지 않는다.
EVAL_AT_FRAMES = tuple(range(3, 82, 2))
HEARTBEAT_TTL = 30
COVERAGE_EVERY_S = 10.0  # 감시 시간대 기록을 늘리는 간격
CLIP_PAD_S = 5.0  # 출현 앞뒤로 남길 영상(초)
COVERAGE_GAP_S = 20.0  # 이보다 오래 끊기면 새 구간(그 사이는 본 시간에서 빠진다)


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


def clip_range(hit_s: float, duration_s: float | None, pad_s: float = CLIP_PAD_S) -> tuple[float, float]:
    """출현 앞뒤 pad_s초. 영상 처음과 끝을 넘지 않는다."""
    end = hit_s + pad_s
    return max(0.0, hit_s - pad_s), min(end, duration_s) if duration_s else end


def clip_boxes(boxes: list[tuple], start_s: float, end_s: float) -> list[list[float]]:
    """영상 안 시각의 박스 → 잘라 낸 영상 기준 [초, x, y, w, h]."""
    return [[round(t - start_s, 3), *(round(float(v), 1) for v in box)] for t, *box in boxes if start_s <= t <= end_s]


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
    dist: dict[tuple[int, int], float] = field(default_factory=dict)  # (출발 노드, 카메라) → 유효 거리


def load_config() -> Config:
    from app.tracking_common import active_route_decisions, watch_threshold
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
        graph = load_graph(db)
        for case in db.scalars(select(Case).where(Case.status == "open", Case.watch_enabled, Case.query_status == "ready")).all():
            speeds = {p["person_type"]: p["max_speed_mps"] for p in settings.walking_speed_presets or []}
            route = active_route_decisions(db, case.id)
            last = route[-1] if route else None
            wc = WatchCase(case.id, [float(x) for x in case.query_embedding], watch_threshold(case),
                           float(speeds.get(case.person_type, 1.5)), last.camera_id if last else case.origin_node_id,
                           last.observed_end_at if last else case.last_seen_at)
            if wc.last_camera in graph.nodes:
                dist, _ = dijkstra(graph, wc.last_camera)
                for cam in cfg.cameras:
                    if cam in dist:
                        cfg.dist[(wc.last_camera, cam)] = dist[cam]
            cfg.cases.append(wc)
    return cfg


def save_alert(wc: WatchCase, camera_id: int, session_id, track_no: int, score: float, level: str, crop, cv2, high,
               cfg: Config, model_name: str, clip_lead_s: float | None = None) -> int | None:
    """알림을 저장하고 id를 돌려준다(이미 알린 트랙이면 None). clip_lead_s는 앞뒤 영상이 알림보다 몇 초 먼저 시작하는지."""
    now = datetime.now(timezone.utc)
    d = cfg.dist.get((wc.last_camera, camera_id))
    min_travel = None if d is None else d / wc.max_speed
    available = None if wc.last_time is None else (now - wc.last_time).total_seconds()
    reason = alert_reason(score, wc.threshold, model_name, min_travel_s=min_travel, available_s=available)
    path = abs_path(f"alerts/{wc.case_id}/{uuid4().hex}.jpg")
    path.parent.mkdir(parents=True, exist_ok=True)
    cv2.imwrite(str(path), crop)
    with session_scope() as db:
        alert_id = db.execute(insert(WatchAlert).values(
            case_id=wc.case_id, camera_id=camera_id, detected_at=now, score=round(score, 4), level=level,
            snapshot_path=rel_path(path), reason=reason, stream_session_id=session_id, stream_track_no=track_no,
            clip_started_at=None if clip_lead_s is None else now - timedelta(seconds=clip_lead_s),
        ).on_conflict_do_nothing(constraint="watch_alerts_track_key").returning(WatchAlert.id)).scalar_one_or_none()
        if alert_id is None:
            path.unlink(missing_ok=True)
        else:
            log.info("alert case=%s camera=%s score=%.3f level=%s", wc.case_id, camera_id, score, level)
    return alert_id


@dataclass
class PendingClip:
    """뒤쪽 5초가 지나기를 기다리는 출현 영상."""
    alert_id: int
    case_id: int
    track_no: int
    start_s: float
    end_s: float


def save_clip(clip: PendingClip, src: str, boxes: list[list[float]], size: tuple[int, int]) -> None:
    """출현 앞뒤를 잘라 알림에 붙인다. 실패하면 스냅샷만 남는다(감시는 계속)."""
    path = abs_path(f"alerts/{clip.case_id}/{uuid4().hex}.mp4")
    duration = round(clip.end_s - clip.start_s, 3)
    try:
        cut_clip(Path(src), path, clip.start_s, duration)
        with session_scope() as db:
            saved = db.execute(update(WatchAlert).where(WatchAlert.id == clip.alert_id).values(
                clip_path=rel_path(path), clip_duration_s=duration, clip_width=size[0], clip_height=size[1], clip_trajectory=boxes))
        if saved.rowcount == 0:  # 그사이 사건이 지워졌다
            path.unlink(missing_ok=True)
    except Exception:
        path.unlink(missing_ok=True)
        log.exception("출현 앞뒤 영상을 저장하지 못했어요(알림 %s)", clip.alert_id)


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
        self.boxes: dict[int, list[tuple]] = {}  # 트랙 → 최근 박스 (영상 안 초, x, y, w, h)
        self.clips: list[PendingClip] = []
        self.frame_size = (0, 0)
        self.duration_s = source.duration_s

    def heartbeat(self, status: str, reason: str | None = None, last_frame: datetime | None = None) -> None:
        self.seq += 1
        if status == "watching":
            self.record_coverage()
        payload = {"stream_session_id": str(self.session_id), "seq": self.seq, "status": status, "reason_code": reason,
                   "heartbeat_at": datetime.now(timezone.utc).isoformat(),
                   "last_frame_at": last_frame.isoformat() if last_frame else None}
        try:
            self.redis.set(f"watch:camera:{self.camera_id}", json.dumps(payload), ex=HEARTBEAT_TTL)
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

    def can_clip(self) -> bool:
        """지난 장면을 다시 읽을 수 있는 입력(파일)인가."""
        return not self.source().startswith(("rtsp", "http"))

    def remember_boxes(self, pos: float, items) -> None:
        """앞뒤 영상에 그릴 박스를 남긴다. 기다리는 영상이 없는 트랙은 최근 CLIP_PAD_S초만."""
        for no, box in items:
            self.boxes.setdefault(no, []).append((pos, *box))
        waiting = {c.track_no for c in self.clips}
        for no in [n for n in self.boxes if n not in waiting]:
            self.boxes[no] = [b for b in self.boxes[no] if b[0] >= pos - CLIP_PAD_S]
            if not self.boxes[no]:
                del self.boxes[no]

    def flush_clips(self, pos: float | None = None) -> None:
        """뒤쪽 시간이 다 지난 영상을 따로 도는 스레드에서 자른다. pos가 없으면 기다리던 것 모두(영상 끝·감시 종료)."""
        ready = [c for c in self.clips if pos is None or pos >= c.end_s]
        if not ready:
            return
        self.clips = [c for c in self.clips if c not in ready]
        jobs = [(c, clip_boxes(self.boxes.get(c.track_no, []), c.start_s, c.end_s)) for c in ready]
        src, size = self.source(), self.frame_size
        threading.Thread(target=lambda: [save_clip(c, src, b, size) for c, b in jobs], daemon=True,
                         name=f"clip-{self.camera_id}").start()

    def process(self, m: dict, frame, tracker_cfg, pos: float) -> None:
        """한 장(pos = 영상 안 초): 사람 추적 → 트랙마다 몇 장 본 뒤 한 번 Re-ID → 사건마다 비교해 알림."""
        cfg: Config = self.shared["config"]
        if not cfg.cases:
            return
        result = m["yolo"].track(frame, persist=True, tracker=str(tracker_cfg), classes=[0], conf=.25,
                                 device=m["device"], verbose=False)[0]
        if result.boxes is None or result.boxes.id is None:
            return
        h, w = frame.shape[:2]
        self.frame_size = (w, h)
        if self.can_clip():
            self.remember_boxes(pos, [(int(no), (x1, y1, x2 - x1, y2 - y1)) for no, (x1, y1, x2, y2) in zip(
                result.boxes.id.cpu().numpy(), result.boxes.xyxy.cpu().numpy())])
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
            if self.seen[no] not in EVAL_AT_FRAMES:
                continue
            if self.seen[no] == EVAL_AT_FRAMES[-1]:
                self.evaluated.add(no)
            crop = self.best.pop(no)[1]
            vector = [float(x) for x in m["encoder"].embed(crop)]
            alerted = False
            start_s, end_s = clip_range(pos, self.duration_s)
            for wc in cfg.cases:
                score = cosine(vector, wc.query)
                level = classify_level(score, wc.threshold, cfg.high)
                if level:
                    alert_id = save_alert(wc, self.camera_id, self.session_id, no, score, level, crop, m["cv2"], cfg.high, cfg,
                                          m["encoder"].model_id, clip_lead_s=pos - start_s if self.can_clip() else None)
                    if alert_id is not None and self.can_clip():
                        self.clips.append(PendingClip(alert_id, wc.case_id, no, start_s, end_s))
                    alerted = True
            if alerted and len(cfg.cases) == 1:
                self.evaluated.add(no)

    def run(self) -> None:
        m = self.models_factory()
        tracker_cfg = abs_path(f"watch/bytetrack-{self.camera_id}.yaml")
        tracker_cfg.parent.mkdir(parents=True, exist_ok=True)
        tracker_cfg.write_text(json.dumps(dict(tracker_type="bytetrack", track_high_thresh=.25, track_low_thresh=.1,
                                               new_track_thresh=.25, track_buffer=60, match_thresh=.8, fuse_score=True)))
        if self.src.live:
            self.run_live(m, tracker_cfg)
        else:
            self.run_stream(m, tracker_cfg)
        self.flush_clips()
        self.heartbeat("stopped")

    def run_stream(self, m: dict, tracker_cfg) -> None:
        cv2 = m["cv2"]
        while not self.stop_event.is_set():
            cap = cv2.VideoCapture(self.source())
            if not cap.isOpened():
                self.heartbeat("reconnecting", "STREAM_OPEN_FAILED")
                self.stop_event.wait(5)
                continue
            fps = cap.get(cv2.CAP_PROP_FPS) or 25.0
            step = max(1, round(fps / SAMPLE_FPS))
            if self.can_clip():
                self.duration_s = (cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0) / fps or None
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
                self.process(m, frame, tracker_cfg, (frame_no - 1) / fps)
                self.flush_clips((frame_no - 1) / fps)
            cap.release()
            self.flush_clips()
            if not self.source().startswith(("rtsp", "http")):
                # 반복 재생마다 새 세션(같은 트랙 번호 재사용 대비)
                self.session_id, self.evaluated, self.seen, self.best, self.boxes = uuid4(), set(), {}, {}, {}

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
                self.heartbeat("reconnecting", "STREAM_OPEN_FAILED")
                self.stop_event.wait(5)
                continue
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
                self.process(m, frame, tracker_cfg, pos)
                self.flush_clips(pos)
            cap.release()
            self.flush_clips()
            done = not self.stop_event.is_set()  # 영상을 끝까지 읽었다 → 반복하지 않는다


def main() -> None:
    import redis

    from app.analysis import load_models

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(message)s")
    r = redis.Redis.from_url(get_settings().redis_url)
    shared = {"config": Config()}
    runners: dict[int, CameraRunner] = {}
    pubsub = r.pubsub(ignore_subscribe_messages=True)
    pubsub.subscribe("watch.config_changed")
    while True:
        try:
            cfg = load_config()
        except Exception:
            log.exception("감시 설정을 읽지 못했어요")
            time.sleep(5)
            continue
        shared["config"] = cfg
        wanted = cfg.cameras if cfg.cases else {}
        for cam_id, src in wanted.items():
            runner = runners.get(cam_id)
            if runner is None or not runner.is_alive() or runner.src != src:  # 영상·시작 시각이 바뀌면 새로
                if runner:
                    runner.stop_event.set()
                runners[cam_id] = CameraRunner(cam_id, src, shared, load_models, r)
                runners[cam_id].start()
        for cam_id in list(runners):
            if cam_id not in wanted:
                runners.pop(cam_id).stop_event.set()
        pubsub.get_message(timeout=5.0)  # 변경 알림이 오면 바로, 아니면 5초마다


if __name__ == "__main__":
    main()
