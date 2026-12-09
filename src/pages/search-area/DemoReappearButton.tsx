import { App, Button } from 'antd';
import { PlayCircleOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { DEMO_REAPPEAR, useScheduleDemoLive } from '@/api/admin';
import { isApiError } from '@/api/client';
import type { CameraView } from '@/api/view';
import { useIsAdmin } from '@/stores/auth';

/**
 * 시연 도구(관리자): 누르면 안 찍힘 카메라 실시간 영상은 지금 시작하고,
 * 재등장 카메라(DEMO_REAPPEAR)는 누른 뒤 정해진 초에 대상이 나타나도록 시작 시각을 맞춘다.
 */
export function DemoReappearButton({ cameras }: { cameras: CameraView[] }) {
  const { modal, message } = App.useApp();
  const isAdmin = useIsAdmin();
  const schedule = useScheduleDemoLive();
  const ready = DEMO_REAPPEAR.every((r) =>
    cameras.some((c) => c.name === r.cameraName && c.liveVideo),
  );
  if (!isAdmin || !ready) return null;

  const run = () =>
    schedule.mutate(
      { cameras, mode: 'reappear' },
      {
        onSuccess: () => {
          const at = (s: number) => dayjs().add(s, 'second').format('HH:mm:ss');
          message.success(
            `실시간 영상을 시작했어요. ${DEMO_REAPPEAR.map((r) => `${r.cameraName}번 ${at(r.afterPressS)}`).join(' → ')} 재등장 예정`,
            6,
          );
        },
        onError: (e) =>
          message.error(isApiError(e) ? e.detail : '실시간 영상 시작 시각을 바꾸지 못했어요.'),
      },
    );

  return (
    <Button
      size="small"
      icon={<PlayCircleOutlined />}
      loading={schedule.isPending}
      onClick={() =>
        modal.confirm({
          title: '재등장 시나리오를 시작할까요?',
          content: `안 찍힘 카메라 실시간 영상을 지금부터 다시 재생하고, ${DEMO_REAPPEAR.map((r) => `${r.cameraName}번은 ${r.afterPressS}초 뒤`).join(', ')}에 대상이 나타나게 맞춰요. 시연용 기능이에요.`,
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
