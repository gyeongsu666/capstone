import { lazy, Suspense, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Map, useKakaoLoader, ZoomControl } from 'react-kakao-maps-sdk';
import { Button, Segmented, Spin } from 'antd';
import { EnvironmentOutlined, WarningOutlined } from '@ant-design/icons';
import type { CameraView, LatLngView } from '@/api/view';
import { getWebGLSupport, isForce3D, setForce3D } from '@/map/campus3d/webglSupport';

const Campus3DMap = lazy(() =>
  import('@/map/campus3d/Campus3DMap').then((m) => ({ default: m.Campus3DMap })),
);

const KAKAO_KEY = import.meta.env.VITE_KAKAO_MAP_KEY;

/** 기본 중심: 국립목포대학교 도림캠퍼스(무안군 청계면) */
const DEFAULT_CENTER: LatLngView = { lat: 34.9103, lng: 126.4378 };

export type BaseMapType = 'ROADMAP' | 'HYBRID';
export type MapMode = 'campus3d' | 'campus2d' | 'kakao-road' | 'kakao-hybrid';

const MAP_MODE_STORAGE_KEY = 'left_map_mode';

function loadSavedMode(): MapMode {
  try {
    const v = localStorage.getItem(MAP_MODE_STORAGE_KEY);
    if (v === 'campus3d' || v === 'campus2d' || v === 'kakao-road' || v === 'kakao-hybrid') {
      return v;
    }
  } catch {
    // ignore
  }
  return 'campus3d';
}

interface KakaoMapProps {
  campusToolCameras?: CameraView[];
  /** 지도 위에 그리는 레이어(MapPolygon · MapPolyline · MapOverlay) */
  children?: ReactNode;
  center?: LatLngView;
  level?: number;
  /** 처음 한 번 이 점들이 모두 보이게 맞춘다 */
  fitTo?: LatLngView[];
  /** 지도 왼쪽 위(레이어 토글) */
  topLeft?: ReactNode;
  /** 지도 왼쪽 아래(범례) */
  bottomLeft?: ReactNode;
  /** 왼쪽 위 아래 줄(범위 재생 막대). 레이어 토글과 겹치지 않게 그 밑에 쌓는다 */
  belowTopLeft?: ReactNode;
  onClick?: (pos: LatLngView) => void;
  /** 지도 커서 모양(위치 찍기·그리기 모드에서는 'crosshair') */
  cursor?: 'grab' | 'crosshair';
  /** 3D 캠퍼스 지도 나무 표시 여부(기본 true) */
  showTrees?: boolean;
  style?: CSSProperties;
}

function Notice({ title, detail }: { title: string; detail?: ReactNode }) {
  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
        background: '#e9edf2',
        color: 'rgba(0,0,0,0.6)',
        textAlign: 'center',
        padding: 24,
      }}
    >
      <EnvironmentOutlined style={{ fontSize: 32, color: '#9aa4b2' }} />
      <div style={{ fontWeight: 600 }}>{title}</div>
      {detail && <div style={{ fontSize: 12 }}>{detail}</div>}
    </div>
  );
}

/**
 * 공용 지도 래퍼: 기본은 목포대 3D 캠퍼스 지도(3D / 평면),
 * 오른쪽 위 버튼으로 기존 카카오 지도(일반 / 위성)와 즉시 전환할 수 있다.
 */
