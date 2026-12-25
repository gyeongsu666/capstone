"""확정 동선 내려받기(CPU 워커, default 대기열): 사건 하나의 결과를 ZIP 하나로 묶는다.

보고서.pdf                     사건 정보, 동선 그림, 장면 목록(사람이 읽고 인쇄하는 문서)
동선.csv                       장면마다 한 줄(엑셀에서 한글이 깨지지 않게 UTF-8 BOM)
영상/01_<카메라>_<시각>.mp4      장면 앞뒤 5초, 인물 박스를 영상에 그려 넣음(H.264)

동선에 들어 있는 장면만 담는다(번복·재확인 필요 제외). 영상을 만들 수 없는 장면은 표에만 남긴다.
ZIP에는 개인 영상이 들어 있어 EXPORT_TTL이 지난 파일은 다음 내려받기 때 지운다.
"""
import csv
import io
import logging
import math
import re
import subprocess
import tempfile
import time
import zipfile
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import UUID

from PIL import Image, ImageDraw, ImageFont
from sqlalchemy import select, update

from app.auth import utcnow
from app.db import session_scope
from app.media import abs_path
from app.models import Case, SearchCandidate, Task, Tracklet, User, Video, WatchAlert

log = logging.getLogger("export")
KST = timezone(timedelta(hours=9))
EXPORT_TTL_S = 3600
ASSETS = Path(__file__).with_name("assets")
CSV_COLUMNS = ["순서", "카메라", "위도", "경도", "출현 시작", "출현 끝", "유사도", "구분", "확인한 사람", "확인 시각", "영상 파일"]


# ---------------------------------------------------------------- 담을 내용
@dataclass
class Clip:
    """잘라 낼 구간과 박스. 시각은 모두 원본 영상 안 초."""
    src: Path
    start_s: float
    end_s: float
    boxes: list[list[float]]  # [초, x, y, w, h]
    size: tuple[int, int] | None  # 박스 픽셀의 기준 크기


@dataclass
class ExportScene:
    order: int
    camera: str
    lat: float
    lon: float
    start_at: datetime
    end_at: datetime
    similarity: float | None
    live: bool
    decided_by: str
    decided_at: datetime
    image: Path | None
    clip: Clip | None
    video_name: str = ""  # 영상을 실제로 만든 장면만


@dataclass
class ExportData:
    case_id: int
    title: str
    person: str
    description: str
    last_seen_at: datetime
    last_seen_place: str
    made_by: str
    made_at: datetime
    scenes: list[ExportScene] = field(default_factory=list)
    # 장면 사이: (선 좌표 [(경도, 위도)], 거리 m, 예상 시간 초)
    legs: list[tuple[list[tuple[float, float]], float | None, float | None]] = field(default_factory=list)


PERSON_TYPES = {"adult": "성인", "child": "어린이", "elderly": "고령자", "other": "기타"}


def export_path(case_id: int, task_id) -> str:
    return f"exports/{case_id}/{task_id}.zip"


