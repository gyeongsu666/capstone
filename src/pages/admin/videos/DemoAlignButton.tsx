import { App, Button, Descriptions, Typography } from 'antd';
import { FieldTimeOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { DEMO_REAPPEAR, useAlignDemoTimes, useScheduleDemoLive } from '@/api/admin';
import { useCameras } from '@/api/map';
import { isApiError } from '@/api/client';
import type { DemoAlignView } from '@/api/view';

const full = (t: string) => dayjs(t).format('YYYY-MM-DD HH:mm:ss');

function shiftText(seconds: number) {
  const abs = Math.abs(seconds);
  const d = Math.floor(abs / 86400);
  const h = Math.floor((abs % 86400) / 3600);
  const m = Math.round((abs % 3600) / 60);
  const parts = [d && `${d}일`, h && `${h}시간`, `${m}분`].filter(Boolean).join(' ');
  return `${parts} ${seconds >= 0 ? '뒤로' : '앞으로'}`;
}

type LiveResult = { name: string; startsAt: string }[] | string;

function ResultBody({ r, live }: { r: DemoAlignView; live: LiveResult }) {
  return (
    <>
      <Descriptions size="small" column={1} bordered style={{ marginTop: 8 }}>
        <Descriptions.Item label="옮긴 시간">{shiftText(r.shiftSeconds)}</Descriptions.Item>
        <Descriptions.Item label="녹화 영상">
          {r.videoCount}개 · {full(r.earliestStart)} ~ {full(r.latestEnd)}
        </Descriptions.Item>
        <Descriptions.Item label="함께 옮긴 기록">
          판단 {r.decisionCount}건
          {r.caseIds.length ? ` · 사건 ${r.caseIds.map((c) => `#${c}`).join(', ')}` : ''}
        </Descriptions.Item>
        <Descriptions.Item label="실시간 영상">
          {typeof live === 'string'
            ? live
            : live.length
              ? live
                  .map(
                    (l) =>
                      `${l.name} ${DEMO_REAPPEAR.some((r) => r.cameraName === l.name) ? '재등장 버튼 대기' : '감시 켤 때 시작'}`,
                  )
                  .join(' · ')
              : '없음'}
        </Descriptions.Item>
      </Descriptions>
      <Typography.Paragraph style={{ marginTop: 12, marginBottom: 0 }}>
        새 사건의 마지막 목격 시각은{' '}
        <Typography.Text
          strong
          copyable={{ text: dayjs(r.suggestedLastSeenAt).format('YYYY-MM-DD HH:mm') }}
        >
          {dayjs(r.suggestedLastSeenAt).format('YYYY-MM-DD HH:mm')}
        </Typography.Text>
        으로 넣으면 돼요(가장 이른 영상 시작).
      </Typography.Paragraph>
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
        let live: LiveResult;
        try {
          live = await scheduleLive.mutateAsync({ cameras, mode: 'align' });
        } catch (e) {
          live = isApiError(e) ? `맞추지 못했어요: ${e.detail}` : '맞추지 못했어요.';
        }
        modal.success({
          title: '시연 시각을 맞췄어요',
          width: 520,
          content: <ResultBody r={r} live={live} />,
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
          width: 520,
          okText: '맞추기',
          cancelText: '취소',
          content: (
            <Typography.Paragraph style={{ marginBottom: 0 }}>
              녹화 영상을 모두 같은 만큼 옮겨, 가장 늦게 끝나는 영상이 1분 전에 끝나게 해요. 카메라
              사이 간격은 그대로예요. 장면, 판단 기록의 관찰 시각, 그 장면을 쓴 사건의 마지막 목격
              시각도 함께 옮기고, 지난 검색은 다시 검색해야 해요. 실시간 영상은 안 찍힘 카메라는
              실시간 감시를 켤 때, 재등장 카메라(7·6)는 현재 위치 수색 화면의 &quot;재등장
              시작&quot; 버튼을 누를 때 시작해요. 시연용 기능이에요.
            </Typography.Paragraph>
          ),
          onOk: run,
        })
      }
    >
      시연 시각 맞추기
    </Button>
  );
}
