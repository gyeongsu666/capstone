import { useEffect, useState } from 'react';
import {
  App,
  Button,
  DatePicker,
  Popconfirm,
  Progress,
  Space,
  Tag,
  Typography,
  Upload,
} from 'antd';
import { UploadOutlined, VideoCameraOutlined } from '@ant-design/icons';
import dayjs, { type Dayjs } from 'dayjs';
import { useDeleteLiveVideo, useRescheduleLiveVideo, useUploadLiveVideo } from '@/api/admin';
import { isApiError } from '@/api/client';
import type { CameraView, LiveVideoView } from '@/api/view';
import { clock, livePhase } from '@/utils/liveVideo';
import { useNow } from '@/utils/useNow';

const FULL = 'YYYY-MM-DD HH:mm:ss';

function LiveStatus({ v }: { v: LiveVideoView }) {
  const now = useNow(1000);
  const { phase, offset } = livePhase(v, now);
  if (phase === 'waiting')
    return (
      <Tag color="orange">
        대기 · {dayjs(v.startsAt).format('HH:mm:ss')} 시작 ({clock(-offset)} 남음)
      </Tag>
    );
  if (phase === 'live')
    return (
      <Tag color="red" icon={<VideoCameraOutlined />}>
        실시간 재생 중 · {clock(offset)} / {clock(v.durationS)}
      </Tag>
    );
  return <Tag>끝남 · {dayjs(v.endsAt).format('HH:mm:ss')}</Tag>;
}

/**
 * 시연용 실시간 영상: 카메라에 영상을 올리고 시작 시각을 정하면 그 시각부터 실시간 카메라처럼 감시한다.
 * 시작 전에는 대기, 끝나면 멈춘다(반복 없음). 수색 화면에서도 같은 위치를 재생한다.
 */
