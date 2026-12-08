import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Button, Modal, Spin, Tooltip } from 'antd';
import {
  ExpandOutlined,
  FullscreenExitOutlined,
  FullscreenOutlined,
  VideoCameraOutlined,
} from '@ant-design/icons';
import type { BoxView, SceneView, TrackPointView } from '@/api/view';
import { boxAt } from '@/utils/box';
import { formatTime } from '@/utils/format';

/** 영상이 없거나 재생할 수 없을 때: 썸네일 + 안내 */
function MediaFallback({ scene, message }: { scene: SceneView; message: string }) {
  return (
    <div style={{ position: 'absolute', inset: 0, background: '#1f2937' }}>
      <img
        src={scene.thumbnailUrl}
        alt=""
        style={{ width: '100%', height: '100%', objectFit: 'contain', opacity: 0.8 }}
      />
      <div
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: 0,
          padding: '6px 8px',
          background: 'rgba(0,0,0,0.6)',
          color: '#fff',
          fontSize: 12,
          display: 'flex',
          alignItems: 'center',
          gap: 6,
        }}
      >
        <VideoCameraOutlined />
        {message}
      </div>
    </div>
  );
}

/** 인물 박스(0~1 비율) */
function PersonBox({ box }: { box: BoxView }) {
  return (
    <div
      aria-hidden
      style={{
        position: 'absolute',
        left: `${box.x * 100}%`,
        top: `${box.y * 100}%`,
        width: `${box.w * 100}%`,
        height: `${box.h * 100}%`,
        border: '2px solid #facc15',
        borderRadius: 2,
        boxShadow: '0 0 0 1px rgba(0,0,0,0.4)',
        pointerEvents: 'none',
      }}
    />
  );
}

/** 영상의 재생 시각을 프레임마다 읽는다(timeupdate는 1초에 4번뿐이라 박스가 끊겨 보인다) */
function useFrameTime(
  videoRef: React.RefObject<HTMLVideoElement | null>,
  onFrame?: (v: HTMLVideoElement) => void,
) {
  const [t, setT] = useState(0);
  const cb = useRef(onFrame);
  useEffect(() => {
    cb.current = onFrame;
  });
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const v = videoRef.current;
      if (v) {
        cb.current?.(v);
        setT((prev) => (Math.abs(prev - v.currentTime) > 0.02 ? v.currentTime : prev));
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [videoRef]);
  return t;
}

const NO_MEDIA = '영상을 불러올 수 없어요';

interface VideoPlayerProps {
  scene: SceneView;
  /** 재생 중 인물 박스. 없으면 장면 구간 동안 대표 박스를 보여준다 */
  track?: TrackPointView[];
  /** 서버 장면 구간(이미 장면 앞뒤 5초 포함) 밖으로 더 보여줄 시간(초) */
  paddingSec?: number;
  autoPlay?: boolean;
  style?: CSSProperties;
}

