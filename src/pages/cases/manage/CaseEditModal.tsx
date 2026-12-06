import { Alert, App, DatePicker, Form, Input, InputNumber, Modal, Radio, Space } from 'antd';
import dayjs, { type Dayjs } from 'dayjs';
import { useUpdateCase, type CaseUpdateInput } from '@/api/cases';
import { isApiError } from '@/api/client';
import { useCameras } from '@/api/map';
import type { CaseView, LatLngView, WalkSpeedPresetView } from '@/api/view';
import { LocationPicker } from '@/map/LocationPicker';
import { walkSpeedViewLabel } from '@/utils/format';

interface FormValues {
  title: string;
  personName: string;
  age: number | null;
  description: string;
  missingAt: Dayjs;
  location: LatLngView;
  placeName: string;
  walkSpeed: WalkSpeedPresetView;
}

const sameSpot = (a: LatLngView, b: LatLngView) =>
  Math.abs(a.lat - b.lat) < 1e-7 && Math.abs(a.lng - b.lng) < 1e-7;

/** 사건 정보 수정. 바뀐 항목만 보낸다. 목격 시각·위치를 바꾸면 기존 검색이 낡는다. */
export function CaseEditModal({
  caseData: c,
  open,
  onClose,
}: {
  caseData: CaseView;
  open: boolean;
  onClose: () => void;
}) {
  const [form] = Form.useForm<FormValues>();
  const { message } = App.useApp();
  const update = useUpdateCase(c.id);
  const { data: cameras = [] } = useCameras(c.id);
  const location = Form.useWatch('location', form);
  const missingAt = Form.useWatch('missingAt', form);

  const basisChanged =
    (!!missingAt && !missingAt.isSame(dayjs(c.missingAt), 'minute')) ||
    (!!location && !sameSpot(location, c.lastSeenPlace.location));

  const submit = (v: FormValues) => {
    const patch: CaseUpdateInput = { version: c.version };
    const title = v.title.trim();
    const personName = v.personName.trim();
    const description = v.description.trim();
    const placeName = v.placeName?.trim() || null;
    if (title !== c.title) patch.title = title;
    if (personName !== c.personName) patch.personName = personName;
    if ((v.age ?? null) !== c.age) patch.age = v.age ?? null;
    if (description !== c.description) patch.description = description;
    if (v.walkSpeed !== c.walkSpeed) patch.personType = v.walkSpeed;
    if (placeName !== c.lastSeenPlace.name) patch.placeName = placeName;
    if (!v.missingAt.isSame(dayjs(c.missingAt), 'minute'))
      patch.missingAt = v.missingAt.format('YYYY-MM-DDTHH:mm:ssZ');
    if (!sameSpot(v.location, c.lastSeenPlace.location)) patch.location = v.location;

    if (Object.keys(patch).length === 1) {
      onClose();
      return;
    }
    update.mutate(patch, {
      onSuccess: () => {
        message.success('사건 정보를 고쳤어요.');
        onClose();
      },
    });
  };

  const error = update.error;
  const errorText = !error
    ? null
    : isApiError(error, 'VERSION_CONFLICT')
      ? '다른 사람이 먼저 고쳤어요. 창을 닫고 다시 열어 최신 내용에서 고쳐 주세요.'
      : isApiError(error)
        ? error.detail
        : '사건 정보를 고치지 못했어요.';

  return (
    <Modal
      title={`사건 정보 수정 · #${c.id}`}
      open={open}
      onCancel={onClose}
      onOk={() => form.submit()}
      okText="저장"
      cancelText="취소"
      confirmLoading={update.isPending}
      width={520}
      destroyOnHidden
    >
      <Form<FormValues>
        form={form}
        layout="vertical"
        requiredMark="optional"
        onFinish={submit}
        // DatePicker 등에서 Enter를 누르면 저장 없이 제출되지 않게
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.target as HTMLElement).tagName !== 'TEXTAREA')
            e.preventDefault();
        }}
        initialValues={{
          title: c.title,
          personName: c.personName,
          age: c.age,
          description: c.description,
          missingAt: dayjs(c.missingAt),
          location: c.lastSeenPlace.location,
          placeName: c.lastSeenPlace.name ?? '',
          walkSpeed: c.walkSpeed,
        }}
      >
        <Space.Compact block>
          <Form.Item
            name="personName"
            label="실종자 이름"
            rules={[{ required: true, whitespace: true, message: '이름을 입력하세요.' }]}
            style={{ flex: 1 }}
          >
            <Input maxLength={50} />
          </Form.Item>
          <Form.Item name="age" label="나이" style={{ width: 120, marginLeft: 12 }}>
            <InputNumber min={0} max={150} precision={0} suffix="세" style={{ width: '100%' }} />
          </Form.Item>
        </Space.Compact>

        <Form.Item
          name="title"
          label="사건 제목"
          rules={[{ required: true, whitespace: true, message: '사건 제목을 입력하세요.' }]}
        >
          <Input maxLength={100} />
        </Form.Item>

        <Form.Item
          name="description"
          label="인상착의"
          rules={[{ required: true, whitespace: true, message: '인상착의를 입력하세요.' }]}
        >
          <Input.TextArea rows={2} maxLength={200} showCount />
        </Form.Item>

        <Form.Item
          name="missingAt"
          label="마지막 목격 시각"
          rules={[
            { required: true, message: '실종 시각을 고르세요.' },
            {
              validator: (_, v: Dayjs | undefined) =>
                v && v.isAfter(dayjs())
                  ? Promise.reject(new Error('지금보다 나중일 수 없어요.'))
                  : Promise.resolve(),
            },
          ]}
        >
          <DatePicker
            showTime={{ format: 'HH:mm' }}
            format="YYYY-MM-DD HH:mm"
            disabledDate={(d) => d.isAfter(dayjs(), 'day')}
            style={{ width: '100%' }}
          />
        </Form.Item>

        <Form.Item
          name="location"
          label="마지막 확인 장소"
          rules={[{ required: true, message: '지도에서 위치를 찍으세요.' }]}
          extra={
            location ? (
              <span className="num">
                {location.lat.toFixed(5)}, {location.lng.toFixed(5)}
              </span>
            ) : undefined
          }
        >
          <LocationPicker
            value={location ?? null}
            onChange={(pos) => form.setFieldValue('location', pos)}
            cameras={cameras}
          />
        </Form.Item>
        <Form.Item name="placeName" style={{ marginTop: -12 }}>
          <Input placeholder="장소 이름 (선택)" maxLength={200} />
        </Form.Item>

        {basisChanged && (
          <Alert
            type="warning"
            showIcon
            style={{ marginBottom: 16 }}
            message="목격 시각·위치를 바꾸면 지금까지의 검색 결과는 다시 검색해야 해요."
            description="확정한 장면이 있으면 바꿀 수 없어요. 관련 판단을 먼저 번복해 주세요."
          />
        )}

        <Form.Item name="walkSpeed" label="사람 유형 (보행 속도)">
          <Radio.Group optionType="button" buttonStyle="solid">
            {(['adult', 'child', 'elderly', 'other'] as const).map((k) => (
              <Radio.Button key={k} value={k}>
                {walkSpeedViewLabel[k]}
              </Radio.Button>
            ))}
          </Radio.Group>
        </Form.Item>

        {errorText && <Alert type="error" showIcon message={errorText} />}
      </Form>
    </Modal>
  );
}
