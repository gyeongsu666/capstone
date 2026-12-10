import { useState, type ReactNode } from 'react';
import { CustomOverlayMap, Polygon } from 'react-kakao-maps-sdk';
import { cameraLabel, type CameraView } from '@/api/view';
import { sector } from '@/map/geo';
import { mapColor } from '@/theme';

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
  /** 마우스를 올리면 카메라 위에 띄울 내용(예: 실시간 영상). 없으면 띄우지 않음 */
  hoverContent?: (camera: CameraView) => ReactNode | undefined;
}

/**
 * 카메라: 고정 CCTV = 원, 사건 영상 = 네모, 라벨(C1) + 촬영 방향 부채꼴.
 * 파랑, 분석 전이면 회색. 색만으로 구분하지 않도록 모양을 다르게 한다.
 * 실시간 카메라(감시 대상)는 이름 옆 빨간 점, 마지막 확정 이후 안 찍힌 카메라는 점선 테두리로만 구분한다.
 */
export function CameraLayer({
  cameras,
  activeCameraId,
  selectedCameraId,
  onSelect,
  showSectors = true,
  absentCameraIds,
  hoverContent,
}: CameraLayerProps) {
  const [hoverId, setHoverId] = useState<string | null>(null);
  return (
    <>
      {showSectors &&
        cameras
          .filter((c) => c.directionDeg !== null && c.fovDeg !== null)
          .map((c) => {
            const color = c.analyzed ? mapColor.camera : mapColor.cameraNotAnalyzed;
            return (
              <Polygon
                key={`sector-${c.id}`}
                path={sector(c.location, c.directionDeg!, c.fovDeg!)}
                strokeWeight={0}
                strokeOpacity={0}
                fillColor={color}
                fillOpacity={0.25}
                zIndex={2}
              />
            );
          })}
      {cameras.map((c) => {
        const color = c.analyzed ? mapColor.camera : mapColor.cameraNotAnalyzed;
        const active = c.id === activeCameraId;
        const selected = c.id === selectedCameraId;
        const square = c.source === 'case';
        const absent = absentCameraIds?.has(c.id) ?? false;
        const popup = hoverContent?.(c);
        const hovered = popup !== undefined && hoverId === c.id;
        const notes = [
          c.analyzed ? '' : '분석 전',
          c.hasStream ? '실시간 감시 카메라' : '',
          absent ? '마지막 확정 이후 나타나지 않음' : '',
        ].filter(Boolean);
        return (
          <CustomOverlayMap
            key={c.id}
            position={c.location}
            zIndex={hovered ? 200 : active ? 30 : c.hasStream ? 36 : 20}
            clickable
          >
            <span
              style={{ position: 'relative', display: 'inline-block' }}
              onMouseEnter={popup !== undefined ? () => setHoverId(c.id) : undefined}
              onMouseLeave={popup !== undefined ? () => setHoverId(null) : undefined}
            >
              {hovered && (
                <div
                  style={{
                    position: 'absolute',
                    bottom: 34,
                    left: '50%',
                    transform: 'translateX(-50%)',
                    width: 280,
                    background: '#fff',
                    borderRadius: 8,
                    padding: 8,
                    boxShadow: '0 4px 16px rgba(0,0,0,0.3)',
                  }}
                >
                  {popup}
                </div>
              )}
              <button
                type="button"
                onClick={() => onSelect?.(c)}
                title={
                  popup !== undefined
                    ? undefined
                    : `${cameraLabel(c)}${notes.length ? ` (${notes.join(', ')})` : ''}`
                }
                aria-label={cameraLabel(c)}
                style={{
                  all: 'unset',
                  cursor: onSelect ? 'pointer' : 'default',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 4,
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
                {c.hasStream && (
                  <span
                    aria-label="실시간"
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: '50%',
                      background: mapColor.liveAlert,
                      boxShadow: '0 0 0 1.5px #fff',
                      flex: 'none',
                    }}
                  />
                )}
              </button>
            </span>
          </CustomOverlayMap>
        );
      })}
    </>
  );
}
