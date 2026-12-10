import { App, Button } from 'antd';
import { PlayCircleOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { DEMO_REAPPEAR, DEMO_REAPPEAR_THRESHOLD, useScheduleDemoLive } from '@/api/admin';
import { isApiError } from '@/api/client';
import { useSetWatchThreshold, useWatch } from '@/api/search';
import type { CameraView } from '@/api/view';
import { useIsAdmin } from '@/stores/auth';

/**
 * 시연 도구(관리자): 누르면 재등장 카메라(DEMO_REAPPEAR)에서 누른 뒤 정해진 초에 대상이 나타나도록
 * 실시간 영상 시작 시각을 맞추고, 실시간 영상에서도 알림이 오게 실시간 알림 기준을 낮춘다
 * (동선 추적 후보 기준은 그대로). 이미 그보다 낮게 정해 두었으면 건드리지 않는다.
 */
export function DemoReappearButton({ caseId, cameras }: { caseId: string; cameras: CameraView[] }) {
  const { modal, message } = App.useApp();
  const isAdmin = useIsAdmin();
  const schedule = useScheduleDemoLive();
  const lower = useSetWatchThreshold(caseId);
  const { data: watch } = useWatch(caseId);
  const ready = DEMO_REAPPEAR.every((r) =>
    cameras.some((c) => c.name === r.cameraName && c.liveVideo),
  );
  if (!isAdmin || !ready) return null;

  // 기준 낮추기와 영상 시각 맞추기를 함께 보낸다(감시 워커는 5초 안에 둘 다 다시 읽는다)
  const run = () =>
    Promise.all([
      watch && watch.threshold <= DEMO_REAPPEAR_THRESHOLD
        ? Promise.resolve()
        : lower.mutateAsync(DEMO_REAPPEAR_THRESHOLD),
      schedule.mutateAsync({ cameras, mode: 'reappear' }),
    ])
      .then(() => {
        const at = (s: number) => dayjs().add(s, 'second').format('HH:mm:ss');
        message.success(
          `실시간 영상을 시작했어요. ${DEMO_REAPPEAR.map((r) => `${r.cameraName}번 ${at(r.afterPressS)}`).join(' → ')} 재등장 예정`,
          6,
        );
      })
      .catch((e: unknown) =>
        message.error(isApiError(e) ? e.detail : '재등장 시나리오를 시작하지 못했어요.'),
      );

  return (
    <Button
      size="small"
      icon={<PlayCircleOutlined />}
      loading={schedule.isPending || lower.isPending}
      onClick={() =>
        modal.confirm({
          title: '재등장 시나리오를 시작할까요?',
          content: `${DEMO_REAPPEAR.map((r) => `${r.cameraName}번은 ${r.afterPressS}초 뒤`).join(', ')}에 대상이 나타나게 실시간 영상을 맞춰요.`,
          okText: '시작',
          cancelText: '취소',
          onOk: run,
        })
      }
    >
      재등장 시작
    </Button>
  );
}
