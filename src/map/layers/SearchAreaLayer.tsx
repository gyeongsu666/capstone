import { Fragment } from 'react';
import { DisconnectOutlined } from '@ant-design/icons';
import { CustomOverlayMap, Polygon } from 'react-kakao-maps-sdk';
import type {
  AreaDataEdgeView,
  AreaLevelPolygons,
  AreaLevelView,
  PolygonView,
  PriorityZoneView,
} from '@/api/view';
import { areaLevelColor } from '@/theme';

const LEVEL_COLOR: Record<AreaLevelView, string> = {
  high: areaLevelColor.HIGH,
  mid: areaLevelColor.MID,
  low: areaLevelColor.LOW,
};
const LEVEL_OPACITY: Record<AreaLevelView, number> = { high: 0.55, mid: 0.4, low: 0.35 };
/** 낮음 → 중간 → 높음 순으로 쌓는다 */
const ORDER: AreaLevelView[] = ['low', 'mid', 'high'];

interface SearchAreaLayerProps {
  levels: AreaLevelPolygons[];
  /** 단계 경계를 옅어지게 잇는 띠(서버 level_fades) */
  fades?: { level: AreaLevelView; fade: number; polygons: PolygonView[] }[];
  priorityZones?: PriorityZoneView[];
  /** 길 지도가 끝나 범위가 끊긴 곳 */
  dataEdges?: AreaDataEdgeView[];
}

const LEVEL_TEXT: Record<AreaLevelView, string> = { high: '높음', mid: '중간', low: '낮음' };

/** 현재 위치 범위: 길을 따라 퍼진 채운 영역, 3단계 보라 진하기(동심원 아님) + 우선 수색 구역 번호 */
export function SearchAreaLayer({
  levels,
  fades = [],
  priorityZones = [],
  dataEdges = [],
}: SearchAreaLayerProps) {
  const sorted = [...levels].sort((a, b) => ORDER.indexOf(a.level) - ORDER.indexOf(b.level));
  return (
    <>
      {sorted.map((l, li) => (
        <Fragment key={l.level}>
          {l.polygons.map((poly, i) => (
            <Polygon
              key={`${l.level}-${i}`}
              path={poly}
              strokeWeight={1}
              strokeColor={LEVEL_COLOR[l.level]}
              strokeOpacity={0.8}
              fillColor={LEVEL_COLOR[l.level]}
              fillOpacity={LEVEL_OPACITY[l.level]}
              zIndex={1 + li}
            />
          ))}
        </Fragment>
      ))}
      {/* 경계 띠: 안쪽 단계 색을 바깥쪽으로 갈수록 옅게 겹쳐, 단계가 바뀌는 곳이 끊기지 않고 이어지게 */}
      {fades.map((f, fi) =>
        f.polygons.map((poly, i) => (
          <Polygon
            key={`fade-${fi}-${i}`}
            path={poly}
            strokeWeight={0}
            strokeOpacity={0}
            fillColor={LEVEL_COLOR[f.level]}
            fillOpacity={LEVEL_OPACITY[f.level] * f.fade}
            zIndex={1 + ORDER.indexOf(f.level)}
          />
        )),
      )}
      {dataEdges.map((e) => (
        <CustomOverlayMap
          key={`${e.location.lat},${e.location.lng}`}
          position={e.location}
          yAnchor={1.2}
          zIndex={34}
        >
          <span
            className="num"
            title={`이 너머 길 정보 없음 · ${LEVEL_TEXT[e.level]} 범위부터 닿음 · 약 ${Math.round(e.remainingM)}m 더 갈 수 있음`}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '1px 6px',
              borderRadius: 10,
              background: '#fff',
              border: `1px dashed ${LEVEL_COLOR[e.level]}`,
              color: LEVEL_COLOR[e.level],
              fontSize: 12,
              whiteSpace: 'nowrap',
            }}
          >
            <DisconnectOutlined />길 정보 끝
          </span>
        </CustomOverlayMap>
      ))}
      {priorityZones.map((z) => (
        <CustomOverlayMap key={z.rank} position={z.center} zIndex={35}>
          <span
            className="num"
            title={`우선 수색 ${z.rank}: ${z.name}`}
            style={{
              display: 'grid',
              placeItems: 'center',
              width: 24,
              height: 24,
              borderRadius: 4,
              background: '#fff',
              color: areaLevelColor.HIGH,
              border: `2px solid ${areaLevelColor.HIGH}`,
              fontSize: 13,
              fontWeight: 700,
            }}
          >
            {z.rank}
          </span>
        </CustomOverlayMap>
      ))}
    </>
  );
}
