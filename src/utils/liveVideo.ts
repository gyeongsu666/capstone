import dayjs from 'dayjs';
import type { LiveVideoView } from '@/api/view';

/** m:ss */
export const clock = (s: number) => {
  const t = Math.max(0, Math.floor(s));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
};

/** 시연용 실시간 영상의 지금 상태: 시작 전 / 재생 중 / 끝남. offset은 시작 시각부터 지난 초(음수면 시작 전) */
export function livePhase(v: LiveVideoView, now: number) {
  const offset = (now - dayjs(v.startsAt).valueOf()) / 1000;
  if (offset < 0) return { phase: 'waiting' as const, offset };
  if (offset >= v.durationS) return { phase: 'ended' as const, offset };
  return { phase: 'live' as const, offset };
}