/** 영상 재생기: 해당 장면 앞뒤 10초를 재생하고 인물 박스를 겹쳐 그린다 */
export function VideoPlayer({
  scene,
  track = [],
  paddingSec = 0,
  autoPlay = true,
  style,
}: VideoPlayerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  const [ratio, setRatio] = useState(16 / 9);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const from = Math.max(0, scene.clipStartSec - paddingSec);
  const to = scene.clipEndSec + paddingSec;

  useEffect(() => {
    const onFullscreenChange = () => {
      setIsFullscreen(document.fullscreenElement === containerRef.current);
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  const toggleFullscreen = () => {
    const el = containerRef.current;
    if (!el) return;
    if (document.fullscreenElement === el) {
      void document.exitFullscreen?.();
    } else {
      void el.requestFullscreen?.();
    }
  };

  const t = useFrameTime(videoRef, (v) => {
    if (!v.paused && v.currentTime >= to) v.pause();
  });
  const box =
    track.length > 0
      ? boxAt(track, t)
      : t >= scene.clipStartSec && t <= scene.clipEndSec
        ? scene.bbox
        : null;

  const canFullscreen =
    typeof document !== 'undefined' && !!document.fullscreenEnabled && !!scene.videoUrl && !failed;

  return (
    <div style={style}>
      <div
        ref={containerRef}
        style={
          isFullscreen
            ? {
                width: '100vw',
                height: '100vh',
                background: '#000',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }
            : {
                position: 'relative',
                width: '100%',
                aspectRatio: String(ratio),
                background: '#111827',
                borderRadius: 6,
                overflow: 'hidden',
              }
        }
      >
        <div
          style={
            isFullscreen
              ? {
                  position: 'relative',
                  width: `min(100vw, calc(100vh * ${ratio}))`,
                  height: `min(100vh, calc(100vw / ${ratio}))`,
                }
              : { position: 'relative', width: '100%', height: '100%' }
          }
        >
          {!scene.videoUrl || failed ? (
            <MediaFallback scene={scene} message={NO_MEDIA} />
          ) : (
            <>
              <video
                ref={videoRef}
                src={scene.videoUrl}
                controls
                controlsList="nofullscreen"
                disablePictureInPicture
                muted
                autoPlay={autoPlay}
                playsInline
                onDoubleClick={toggleFullscreen}
                onLoadedMetadata={(e) => {
                  const v = e.currentTarget;
                  if (v.videoWidth && v.videoHeight) setRatio(v.videoWidth / v.videoHeight);
                  v.currentTime = from;
                }}
                onError={() => setFailed(true)}
                style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }}
              />
              {box && <PersonBox box={box} />}
              {canFullscreen && (
                <Tooltip title={isFullscreen ? '전체 화면 닫기 (Esc)' : '트래킹 포함 전체 화면'}>
                  <Button
                    size="small"
                    icon={isFullscreen ? <FullscreenExitOutlined /> : <FullscreenOutlined />}
                    aria-label={isFullscreen ? '전체 화면 닫기' : '전체 화면'}
                    onClick={toggleFullscreen}
                    style={{
                      position: 'absolute',
                      right: 8,
                      top: 8,
                      zIndex: 2,
                      background: 'rgba(17,24,39,0.72)',
                      borderColor: 'rgba(255,255,255,0.25)',
                      color: '#fff',
                    }}
                  />
                </Tooltip>
              )}
            </>
          )}
        </div>
      </div>
      <div className="num" style={{ fontSize: 12, color: 'rgba(0,0,0,0.55)', marginTop: 4 }}>
        {scene.cameraCode} {formatTime(scene.startAt)} · 장면 앞뒤 {5 + paddingSec}초
      </div>
    </div>
  );
}

/**
 * 장면 구간 반복 재생: 원본 영상에서 장면 앞뒤 5초(서버 clip 구간)를 소리 없이 반복하고 인물 박스를 그린다.
 * 확인 영역의 후보 자리. 영상이 없거나 재생할 수 없으면 썸네일. 누르면 멈춤·재생
 */
export function ClipPlayer({
  scene,
  track = [],
  loading = false,
  onExpand,
  style,
}: {
  scene: SceneView;
  track?: TrackPointView[];
  /** 재생 정보를 받는 중 */
  loading?: boolean;
  /** 크게 보기(컨트롤 있는 재생기) */
  onExpand?: () => void;
  style?: CSSProperties;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  const [ratio, setRatio] = useState(16 / 9);
  const from = scene.clipStartSec;
  const to = scene.clipEndSec;
  const t = useFrameTime(videoRef, (v) => {
    if (v.currentTime >= to || v.currentTime < from - 0.5) v.currentTime = from;
  });
  const box = track.length > 0 ? boxAt(track, t) : t >= from && t <= to ? scene.bbox : null;
  const playable = !!scene.videoUrl && !failed && to > from;

  return (
    <div style={style}>
      <div
        style={{
          position: 'relative',
          width: '100%',
          aspectRatio: String(ratio),
          background: '#111827',
          borderRadius: 6,
          overflow: 'hidden',
        }}
      >
        {loading ? (
          <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center' }}>
            <Spin />
          </div>
        ) : !playable ? (
          <MediaFallback scene={scene} message="영상 없음 · 대표 사진" />
        ) : (
          <>
            <video
              key={scene.id}
              ref={videoRef}
              src={scene.videoUrl ?? undefined}
              autoPlay
              muted
              playsInline
              onLoadedMetadata={(e) => {
                const v = e.currentTarget;
                if (v.videoWidth && v.videoHeight) setRatio(v.videoWidth / v.videoHeight);
                v.currentTime = from;
              }}
              onClick={(e) => {
                const v = e.currentTarget;
                if (v.paused) void v.play();
                else v.pause();
              }}
              onError={() => setFailed(true)}
              style={{
                position: 'absolute',
                inset: 0,
                width: '100%',
                height: '100%',
                cursor: 'pointer',
              }}
            />
            {box && <PersonBox box={box} />}
            <span
              className="num"
              style={{
                position: 'absolute',
                left: 6,
                bottom: 6,
                padding: '0 6px',
                lineHeight: '20px',
                fontSize: 12,
                color: '#fff',
                background: 'rgba(0,0,0,0.6)',
                borderRadius: 3,
                pointerEvents: 'none',
              }}
            >
              장면 앞뒤 5초 · {Math.max(0, t - from).toFixed(0)}/{(to - from).toFixed(0)}초
            </span>
            {onExpand && (
              <Button
                size="small"
                icon={<ExpandOutlined />}
                aria-label="크게 보기"
                onClick={onExpand}
                style={{ position: 'absolute', right: 6, top: 6 }}
              />
            )}
          </>
        )}
      </div>
    </div>
  );
}

/** 다른 화면에서 쓰는 팝업 재생기 */
export function VideoPlayerModal({
  scene,
  track,
  onClose,
}: {
  scene: SceneView | null;
  track?: TrackPointView[];
  onClose: () => void;
}) {
  return (
    <Modal
      open={!!scene}
      onCancel={onClose}
      footer={null}
      width={720}
      destroyOnHidden
      title={scene ? `${scene.cameraCode} ${formatTime(scene.startAt)} 장면` : ''}
    >
      {scene && <VideoPlayer scene={scene} track={track} />}
    </Modal>
  );
}
