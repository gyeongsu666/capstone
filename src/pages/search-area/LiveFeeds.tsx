import { useEffect, useRef, type ReactNode } from 'react';
import { Button, Card } from 'antd';
import { DownOutlined, UpOutlined } from '@ant-design/icons';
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
    if (phase === 'ended') {
      // 끝난 영상은 마지막 장면에 멈춰 둔다(검은 화면 대신)
      if (!v.paused) v.pause();
      if (v.duration && v.currentTime < v.duration - 0.5)
        v.currentTime = Math.max(0, v.duration - 0.1);
      return;
    }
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
          onLoadedMetadata={(e) => {
            // 새로 띄운 창(마우스 올림 등)은 길이를 안 뒤에야 끝 장면으로 옮길 수 있다
            const v = e.currentTarget;
            if (phase === 'ended') v.currentTime = Math.max(0, v.duration - 0.1);
            else if (phase === 'live') v.currentTime = offset;
          }}
          muted
          playsInline
          preload="auto"
          style={{
            width: '100%',
            height: '100%',
            objectFit: 'contain',
            display: phase === 'waiting' ? 'none' : 'block',
          }}
        />
        {phase === 'waiting' && (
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
            {-offset > 3600
              ? '아직 시작 전이에요'
              : `${dayjs(live.startsAt).format('HH:mm:ss')} 시작 예정 (${clock(-offset)} 남음)`}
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
          {phase === 'ended' && (
            <span style={{ background: 'rgba(0,0,0,0.6)', borderRadius: 3, padding: '0 5px' }}>
              영상 끝 · 마지막 장면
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

/** 지도 위 실시간 영상: 시연용 실시간 영상이 있는 카메라를 실시간 카메라처럼 보여 준다. 접으면 제목만 남는다 */
export function LiveFeeds({
  cameras,
  extra,
  collapsed,
  onToggle,
}: {
  cameras: CameraView[];
  extra?: ReactNode;
  collapsed: boolean;
  onToggle: () => void;
}) {
  const feeds = cameras.filter((c) => c.liveVideo);
  if (!feeds.length) return null;
  return (
    <Card
      size="small"
      title="실시간 카메라"
      extra={
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          {extra}
          <Button
            size="small"
            type="text"
            icon={collapsed ? <UpOutlined /> : <DownOutlined />}
            aria-label={collapsed ? '실시간 영상 펼치기' : '실시간 영상 접기'}
            title={collapsed ? '실시간 영상 펼치기' : '실시간 영상 접기'}
            aria-expanded={!collapsed}
            onClick={onToggle}
          />
        </span>
      }
      styles={{ body: { display: collapsed ? 'none' : undefined } }}
    >
      {!collapsed && feeds.map((c) => <LiveFeed key={c.id} camera={c} live={c.liveVideo!} />)}
    </Card>
  );
}
