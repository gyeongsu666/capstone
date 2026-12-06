import type { BoxView, TrackPointView } from '@/api/view';

/**
 * 재생 시각의 인물 박스(track은 시간순). 두 점 사이는 이어서 그리고, 구간 밖이면 없음.
 * 점 사이가 2초 넘게 비면(그 사이 사람이 안 보였음) 가까운 점만 잠깐 보여준다.
 */
export function boxAt(track: TrackPointView[], t: number): BoxView | null {
  if (track.length === 0) return null;
  const first = track[0];
  const last = track[track.length - 1];
  if (t < first.t - 0.3 || t > last.t + 0.3) return null;
  if (t <= first.t) return first;
  if (t >= last.t) return last;
  let lo = 0;
  let hi = track.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (track[mid].t <= t) lo = mid;
    else hi = mid;
  }
  const a = track[lo];
  const b = track[hi];
  if (b.t - a.t > 2) {
    if (t - a.t <= 0.5) return a;
    if (b.t - t <= 0.5) return b;
    return null;
  }
  const k = (t - a.t) / (b.t - a.t);
  return {
    x: a.x + (b.x - a.x) * k,
    y: a.y + (b.y - a.y) * k,
    w: a.w + (b.w - a.w) * k,
    h: a.h + (b.h - a.h) * k,
  };
}
