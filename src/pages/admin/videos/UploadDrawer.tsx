import { App, Button, DatePicker, Drawer, Form, Select, Space, Upload } from 'antd';
import { UploadOutlined } from '@ant-design/icons';
import dayjs, { type Dayjs } from 'dayjs';
import { useUploadVideo } from '@/api/admin';
import { isApiError } from '@/api/client';
import { useSettings } from '@/api/common';
import { useCameras } from '@/api/map';
import { cameraLabel } from '@/api/view';
import { CameraLayer, KakaoMap } from '@/map';
import { statusColor } from '@/theme';
import { checkUploadFileSize, formatUploadLimit, VIDEO_ACCEPT } from '@/utils/uploadLimits';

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
  const { message } = App.useApp();
  const upload = useUploadVideo();
  const { data: settings } = useSettings();
  const { data: cameras = [] } = useCameras();
  const file = Form.useWatch('file', form);
  const cameraId = Form.useWatch('cameraId', form);
  const fixed = cameras.filter((c) => c.source === 'fixed');
  const selected = fixed.find((c) => c.id === cameraId);

  const uploading = upload.isPending;

  // 폼 값은 창이 닫힐 때 Form의 clearOnDestroy로 비운다(다시 열면 새 initialValues가 들어간다).
  // 예전처럼 resetFields()를 부르면 "이전에 열었을 때의 초깃값"이 남아 다른 카메라로 열어도 이전 카메라가 선택돼 있었다.
  const close = () => {
    // 올리는 중에 닫으면 요청은 계속 가는데 결과·경고를 볼 수 없어 같은 영상을 다시 올리게 된다
    if (uploading) return;
    upload.reset();
    onClose();
  };

  return (
    <Drawer
      title="영상 등록"
      open={open}
      onClose={close}
      width={440}
      destroyOnHidden
      closable={!uploading}
      maskClosable={!uploading}
      keyboard={!uploading}
      footer={
        <Space style={{ width: '100%', justifyContent: 'flex-end' }}>
          {uploading && (
            <span style={{ fontSize: 12, color: 'rgba(0,0,0,0.55)', marginRight: 'auto' }}>
              올리는 중이에요. 끝날 때까지 창을 닫지 마세요.
            </span>
          )}
          <Button onClick={close} disabled={uploading}>
            취소
          </Button>
          <Button type="primary" loading={uploading} onClick={() => form.submit()}>
            올리고 분석 시작
          </Button>
        </Space>
      }
    >
      <Form<UploadValues>
        form={form}
        layout="vertical"
        requiredMark="optional"
        clearOnDestroy
        // 녹화 시작 시각은 기본값 없이 직접 고르게 한다. "지금 정각"을 기본으로 두면 고치지 않고 올려
        // 장면 시각이 통째로 틀어지기 쉽다.
        initialValues={{ cameraId: initialCameraId }}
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
                close();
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
              // setFieldValue는 검사를 다시 하지 않아 "카메라를 고르세요." 문구가 남으므로 오류도 함께 지운다
              onSelect={(c) => form.setFields([{ name: 'cameraId', value: c.id, errors: [] }])}
            />
          </KakaoMap>
        </div>
        <Form.Item
          name="file"
          label="영상 파일"
          rules={[
            { required: true, message: '영상 파일을 고르세요.' },
            {
              validator: (_, value: File | undefined) => {
                if (!value) return Promise.resolve();
                const err = checkUploadFileSize(value, settings?.maxUploadBytes, {
                  label: '영상 파일',
                });
                return err ? Promise.reject(new Error(err)) : Promise.resolve();
              },
            },
          ]}
          valuePropName="file"
          getValueFromEvent={(e: { file: File }) => e.file}
          extra={`최대 ${formatUploadLimit(settings?.maxUploadBytes)}`}
        >
          <Upload accept={VIDEO_ACCEPT} maxCount={1} beforeUpload={() => false} showUploadList={false}>
            <Button icon={<UploadOutlined />}>{file ? file.name : '파일 고르기'}</Button>
          </Upload>
        </Form.Item>
        <Form.Item
          name="recordedAt"
          label="녹화 시작 시각"
          rules={[
            { required: true, message: '녹화 시작 시각을 고르세요.' },
            {
              validator: (_, value: Dayjs | undefined) =>
                value && value.isAfter(dayjs())
                  ? Promise.reject(new Error('녹화 시작 시각이 지금보다 늦어요.'))
                  : Promise.resolve(),
            },
          ]}
        >
          <DatePicker
            showTime={{ format: 'HH:mm:ss' }}
            format="YYYY-MM-DD HH:mm:ss"
            placeholder="영상 첫 프레임이 찍힌 시각"
            // 녹화 영상이므로 앞으로의 날짜는 고를 수 없다
            disabledDate={(d) => d.isAfter(dayjs(), 'day')}
            style={{ width: '100%' }}
          />
        </Form.Item>
        {upload.isError && (
          <div style={{ color: statusColor.danger }}>
            {isApiError(upload.error) ? upload.error.detail : '영상을 올리지 못했어요.'}
          </div>
        )}
      </Form>
    </Drawer>
  );
}
