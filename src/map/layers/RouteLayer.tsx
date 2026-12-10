import { useMemo, type CSSProperties } from 'react';
import { CustomOverlayMap, Polyline } from 'react-kakao-maps-sdk';
import type { LatLngView, RouteMapView } from '@/api/view';
import { mapColor } from '@/theme';

const circle = (bg: string, border: string): CSSProperties => ({
  display: 'grid',
  placeItems: 'center',
  width: 26,
  height: 26,
  borderRadius: '50%',
  background: bg,
  color: '#fff',
  fontSize: 13,
  fontWeight: 700,
  border: `3px solid ${border}`,
  boxShadow: '0 1px 4px rgba(0,0,0,0.35)',
});

const M_PER_DEG = 111_320;

/** 경로를 따라 일정 간격마다 놓을 진행 방향 화살표(위치 + 화면 기준 각도) */
function routeArrows(path: LatLngView[], maxArrows = 14, minGapM = 35) {
  if (path.length < 2) return [];
  const segs: { a: LatLngView; b: LatLngView; len: number; deg: number }[] = [];
  let total = 0;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1];
    const b = path[i];
    const k = Math.cos((a.lat * Math.PI) / 180);
    const dx = (b.lng - a.lng) * M_PER_DEG * k;
    const dy = (b.lat - a.lat) * M_PER_DEG;
    const len = Math.hypot(dx, dy);
    if (len < 0.5) continue;
    // 화면은 y가 아래로 커진다: 북쪽(+dy)은 위쪽
    segs.push({ a, b, len, deg: (Math.atan2(-dy, dx) * 180) / Math.PI });
    total += len;
  }
  if (total < minGapM) return [];
  const gap = Math.max(minGapM, total / maxArrows);
  const out: { pos: LatLngView; deg: number }[] = [];
  let next = gap / 2;
  let acc = 0;
  for (const s of segs) {
    while (next <= acc + s.len) {
      const t = (next - acc) / s.len;
      out.push({
        pos: { lat: s.a.lat + (s.b.lat - s.a.lat) * t, lng: s.a.lng + (s.b.lng - s.a.lng) * t },
        deg: s.deg,
      });
      next += gap;
    }
    acc += s.len;
  }
  return out;
}

function Arrow({ deg, color }: { deg: number; color: string }) {
  return (
    <svg
      width={20}
      height={20}
      viewBox="0 0 20 20"
      aria-hidden
      data-route-arrow
      style={{ display: 'block', transform: `rotate(${deg}deg)`, pointerEvents: 'none' }}
    >
      <circle cx={10} cy={10} r={9} fill={color} stroke="#fff" strokeWidth={2} />
      <path d="M7 5.5 L14.5 10 L7 14.5 Z" fill="#fff" />
    </svg>
  );
}

/** 동선: 확정 = 흰 테두리 굵은 초록 실선 + 진행 방향 화살표 + 순번 원, 확인 대기 = 굵은 주황 점선 + "?" 원 */
export function RouteLayer({ route }: { route: RouteMapView }) {
  const arrows = useMemo(() => routeArrows(route.path), [route.path]);
  return (
    <>
      {route.path.length > 1 && (
        <>
          <Polyline
            path={route.path}
            strokeWeight={10}
            strokeColor="#fff"
            strokeOpacity={0.9}
            strokeStyle="solid"
            zIndex={5}
          />
          <Polyline
            path={route.path}
            strokeWeight={6}
            strokeColor={mapColor.route}
            strokeOpacity={1}
            strokeStyle="solid"
            zIndex={6}
          />
        </>
      )}
      {arrows.map((a, i) => (
        <CustomOverlayMap key={`arrow-${i}`} position={a.pos} zIndex={7}>
          <Arrow deg={a.deg} color={mapColor.route} />
        </CustomOverlayMap>
      ))}
      {route.pending && (
        <>
          <Polyline
            path={route.pending.path}
            strokeWeight={5}
            strokeColor={mapColor.routePending}
            strokeOpacity={0.95}
            strokeStyle="dash"
            zIndex={6}
          />
          <CustomOverlayMap position={route.pending.location} zIndex={41} yAnchor={1.4}>
            <span style={circle(mapColor.routePending, '#fff')} title="확인 대기">
              ?
            </span>
          </CustomOverlayMap>
        </>
      )}
      {route.stops.map((s) => (
        <CustomOverlayMap key={s.order} position={s.location} zIndex={40} yAnchor={1.4}>
          <span
            className="num"
            style={
              s.status === 'confirmed'
                ? circle(mapColor.route, '#fff')
                : circle('#fff', mapColor.routePending)
            }
            title={s.status === 'confirmed' ? `${s.order}번 확정` : `${s.order}번 재확인 필요`}
          >
            <span style={{ color: s.status === 'confirmed' ? '#fff' : mapColor.routePending }}>
              {s.order}
            </span>
          </span>
        </CustomOverlayMap>
      ))}
    </>
  );
}
