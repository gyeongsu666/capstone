import { useEffect } from 'react';
import {
  Alert,
  App,
  Button,
  DatePicker,
  Drawer,
  Form,
  Progress,
  Select,
  Space,
  Upload,
} from 'antd';
import { UploadOutlined } from '@ant-design/icons';
import dayjs, { type Dayjs } from 'dayjs';
import { useUploadVideo } from '@/api/admin';
import { isApiError } from '@/api/client';
import { useCameras } from '@/api/map';
import { cameraLabel } from '@/api/view';
import { CameraLayer, KakaoMap } from '@/map';
import { statusColor } from '@/theme';

interface UploadValues {
  cameraId: string;
  file: File;
  recordedAt: Dayjs;
}

interface UploadDrawerProps {
  open: boolean;
  onClose: () => void;
  /** 지도에서 고른 카메라로 시작 */
  initialCameraId?: string;
}

/** 영상 등록 폼(오른쪽): 카메라(작은 지도로 위치·방향 확인), 파일, 녹화 시작 시각 */
export function UploadDrawer({ open, onClose, initialCameraId }: UploadDrawerProps) {
  const [form] = Form.useForm<UploadValues>();
  const { message, modal } = App.useApp();
  const upload = useUploadVideo();
  const { data: cameras = [] } = useCameras();
  const file = Form.useWatch('file', form);
  const cameraId = Form.useWatch('cameraId', form);
  const fixed = cameras.filter((c) => c.source === 'fixed');
  const selected = fixed.find((c) => c.id === cameraId);

  const sending = upload.isPending;
  const done = upload.isSuccess;
  const progress = upload.progress;
  const percent =
    progress && progress.total > 0 ? Math.floor((progress.sent / progress.total) * 100) : 0;
  // 다 보냈는데 아직 응답 전: 서버가 파일을 저장·확인하는 중
  const saving = sending && !!progress && progress.sent >= progress.total;

  // 업로드 중 새로고침·탭 닫기를 막는다(끊기면 영상이 등록되지 않음)
  useEffect(() => {
    if (!sending) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [sending]);

  const close = () => {
    form.resetFields();
    upload.reset();
    onClose();
  };

  // 업로드 중에 닫으면 취소된다는 것을 묻는다. 업로드가 끝난 뒤(분석 중)는 그냥 닫는다
  const requestClose = () => {
    if (!sending) {
      close();
      return;
    }
    modal.confirm({
      title: '업로드를 취소할까요?',
      content: '아직 영상을 올리는 중이에요. 창을 닫으면 업로드가 취소되고 영상이 등록되지 않아요.',
      okText: '업로드 취소하고 닫기',
      okButtonProps: { danger: true },
      cancelText: '계속 올리기',
      onOk: () => {
        upload.cancel();
        close();
      },
    });
  };

  return (
    <Drawer
      title="영상 등록"
      open={open}
      onClose={requestClose}
      width={440}
      destroyOnHidden
      footer={
        done ? (
          <Space style={{ width: '100%', justifyContent: 'flex-end' }}>
            <Button type="primary" onClick={close}>
              닫기
            </Button>
          </Space>
        ) : (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ flex: 1, fontSize: 12, color: 'rgba(0,0,0,0.55)' }}>
              업로드가 끝나면 창을 닫아도 분석은 계속돼요.
            </span>
            <Button onClick={requestClose} danger={sending}>
              {sending ? '업로드 취소' : '취소'}
            </Button>
            <Button type="primary" loading={sending} onClick={() => form.submit()}>
              올리고 분석 시작
            </Button>
          </div>
        )
      }
    >
      {sending && progress && (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 16 }}
          message={
            saving
              ? '서버에 저장하는 중이에요'
              : `업로드 중 ${percent}% (${formatMb(progress.sent)} / ${formatMb(progress.total)})`
          }
          description={
            <>
              <Progress
                percent={saving ? 100 : percent}
                status="active"
                showInfo={false}
                size="small"
              />
              업로드가 끝날 때까지 이 창을 닫거나 새로고침하지 마세요. 끝나면 닫아도 분석은 서버에서
              계속돼요.
            </>
          }
        />
      )}
      {done && upload.data && (
        <Alert
          type="success"
          showIcon
          style={{ marginBottom: 16 }}
          message={`업로드 완료 · 영상 #${upload.data.video_id}`}
          description="분석은 서버에서 진행돼요. 이제 이 창을 닫아도 돼요. 분석 상태는 영상 목록에서 볼 수 있어요."
        />
      )}
      <Form<UploadValues>
        form={form}
        layout="vertical"
        requiredMark="optional"
        disabled={sending || done}
        initialValues={{ recordedAt: dayjs().startOf('hour'), cameraId: initialCameraId }}
        onFinish={(v) =>
          upload.mutate(
            {
              // 폼은 지도 노드 id로 고르고, 서버에는 camera_id로 보낸다
              cameraId: fixed.find((c) => c.id === v.cameraId)?.cameraId ?? v.cameraId,
              file: v.file,
              recordedAt: v.recordedAt.format('YYYY-MM-DDTHH:mm:ssZ'),
            },
            {
              onSuccess: (r) => {
                message.success(`영상 #${r.video_id} 분석을 시작했어요.`);
                r.warnings.forEach((w) => message.warning(w.message));
              },
            },
          )
        }
      >
        <Form.Item
          name="cameraId"
          label="카메라"
          rules={[{ required: true, message: '카메라를 고르세요.' }]}
        >
          <Select
            showSearch
            optionFilterProp="label"
            placeholder="고정 CCTV"
            options={fixed.map((c) => ({ value: c.id, label: cameraLabel(c) }))}
          />
        </Form.Item>
        <div
          style={{
            height: 200,
            marginTop: -12,
            marginBottom: 16,
            borderRadius: 6,
            overflow: 'hidden',
            border: '1px solid #d9d9d9',
          }}
        >
          <KakaoMap
            center={selected?.location}
            level={3}
            fitTo={selected ? undefined : fixed.map((c) => c.location)}
            bottomLeft={
              <span
                style={{
                  fontSize: 12,
                  padding: '2px 8px',
                  background: 'rgba(255,255,255,0.95)',
                  borderRadius: 4,
                }}
              >
                {selected
                  ? `${cameraLabel(selected)} · ${selected.directionDeg}° 방향`
                  : '카메라를 고르거나 지도에서 누르세요'}
              </span>
            }
          >
            <CameraLayer
              cameras={fixed}
              selectedCameraId={cameraId}
              onSelect={(c) => form.setFieldValue('cameraId', c.id)}
            />
          </KakaoMap>
        </div>
        <Form.Item
          name="file"
          label="영상 파일"
          rules={[{ required: true, message: '영상 파일을 고르세요.' }]}
          valuePropName="file"
          getValueFromEvent={(e: { file: File }) => e.file}
          extra={
            import.meta.env.VITE_USE_MOCK === 'true'
              ? '2GB까지. 파일 이름에 fail이 들어가면 가짜 서버가 분석 실패로 처리해요.'
              : '2GB까지.'
          }
        >
          <Upload accept="video/*" maxCount={1} beforeUpload={() => false} showUploadList={false}>
            <Button icon={<UploadOutlined />}>{file ? file.name : '파일 고르기'}</Button>
          </Upload>
        </Form.Item>
        <Form.Item
          name="recordedAt"
          label="녹화 시작 시각"
          rules={[{ required: true, message: '녹화 시작 시각을 고르세요.' }]}
        >
          <DatePicker
            showTime={{ format: 'HH:mm:ss' }}
            format="YYYY-MM-DD HH:mm:ss"
            style={{ width: '100%' }}
          />
        </Form.Item>
        {upload.isError && (
          <div style={{ color: statusColor.danger }}>
            {isApiError(upload.error)
              ? upload.error.code === 'NETWORK_ERROR'
                ? '업로드 중 서버 연결이 끊겼어요. 영상은 등록되지 않았어요. 다시 올려 주세요.'
                : upload.error.detail
              : '영상을 올리지 못했어요.'}
          </div>
        )}
      </Form>
    </Drawer>
  );
}

const formatMb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)}MB`;
