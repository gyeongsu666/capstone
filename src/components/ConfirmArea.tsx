import { useEffect, useState } from 'react';
import { Alert, Button, Popover, Tag } from 'antd';
import { CheckOutlined, CloseOutlined, PlayCircleOutlined } from '@ant-design/icons';
import { useSceneDetail } from '@/api/tracking';
import type { CandidateView, VerdictView } from '@/api/view';
import { ReasonItem, ReasonList } from '@/components/ReasonList';
import { ClipPlayer, VideoPlayerModal } from '@/components/VideoPlayer';
import { statusColor } from '@/theme';
import { formatSimilarity, formatTime } from '@/utils/format';

const verdictDone: Record<VerdictView, string> = {
  yes: '확정함',
  no: '제외함',
  hold: '보류함',
};

interface ConfirmAreaProps {
  candidate: CandidateView;
  onDecide: (verdict: VerdictView) => void;
  /** 저장 중인 판단 */
  pending?: VerdictView | null;
  /** 공동 담당자가 먼저 판단함: 버튼 대신 안내 */
  decidedBy?: { name: string; verdict: VerdictView } | null;
  /** 종료된 사건 등 */
  readOnly?: boolean;
  /** 판단할 수 없는 이유(기본: 종료된 사건) */
  readOnlyReason?: string;
  /** 단축키 Y / N (화면에 확인 영역이 하나일 때만 켠다) */
  shortcuts?: boolean;
}

const isTyping = (el: EventTarget | null) =>
  el instanceof HTMLElement &&
  (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));

/**
 * 확인 영역(좁은 칸): 후보 인물 사진, 카메라·시각·유사도, 예/아니요/보류.
 * 영상은 버튼에 마우스를 올리면 근거와 함께 옆에 뜨고, 누르면 크게 본다.
 */
export function ConfirmArea({
  candidate: c,
  onDecide,
  pending = null,
  decidedBy = null,
  readOnly = false,
  readOnlyReason = '종료된 사건이라 판단할 수 없어요.',
  shortcuts = true,
}: ConfirmAreaProps) {
  const canDecide = !decidedBy && !readOnly && !pending;

  useEffect(() => {
    if (!shortcuts || !canDecide) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
      // e.code를 써서 한글 입력 상태(ㅛ/ㅜ)에서도 동작
      if (e.code === 'KeyY') onDecide('yes');
      else if (e.code === 'KeyN') onDecide('no');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [shortcuts, canDecide, onDecide]);

  // 후보 장면: 대기열 응답에는 재생 주소가 없어 장면 상세(재생 주소·박스)를 받는다
  const { data: detail, isLoading: detailLoading } = useSceneDetail(c.scene.id);
  const [preview, setPreview] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const hasOverlap = c.reasons.some((r) => r.kind === 'overlap');

  // 판단을 뒤집을 만한 근거만 바로 보이고, 나머지는 영상과 함께 본다
  const against = c.reasons.filter(
    (r) => r.kind === 'time_short' || r.kind === 'direction_mismatch',
  );

  const expand = () => {
    setPreview(false);
    setExpanded(true);
  };

  return (
    <section
      aria-label="확인 요청"
      style={{
        height: '100%',
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        background: '#fff',
        borderRadius: 8,
        padding: 12,
        overflowY: 'auto',
      }}
    >
      <div style={{ position: 'relative', flex: '1 1 0', minHeight: 120 }}>
        <img
          src={c.scene.thumbnailUrl}
          alt="후보 인물"
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            objectFit: 'contain',
            background: '#1f2937',
            borderRadius: 6,
          }}
        />
        <Popover
          open={preview}
          onOpenChange={setPreview}
          trigger={['hover', 'focus']}
          placement="right"
          destroyOnHidden
          content={
            <div style={{ width: 480 }}>
              <ClipPlayer
                scene={detail?.scene ?? c.scene}
                track={detail?.track}
                loading={detailLoading}
              />
              <div style={{ marginTop: 8 }}>
                <ReasonList reasons={c.reasons} max={3} inline />
              </div>
            </div>
          }
        >
          <Button
            size="small"
            icon={<PlayCircleOutlined />}
            onClick={expand}
            style={{ position: 'absolute', right: 6, bottom: 6 }}
          >
            영상
          </Button>
        </Popover>
      </div>

      <div style={{ flex: 'none' }}>
        <div className="num" style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
          <span style={{ fontWeight: 600, flex: 1, minWidth: 0 }}>
            {c.scene.cameraCode} {formatTime(c.scene.startAt)}
          </span>
          <span title="유사도" style={{ fontSize: 20, fontWeight: 700 }}>
            {formatSimilarity(c.similarity)}
          </span>
        </div>
        {(c.isQueryScene || hasOverlap || c.outOfFilter || c.status === 'needs_recheck') && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
            {c.isQueryScene && <Tag color="blue">기준 장면</Tag>}
            {hasOverlap && <Tag color="orange">사람 겹침</Tag>}
            {c.outOfFilter && <Tag color="orange">필터 밖</Tag>}
            {c.status === 'needs_recheck' && <Tag color="orange">재확인 필요</Tag>}
          </div>
        )}
        {against.map((r) => (
          <div key={r.kind}>
            <ReasonItem reason={r} />
          </div>
        ))}
      </div>

      <div style={{ flex: 'none' }}>
        {decidedBy ? (
          <Alert
            type="info"
            showIcon
            message={`${decidedBy.name}님이 ${verdictDone[decidedBy.verdict]}`}
          />
        ) : readOnly ? (
          <Alert type="warning" showIcon message={readOnlyReason} />
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
            <Button
              type="primary"
              size="large"
              icon={<CheckOutlined />}
              title="단축키 Y"
              loading={pending === 'yes'}
              disabled={!!pending && pending !== 'yes'}
              onClick={() => onDecide('yes')}
              style={{
                gridColumn: '1 / -1',
                background: statusColor.confirmed,
                borderColor: statusColor.confirmed,
              }}
            >
              맞아요
            </Button>
            <Button
              icon={<CloseOutlined />}
              title="단축키 N"
              loading={pending === 'no'}
              disabled={!!pending && pending !== 'no'}
              onClick={() => onDecide('no')}
            >
              아니요
            </Button>
            <Button
              title="대기열 맨 뒤로 보내기"
              loading={pending === 'hold'}
              disabled={!!pending && pending !== 'hold'}
              onClick={() => onDecide('hold')}
            >
              보류
            </Button>
          </div>
        )}
      </div>
      <VideoPlayerModal
        scene={expanded && detail ? detail.scene : null}
        track={detail?.track}
        onClose={() => setExpanded(false)}
      />
    </section>
  );
}
