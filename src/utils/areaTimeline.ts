// 현재 위치 범위 재생 막대의 시점 나누기

/** 재생 시점 수(+0분 포함, '지금' 제외). 앞은 촘촘하게, 뒤는 성기게 */
export const TIMELINE_STEPS = 12;
/** 한 시점을 보여 주는 시간(ms). 12시점 ≈ 6초 */
export const TIMELINE_STEP_MS = 500;

/**
 * 기준 시각 → 끝 시각 사이 시점들(ISO). i/(n-1)를 1.7제곱해 앞쪽을 촘촘하게 나눈다.
 * 같은 기준·끝이면 같은 값이 나와서 한 번 받은 범위를 다시 요청하지 않는다.
 */
export function timelineSteps(basisIso: string, endMs: number, n = TIMELINE_STEPS): string[] {
  const start = new Date(basisIso).getTime();
  const span = Math.max(0, endMs - start);
  const denom = Math.max(1, n - 1);
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const f = Math.pow(i / denom, 1.7);
    out.push(new Date(Math.round((start + f * span) / 1000) * 1000).toISOString());
  }
  return out;
}
