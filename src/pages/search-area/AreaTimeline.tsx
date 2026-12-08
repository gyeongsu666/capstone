import { Button, Slider, Tooltip } from 'antd';
import { CaretRightFilled, PauseOutlined } from '@ant-design/icons';
import { mapColor } from '@/theme';
import type { PlaybackSpeed, RouteTimelineFrame } from '@/utils/areaTimeline';
import { formatTime } from '@/utils/format';

interface AreaTimelineProps {
  basisIso: string;
  /** 확정 동선 순차 재생 프레임(확정 장면이 2개 미만이면 빈 배열) */
  routeFrames?: RouteTimelineFrame[];
  /** 예상 범위 시점들(ISO). 슬라이더의 마지막 칸은 '지금' */
  steps: string[];
  /** 통합 타임라인 인덱스: 0..routeFrames.length-1=확정 동선, routeFrames.length..total-1=예상 범위, total='지금' */
  index: number;
  onIndex: (index: number) => void;
  playing: boolean;
  onTogglePlay: () => void;
  /** 받아 둔 예상 범위 시점 수(재생 준비 표시) */
  loaded: number;
  /** 받기 시작했는지(재생·이동을 한 번이라도 했는지) */
  started: boolean;
  /** 재생 배속(0.5x / 1x / 2x) */
  speed?: PlaybackSpeed;
  onCycleSpeed?: () => void;
}

const minutesAfter = (basisIso: string, iso: string) =>
  Math.round((new Date(iso).getTime() - new Date(basisIso).getTime()) / 60_000);

/** 지도 왼쪽 위 레이어 토글 밑: ▶ | 슬라이더 | 동선 14:05 / +12분 (14:22) | 지금 */
export function AreaTimeline({
  basisIso,
  routeFrames = [],
  steps,
  index,
  onIndex,
  playing,
  onTogglePlay,
  loaded,
  started,
  speed = 1,
  onCycleSpeed,
}: AreaTimelineProps) {
  const routeCount = routeFrames.length;
  const totalSteps = routeCount + steps.length;
  const now = index >= totalSteps;
  const inRoute = !now && index < routeCount;
  const areaIdx = index - routeCount;
  const label = now
    ? '지금'
    : inRoute
      ? `동선 ${formatTime(routeFrames[index].timeIso)}`
      : `+${minutesAfter(basisIso, steps[areaIdx])}분 (${formatTime(steps[areaIdx])})`;
  const preparing = started && loaded < steps.length;
  const tooltipText = playing
    ? '멈춤'
    : routeCount > 0
      ? '확정 동선부터 현재 위치 범위 확산까지 순서대로 재생'
      : '기준 시각부터 지금까지 범위가 퍼지는 모습 재생';

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        width: 488,
        maxWidth: 'calc(100vw - 48px)',
        padding: '4px 10px',
        background: '#fff',
        borderRadius: 8,
        boxShadow: '0 1px 4px rgba(0,0,0,0.15)',
      }}
    >
      <Tooltip title={tooltipText}>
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
        max={totalSteps}
        value={index}
        onChange={onIndex}
        tooltip={{ open: false }}
        ariaLabelForHandle="동선 및 범위 시점"
      />
      <span className="num" style={{ fontSize: 13, minWidth: 124, whiteSpace: 'nowrap' }}>
        {inRoute && (
          <span
            style={{
              display: 'inline-block',
              width: 7,
              height: 7,
              borderRadius: '50%',
              background: mapColor.route,
              marginRight: 5,
              verticalAlign: 'middle',
            }}
          />
        )}
        {preparing && !playing && !inRoute ? `범위 계산 중 ${loaded}/${steps.length}` : label}
        {preparing && playing && !inRoute && (
          <span style={{ marginLeft: 4, fontSize: 11, color: 'rgba(0,0,0,0.45)' }}>
            ({loaded}/{steps.length})
          </span>
        )}
      </span>
      {onCycleSpeed && (
        <Tooltip title="재생 속도 변경 (0.5x · 1x · 2x)">
          <Button
            size="small"
            className="num"
            style={{ minWidth: 42, paddingInline: 6 }}
            aria-label={`재생 속도 ${speed}배`}
            onClick={onCycleSpeed}
          >
            {speed}x
          </Button>
        </Tooltip>
      )}
      <Button size="small" disabled={now && !playing} onClick={() => onIndex(totalSteps)}>
        지금
      </Button>
    </div>
  );
}
