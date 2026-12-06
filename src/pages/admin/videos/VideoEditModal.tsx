import { useEffect } from 'react';
import { Alert, App, DatePicker, Form, Modal, Select } from 'antd';
import dayjs, { type Dayjs } from 'dayjs';
import { useUpdateVideo } from '@/api/admin';
import { isApiError } from '@/api/client';
import { useCameras } from '@/api/map';
import { cameraLabel, type VideoView } from '@/api/view';

interface EditValues {
  /** 지도 노드 id */
  cameraId: string;
  recordedAt: Dayjs;
}

/**
 * 영상 정보 수정(R10): 업로드 때 잘못 넣은 카메라·녹화 시작 시각을 고친다.
 * 다시 분석하지 않고 서버가 장면 시각·카메라를 함께 옮긴다. 사건 영상은 카메라를 바꿀 수 없다.
 */
export function VideoEditModal({
  video,
  onClose,
}: {
  video: VideoView | null;
  onClose: () => void;
}) {
  const [form] = Form.useForm<EditValues>();
  const { message } = App.useApp();
  const update = useUpdateVideo();
  const { data: cameras = [] } = useCameras();
  const fixed = cameras.filter((c) => c.source === 'fixed');
  const nodeIdOf = (serverId: string) =>
    cameras.find((c) => (c.cameraId ?? c.id) === serverId)?.id ?? serverId;
  const isCaseVideo = !!video?.caseId;

  useEffect(() => {
    if (video)
      form.setFieldsValue({
        cameraId: nodeIdOf(video.cameraId),
        recordedAt: dayjs(video.recordedAt),
      });
    // 카메라 목록이 늦게 와도 처음 연 값으로 맞춘다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [video, cameras.length]);

  const submit = (v: EditValues) => {
    if (!video) return;
    const serverCamera = fixed.find((c) => c.id === v.cameraId)?.cameraId ?? v.cameraId;
    const cameraChanged = !isCaseVideo && serverCamera !== video.cameraId;
    const timeChanged = !v.recordedAt.isSame(dayjs(video.recordedAt), 'second');
    if (!cameraChanged && !timeChanged) {
      onClose();
      return;
    }
    update.mutate(
      {
        id: video.id,
        cameraId: cameraChanged ? serverCamera : undefined,
        recordedAt: timeChanged ? v.recordedAt.format('YYYY-MM-DDTHH:mm:ssZ') : undefined,
      },
      {
        onSuccess: () => {
          message.success(`${video.label} 정보를 고쳤어요.`);
          onClose();
        },
        onError: (e) => message.error(isApiError(e) ? e.detail : '영상 정보를 고치지 못했어요.'),
      },
    );
  };

  return (
    <Modal
      open={!!video}
      title={video ? `${video.label} 정보 수정` : ''}
      okText="저장"
      cancelText="취소"
      confirmLoading={update.isPending}
      onOk={() => form.submit()}
      onCancel={onClose}
      destroyOnHidden
      forceRender
    >
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 16 }}
        message="다시 분석하지 않고 인물 장면의 시각·카메라를 함께 옮겨요. 이 영상 장면이 나온 지난 검색은 다시 검색해야 해요."
      />
      <Form
        form={form}
        layout="vertical"
        onFinish={submit}
        requiredMark={false}
        // 날짜 칸에 시각을 치고 Enter를 누르면 값이 들어가기 전에 폼이 제출돼 창이 닫혔다. 저장은 버튼으로만
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.preventDefault();
        }}
      >
        <Form.Item
          name="cameraId"
          label="카메라"
          rules={[{ required: true, message: '카메라를 고르세요.' }]}
          extra={isCaseVideo ? '사건 영상은 카메라를 바꿀 수 없어요.' : undefined}
        >
          <Select
            showSearch
            optionFilterProp="label"
            disabled={isCaseVideo}
            options={
              isCaseVideo && video
                ? [
                    {
                      value: nodeIdOf(video.cameraId),
                      label: cameraLabel({ code: video.cameraCode, name: video.cameraName }),
                    },
                  ]
                : fixed.map((c) => ({ value: c.id, label: cameraLabel(c) }))
            }
          />
        </Form.Item>
        <Form.Item
          name="recordedAt"
          label="녹화 시작 시각"
          rules={[{ required: true, message: '녹화 시작 시각을 고르세요.' }]}
          extra="영상 첫 프레임이 찍힌 시각이에요. 인물 장면 시각이 같은 만큼 옮겨져요."
        >
          <DatePicker
            showTime={{ format: 'HH:mm:ss' }}
            format="YYYY-MM-DD HH:mm:ss"
            style={{ width: '100%' }}
          />
        </Form.Item>
      </Form>
    </Modal>
  );
}
