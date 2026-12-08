import { useEffect, useState } from 'react';
import {
  Alert,
  App,
  Button,
  Card,
  Form,
  Input,
  InputNumber,
  Popconfirm,
  Slider,
  Space,
  Tag,
} from 'antd';
import { AimOutlined, DeleteOutlined } from '@ant-design/icons';
import { useCreateCamera, useDeleteCamera, useUpdateCamera, type CameraInput } from '@/api/admin';
import { isApiError } from '@/api/client';
import type { CameraView, LatLngView } from '@/api/view';
import { CameraVideos } from '@/pages/admin/camera-map/CameraVideos';
import { LiveVideoSection } from '@/pages/admin/camera-map/LiveVideoSection';

interface CameraPanelProps {
  /** 고친 카메라. null이면 새 카메라 */
  camera: CameraView | null;
  /** 지도에서 찍은 위치(새 카메라·위치 옮기기) */
  draftLocation: LatLngView | null;
  /** 위치 찍기 모드인지 */
  picking: boolean;
  onPickLocation: () => void;
  onDone: (camera?: CameraView) => void;
  /** 촬영 방향 미리보기 */
  onPreview: (v: { directionDeg: number; fovDeg: number }) => void;
}

type FormValues = Omit<CameraInput, 'location'>;

/** 카메라 등록·수정: 위치는 지도에서 찍고, 방향·화각은 슬라이더 */
export function CameraPanel({
  camera,
  draftLocation,
  picking,
  onPickLocation,
  onDone,
  onPreview,
}: CameraPanelProps) {

  const [form] = Form.useForm<FormValues>();
  const { message } = App.useApp();
  const create = useCreateCamera();
  const update = useUpdateCamera();
  const remove = useDeleteCamera();
  const isNew = camera === null;
  const location = draftLocation ?? camera?.location ?? null;
  const direction = Form.useWatch('directionDeg', form);
  const fov = Form.useWatch('fovDeg', form);

  // 폼 초깃값은 패널을 열 때 한 번만 정한다(패널은 카메라 id마다 key로 새로 만든다).
  // 목록을 다시 불러오면(영상 현황 폴링·영상 업로드) camera 객체가 새로 바뀌는데,
  // 그때마다 폼을 덮어쓰면 저장 전 입력이 사라진다.
  const [initialValues] = useState<FormValues>(() => ({
    // 코드 없이 이름만 있는 카메라는 코드 칸을 비운다(저장 때 이름이 두 번 붙지 않게)
    code: camera && camera.code !== camera.name ? camera.code : '',
    name: camera?.name ?? '',
    directionDeg: camera?.directionDeg ?? 0,
    fovDeg: camera?.fovDeg ?? 90,
  }));

  useEffect(() => {
    if (typeof direction === 'number' && typeof fov === 'number')
      onPreview({ directionDeg: direction, fovDeg: fov });
  }, [direction, fov, onPreview]);

  const error = create.error ?? update.error ?? remove.error;

  const submit = (v: FormValues) => {
    if (!location) {
      message.warning('지도에서 위치를 찍으세요.');
      return;
    }
    const body = { ...v, code: (v.code ?? '').trim(), name: v.name.trim(), location };
    if (isNew) {
      create.mutate(body, {
        onSuccess: (c) => {
          message.success(
            `${c.camera.name} 카메라를 등록했어요. 도보 경로는 "다시 계산"으로 반영하세요.`,
          );
          onDone();
        },
      });
    } else {
      // 위치는 옮겼을 때만 보낸다. 영상·판단 기록이 있는 카메라는 서버가 위치 변경을 막으므로,
      // 같은 위치를 함께 보내면 이름만 고쳐도 저장이 거절된다.
      const moved =
        Math.abs(location.lat - camera.location.lat) > 1e-7 ||
        Math.abs(location.lng - camera.location.lng) > 1e-7;
      update.mutate(
        { id: camera.id, version: camera.version, ...body, location: moved ? location : undefined },
        {
          onSuccess: () => {
            message.success(`${body.code || body.name} 카메라를 고쳤어요.`);
            onDone();
          },
        },
      );
    }
  };

  return (
    <Card
      size="small"
      title={
        <span>
          {isNew ? '새 카메라' : '선택한 카메라'} {!isNew && <Tag color="blue">{camera.code}</Tag>}
        </span>
      }
      extra={
        <Button size="small" type="text" onClick={() => onDone()}>
          닫기
        </Button>
      }
    >
      <Form<FormValues>
        form={form}
        layout="horizontal"
        labelCol={{ span: 6 }}
        initialValues={initialValues}
        onFinish={submit}
        size="small"
      >
        <Form.Item name="code" label="코드" extra="없으면 비워 두세요">
          <Input placeholder="C13" maxLength={10} />
        </Form.Item>
        <Form.Item
          name="name"
          label="이름"
          rules={[{ required: true, whitespace: true, message: '설치 장소 이름' }]}
        >
          <Input placeholder="도서관 앞" maxLength={50} />
        </Form.Item>
        <Form.Item label="좌표" required>
          <Space>
            <span className="num" style={{ fontSize: 13 }}>
              {location
                ? `${location.lat.toFixed(5)}, ${location.lng.toFixed(5)}`
                : '지도에서 찍으세요'}
            </span>
            <Button
              size="small"
              icon={<AimOutlined />}
              type={picking ? 'primary' : 'default'}
              onClick={onPickLocation}
            >
              {picking
                ? draftLocation
                  ? '위치 확정'
                  : '지도를 누르세요'
                : isNew
                  ? '위치 찍기'
                  : '위치 옮기기'}
            </Button>
          </Space>
        </Form.Item>
        <Form.Item name="directionDeg" label="방향">
          <Slider
            min={0}
            max={359}
            marks={{ 0: '북', 90: '동', 180: '남', 270: '서' }}
            tooltip={{ formatter: (v) => `${v}°` }}
          />
        </Form.Item>
        <Form.Item name="fovDeg" label="화각" rules={[{ required: true, message: '화각을 입력하세요' }]}>
          <InputNumber min={10} max={180} suffix="°" style={{ width: 110 }} />
        </Form.Item>
        {!isNew && <CameraVideos cameraId={camera.cameraId ?? camera.id} />}
        {!isNew && camera.kind === 'camera' && <LiveVideoSection camera={camera} />}
        {isNew && (
          <div style={{ fontSize: 12, color: 'rgba(0,0,0,0.55)', marginBottom: 12 }}>
            시연용 실시간 영상은 카메라를 등록한 뒤 올릴 수 있어요.
          </div>
        )}
        {error && (
          <Alert
            type="error"
            showIcon
            style={{ marginBottom: 12 }}
            message={isApiError(error) ? error.detail : '저장하지 못했어요.'}
          />
        )}
        <Space style={{ width: '100%', justifyContent: 'space-between' }}>
          {!isNew ? (
            <Popconfirm
              title={`${camera.code} 카메라를 지울까요?`}
              description="등록된 영상이 있으면 지울 수 없어요."
              okText="삭제"
              okButtonProps={{ danger: true }}
              cancelText="취소"
              onConfirm={() =>
                remove.mutate(camera.id, {
                  onSuccess: () => {
                    message.success(`${camera.code} 카메라를 지웠어요.`);
                    onDone();
                  },
                })
              }
            >
              <Button danger icon={<DeleteOutlined />} loading={remove.isPending}>
                삭제
              </Button>
            </Popconfirm>
          ) : (
            <span />
          )}
          <Button type="primary" htmlType="submit" loading={create.isPending || update.isPending}>
            {isNew ? '등록' : '저장'}
          </Button>
        </Space>
      </Form>
    </Card>
  );
}
