import type { CandidateView } from '@/api/view';
import { PRIMARY, statusColor } from '@/theme';
import { formatSimilarity, formatTime } from '@/utils/format';

interface CandidateCardProps {
  candidate: CandidateView;
  /** 지금 확인 중인 후보(파랑 강조) */
  active?: boolean;
  /** 방금 검색에서 새로 나온 후보 */
  isNew?: boolean;
  onClick?: () => void;
}

/** 후보 카드(좁은 대기열의 한 줄): 썸네일, 카메라, 시각, 유사도. 근거는 마우스를 올리면 보인다 */
export function CandidateCard({ candidate: c, active, isNew, onClick }: CandidateCardProps) {
  const muted = c.belowThreshold || c.status === 'rejected';
  // 한 줄에 표시는 하나만(급한 것부터)
  const mark =
    c.status === 'needs_recheck'
      ? { text: '재확인 필요', color: statusColor.pending }
      : c.status === 'held'
        ? { text: '보류', color: statusColor.excluded }
        : c.outOfFilter
          ? { text: '필터 밖', color: statusColor.pending }
          : isNew
            ? { text: '새 후보', color: PRIMARY }
            : null;
  return (
    <div
      title={[
        `${c.scene.cameraCode} ${formatTime(c.scene.startAt)}`,
        ...c.reasons.map((r) => r.text),
      ].join('\n')}
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
      aria-current={active || undefined}
      onClick={onClick}
      onKeyDown={(e) => {
        if (onClick && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          onClick();
        }
      }}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        padding: '4px 8px',
        minHeight: 40,
        cursor: onClick ? 'pointer' : undefined,
        background: active ? '#e6f0ff' : undefined,
        boxShadow: active ? `inset 3px 0 0 ${PRIMARY}` : undefined,
        borderBottom: '1px solid #f0f0f0',
      }}
    >
      <img
        src={c.scene.thumbnailUrl}
        alt=""
        width={28}
        height={35}
        style={{ borderRadius: 4, objectFit: 'cover', flex: 'none', opacity: muted ? 0.6 : 1 }}
      />
      <div className="num" style={{ flex: 1, minWidth: 0, lineHeight: 1.35 }}>
        <div
          style={{
            fontSize: 12,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {c.scene.cameraCode}
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
          <span>{formatTime(c.scene.startAt)}</span>
          <b style={{ color: muted ? statusColor.excluded : active ? PRIMARY : undefined }}>
            {formatSimilarity(c.similarity)}
          </b>
        </div>
        {mark && <div style={{ fontSize: 12, color: mark.color }}>{mark.text}</div>}
      </div>
    </div>
  );
}
