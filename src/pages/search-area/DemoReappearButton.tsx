import { App, Button } from 'antd';
import { PlayCircleOutlined } from '@ant-design/icons';
import { DEMO_REAPPEAR } from '@/api/admin';
import type { CameraView } from '@/api/view';
import { useStartReappear } from '@/pages/search-area/useStartReappear';

/** 시연 도구(관리자): 감시를 켤 때 시작한 재등장 시나리오를 감시를 끄지 않고 처음부터 다시 시작한다 */
export function DemoReappearButton({ caseId, cameras }: { caseId: string; cameras: CameraView[] }) {
  const { modal } = App.useApp();
  const { ready, start, isPending } = useStartReappear(caseId, cameras);
  if (!ready) return null;

  return (
    <Button
      size="small"
      icon={<PlayCircleOutlined />}
      loading={isPending}
      onClick={() =>
        modal.confirm({
          title: '재등장 시나리오를 시작할까요?',
          content: `${DEMO_REAPPEAR.map((r) => `${r.label}은 ${r.afterPressS}초 뒤`).join(', ')}에 대상이 나타나게 실시간 영상을 맞춰요.`,
          okText: '시작',
          cancelText: '취소',
          onOk: () => start('reappear'),
        })
      }
    >
      재등장 시작
    </Button>
  );
}
