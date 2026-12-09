import { useEffect, useRef, type ReactNode } from 'react';
import { Card } from 'antd';
import dayjs from 'dayjs';
import type { CameraView, LiveVideoView } from '@/api/view';
import { clock, livePhase } from '@/utils/liveVideo';
import { useNow } from '@/utils/useNow';

/** 실시간보다 이만큼 벌어지면 재생 위치를 맞춘다(초) */
const DRIFT_S = 1.5;

/** 시연용 실시간 영상 한 대: 감시 워커와 같은 위치(지금 - 시작 시각)를 재생한다 */
export function LiveFeed({ camera, live }: { camera: CameraView; live: LiveVideoView }) {
  const ref = useRef<HTMLVideoElement>(null);
  const now = useNow(1000);
  const { phase, offset } = livePhase(live, now);

  // 감시 워커와 같은 위치(지금 - 시작 시각)를 재생한다
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    if (phase !== 'live') {
      if (!v.paused) v.pause();
      return;
    }
    if (Math.abs(v.currentTime - offset) > DRIFT_S) v.currentTime = offset;
    if (v.paused) void v.play().catch(() => undefined);
  }, [phase, offset]);

  return (
    <div style={{ marginBottom: 8 }}>
      <div
        style={{
          position: 'relative',
          background: '#000',
          borderRadius: 6,
          overflow: 'hidden',
          aspectRatio: '16 / 9',
        }}
      >
        <video
          ref={ref}
          src={live.playbackUrl}
          muted
          playsInline
          preload="auto"
          style={{
            width: '100%',
            height: '100%',
            objectFit: 'contain',
            display: phase === 'live' ? 'block' : 'none',
          }}
        />
        {phase !== 'live' && (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'rgba(255,255,255,0.85)',
              fontSize: 13,
              textAlign: 'center',
            }}
          >
            {phase === 'waiting'
              ? `${dayjs(live.startsAt).format('HH:mm:ss')} 시작 예정 (${clock(-offset)} 남음)`
              : '영상이 끝났어요'}
          </div>
        )}
        <div
          className="num"
          style={{
            position: 'absolute',
            left: 8,
            top: 6,
            fontSize: 12,
            color: '#fff',
            textShadow: '0 0 3px #000',
            display: 'flex',
            alignItems: 'center',
            gap: 6,
          }}
        >
          {phase === 'live' && (
            <span
              style={{
                background: '#ff4d4f',
                borderRadius: 3,
                padding: '0 5px',
                fontWeight: 600,
              }}
            >
              LIVE
            </span>
          )}
          <span>{camera.code}</span>
        </div>
        {phase === 'live' && (
          <div
            className="num"
            style={{
              position: 'absolute',
              right: 8,
              bottom: 6,
              fontSize: 12,
              color: '#fff',
              textShadow: '0 0 3px #000',
            }}
          >
            {dayjs(now).format('HH:mm:ss')}
          </div>
        )}
      </div>
      <div style={{ fontSize: 12, color: 'rgba(0,0,0,0.55)', marginTop: 2 }}>{camera.name}</div>
    </div>
  );
}

/** 수색 화면: 시연용 실시간 영상이 있는 카메라를 실시간 카메라처럼 보여 준다 */
export function LiveFeeds({ cameras, extra }: { cameras: CameraView[]; extra?: ReactNode }) {
  const feeds = cameras.filter((c) => c.liveVideo);
  if (!feeds.length) return null;
  return (
    <Card size="small" title="실시간 카메라" extra={extra}>
      {feeds.map((c) => (
        <LiveFeed key={c.id} camera={c} live={c.liveVideo!} />
      ))}
    </Card>
  );
}
