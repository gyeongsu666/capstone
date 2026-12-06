import {
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { CustomOverlayMap, Polygon, Polyline } from 'react-kakao-maps-sdk';
import type { LatLngView } from '@/api/view';

export interface MapPolygonProps {
  path: LatLngView[] | LatLngView[][];
  strokeWeight?: number;
  strokeColor?: string;
  strokeOpacity?: number;
  strokeStyle?:
    | 'solid'
    | 'shortdash'
    | 'shortdot'
    | 'shortdashdot'
    | 'shortdashdotdot'
    | 'dot'
    | 'dash'
    | 'longdash'
    | 'dashdot'
    | 'longdashdot'
    | 'longdashdotdot';
  fillColor?: string;
  fillOpacity?: number;
  zIndex?: number;
  /** 3D 캠퍼스 지도에서 건물에 파묻히지 않고 위로 선명하게 표시(카메라 부채꼴 등) */
  alwaysOnTop?: boolean;
}

export type RouteVisualVariant = 'route' | 'pending' | 'selected' | 'draft' | 'detour' | 'edge';

export interface MapPolylineProps {
  path: LatLngView[];
  strokeWeight?: number;
  strokeColor?: string;
  strokeOpacity?: number;
  strokeStyle?:
    | 'solid'
    | 'shortdash'
    | 'shortdot'
    | 'shortdashdot'
    | 'shortdashdotdot'
    | 'dot'
    | 'dash'
    | 'longdash'
    | 'dashdot'
    | 'longdashdot'
    | 'longdashdotdot';
  zIndex?: number;
  /** 3D 캠퍼스 지도 입체 경로 스타일(카카오맵에서는 무시) */
  variant?: RouteVisualVariant;
  onClick?: () => void;
}

export interface MapOverlayProps {
  position: LatLngView;
  xAnchor?: number;
  yAnchor?: number;
  zIndex?: number;
  clickable?: boolean;
  /** 3D 시점에서 앞쪽 건물 뒤에 있을 때 가려짐 처리(카메라 마커용) */
  occludeByBuildings?: boolean;
  /** 3D 투영 높이(1:1m 기준 기본 11m, 카메라는 7.5m) */
  elevation?: number;
  children?: ReactNode;
}

export interface OverlayRegistration {
  id: string;
  position: LatLngView;
  xAnchor: number;
  yAnchor: number;
  zIndex: number;
  occludeByBuildings: boolean;
  elevation: number;
  el: HTMLDivElement;
}

export interface Campus3DContextValue {
  engine: 'campus3d';
  overlayContainer: HTMLDivElement | null;
  upsertPolygon: (id: string, spec: MapPolygonProps) => void;
  removePolygon: (id: string) => void;
  upsertPolyline: (id: string, spec: MapPolylineProps) => void;
  removePolyline: (id: string) => void;
  upsertOverlay: (reg: OverlayRegistration) => void;
  removeOverlay: (id: string) => void;
}

const MapEngineContext = createContext<Campus3DContextValue | null>(null);

export const MapEngineProvider = MapEngineContext.Provider;

function ringKey(ring: LatLngView[]): string {
  if (ring.length === 0) return '';
  const f = ring[0];
  const m = ring[ring.length >> 1];
  const l = ring[ring.length - 1];
  return `${ring.length}:${f.lat.toFixed(6)},${f.lng.toFixed(6)}|${m.lat.toFixed(6)},${m.lng.toFixed(6)}|${l.lat.toFixed(6)},${l.lng.toFixed(6)}`;
}

function polygonPathKey(path: LatLngView[] | LatLngView[][]): string {
  if (!path.length) return '';
  if (Array.isArray(path[0])) {
    return (path as LatLngView[][]).map(ringKey).join(';');
  }
  return ringKey(path as LatLngView[]);
}

/** 3D 캠퍼스 지도 / 카카오맵 공용 다각형 레이어 */
export function MapPolygon(props: MapPolygonProps) {
  const ctx = useContext(MapEngineContext);
  const id = useId();
  const {
    path,
    strokeWeight,
    strokeColor,
    strokeOpacity,
    strokeStyle,
    fillColor,
    fillOpacity,
    zIndex,
    alwaysOnTop,
  } = props;
  const pathKey = useMemo(() => (ctx ? polygonPathKey(path) : ''), [ctx, path]);
  const latestPathRef = useRef(path);

  useEffect(() => {
    latestPathRef.current = path;
  }, [path]);

  useEffect(() => {
    if (!ctx) return;
    ctx.upsertPolygon(id, {
      path: latestPathRef.current,
      strokeWeight,
      strokeColor,
      strokeOpacity,
      strokeStyle,
      fillColor,
      fillOpacity,
      zIndex,
      alwaysOnTop,
    });
    return () => ctx.removePolygon(id);
  }, [
    ctx,
    id,
    pathKey,
    strokeWeight,
    strokeColor,
    strokeOpacity,
    strokeStyle,
    fillColor,
    fillOpacity,
    zIndex,
    alwaysOnTop,
  ]);

  if (ctx) return null;
  const { alwaysOnTop: _alwaysOnTop, ...kakaoProps } = props;
  void _alwaysOnTop;
  return <Polygon {...kakaoProps} />;
}

/** 3D 캠퍼스 지도 / 카카오맵 공용 선(경로) 레이어 */
export function MapPolyline(props: MapPolylineProps) {
  const ctx = useContext(MapEngineContext);
  const id = useId();
  const {
    path,
    strokeWeight,
    strokeColor,
    strokeOpacity,
    strokeStyle,
    zIndex,
    variant,
    onClick,
  } = props;
  const pathKey = useMemo(() => (ctx ? ringKey(path) : ''), [ctx, path]);
  const latestPathRef = useRef(path);
  const onClickRef = useRef(onClick);
  const hasClick = Boolean(onClick);

  useEffect(() => {
    latestPathRef.current = path;
  }, [path]);

  useEffect(() => {
    onClickRef.current = onClick;
  }, [onClick]);

  useEffect(() => {
    if (!ctx) return;
    ctx.upsertPolyline(id, {
      path: latestPathRef.current,
      strokeWeight,
      strokeColor,
      strokeOpacity,
      strokeStyle,
      zIndex,
      variant,
      onClick: hasClick ? () => onClickRef.current?.() : undefined,
    });
    return () => ctx.removePolyline(id);
  }, [
    ctx,
    id,
    pathKey,
    strokeWeight,
    strokeColor,
    strokeOpacity,
    strokeStyle,
    zIndex,
    variant,
    hasClick,
  ]);

  if (ctx) return null;
  const { variant: _variant, ...kakaoProps } = props;
  void _variant;
  return <Polyline {...kakaoProps} />;
}

/** 3D 캠퍼스 지도 / 카카오맵 공용 마커·오버레이 레이어 */
export function MapOverlay({
  position,
  xAnchor = 0.5,
  yAnchor = 0.5,
  zIndex = 20,
  clickable = false,
  occludeByBuildings = false,
  elevation = 11,
  children,
}: MapOverlayProps) {
  const ctx = useContext(MapEngineContext);
  const id = useId();
  const elRef = useRef<HTMLDivElement | null>(null);
  const { lat, lng } = position;

  useLayoutEffect(() => {
    if (!ctx || !elRef.current) return;
    ctx.upsertOverlay({
      id,
      position: { lat, lng },
      xAnchor,
      yAnchor,
      zIndex,
      occludeByBuildings,
      elevation,
      el: elRef.current,
    });
    return () => ctx.removeOverlay(id);
  }, [ctx, id, lat, lng, xAnchor, yAnchor, zIndex, occludeByBuildings, elevation]);

  if (ctx) {
    if (!ctx.overlayContainer) return null;
    return createPortal(
      <div
        ref={elRef}
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          zIndex,
          display: 'none',
          pointerEvents: clickable ? 'auto' : 'none',
          willChange: 'transform',
        }}
      >
        {children}
      </div>,
      ctx.overlayContainer,
    );
  }

  return (
    <CustomOverlayMap
      position={position}
      xAnchor={xAnchor}
      yAnchor={yAnchor}
      zIndex={zIndex}
      clickable={clickable}
    >
      {children}
    </CustomOverlayMap>
  );
}
