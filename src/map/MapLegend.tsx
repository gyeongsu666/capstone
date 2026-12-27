import type { ReactNode } from 'react';
import { areaLevelColor, mapColor } from '@/theme';

/** 범례 항목. 화면마다 그 화면에 나오는 것만 넘긴다. */
export type LegendKey =
  | 'camera'
  | 'cameraNotAnalyzed'
  | 'caseCamera'
  | 'liveCamera'
  | 'absentCamera'
  | 'sector'
  | 'walkEdge'
  | 'detour'
  | 'danger'
  | 'route'
  | 'routePending'
  | 'routeRecheck'
  | 'currentCandidate'
  | 'area'
  | 'priority'
  | 'liveAlert';

const W = 16;
const H = 14;

const line = (color: string, dash: string | undefined, width: number) => (
  <svg width={W} height={H} aria-hidden>
    <line
      x1="1"
      y1={H / 2}
      x2={W - 1}
      y2={H / 2}
      stroke={color}
      strokeWidth={width}
      strokeDasharray={dash}
    />
  </svg>
);

const ITEMS: Record<LegendKey, { swatch: ReactNode; label: ReactNode }> = {
  camera: {
    swatch: (
      <svg width={W} height={H} aria-hidden>
        <circle
          cx={W / 2}
          cy={H / 2}
          r={6}
          fill={mapColor.camera}
          stroke="#fff"
          strokeWidth={1.5}
        />
      </svg>
    ),
    label: '카메라',
  },
  cameraNotAnalyzed: {
    swatch: (
      <svg width={W} height={H} aria-hidden>
        <circle
          cx={W / 2}
          cy={H / 2}
          r={6}
          fill={mapColor.cameraNotAnalyzed}
          stroke="#fff"
          strokeWidth={1.5}
        />
      </svg>
    ),
    label: '분석 전',
  },
  caseCamera: {
    swatch: (
      <svg width={W} height={H} aria-hidden>
        <rect x={W / 2 - 6} y={1} width={12} height={12} rx={2} fill={mapColor.camera} />
      </svg>
    ),
    label: '사건 영상',
  },
  liveCamera: {
    swatch: (
      <svg width={W} height={H} aria-hidden>
        <circle cx={W / 2} cy={H / 2} r={6} fill={mapColor.camera} />
        <circle
          cx={W / 2 + 3}
          cy={H / 2}
          r={2.5}
          fill={mapColor.liveAlert}
          stroke="#fff"
          strokeWidth={1}
        />
      </svg>
    ),
    label: '실시간 카메라',
  },
  absentCamera: {
    swatch: (
      <svg width={W} height={H} aria-hidden>
        <circle
          cx={W / 2}
          cy={H / 2}
          r={5.5}
          fill="#fff"
          stroke="rgba(0,0,0,0.5)"
          strokeWidth={1.5}
          strokeDasharray="2.5 2"
        />
      </svg>
    ),
    label: '안 찍힘',
  },
  sector: {
    swatch: (
      <svg width={W} height={H} aria-hidden>
        <path
          d={`M${W / 2} ${H} L3 2 Q${W / 2} -2 ${W - 3} 2 Z`}
          fill={mapColor.camera}
          opacity={0.3}
        />
      </svg>
    ),
    label: '촬영 방향',
  },
  walkEdge: { swatch: line(mapColor.walkEdge, '3 3', 2), label: '도보 경로' },
  detour: {
    swatch: line(mapColor.detour, '5 3', 3),
    label: <span style={{ color: '#b45309' }}>우회 의심</span>,
  },
  danger: {
    swatch: (
      <svg width={W} height={H} aria-hidden>
        <rect
          x={2}
          y={2}
          width={W - 4}
          height={H - 4}
          fill={mapColor.dangerZone}
          fillOpacity={0.15}
          stroke={mapColor.dangerZone}
          strokeDasharray="3 2"
        />
      </svg>
    ),
    label: <span style={{ color: mapColor.dangerZone }}>위험 지역</span>,
  },
  route: { swatch: line(mapColor.route, undefined, 4), label: '확정 동선' },
  routePending: {
    swatch: line(mapColor.routePending, '5 3', 4),
    label: <span style={{ color: '#b45309' }}>확인 대기</span>,
  },
  routeRecheck: {
    swatch: (
      <svg width={W} height={H} aria-hidden>
        <circle
          cx={W / 2}
          cy={H / 2}
          r={5}
          fill="#fff"
          stroke={mapColor.routePending}
          strokeWidth={2}
        />
      </svg>
    ),
    label: <span style={{ color: '#b45309' }}>재확인 필요</span>,
  },
  currentCandidate: {
    swatch: (
      <svg width={W} height={H} aria-hidden>
        <circle cx={W / 2} cy={H / 2} r={4} fill={mapColor.camera} />
        <circle
          cx={W / 2}
          cy={H / 2}
          r={6.5}
          fill="none"
          stroke={mapColor.currentCandidateRing}
          strokeWidth={1.5}
        />
      </svg>
    ),
    label: '지금 확인 중',
  },
  area: {
    swatch: (
      <svg width={26} height={H} aria-hidden>
        <rect x={1} y={2} width={8} height={10} fill={areaLevelColor.HIGH} opacity={0.75} />
        <rect x={9} y={2} width={8} height={10} fill={areaLevelColor.MID} opacity={0.6} />
        <rect x={17} y={2} width={8} height={10} fill={areaLevelColor.LOW} opacity={0.6} />
      </svg>
    ),
    label: '현재 위치 높음·중간·낮음',
  },
  priority: {
    swatch: (
      <svg width={W} height={H} aria-hidden>
        <rect
          x={2.5}
          y={1.5}
          width={11}
          height={11}
          rx={2}
          fill="#fff"
          stroke={areaLevelColor.HIGH}
          strokeWidth={1.5}
        />
        <path d="M7 5 L8.5 4 V10" fill="none" stroke={areaLevelColor.HIGH} strokeWidth={1.5} />
      </svg>
    ),
    label: '우선 수색 순서',
  },
  liveAlert: {
    swatch: (
      <svg width={W} height={H} aria-hidden>
        <circle cx={W / 2} cy={H / 2} r={4} fill={mapColor.liveAlert} />
        <circle
          cx={W / 2}
          cy={H / 2}
          r={6.5}
          fill="none"
          stroke={mapColor.liveAlert}
          strokeWidth={1}
          opacity={0.6}
        />
      </svg>
    ),
    label: <span style={{ color: mapColor.liveAlert }}>실시간 출현</span>,
  },
};

/** 범례: 지도 왼쪽 아래에 항상, 그 화면에 나오는 요소만. 색과 모양·선 종류를 함께 보여준다. */
export function MapLegend({ items }: { items: LegendKey[] }) {
  return (
    <div
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        gap: '0 8px',
        maxWidth: 360,
        padding: '3px 8px',
        lineHeight: '18px',
        background: 'rgba(255,255,255,0.95)',
        border: '1px solid #e5e7eb',
        borderRadius: 6,
        fontSize: 12,
        color: 'rgba(0,0,0,0.75)',
        boxShadow: '0 1px 4px rgba(0,0,0,0.1)',
      }}
    >
      {items.map((k) => (
        <span key={k} style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
          {ITEMS[k].swatch}
          {ITEMS[k].label}
        </span>
      ))}
    </div>
  );
}