def collect(db, case: Case, made_by: str) -> ExportData:
    from app.routers.search import _camera_nodes, route_segments
    from app.tracking_common import active_route_decisions
    from app.video_view import clip_window

    decisions = active_route_decisions(db, case.id)
    nodes = _camera_nodes(db, {d.camera_id for d in decisions})
    users = {u.id: u.display_name for u in db.scalars(select(User).where(User.id.in_({d.decided_by for d in decisions}))).all()}
    age = f" · {case.person_age}세" if case.person_age is not None else ""
    data = ExportData(case.id, case.title, f"{case.person_name} ({PERSON_TYPES.get(case.person_type, '기타')}{age})",
                      case.appearance or case.description, case.last_seen_at, case.last_seen_place_name or "", made_by, utcnow())
    for i, d in enumerate(decisions, 1):
        name, loc = nodes[d.camera_id]
        lon, lat = loc["coordinates"][:2]
        similarity, image, clip = None, None, None
        if d.source_type == "tracklet":
            t = db.get(Tracklet, d.tracklet_id)
            video = db.get(Video, t.video_id)
            image = abs_path(t.thumbnail_path)
            if d.search_id:
                similarity = db.scalar(select(SearchCandidate.similarity).where(
                    SearchCandidate.search_id == d.search_id, SearchCandidate.tracklet_id == t.id))
            if video.playback_path and video.lifecycle == "active":
                start, end = clip_window(video, t.start_at, t.end_at)
                size = (video.width_px, video.height_px) if video.width_px and video.height_px else None
                clip = Clip(abs_path(video.playback_path), start, end, [p for p in t.trajectory if len(p) >= 5], size)
        else:
            a = db.get(WatchAlert, d.alert_id)
            image, similarity = abs_path(a.snapshot_path), a.score
            if a.clip_path:
                size = (a.clip_width, a.clip_height) if a.clip_width and a.clip_height else None
                clip = Clip(abs_path(a.clip_path), 0.0, a.clip_duration_s, a.clip_trajectory, size)
        data.scenes.append(ExportScene(i, name, lat, lon, d.observed_at, d.observed_end_at, similarity, d.source_type == "alert",
                                       users.get(d.decided_by, ""), d.decided_at, image, clip))
    for seg in route_segments(db, case, decisions):
        coords = [tuple(p[:2]) for p in seg["geometry"]["coordinates"]] if seg["geometry"] else []
        data.legs.append((coords, seg["distance_m"], seg["estimated_duration_s"]))
    return data


# ---------------------------------------------------------------- 이름·표
def video_file_name(s: ExportScene) -> str:
    """윈도우에서 못 쓰는 글자와 공백을 뺀 파일 이름. 예: 01_C4_자연과학대학_20261216-144539.mp4"""
    camera = re.sub(r'[\\/:*?"<>|\x00-\x1f\s]+', "_", s.camera).strip("._")[:60] or "camera"
    return f"{s.order:02d}_{camera}_{s.start_at.astimezone(KST):%Y%m%d-%H%M%S}.mp4"


def cell(value: str) -> str:
    """엑셀이 수식으로 읽지 않게 =, +, -, @로 시작하는 글자 앞에 작은따옴표를 붙인다."""
    return "'" + value if value[:1] in ("=", "+", "-", "@", "\t", "\r") else value


def kst(t: datetime, fmt: str = "%Y-%m-%d %H:%M:%S") -> str:
    return t.astimezone(KST).strftime(fmt)


def route_csv(data: ExportData) -> bytes:
    out = io.StringIO(newline="")
    w = csv.writer(out)
    w.writerow(CSV_COLUMNS)
    for s in data.scenes:
        w.writerow([s.order, cell(s.camera), f"{s.lat:.6f}", f"{s.lon:.6f}", kst(s.start_at), kst(s.end_at),
                    "" if s.similarity is None else f"{s.similarity:.2f}", "실시간" if s.live else "녹화 영상",
                    cell(s.decided_by), kst(s.decided_at), s.video_name])
    return out.getvalue().encode("utf-8-sig")


# ---------------------------------------------------------------- 영상
def box_at(boxes: list[list[float]], t: float) -> tuple[float, float, float, float] | None:
    """영상 시각 t의 박스. 두 점 사이는 이어 그리고, 2초 넘게 비면 가까운 점만 잠깐(화면 재생기와 같은 규칙)."""
    if not boxes or t < boxes[0][0] - 0.3 or t > boxes[-1][0] + 0.3:
        return None
    if t <= boxes[0][0]:
        return tuple(boxes[0][1:5])
    if t >= boxes[-1][0]:
        return tuple(boxes[-1][1:5])
    i = next(i for i, b in enumerate(boxes) if b[0] > t)
    a, b = boxes[i - 1], boxes[i]
    if b[0] - a[0] > 2:
        return tuple(a[1:5]) if t - a[0] <= 0.5 else tuple(b[1:5]) if b[0] - t <= 0.5 else None
    k = (t - a[0]) / (b[0] - a[0])
    return tuple(a[j] + (b[j] - a[j]) * k for j in range(1, 5))


