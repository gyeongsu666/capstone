import { App } from 'antd';
import dayjs from 'dayjs';
import { DEMO_REAPPEAR, DEMO_REAPPEAR_THRESHOLD, useScheduleDemoLive } from '@/api/admin';
import { isApiError } from '@/api/client';
import { useSetWatchThreshold, useWatch } from '@/api/search';
import type { CameraView } from '@/api/view';
import { useIsAdmin } from '@/stores/auth';

/**
 * 시연 재등장 시나리오 시작(관리자). 감시를 켤 때(watch: 안 찍힘 카메라까지 모두)와 재등장 시작 단추(reappear)가 함께 쓴다.
 * 재등장 카메라(DEMO_REAPPEAR)에서 정해진 초 뒤에 대상이 나타나도록 실시간 영상 시작 시각을 맞추고, 실시간 영상에서도
 * 알림이 오게 실시간 알림 기준을 낮춘다(동선 추적 후보 기준은 그대로). 이미 그보다 낮으면 건드리지 않는다.
 */
export function useStartReappear(caseId: string, cameras: CameraView[]) {
  const { message } = App.useApp();
  const isAdmin = useIsAdmin();
  const schedule = useScheduleDemoLive();
  const lower = useSetWatchThreshold(caseId);
  const { data: watch } = useWatch(caseId);
  const ready =
    isAdmin && DEMO_REAPPEAR.every((r) => cameras.some((c) => c.id === r.cameraId && c.liveVideo));

  // 기준 낮추기와 영상 시각 맞추기를 함께 보낸다(감시 워커는 5초 안에 둘 다 다시 읽는다)
  const start = async (mode: 'watch' | 'reappear') => {
    if (!isAdmin) return;
    try {
      await Promise.all([
        !ready || (watch && watch.threshold <= DEMO_REAPPEAR_THRESHOLD)
          ? undefined
          : lower.mutateAsync(DEMO_REAPPEAR_THRESHOLD),
        schedule.mutateAsync({ cameras, mode }),
      ]);
      if (!ready) return;
      const at = (s: number) => dayjs().add(s, 'second').format('HH:mm:ss');
      message.success(
        `실시간 영상을 시작했어요. ${DEMO_REAPPEAR.map((r) => `${r.label} ${at(r.afterPressS)}`).join(' → ')} 재등장 예정`,
        6,
      );
    } catch (e) {
      message.error(isApiError(e) ? e.detail : '재등장 시나리오를 시작하지 못했어요.');
    }
  };

  return { ready, start, isPending: schedule.isPending || lower.isPending };
}
