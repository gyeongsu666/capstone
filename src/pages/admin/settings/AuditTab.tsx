import { useState } from 'react';
import { Button, Checkbox, DatePicker, Select, Space, Table, Tag, type TableProps } from 'antd';
import dayjs, { type Dayjs } from 'dayjs';
import { useAllUsers, useAuditLogs } from '@/api/admin';
import { useAllCases } from '@/api/cases';
import type { AuditLogView } from '@/api/view';
import { statusColor } from '@/theme';

/**
 * 행동 이름: 서버가 기록하는 action 값 그대로(대문자, backend record_audit 호출 기준).
 * 서버 필터는 값이 완전히 같아야 찾으므로 키를 바꾸지 않는다. 모르는 값은 그대로 보여 준다.
 */
const AUDIT_ACTION_LABEL: Record<string, string> = {
  LOGIN: '로그인',
  LOGOUT: '로그아웃',
  PASSWORD_CHANGE: '비밀번호 변경',
  ACCOUNT_CREATE: '계정 추가',
  ACCOUNT_ROLE_CHANGE: '역할 변경',
  ACCOUNT_PASSWORD_RESET: '비밀번호 초기화',
  ACCOUNT_DEACTIVATE: '계정 비활성화',
  CASE_CREATE: '사건 등록',
  CASE_UPDATE: '사건 수정',
  CASE_CLOSE: '사건 종료',
  CASE_ASSIGNEE_ADD: '담당자 추가',
  CASE_ASSIGNEE_REMOVE: '담당자 제외',
  QUERY_PHOTO_SET: '기준 사진 등록',
  QUERY_TRACKLET_SET: '기준 장면 지정',
  SEARCH_CONDITIONS_UPDATE: '검색 조건 변경',
  SEARCH: '검색',
  DECISION: '판단',
  REVERT: '번복',
  ALERT_DECISION: '출현 알림 판단',
  WATCH_START: '감시 시작',
  VIDEO_UPLOAD: '영상 등록',
  CASE_VIDEO_UPLOAD: '사건 영상 등록',
  VIDEO_UPDATE: '영상 정보 수정',
  VIDEO_REANALYZE: '영상 재처리',
  VIDEO_DELETE: '영상 삭제',
  CAMERA_CREATE: '카메라 등록',
  CAMERA_UPDATE: '카메라 수정',
  CAMERA_DELETE: '카메라 삭제',
  CAMERA_LIVE_VIDEO_UPDATE: '시연용 영상 변경',
  WALK_RECALCULATE: '도보 경로 재계산',
  WALK_EDGE_UPDATE: '도보 경로 보정',
  DANGER_ZONE_CREATE: '위험 지역 등록',
  DANGER_ZONE_UPDATE: '위험 지역 수정',
  DANGER_ZONE_DELETE: '위험 지역 삭제',
  SETTINGS_CHANGE: '설정 변경',
  RETENTION_CHANGE: '보관 정책 변경',
  DEMO_TIME_ALIGN: '시연 시각 맞추기',
  AUDIT_VIEW: '이용 기록 조회',
};

/** 이용 기록 화면을 열거나 필터를 바꿀 때마다 서버가 남기는 기록 */
const AUDIT_VIEW = 'AUDIT_VIEW';

/** 대상 자원 이름(서버 resource_type) */
const RESOURCE_LABEL: Record<string, string> = {
  session: '세션',
  case: '사건',
  closed_case: '종료 사건',
  decision: '판단',
  alert: '출현 알림',
  query: '기준 대상',
  search: '검색',
  video: '영상',
  node: '카메라',
  route_edge: '도보 경로',
  walk_graph: '도보 경로 전체',
  hazard_zone: '위험 지역',
  user: '계정',
  system_settings: '설정',
  retention_policy: '데이터 보관',
  audit_log: '이용 기록',
};

/** 바뀐 항목 이름(서버 changed_fields). 모르는 값은 그대로 */
const FIELD_LABEL: Record<string, string> = {
  role: '역할',
  active: '사용 여부',
  password: '비밀번호',
  username: '아이디',
  display_name: '이름',
  status: '상태',
  enabled: '사용 여부',
  verdict: '판단',
};

/**
 * 이용 기록: 기간·사용자·사건·행동 필터 + 읽기 전용 표 (SYS01-008).
 * 서버 기록에는 설명 문장이 없고, 대상(자원)과 바뀐 필드·결과만 있다.
 */
