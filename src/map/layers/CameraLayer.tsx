import { useMemo } from 'react';
import { MapOverlay as CustomOverlayMap, MapPolygon as Polygon } from '@/map/primitives';
import { cameraLabel, type CameraView } from '@/api/view';
import { buildClippedSectorLatLng } from '@/map/campus3d/cameraVisibility';
import { mapColor } from '@/theme';

const tagStyle = {
  position: 'absolute',
  left: '50%',
  transform: 'translateX(-50%)',
  padding: '0 4px',
  borderRadius: 3,
  color: '#fff',
  fontSize: 12,
  lineHeight: '16px',
  whiteSpace: 'nowrap',
  pointerEvents: 'none',
} as const;

interface CameraLayerProps {
  cameras: CameraView[];
  /** 지금 확인 중인 후보의 카메라(파란 링) */
  activeCameraId?: string | null;
  /** 선택한 카메라(관리자 화면) */
  selectedCameraId?: string | null;
  onSelect?: (camera: CameraView) => void;
  /** 촬영 방향 부채꼴 */
  showSectors?: boolean;
  /** 지나갔다면 찍혔어야 할 카메라(현재 위치 범위의 안 찍힌 카메라). 흰 바탕 점선 테두리(글자 없음) */
  absentCameraIds?: ReadonlySet<string>;
}

/**
 * 카메라: 고정 CCTV = 원, 사건 영상 = 네모, 라벨(C1) + 촬영 방향 부채꼴.
 * 파랑, 분석 전이면 회색. 색만으로 구분하지 않도록 모양을 다르게 한다.
 * 실시간 카메라(감시 대상)는 위에 '실시간', 마지막 확정 이후 안 찍힌 카메라는 점선 테두리로만 구분한다.
 */
export function CameraLayer({
  cameras,
  activeCameraId,
  selectedCameraId,
  onSelect,
  showSectors = true,
  absentCameraIds,
}: CameraLayerProps) {
  const sectors = useMemo(
    () =>
      showSectors
        ? cameras
            .filter((c) => c.directionDeg !== null && c.fovDeg !== null)
            .map((c) => ({
              id: c.id,
              color: c.analyzed ? mapColor.camera : mapColor.cameraNotAnalyzed,
              path: buildClippedSectorLatLng(c.location, c.directionDeg!, c.fovDeg!),
            }))
        : [],
    [cameras, showSectors],
  );

  return (
    <>
      {sectors.map((s) => (
        <Polygon
          key={`sector-${s.id}`}
          path={s.path}
          strokeWeight={1.5}
          strokeColor={s.color}
          strokeOpacity={0.75}
          fillColor={s.color}
          fillOpacity={0.32}
          zIndex={2}
          alwaysOnTop
        />
      ))}
      {cameras.map((c) => {
        const color = c.analyzed ? mapColor.camera : mapColor.cameraNotAnalyzed;
        const active = c.id === activeCameraId;
        const selected = c.id === selectedCameraId;
        const square = c.source === 'case';
        const absent = absentCameraIds?.has(c.id) ?? false;
        const notes = [
          c.analyzed ? '' : '분석 전',
          c.hasStream ? '실시간 감시 카메라' : '',
          absent ? '마지막 확정 이후 나타나지 않음' : '',
        ].filter(Boolean);
        return (
          <CustomOverlayMap
            key={c.id}
            position={c.location}
            zIndex={active ? 30 : 20}
            clickable
            occludeByBuildings
            elevation={7.5}
          >
            <span style={{ position: 'relative', display: 'inline-block' }}>
              {c.hasStream && (
                <span
                  style={{
                    ...tagStyle,
                    bottom: '100%',
                    marginBottom: 2,
                    background: 'rgba(0,0,0,0.75)',
                  }}
                >
                  <span style={{ color: mapColor.liveAlert }}>●</span> 실시간
                </span>
              )}
              <button
                type="button"
                onClick={() => onSelect?.(c)}
                title={`${cameraLabel(c)}${notes.length ? ` (${notes.join(', ')})` : ''}`}
                aria-label={cameraLabel(c)}
                style={{
                  all: 'unset',
                  cursor: onSelect ? 'pointer' : 'default',
                  display: 'grid',
                  placeItems: 'center',
                  minWidth: 28,
                  height: 28,
                  padding: '0 4px',
                  boxSizing: 'border-box',
                  borderRadius: square ? 4 : 14,
                  background: absent ? '#fff' : color,
                  color: absent ? 'rgba(0,0,0,0.55)' : '#fff',
                  fontSize: 12,
                  fontWeight: 700,
                  border: absent ? '2px dashed rgba(0,0,0,0.45)' : '2px solid #fff',
                  boxShadow: active
                    ? `0 0 0 3px #fff, 0 0 0 6px ${mapColor.currentCandidateRing}`
                    : selected
                      ? `0 0 0 3px ${mapColor.currentCandidateRing}`
                      : '0 1px 3px rgba(0,0,0,0.35)',
                }}
              >
                {c.code}
              </button>
            </span>
          </CustomOverlayMap>
        );
      })}
    </>
  );
}
