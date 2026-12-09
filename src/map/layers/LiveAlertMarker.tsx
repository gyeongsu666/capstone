import { useState, type ReactNode } from 'react';
import { CustomOverlayMap } from 'react-kakao-maps-sdk';
import type { LatLngView } from '@/api/view';
import { mapColor } from '@/theme';

interface LiveAlertMarkerProps {
  position: LatLngView;
  /** 이름표(예: "7 출현") */
  label?: string;
  /** 알림 카드에 마우스를 올렸을 때 더 크게 강조 */
  highlighted?: boolean;
  /** 마우스를 올리면 마커 위에 띄울 내용(예: 그 카메라의 실시간 영상) */
  hoverContent?: ReactNode;
}

/** 실시간 출현 위치: 크게 퍼지는 빨간 링 + 이름표. 마우스를 올리면 hoverContent를 띄운다 */
export function LiveAlertMarker({
  position,
  label,
  highlighted,
  hoverContent,
}: LiveAlertMarkerProps) {
  const [hover, setHover] = useState(false);
  const big = highlighted || hover;
  const size = big ? 44 : 34;
  return (
    <CustomOverlayMap position={position} zIndex={hover ? 200 : 60} clickable>
      <div
        onMouseEnter={() => setHover(true)}
        onMouseLeave={() => setHover(false)}
        style={{ position: 'relative', width: size, height: size, cursor: 'pointer' }}
        title={hoverContent ? undefined : (label ?? '실시간 출현')}
      >
        {/* 퍼지는 링 두 겹(시차를 둬 계속 깜빡이게) */}
        {[0, 0.7].map((delay) => (
          <span
            key={delay}
            aria-hidden
            style={{
              position: 'absolute',
              inset: 0,
              borderRadius: '50%',
              border: `4px solid ${mapColor.liveAlert}`,
              animation: `refind-ping 1.4s ease-out ${delay}s infinite`,
            }}
          />
        ))}
        <span
          style={{
            position: 'absolute',
            inset: size / 2 - 9,
            borderRadius: '50%',
            background: mapColor.liveAlert,
            border: '3px solid #fff',
            boxShadow: '0 0 8px rgba(255,77,79,0.9)',
          }}
        />
        {label && (
          <span
            style={{
              position: 'absolute',
              top: size + 2,
              left: '50%',
              transform: 'translateX(-50%)',
              whiteSpace: 'nowrap',
              background: mapColor.liveAlert,
              color: '#fff',
              fontSize: 12,
              fontWeight: 700,
              padding: '1px 8px',
              borderRadius: 10,
              boxShadow: '0 1px 4px rgba(0,0,0,0.3)',
            }}
          >
            {label}
          </span>
        )}
        {hover && hoverContent && (
          <div
            style={{
              position: 'absolute',
              bottom: size + 6,
              left: '50%',
              transform: 'translateX(-50%)',
              width: 280,
              background: '#fff',
              borderRadius: 8,
              padding: 8,
              boxShadow: '0 4px 16px rgba(0,0,0,0.3)',
              cursor: 'default',
            }}
          >
            {hoverContent}
          </div>
        )}
      </div>
    </CustomOverlayMap>
  );
}
