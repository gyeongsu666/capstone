import { App, Button, List, Typography } from 'antd';
import { FieldTimeOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { useAlignDemoTimes, useScheduleDemoLive } from '@/api/admin';
import { useCameras } from '@/api/map';
import { isApiError } from '@/api/client';

type Moved = { camera: string; startsAt: string }[];

function ResultBody({ moved, live }: { moved: Moved; live: string | null }) {
  return (
    <>
      <List
        size="small"
        style={{ marginTop: 8 }}
        dataSource={moved}
        renderItem={(m) => (
          <List.Item style={{ paddingInline: 0 }}>
            <span style={{ fontWeight: 600 }}>{m.camera}</span>
            <span className="num">{dayjs(m.startsAt).format('MM/DD HH:mm:ss')}</span>
          </List.Item>
        )}
      />
      {live && (
        <Typography.Text type="danger" style={{ fontSize: 12 }}>
          실시간 영상: {live}
        </Typography.Text>
      )}
    </>
  );
}

/**
 * 시연 직전에 누르는 시연 도구. 녹화 영상 시각을 지금 기준으로 옮긴다(카메라 사이 간격 유지).
 * 서버 설정 DEMO_TOOLS_ENABLED=true일 때만 동작한다.
 */
export function DemoAlignButton() {
  const { modal, message } = App.useApp();
  const align = useAlignDemoTimes();
  const scheduleLive = useScheduleDemoLive();
  const { data: cameras = [] } = useCameras();

  const run = () =>
    align.mutate(60, {
      onSuccess: async (r) => {
        // 실시간 영상은 모두 미뤄 둔다(안 찍힘 카메라는 감시를 켤 때, 재등장 카메라는 수색 화면 버튼으로 시작)
        let live: string | null = null;
        try {
          await scheduleLive.mutateAsync({ cameras, mode: 'align' });
        } catch (e) {
          live = isApiError(e) ? `맞추지 못했어요: ${e.detail}` : '맞추지 못했어요.';
        }
        modal.success({
          title: '시연 시각을 맞췄어요',
          width: 360,
          content: <ResultBody moved={r.moved} live={live} />,
        });
      },
      onError: (e) =>
        message.error(
          isApiError(e, 'DEMO_TOOLS_DISABLED')
            ? '시연 도구가 꺼져 있어요. 서버 설정 DEMO_TOOLS_ENABLED=true일 때만 쓸 수 있어요.'
            : isApiError(e)
              ? e.detail
              : '시연 시각을 맞추지 못했어요.',
        ),
    });

  return (
    <Button
      icon={<FieldTimeOutlined />}
      loading={align.isPending || scheduleLive.isPending}
      onClick={() =>
        modal.confirm({
          title: '시연 시각을 지금 기준으로 맞출까요?',
          okText: '맞추기',
          cancelText: '취소',
          content:
            '녹화 영상을 지금 기준으로 옮겨요(카메라 사이 간격은 그대로). 시연용 기능이에요.',
          onOk: run,
        })
      }
    >
      시연 시각 맞추기
    </Button>
  );
}