export function LiveVideoSection({ camera }: { camera: CameraView }) {
  const { message } = App.useApp();
  const upload = useUploadLiveVideo();
  const reschedule = useRescheduleLiveVideo();
  const remove = useDeleteLiveVideo();
  const live = camera.liveVideo;
  const [replacing, setReplacing] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [startsAt, setStartsAt] = useState<Dayjs | null>(null);
  const [newStart, setNewStart] = useState<Dayjs | null>(null);
  const showUpload = !live || replacing;
  const sending = upload.isPending;
  const p = upload.progress;
  const percent = p && p.total > 0 ? Math.floor((p.sent / p.total) * 100) : 0;
  // 다 보냈는데 응답 전: 서버가 재생용 영상으로 바꾸는 중
  const converting = sending && !!p && p.sent >= p.total;

  // 업로드 중 새로고침·탭 닫기 경고(끊기면 등록되지 않음)
  useEffect(() => {
    if (!sending) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [sending]);
  // 기본 시작 시각: 2분 뒤 정각 초
  const defaultStart = () => dayjs().add(2, 'minute').startOf('minute');

  const onError = (e: unknown) =>
    message.error(isApiError(e) ? e.detail : '시연용 영상을 저장하지 못했어요.');

  const submitUpload = () => {
    if (!file) return;
    const start = startsAt ?? defaultStart();
    upload.mutate(
      { id: camera.id, version: camera.version, file, startsAt: start.toISOString() },
      {
        onSuccess: () => {
          message.success(
            `시연용 영상을 올렸어요. ${start.format('HH:mm:ss')}부터 실시간으로 재생돼요.`,
          );
          setReplacing(false);
          setFile(null);
          setStartsAt(null);
        },
        onError,
      },
    );
  };

  const submitReschedule = (start: Dayjs) =>
    reschedule.mutate(
      { id: camera.id, version: camera.version, startsAt: start.toISOString() },
      {
        onSuccess: () => {
          message.success(`${start.format('HH:mm:ss')}부터 재생하도록 바꿨어요.`);
          setNewStart(null);
        },
        onError,
      },
    );

  return (
    <div style={{ marginBottom: 12 }}>
      <Typography.Text strong style={{ fontSize: 13 }}>
        시연용 실시간 영상
      </Typography.Text>
      <div style={{ fontSize: 12, color: 'rgba(0,0,0,0.55)', margin: '2px 0 8px' }}>
        올린 영상을 시작 시각부터 실시간 카메라처럼 재생하며 감시해요. 끝나면 멈춰요.
      </div>

      {live && (
        <Space direction="vertical" size={6} style={{ width: '100%', marginBottom: 8 }}>
          <LiveStatus v={live} />
          <span className="num" style={{ fontSize: 12 }}>
            {dayjs(live.startsAt).format(FULL)} ~ {dayjs(live.endsAt).format('HH:mm:ss')} (
            {clock(live.durationS)})
          </span>
          <Space wrap size={6}>
            <DatePicker
              size="small"
              showTime
              format={FULL}
              value={newStart}
              onChange={setNewStart}
              placeholder="새 시작 시각"
            />
            <Button
              size="small"
              disabled={!newStart}
              loading={reschedule.isPending}
              onClick={() => newStart && submitReschedule(newStart)}
            >
              시작 시각 바꾸기
            </Button>
            <Button
              size="small"
              loading={reschedule.isPending}
              onClick={() => submitReschedule(dayjs().add(10, 'second'))}
            >
              10초 뒤 시작
            </Button>
          </Space>
          {!replacing && (
            <Space size={6}>
              <Button size="small" onClick={() => setReplacing(true)}>
                영상 바꾸기
              </Button>
              <Popconfirm
                title="시연용 영상을 지울까요?"
                description="감시 대상에서도 빠져요."
                okText="지우기"
                okButtonProps={{ danger: true }}
                cancelText="취소"
                onConfirm={() =>
                  remove.mutate(
                    { id: camera.id, version: camera.version },
                    { onSuccess: () => message.success('시연용 영상을 지웠어요.'), onError },
                  )
                }
              >
                <Button size="small" danger loading={remove.isPending}>
                  지우기
                </Button>
              </Popconfirm>
            </Space>
          )}
        </Space>
      )}

      {showUpload && (
        <Space direction="vertical" size={6} style={{ width: '100%' }}>
          <Upload
            accept="video/*,.mp4,.mov,.avi,.mkv"
            maxCount={1}
            beforeUpload={(f) => {
              setFile(f);
              return false;
            }}
            showUploadList={false}
          >
            <Button size="small" icon={<UploadOutlined />}>
              {file ? file.name : '영상 고르기'}
            </Button>
          </Upload>
          <Space wrap size={6}>
            <DatePicker
              size="small"
              showTime
              format={FULL}
              value={startsAt}
              onChange={setStartsAt}
              placeholder={`시작 시각 (기본 ${defaultStart().format('HH:mm')})`}
            />
            <Button
              size="small"
              type="primary"
              disabled={!file}
              loading={upload.isPending}
              onClick={submitUpload}
            >
              올리기
            </Button>
            {replacing && (
              <Button size="small" type="text" onClick={() => setReplacing(false)}>
                취소
              </Button>
            )}
          </Space>
          {sending && p && (
            <div style={{ fontSize: 12, color: 'rgba(0,0,0,0.65)' }}>
              <Progress
                percent={converting ? 100 : percent}
                status="active"
                size="small"
                format={() => (converting ? '변환 중' : `${percent}%`)}
              />
              {converting
                ? '업로드 완료. 재생용 영상으로 바꾸는 중이에요. 영상 길이에 따라 몇 초~몇 분 걸려요.'
                : `업로드 중 (${mb(p.sent)} / ${mb(p.total)}). 끝날 때까지 다른 카메라를 고르거나 새로고침하지 마세요.`}
            </div>
          )}
          {upload.isError && (
            <span style={{ fontSize: 12, color: '#ff4d4f' }}>
              {isApiError(upload.error, 'NETWORK_ERROR')
                ? '업로드 중 서버 연결이 끊겼어요. 영상은 등록되지 않았어요. 다시 올려 주세요.'
                : '영상을 올리지 못했어요. 다시 올려 주세요.'}
            </span>
          )}
        </Space>
      )}
    </div>
  );
}

const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)}MB`;