export function AuditTab() {
  const [range, setRange] = useState<[Dayjs | null, Dayjs | null] | null>(null);
  const [userId, setUserId] = useState<string>();
  const [caseId, setCaseId] = useState<string>();
  const [action, setAction] = useState<string>();
  const [result, setResult] = useState<'success' | 'failure'>();
  // 서버는 이용 기록 첫 페이지를 볼 때마다 AUDIT_VIEW를 남겨서, 살펴보는 동안 표 위쪽이 내 조회 기록으로 찬다.
  // 서버에 "빼고 보기" 필터가 없어 화면에서 숨긴다(그래서 한 페이지 50개보다 적게 보일 수 있다).
  const [hideAuditView, setHideAuditView] = useState(true);
  const { data: users = [] } = useAllUsers();
  const { data: cases = [] } = useAllCases();
  const {
    items: allItems,
    isLoading,
    isPlaceholderData,
    hasNextPage,
    fetchNextPage,
    isFetchingNextPage,
  } = useAuditLogs({
    from: range?.[0]?.startOf('day').format('YYYY-MM-DDTHH:mm:ssZ'),
    to: range?.[1]?.endOf('day').format('YYYY-MM-DDTHH:mm:ssZ'),
    userId,
    caseId,
    action,
    result,
  });
  const items =
    hideAuditView && action !== AUDIT_VIEW
      ? allItems.filter((l) => l.action !== AUDIT_VIEW)
      : allItems;
  const hiddenCount = allItems.length - items.length;
  const caseTitle = (id: string) => cases.find((c) => c.id === id)?.title;

  const columns: TableProps<AuditLogView>['columns'] = [
    {
      title: '시각',
      key: 'at',
      width: 160,
      // 이용 기록은 해가 바뀌어도 보고, 같은 분 안의 순서도 가려야 해서 연도·초까지 보여 준다
      render: (_, l) => <span className="num">{dayjs(l.at).format('YYYY-MM-DD HH:mm:ss')}</span>,
    },
    {
      title: '사용자',
      key: 'user',
      width: 120,
      render: (_, l) =>
        l.userName ?? (
          <span style={{ color: 'rgba(0,0,0,0.45)' }}>
            {l.action === 'LOGIN' ? '(없는 아이디)' : '(시스템)'}
          </span>
        ),
    },
    {
      title: '행동',
      key: 'action',
      width: 110,
      render: (_, l) => <Tag>{AUDIT_ACTION_LABEL[l.action] ?? l.action}</Tag>,
    },
    {
      title: '사건',
      key: 'case',
      width: 160,
      render: (_, l) =>
        l.caseId ? (
          <span>
            <span className="num" style={{ color: 'rgba(0,0,0,0.45)' }}>
              #{l.caseId}{' '}
            </span>
            {caseTitle(l.caseId) ?? ''}
          </span>
        ) : (
          '—'
        ),
    },
    {
      title: '대상 · 바뀐 항목',
      key: 'target',
      render: (_, l) => {
        const [type, ...rest] = l.target.split(' ');
        return (
          <span>
            {RESOURCE_LABEL[type] ?? type}
            {rest.length ? ` ${rest.join(' ')}` : ''}
            {l.changedFields.length > 0 && (
              <span style={{ color: 'rgba(0,0,0,0.55)' }}>
                {' '}
                · {l.changedFields.map((f) => FIELD_LABEL[f] ?? f).join(', ')}
              </span>
            )}
          </span>
        );
      },
    },
    {
      title: '결과',
      key: 'result',
      width: 70,
      render: (_, l) =>
        l.result === 'success' ? (
          <Tag color="green">성공</Tag>
        ) : (
          <Tag color={statusColor.danger}>실패</Tag>
        ),
    },
  ];

  return (
    <>
      <Space wrap style={{ marginBottom: 12 }}>
        <DatePicker.RangePicker
          value={range}
          onChange={(v) => setRange(v)}
          placeholder={['시작일', '종료일']}
        />
        <Select
          allowClear
          showSearch
          optionFilterProp="label"
          placeholder="사용자"
          value={userId}
          onChange={setUserId}
          style={{ width: 200 }}
          // 동명이인을 가리도록 아이디를 함께, 비활성 계정은 표시한다
          options={users.map((u) => ({
            value: u.id,
            label: `${u.name} (${u.username})${u.active ? '' : ' · 비활성'}`,
          }))}
        />
        <Select
          allowClear
          showSearch
          optionFilterProp="label"
          placeholder="사건"
          style={{ width: 160 }}
          value={caseId}
          onChange={setCaseId}
          options={cases.map((c) => ({ value: c.id, label: `#${c.id} ${c.title}` }))}
        />
        <Select
          allowClear
          showSearch
          optionFilterProp="label"
          placeholder="행동"
          style={{ width: 160 }}
          value={action}
          onChange={setAction}
          options={Object.entries(AUDIT_ACTION_LABEL).map(([value, label]) => ({ value, label }))}
        />
        <Select<'success' | 'failure'>
          allowClear
          placeholder="결과"
          style={{ width: 100 }}
          value={result}
          onChange={setResult}
          options={[
            { value: 'success', label: '성공' },
            { value: 'failure', label: '실패' },
          ]}
        />
        <Checkbox
          checked={hideAuditView}
          disabled={action === AUDIT_VIEW}
          onChange={(e) => setHideAuditView(e.target.checked)}
        >
          이용 기록 조회 숨기기{hiddenCount > 0 ? ` (${hiddenCount}건)` : ''}
        </Checkbox>
      </Space>
      <Table<AuditLogView>
        size="small"
        rowKey="id"
        columns={columns}
        dataSource={items}
        // 필터를 바꾸면 새 목록이 올 때까지 이전 조건의 표가 남으므로(keepPreviousData) 로딩으로 표시한다
        loading={isLoading || isPlaceholderData}
        pagination={false}
        footer={
          hasNextPage
            ? () => (
                <div style={{ textAlign: 'center' }}>
                  <Button loading={isFetchingNextPage} onClick={() => fetchNextPage()}>
                    더 보기
                  </Button>
                </div>
              )
            : undefined
        }
        locale={{ emptyText: '조건에 맞는 기록이 없어요.' }}
      />
    </>
  );
}