export function KakaoMap(props: KakaoMapProps) {
  const { topLeft, bottomLeft, belowTopLeft, style } = props;
  const [mode, setMode] = useState<MapMode>(loadSavedMode);
  // 그래픽 가속 없이(CPU로) WebGL을 그리면 3D 지도가 수십 초씩 멈추므로 카카오 지도로 바꿔 보여 준다
  const [gpuSlow] = useState(() => getWebGLSupport() === 'software');
  const [forced3D, setForced3D] = useState(isForce3D);

  const force3D = () => {
    setForce3D();
    setForced3D(true);
  };

  const changeMode = (next: MapMode) => {
    // 느린 환경에서 사용자가 직접 3D·평면을 고르면 그 선택을 따른다
    if (gpuSlow && (next === 'campus3d' || next === 'campus2d')) force3D();
    setMode(next);
    try {
      localStorage.setItem(MAP_MODE_STORAGE_KEY, next);
    } catch {
      // ignore
    }
  };

  const wantsCampus = mode === 'campus3d' || mode === 'campus2d';
  const autoSwitched = wantsCampus && gpuSlow && !forced3D;
  const shownMode: MapMode = autoSwitched && KAKAO_KEY ? 'kakao-road' : mode;
  const isCampus = !autoSwitched && wantsCampus;
  const kakaoType: BaseMapType = shownMode === 'kakao-hybrid' ? 'HYBRID' : 'ROADMAP';

  return (
    <div
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        cursor: props.cursor === 'crosshair' ? 'crosshair' : undefined,
        ...style,
      }}
    >
      {autoSwitched && !KAKAO_KEY ? (
        <Notice
          title="그래픽 가속이 꺼져 있어 3D 캠퍼스 지도를 열지 않았어요"
          detail={
            <>
              이 환경에서는 3D 지도가 매우 느리게 움직여요. 브라우저 설정에서 ‘가능한 경우 그래픽
              가속 사용’을 켜고 다시 열어 주세요.
              <div style={{ marginTop: 8 }}>
                <Button size="small" onClick={force3D}>
                  그래도 3D로 보기
                </Button>
              </div>
            </>
          }
        />
      ) : isCampus ? (
        <Suspense
          fallback={
            <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', background: '#e6ece1' }}>
              <Spin aria-label="3D 캠퍼스 지도를 불러오는 중" />
            </div>
          }
        >
          <Campus3DMap
            center={props.center}
            fitTo={props.fitTo}
            topView={mode === 'campus2d'}
            showTrees={props.showTrees}
            campusToolCameras={props.campusToolCameras}
            cursor={props.cursor}
            onClick={props.onClick}
          >
            {props.children}
          </Campus3DMap>
        </Suspense>
      ) : KAKAO_KEY ? (
        <LoadedKakaoMap {...props} mapType={kakaoType} />
      ) : (
        <Notice
          title="카카오 지도 키가 없어 카카오 지도를 표시할 수 없어요"
          detail={
            <>
              오른쪽 위에서 <strong>3D 캠퍼스</strong> 또는 <strong>평면</strong> 지도로 전환해
              사용할 수 있어요.
            </>
          }
        />
      )}

      {(topLeft || belowTopLeft) && (
        <div
          style={{
            position: 'absolute',
            top: 12,
            left: 12,
            zIndex: 12,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'flex-start',
            gap: 8,
          }}
        >
          {topLeft}
          {belowTopLeft}
        </div>
      )}

      {autoSwitched && KAKAO_KEY && (
        <div
          role="status"
          style={{
            position: 'absolute',
            bottom: 12,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 12,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '6px 10px',
            fontSize: 12,
            color: '#92400e',
            background: '#fff7e6',
            border: '1px solid #ffd591',
            borderRadius: 6,
            boxShadow: '0 1px 4px rgba(0,0,0,0.12)',
            whiteSpace: 'nowrap',
          }}
        >
          <WarningOutlined />
          그래픽 가속이 꺼져 있어 3D 캠퍼스 대신 카카오 지도로 보여 드려요
          <Button size="small" onClick={force3D}>
            그래도 3D로 보기
          </Button>
        </div>
      )}

      <div style={{ position: 'absolute', top: 12, right: 12, zIndex: 12 }}>
        <Segmented<MapMode>
          size="small"
          value={shownMode}
          onChange={changeMode}
          options={[
            { label: '3D 캠퍼스', value: 'campus3d' },
            { label: '평면', value: 'campus2d' },
            { label: '카카오 일반', value: 'kakao-road' },
            { label: '카카오 위성', value: 'kakao-hybrid' },
          ]}
          style={{ boxShadow: '0 1px 4px rgba(0,0,0,0.18)', background: 'rgba(255,255,255,0.92)' }}
        />
      </div>

      {bottomLeft && (
        <div style={{ position: 'absolute', bottom: 12, left: 12, zIndex: 12 }}>{bottomLeft}</div>
      )}
    </div>
  );
}

function LoadedKakaoMap({
  children,
  center = DEFAULT_CENTER,
  level = 4,
  fitTo,
  onClick,
  cursor,
  mapType,
}: KakaoMapProps & { mapType: BaseMapType }) {
  const [loading, error] = useKakaoLoader({ appkey: KAKAO_KEY });
  const [map, setMap] = useState<kakao.maps.Map | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const fitKey = fitTo?.map((p) => `${p.lat},${p.lng}`).join('|') ?? '';
  const fittedKey = useRef<string | null>(null);

  // ⑨ 사이드바 접기·펼치기 등 컨테이너 크기 변경 시 카카오 지도를 다시 배치한다
  useEffect(() => {
    const el = containerRef.current;
    if (!map || !el) return;
    const ro = new ResizeObserver(() => {
      map.relayout();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [map]);

  // 카카오 지도는 안쪽 요소에 자체 손 모양 커서를 씌워서 바깥 div의 cursor가 가려진다.
  // 위치 찍기·그리기 모드의 십자 커서는 지도에 직접 지정한다(빈 문자열이면 기본 커서).
  useEffect(() => {
    map?.setCursor(cursor === 'crosshair' ? 'crosshair' : '');
  }, [map, cursor]);

  // 처음 한 번(또는 맞출 점들이 바뀌면) 모든 점이 보이게
  useEffect(() => {
    if (!map || !fitTo || fitTo.length === 0 || fittedKey.current === fitKey) return;
    const bounds = new kakao.maps.LatLngBounds();
    fitTo.forEach((p) => bounds.extend(new kakao.maps.LatLng(p.lat, p.lng)));
    map.setBounds(bounds, 40, 40, 40, 40);
    fittedKey.current = fitKey;
  }, [map, fitTo, fitKey]);

  if (error) {
    return (
      <Notice
        title="카카오 지도를 불러오지 못했어요"
        detail="키·도메인 설정을 확인하거나 오른쪽 위에서 3D 캠퍼스 지도로 전환해 주세요."
      />
    );
  }
  if (loading) {
    return (
      <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center' }}>
        <Spin aria-label="지도를 불러오는 중" />
      </div>
    );
  }

  return (
    <div ref={containerRef} style={{ position: 'absolute', inset: 0 }}>
      <Map
        center={center}
        level={level}
        mapTypeId={mapType}
        onCreate={setMap}
        onClick={(_, e) => onClick?.({ lat: e.latLng.getLat(), lng: e.latLng.getLng() })}
        style={{ width: '100%', height: '100%' }}
      >
        <ZoomControl position="RIGHT" />
        {children}
      </Map>
    </div>
  );
}
