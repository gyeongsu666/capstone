import { useState, type CSSProperties, type ReactNode } from 'react';
import { Button, Input, Popover, Space, Spin } from 'antd';
import { CheckOutlined, CloseOutlined, PauseOutlined, RollbackOutlined } from '@ant-design/icons';
import type { DecisionView, VerdictView } from '@/api/view';
import { statusColor } from '@/theme';
import { formatDateTime, formatTime } from '@/utils/format';

/** 목록의 한 줄: 판단 줄, 또는 그 바로 아래에 붙는 번복 줄 */
interface DecisionRow {
  key: string;
  type: 'decision' | 'revert';
  decision: DecisionView;
  at: string;
  byName: string;
}

/** 최신순 판단 목록 → 목록 줄. 번복된 판단 바로 아래에 번복 줄을 둔다. */
function toDecisionRows(decisions: DecisionView[]): DecisionRow[] {
  return decisions.flatMap((d) => {
    const row: DecisionRow = {
      key: d.id,
      type: 'decision',
      decision: d,
      at: d.decidedAt,
      byName: d.decidedByName,
    };
    return d.revert
      ? [
          row,
          {
            key: `${d.id}-revert`,
            type: 'revert',
            decision: d,
            at: d.revert.at,
            byName: d.revert.byName,
          },
        ]
      : [row];
  });
}

const verdictLabel: Record<VerdictView, { text: string; icon: ReactNode; color: string }> = {
  yes: { text: '확정', icon: <CheckOutlined />, color: statusColor.confirmed },
  no: { text: '제외', icon: <CloseOutlined />, color: 'rgba(0,0,0,0.75)' },
  hold: { text: '보류', icon: <PauseOutlined />, color: '#475569' },
};

const ROW: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  padding: '5px 8px',
  borderBottom: '1px solid #f0f0f0',
};
const ELLIPSIS: CSSProperties = {
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
};

const revertWarning: Record<VerdictView, string> = {
  yes: "이 장면 뒤의 확정 장면은 '재확인 필요'로 바뀌어요. 번복한 뒤 다시 검색하세요.",
  no: '다시 검색하면 이 후보가 대기열에 다시 나와요.',
  hold: '이 후보가 대기열로 돌아가요.',
};

/** 번복 사유 입력(결정 기록에서는 사유가 필수, 요청서 R3) */
function RevertForm({
  decision,
  onRevert,
  loading,
}: {
  decision: DecisionView;
  onRevert: (reason: string) => void;
  loading: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  return (
    <Popover
      trigger="click"
      placement="leftTop"
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setReason('');
      }}
      title="이 판단을 번복할까요?"
      content={
        <Space direction="vertical" style={{ width: 280 }}>
          <div style={{ fontSize: 13 }}>{revertWarning[decision.verdict]}</div>
          <Input.TextArea
            rows={2}
            autoFocus
            placeholder="번복 사유 (필수, 예: 옷 색이 달라요)"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={500}
          />
          <Space style={{ width: '100%', justifyContent: 'flex-end' }}>
            <Button size="small" onClick={() => setOpen(false)}>
              취소
            </Button>
            <Button
              size="small"
              type="primary"
              disabled={!reason.trim()}
              loading={loading}
              onClick={() => {
                onRevert(reason.trim());
                setOpen(false);
                setReason('');
              }}
            >
              번복
            </Button>
          </Space>
        </Space>
      }
    >
      <Button size="small" loading={loading}>
        번복
      </Button>
    </Popover>
  );
}

interface DecisionLogProps {
  decisions: DecisionView[];
  onRevert: (decision: DecisionView, reason: string) => void;
  /** 번복 중인 판단 */
  revertingId?: string | null;
  readOnly?: boolean;
  loading?: boolean;
}

/**
 * 결정 기록: 한 건에 두 줄(장면 / 판단·담당자·시각)과 번복 버튼. 좁은 칸(260px)에 들어간다.
 * 기록은 지우지 않는다. 번복된 줄은 회색 취소선, 바로 아래에 번복 줄.
 */
export function DecisionLog({
  decisions,
  onRevert,
  revertingId = null,
  readOnly = false,
  loading,
}: DecisionLogProps) {
  if (loading) return <Spin size="small" style={{ display: 'block', padding: 16 }} />;
  if (!decisions.length)
    return (
      <div style={{ padding: 8, fontSize: 12, color: 'rgba(0,0,0,0.55)' }}>
        아직 판단 기록이 없어요.
      </div>
    );
  return (
    <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
      {toDecisionRows(decisions).map((r) => {
        const d = r.decision;
        const sc = d.scene;
        const by = `${r.byName} ${formatTime(r.at)}`;
        if (r.type === 'revert')
          return (
            <li
              key={r.key}
              className="num"
              title={`${formatDateTime(r.at)} ${r.byName}${d.revert?.reason ? ` · ${d.revert.reason}` : ''}`}
              style={{ ...ROW, paddingLeft: 40, fontSize: 12 }}
            >
              <span style={{ ...ELLIPSIS, color: '#b45309' }}>
                <RollbackOutlined /> 번복{d.revert?.reason && ` · ${d.revert.reason}`}
                <span style={{ color: 'rgba(0,0,0,0.55)' }}> · {by}</span>
              </span>
            </li>
          );
        const v = verdictLabel[d.verdict];
        const reverted = !!d.revert;
        const strike = reverted
          ? { color: '#8c8c8c', textDecoration: 'line-through' as const }
          : undefined;
        return (
          <li
            key={r.key}
            className="num"
            title={`${formatDateTime(r.at)} ${r.byName}`}
            style={{ ...ROW, borderBottom: reverted ? undefined : ROW.borderBottom }}
          >
            {sc && (
              <img
                src={sc.thumbnailUrl}
                alt=""
                width={24}
                height={30}
                style={{
                  borderRadius: 3,
                  objectFit: 'cover',
                  flex: 'none',
                  opacity: reverted ? 0.5 : 1,
                }}
              />
            )}
            <div style={{ flex: 1, minWidth: 0, lineHeight: '18px' }}>
              {/* 장면 정보는 화면이 아는 경우만(서버 기록에는 없음). 모르면 찍힌 시각만 보여 준다 */}
              <div style={{ ...ELLIPSIS, fontSize: 13, ...strike }}>
                {sc ? `${sc.cameraCode} ` : d.source === 'alert' ? '출현 알림 ' : '장면 '}
                {formatTime(sc?.startAt ?? d.observedAt)}
                {d.needsRecheck && (
                  <span style={{ marginLeft: 6, fontSize: 12, color: '#b45309' }}>재확인 필요</span>
                )}
              </div>
              <div style={{ ...ELLIPSIS, fontSize: 12, color: 'rgba(0,0,0,0.55)', ...strike }}>
                <span style={{ color: reverted ? undefined : v.color }}>
                  {v.icon} {v.text}
                </span>{' '}
                · {by}
              </div>
            </div>
            {!reverted && !readOnly && (
              <RevertForm
                decision={d}
                loading={revertingId === d.id}
                onRevert={(reason) => onRevert(d, reason)}
              />
            )}
          </li>
        );
      })}
    </ul>
  );
}