def write_clip(clip: Clip, dst: Path) -> None:
    """구간을 읽어 인물 박스를 그려 넣은 MP4를 만든다."""
    import cv2  # 워커 이미지에만 있다

    cap = cv2.VideoCapture(str(clip.src))
    proc = None
    try:
        w, h = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)), int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
        fps = cap.get(cv2.CAP_PROP_FPS)
        if not cap.isOpened() or w <= 0 or h <= 0:
            raise ValueError("영상을 열 수 없음")
        fps = fps if 1 <= fps <= 120 else 30.0
        sx, sy = (w / clip.size[0], h / clip.size[1]) if clip.size else (1.0, 1.0)
        cap.set(cv2.CAP_PROP_POS_MSEC, clip.start_s * 1000)
        proc = subprocess.Popen(
            ["ffmpeg", "-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{w}x{h}", "-r", f"{fps:.4f}", "-i", "-",
             "-vf", "crop=trunc(iw/2)*2:trunc(ih/2)*2", "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p",
             "-movflags", "+faststart", str(dst)], stdin=subprocess.PIPE, stderr=subprocess.DEVNULL)
        written, line = 0, max(2, round(h / 360))
        while True:
            pos = cap.get(cv2.CAP_PROP_POS_MSEC) / 1000
            ok, frame = cap.read()
            if not ok or pos > clip.end_s:
                break
            box = box_at(clip.boxes, pos)
            if box:
                x, y, bw, bh = box
                p1, p2 = (round(x * sx), round(y * sy)), (round((x + bw) * sx), round((y + bh) * sy))
                cv2.rectangle(frame, p1, p2, (0, 0, 0), line + 2)
                cv2.rectangle(frame, p1, p2, (21, 204, 250), line)  # 화면과 같은 노란색(BGR)
            # 장면 간격이 고르지 않은 영상도 시간이 맞게 장면을 되풀이하거나 건너뛴다
            for _ in range(max(0, round((pos - clip.start_s) * fps) + 1 - written)):
                proc.stdin.write(frame.tobytes())
                written += 1
        proc.stdin.close()
        if proc.wait(timeout=120) != 0 or written == 0:
            raise ValueError("영상을 만들지 못함")
    except BaseException:
        if proc is not None and proc.poll() is None:
            proc.kill()
            proc.wait()
        dst.unlink(missing_ok=True)
        raise
    finally:
        cap.release()


# ---------------------------------------------------------------- 보고서(PDF)
DPI = 200
PAGE_W, PAGE_H, MARGIN = 1654, 2339, 120  # A4
INK, MUTED, RULE, GREEN, PAPER = "#1f2937", "#6b7280", "#d1d5db", "#16a34a", "#f3f5f8"


def font(size: int, bold: bool = False) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(str(ASSETS / f"Pretendard-{'Bold' if bold else 'Regular'}.ttf"), size)


def fit(draw: ImageDraw.ImageDraw, text: str, f, width: int) -> str:
    """한 줄에 들어가게 자르고 …을 붙인다."""
    text = " ".join(text.split())
    if draw.textlength(text, font=f) <= width:
        return text
    while text and draw.textlength(text + "…", font=f) > width:
        text = text[:-1]
    return text + "…"


def leg_text(distance_m: float | None, duration_s: float | None) -> str:
    if distance_m is None:
        return "이동 경로를 알 수 없음"
    if distance_m == 0:
        return "같은 카메라"
    return f"도보 약 {distance_m:,.0f}m · 약 {max(1, round((duration_s or 0) / 60))}분 거리(추정)"


