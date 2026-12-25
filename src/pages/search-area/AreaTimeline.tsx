import { Button, Slider, Tooltip } from 'antd';
import { CaretRightFilled, PauseOutlined } from '@ant-design/icons';
import { formatTime } from '@/utils/format';

interface AreaTimelineProps {
  basisIso: string;
  /** 시점들(ISO). 슬라이더의 마지막 칸은 '지금' */
  steps: string[];
  /** 지금 보는 칸. steps.length면 '지금' */
  index: number;
  onIndex: (index: number) => void;
  playing: boolean;
  onTogglePlay: () => void;
  /** 받아 둔 시점 수(재생 준비 표시) */
  loaded: number;
  /** 받기 시작했는지(재생·이동을 한 번이라도 했는지) */
  started: boolean;
}

const minutesAfter = (basisIso: string, iso: string) =>
  Math.round((new Date(iso).getTime() - new Date(basisIso).getTime()) / 60_000);

/** 지도 왼쪽 위 레이어 토글 밑: ▶ | 슬라이더 | +12분 (21:58) | 지금 */
export function AreaTimeline({
  basisIso,
  steps,
  index,
  onIndex,
  playing,
  onTogglePlay,
  loaded,
  started,
}: AreaTimelineProps) {
  const now = index >= steps.length;
  const label = now
    ? '지금'
    : `+${minutesAfter(basisIso, steps[index])}분 (${formatTime(steps[index])})`;
  const preparing = started && loaded < steps.length;
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        width: 420,
        maxWidth: '100%',
        boxSizing: 'border-box',
        padding: '4px 10px',
        background: '#fff',
        borderRadius: 8,
        boxShadow: '0 1px 4px rgba(0,0,0,0.15)',
      }}
    >
      <Tooltip title={playing ? '멈춤' : '기준 시각부터 지금까지 범위가 퍼지는 모습 재생'}>
        <Button
          size="small"
          type="primary"
          shape="circle"
          aria-label={playing ? '멈춤' : '재생'}
          icon={playing ? <PauseOutlined /> : <CaretRightFilled />}
          onClick={onTogglePlay}
        />
      </Tooltip>
      <Slider
        style={{ flex: 1, margin: '0 4px' }}
        min={0}
        max={steps.length}
        value={index}
        onChange={onIndex}
        tooltip={{ open: false }}
        ariaLabelForHandle="범위 시점"
      />
      <span className="num" style={{ fontSize: 13, minWidth: 104, whiteSpace: 'nowrap' }}>
        {preparing ? `범위 계산 중 ${loaded}/${steps.length}` : label}
      </span>
      <Button size="small" disabled={now && !playing} onClick={() => onIndex(steps.length)}>
        지금
      </Button>
    </div>
  );
}
