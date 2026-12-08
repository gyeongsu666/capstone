// 현재 위치 범위 재생 막대의 시점 나누기 및 확정 동선 순차 재생 프레임 생성
import type { LatLngView, RouteMapView, RouteView } from '@/api/view';

/** 재생 시점 수(+0분 포함, '지금' 제외). 앞은 촘촘하게, 뒤는 성기게 */
export const TIMELINE_STEPS = 12;
/** 예상 범위 한 시점을 보여 주는 시간(ms). 12시점 ≈ 6초 */
export const TIMELINE_STEP_MS = 500;
/** 확정 동선 한 프레임을 보여 주는 시간(ms, 1x 기준) */
export const ROUTE_FRAME_MS = 250;
/** 타임라인 재생 배속 선택지 */
export const PLAYBACK_SPEEDS = [0.5, 1, 2] as const;
export type PlaybackSpeed = (typeof PLAYBACK_SPEEDS)[number];

export interface RouteTimelineFrame {
  timeIso: string;
  /** 현재까지 그려진 확정 동선 경로선 */
  path: LatLngView[];
  /** 현재까지 표시할 확정 지점 목록 */
  stops: RouteMapView['stops'];
}

function appendUnique(target: LatLngView[], pts: LatLngView[]) {
  for (const pt of pts) {
    const prev = target[target.length - 1];
    if (!prev || prev.lat !== pt.lat || prev.lng !== pt.lng) {
      target.push(pt);
    }
  }
}

/** 경로선 pts의 처음부터 비율 ratio(0~1) 지점까지 거리를 보간해 잘라낸다 */
function slicePolyline(pts: LatLngView[], ratio: number): LatLngView[] {
  if (pts.length <= 1 || ratio <= 0) return pts.slice(0, 1);
  if (ratio >= 1) return pts;
  const segLens: number[] = [];
  let total = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const d = Math.hypot(pts[i + 1].lat - pts[i].lat, pts[i + 1].lng - pts[i].lng);
    segLens.push(d);
    total += d;
  }
  if (total <= 0) return pts.slice(0, 1);
  const target = total * ratio;
  const out: LatLngView[] = [pts[0]];
  let walked = 0;
  for (let i = 0; i < segLens.length; i++) {
    const d = segLens[i];
    if (walked + d >= target) {
      const t = d > 0 ? (target - walked) / d : 0;
      out.push({
        lat: pts[i].lat + (pts[i + 1].lat - pts[i].lat) * t,
        lng: pts[i].lng + (pts[i + 1].lng - pts[i].lng) * t,
      });
      break;
    }
    walked += d;
    out.push(pts[i + 1]);
  }
  return out;
}

/**
 * 확정 동선(2개 이상 확정 장면)을 1번 지점부터 마지막 확정 지점까지
 * 구간별로 부드럽게 그려지는 타임라인 프레임 배열로 변환한다.
 */
export function buildRouteFrames(
  route: RouteView | undefined,
  routeMap: RouteMapView,
): RouteTimelineFrame[] {
  if (!route) return [];
  const confirmedScenes = route.scenes.filter((s) => s.status === 'confirmed');
  const confirmedStops = routeMap.stops.filter((s) => s.status === 'confirmed');
  if (confirmedScenes.length < 2 || confirmedStops.length < 2) return [];

  const segPaths = route.segmentPaths ?? [];
  const count = Math.min(confirmedScenes.length, confirmedStops.length);
  const segments = count - 1;
  // 전체 동선이 1x 기준 약 4~6초에 걸쳐 부드럽게 그려지도록 구간별 분할 수를 계산한다
  const substeps = Math.max(4, Math.min(16, Math.round(22 / segments)));
  const frames: RouteTimelineFrame[] = [];

  // 0번 프레임: 첫 번째 확정 지점 표시
  frames.push({
    timeIso: confirmedScenes[0].scene.startAt,
    path: [],
    stops: confirmedStops.slice(0, 1),
  });

  const accPath: LatLngView[] = [];
  for (let i = 0; i < segments; i++) {
    const segPts =
      segPaths[i] && segPaths[i].length >= 2
        ? segPaths[i]
        : [confirmedStops[i].location, confirmedStops[i + 1].location];
    const t0 = new Date(confirmedScenes[i].scene.startAt).getTime();
    const t1 = new Date(confirmedScenes[i + 1].scene.startAt).getTime();

    for (let s = 1; s <= substeps; s++) {
      const ratio = s / substeps;
      const framePath = [...accPath];
      appendUnique(framePath, slicePolyline(segPts, ratio));
      const interpMs = Number.isFinite(t0) && Number.isFinite(t1) ? t0 + (t1 - t0) * ratio : t1;
      frames.push({
        timeIso: new Date(interpMs).toISOString(),
        path: framePath,
        stops: confirmedStops.slice(0, s === substeps ? i + 2 : i + 1),
      });
    }
    appendUnique(accPath, segPts);
  }
  return frames;
}

/**
 * 기준 시각 → 끝 시각 사이 시점들(ISO). i/n을 1.7제곱해 앞쪽을 촘촘하게 나누고,
 * 마지막 '지금'(endMs)은 liveArea가 그대로 담당하므로 steps는 [0..n-1]까지만 생성한다.
 * 같은 기준·끝이면 같은 값이 나와서 한 번 받은 범위를 다시 요청하지 않는다.
 */
export function timelineSteps(basisIso: string, endMs: number, n = TIMELINE_STEPS): string[] {
  const start = new Date(basisIso).getTime();
  const span = Math.max(0, endMs - start);
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const f = Math.pow(i / n, 1.7);
    const raw = Math.round((start + f * span) / 1000) * 1000;
    const clamped = Math.min(endMs, Math.max(start, raw));
    out.push(new Date(clamped).toISOString());
  }
  return out;
}