def draw_route(img: Image.Image, data: ExportData, box: tuple[int, int, int, int]) -> None:
    """동선 그림: 카메라 위치와 도보 경로를 실제 방향·비율로. 바탕 지도는 없다."""
    d = ImageDraw.Draw(img)
    x0, y0, x1, y1 = box
    d.rounded_rectangle(box, 16, fill=PAPER)
    pts = [(s.lon, s.lat) for s in data.scenes] + [p for leg in data.legs for p in leg[0]]
    lat0 = sum(p[1] for p in pts) / len(pts)
    to_m = lambda p: (p[0] * 111_320 * math.cos(math.radians(lat0)), p[1] * 110_540)  # noqa: E731
    ms = [to_m(p) for p in pts]
    min_x, max_x, min_y, max_y = min(p[0] for p in ms), max(p[0] for p in ms), min(p[1] for p in ms), max(p[1] for p in ms)
    pad = 110
    scale = min((x1 - x0 - 2 * pad) / max(max_x - min_x, 40), (y1 - y0 - 2 * pad) / max(max_y - min_y, 40))
    cx, cy = (min_x + max_x) / 2, (min_y + max_y) / 2

    def at(p):
        mx, my = to_m(p)
        return (x0 + x1) / 2 + (mx - cx) * scale, (y0 + y1) / 2 - (my - cy) * scale

    for i, (coords, _, _) in enumerate(data.legs):
        a, b = data.scenes[i], data.scenes[i + 1]
        if len(coords) >= 2:
            d.line([at(p) for p in coords], fill=GREEN, width=8, joint="curve")
        elif (a.lon, a.lat) != (b.lon, b.lat):  # 경로를 모르면 점선
            (ax, ay), (bx, by) = at((a.lon, a.lat)), at((b.lon, b.lat))
            n = max(1, int(math.hypot(bx - ax, by - ay) // 24))
            for k in range(n):
                d.line([(ax + (bx - ax) * k / n, ay + (by - ay) * k / n),
                        (ax + (bx - ax) * (k + .5) / n, ay + (by - ay) * (k + .5) / n)], fill=MUTED, width=5)
    places: dict[tuple[float, float], list[ExportScene]] = {}
    for s in data.scenes:
        places.setdefault((s.lon, s.lat), []).append(s)
    f_no, f_name = font(26, True), font(26)
    for p, scenes in places.items():
        x, y = at(p)
        label = ", ".join(str(s.order) for s in scenes)
        half = max(26, d.textlength(label, font=f_no) / 2 + 16)
        d.rounded_rectangle((x - half, y - 26, x + half, y + 26), 26, fill=GREEN, outline="white", width=4)
        d.text((x, y), label, font=f_no, fill="white", anchor="mm")
        name = fit(d, scenes[0].camera, f_name, 380)
        tw = d.textlength(name, font=f_name)
        left = x + half + 10 + tw > x1 - 10
        d.text((x - half - 10, y) if left else (x + half + 10, y), name, font=f_name, fill=INK, anchor="rm" if left else "lm",
               stroke_width=4, stroke_fill=PAPER)
    # 축척과 북쪽
    bar = next((m for m in (1000, 500, 200, 100, 50, 20, 10) if m * scale <= 260), 10)
    d.line((x0 + 30, y1 - 34, x0 + 30 + bar * scale, y1 - 34), fill=INK, width=5)
    d.text((x0 + 42 + bar * scale, y1 - 34), f"{bar}m", font=font(24), fill=INK, anchor="lm")
    d.polygon([(x1 - 50, y0 + 26), (x1 - 64, y0 + 62), (x1 - 36, y0 + 62)], fill=INK)
    d.text((x1 - 50, y0 + 84), "북", font=font(24), fill=INK, anchor="mm")


def report_pages(data: ExportData) -> list[Image.Image]:
    pages: list[Image.Image] = []

    def new_page() -> ImageDraw.ImageDraw:
        pages.append(Image.new("RGB", (PAGE_W, PAGE_H), "white"))
        return ImageDraw.Draw(pages[-1])

    d = new_page()
    right, width = PAGE_W - MARGIN, PAGE_W - 2 * MARGIN
    d.text((MARGIN, 110), "실종자 동선 보고서", font=font(60, True), fill=INK)
    d.text((MARGIN, 196), fit(d, f"사건 #{data.case_id} {data.title}", font(34), width), font=font(34), fill=MUTED)
    y = 276
    first, last = data.scenes[0], data.scenes[-1]
    rows = [("실종자", data.person), ("인상착의", data.description or "-"),
            ("최초 목격", f"{kst(data.last_seen_at, '%Y-%m-%d %H:%M')}  {data.last_seen_place}"),
            ("확정 장면", f"{len(data.scenes)}개  ({kst(first.start_at, '%Y-%m-%d %H:%M')} ~ {kst(last.end_at, '%Y-%m-%d %H:%M')})"),
            ("마지막 위치", f"{last.camera}  {kst(last.end_at)}")]
    for k, v in rows:
        d.line((MARGIN, y, right, y), fill=RULE, width=2)
        d.text((MARGIN + 10, y + 29), k, font=font(28), fill=MUTED, anchor="lm")
        d.text((MARGIN + 210, y + 29), fit(d, v, font(28), width - 220), font=font(28), fill=INK, anchor="lm")
        y += 58
    d.line((MARGIN, y, right, y), fill=RULE, width=2)
    d.text((MARGIN, y + 40), "이동 경로", font=font(38, True), fill=INK)
    draw_route(pages[-1], data, (MARGIN, y + 104, right, y + 104 + 720))
    y += 104 + 720 + 14
    d.text((MARGIN, y), "초록 선은 카메라 사이의 도보 최단 경로로 그린 추정이에요. 실제로 걸은 길과 다를 수 있어요. 점선은 길을 모르는 구간이에요.", font=font(24), fill=MUTED)
    y += 74
    d.text((MARGIN, y), "확정 장면", font=font(38, True), fill=INK)
    y += 66
    row_h, leg_h = 190, 46
    for i, s in enumerate(data.scenes):
        if y + row_h > PAGE_H - 130:
            d, y = new_page(), 110
            if i:  # 앞쪽 마지막 장면에서 이어지는 이동
                d.text((MARGIN + 244, y), f"{data.scenes[i - 1].order}번에서 {leg_text(*data.legs[i - 1][1:])}", font=font(24), fill=MUTED)
                y += 60
        d.ellipse((MARGIN, y + 60, MARGIN + 52, y + 112), fill=GREEN)
        d.text((MARGIN + 26, y + 86), str(s.order), font=font(26, True), fill="white", anchor="mm")
        d.rounded_rectangle((MARGIN + 76, y + 6, MARGIN + 216, y + 166), 8, fill=PAPER)
        try:
            with Image.open(s.image) as im:
                im = im.convert("RGB")
                im.thumbnail((136, 156))
                pages[-1].paste(im, (MARGIN + 146 - im.width // 2, y + 86 - im.height // 2))
        except (OSError, AttributeError, ValueError):
            d.text((MARGIN + 146, y + 86), "사진 없음", font=font(22), fill=MUTED, anchor="mm")
        tx = MARGIN + 244
        d.text((tx, y + 14), fit(d, s.camera, font(32, True), 760), font=font(32, True), fill=INK)
        d.text((tx, y + 60), f"{kst(s.start_at)} ~ {kst(s.end_at, '%H:%M:%S')}", font=font(28), fill=INK)
        d.text((tx, y + 100), fit(d, f"{'실시간 감시' if s.live else '녹화 영상'} · {s.decided_by} 확인 ({kst(s.decided_at, '%m-%d %H:%M')})",
                                 font(24), 800), font=font(24), fill=MUTED)
        d.text((tx, y + 134), fit(d, s.video_name or "영상 파일 없음", font(24), 1000), font=font(24), fill=MUTED)
        if s.similarity is not None:
            d.text((right, y + 14), f"{s.similarity:.2f}", font=font(38, True), fill=INK, anchor="ra")
            d.text((right, y + 62), "유사도", font=font(24), fill=MUTED, anchor="ra")
        y += row_h
        if i < len(data.legs):
            if y + leg_h + row_h <= PAGE_H - 130:
                d.line((MARGIN + 26, y - 66, MARGIN + 26, y + leg_h + 48), fill=GREEN, width=5)
                d.text((tx, y - 6), leg_text(*data.legs[i][1:]), font=font(24), fill=MUTED)
            y += leg_h
    for n, page in enumerate(pages, 1):
        f = ImageDraw.Draw(page)
        f.line((MARGIN, PAGE_H - 100, right, PAGE_H - 100), fill=RULE, width=2)
        f.text((MARGIN, PAGE_H - 68), fit(f, f"LEFT · {kst(data.made_at, '%Y-%m-%d %H:%M')} {data.made_by} 내려받음", font(22), 1100),
               font=font(22), fill=MUTED, anchor="lm")
        f.text((right, PAGE_H - 68), f"{n} / {len(pages)}", font=font(22), fill=MUTED, anchor="rm")
    return pages


def report_pdf(data: ExportData) -> bytes:
    pages = report_pages(data)
    out = io.BytesIO()
    pages[0].save(out, "PDF", save_all=True, append_images=pages[1:], resolution=DPI, quality=90,
                  title=f"실종자 동선 보고서 - 사건 #{data.case_id}")
    return out.getvalue()


# ---------------------------------------------------------------- 묶기
def build_zip(data: ExportData, dst: Path, on_progress=lambda done, total: None) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    part = dst.with_name(dst.name + ".part")
    try:
        with tempfile.TemporaryDirectory(prefix="left-export-") as tmp, zipfile.ZipFile(part, "w", zipfile.ZIP_DEFLATED) as z:
            for i, s in enumerate(data.scenes):
                if s.clip is not None:
                    name, out = video_file_name(s), Path(tmp) / f"{s.order}.mp4"
                    try:
                        write_clip(s.clip, out)
                        z.write(out, f"영상/{name}", compress_type=zipfile.ZIP_STORED)  # 이미 압축된 파일
                        s.video_name = name
                    except Exception:  # 한 장면이 안 돼도 나머지는 담는다
                        log.exception("장면 영상을 만들지 못했어요(사건 %s, %s번째)", data.case_id, s.order)
                    finally:
                        out.unlink(missing_ok=True)
                on_progress(i + 1, len(data.scenes))
            z.writestr("동선.csv", route_csv(data))
            z.writestr("보고서.pdf", report_pdf(data))
        part.replace(dst)
    finally:
        part.unlink(missing_ok=True)


def sweep_old(now: float | None = None) -> None:
    """만든 지 EXPORT_TTL_S가 지난 ZIP(과 중단된 .part)을 지운다."""
    limit = (now or time.time()) - EXPORT_TTL_S
    for p in abs_path("exports").glob("*/*.zip*"):
        try:
            if p.stat().st_mtime < limit:
                p.unlink()
        except OSError:
            pass


def _set(task_id: UUID, **values) -> None:
    with session_scope() as db:
        db.execute(update(Task).where(Task.id == task_id).values(updated_at=utcnow(), heartbeat_at=utcnow(), **values))


def run_case_export(task_id: str, case_id: int) -> dict:
    tid = UUID(task_id)
    with session_scope() as db:
        task, case = db.get(Task, tid), db.get(Case, case_id)
        if task is None or case is None or task.status in ("done", "failed"):
            return {"skipped": True}
    try:
        with session_scope() as db:
            user = db.get(User, db.get(Task, tid).created_by)
            data = collect(db, db.get(Case, case_id), user.display_name if user else "")
        if not data.scenes:
            _set(tid, status="failed", stage="failed", error={"code": "ROUTE_EMPTY", "message": "확정한 장면이 없어요.", "retryable": False})
            return {"failed": "ROUTE_EMPTY"}
        _set(tid, status="running", stage="converting", progress=0)
        sweep_old()
        build_zip(data, abs_path(export_path(case_id, tid)), lambda done, total: _set(tid, progress=math.floor(95 * done / total)))
        _set(tid, status="done", stage="done", progress=100, result={"case_id": case_id})
        return {"case_id": case_id}
    except Exception:
        log.exception("내려받기 파일을 만들지 못했어요(사건 %s)", case_id)
        _set(tid, status="failed", stage="failed",
             error={"code": "EXPORT_FAILED", "message": "내려받기 파일을 만들지 못했어요. 잠시 후 다시 시도해 주세요.", "retryable": True})
        return {"failed": "EXPORT_FAILED"}
