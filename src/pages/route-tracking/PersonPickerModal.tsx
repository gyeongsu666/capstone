import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, Button, Empty, Modal, Select, Space, Spin, Switch, Tooltip } from 'antd';
import { AimOutlined, VideoCameraOutlined } from '@ant-design/icons';
import { isApiError } from '@/api/client';
import {
  usePeopleTracks,
  usePickableVideos,
  useSetQueryTracklet,
  useVideoPeople,
} from '@/api/tracking';
import type { BoxView, PickableVideoView, TrackPointView, VideoPersonView } from '@/api/view';
import { useIsAdmin } from '@/stores/auth';
import { PRIMARY } from '@/theme';

const GROUP_LABEL: Record<PickableVideoView['group'], string> = {
  case: '사건 영상',
  scene: '후보·동선 장면이 나온 영상',
  global: '녹화 영상',
};

/** 박스를 미리 받아 둘 범위(초): 지금보다 조금 앞부터 조금 뒤까지 나오는 사람 */
const PREFETCH_BEFORE = 2;
const PREFETCH_AFTER = 10;
const MAX_TRACK_FETCH = 30;

/** 재생 시각의 박스. 두 점 사이는 이어서 그리고, 구간 밖이면 없음 */
function boxAtTime(track: TrackPointView[], t: number): BoxView | null {
  if (track.length === 0) return null;
  const first = track[0];
  const last = track[track.length - 1];
  if (t < first.t - 0.3 || t > last.t + 0.3) return null;
  if (t <= first.t) return first;
  if (t >= last.t) return last;
  let lo = 0;
  let hi = track.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (track[mid].t <= t) lo = mid;
    else hi = mid;
  }
  const a = track[lo];
  const b = track[hi];
  // 점 사이가 너무 멀면(그 사이 사람이 안 보였음) 가까운 점만 잠깐 보여준다
  if (b.t - a.t > 2) {
    if (t - a.t <= 0.5) return a;
    if (b.t - t <= 0.5) return b;
    return null;
  }
  const k = (t - a.t) / (b.t - a.t);
  return {
    x: a.x + (b.x - a.x) * k,
    y: a.y + (b.y - a.y) * k,
    w: a.w + (b.w - a.w) * k,
    h: a.h + (b.h - a.h) * k,
  };
}

const fmtSec = (sec: number) => {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

interface PersonPickerModalProps {
  caseId: string;
  open: boolean;
  onClose: () => void;
  /** 영상 후보로 쓸 장면(후보·확정 동선) */
  sceneIds: string[];
  /** 확정한 장면이 있으면 기준 대상을 바꿀 수 없다 */
  locked: boolean;
  /** 이미 기준 대상이 있음(바꾸면 지금 검색이 낡는다는 안내) */
  hasQuery: boolean;
}

/**
 * 영상에서 인물 고르기: 영상 속 사람마다 박스를 그리고, 박스나 목록에서 한 명을 골라
 * 기준 대상으로 정한다(POST /cases/{id}/query/tracklet). 정하면 바로 후보 검색을 시작한다.
 */
export function PersonPickerModal({
  caseId,
  open,
  onClose,
  sceneIds,
  locked,
  hasQuery,
}: PersonPickerModalProps) {
  const { message } = App.useApp();
  const isAdmin = useIsAdmin();
  const { items: videos, loading: videosLoading } = usePickableVideos(caseId, sceneIds, {
    enabled: open,
    isAdmin,
  });
  const [chosenId, setChosenId] = useState<string | undefined>();
  // 아직 고르지 않았으면 첫 영상
  const videoId = chosenId ?? videos[0]?.id;
  const video = videos.find((v) => v.id === videoId) ?? null;
  const { data: people = [], isLoading: peopleLoading, error: peopleError } = useVideoPeople(video);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showBoxes, setShowBoxes] = useState(true);
  const setQuery = useSetQueryTracklet(caseId);

  const videoRef = useRef<HTMLVideoElement>(null);
  const [t, setT] = useState(0);
  const [ratio, setRatio] = useState(16 / 9);
  const [failed, setFailed] = useState(false);

  // 영상을 바꾸면 선택·재생 상태를 비운다
  const chooseVideo = (id: string) => {
    setChosenId(id);
    setSelectedId(null);
    setT(0);
    setFailed(false);
  };

  // 재생 시각을 프레임마다 읽는다(timeupdate는 1초에 4번뿐이라 박스가 끊겨 보인다)
  useEffect(() => {
    if (!open) return;
    let raf = 0;
    const tick = () => {
      const v = videoRef.current;
      if (v) setT((prev) => (Math.abs(prev - v.currentTime) > 0.02 ? v.currentTime : prev));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [open, videoId]);

  // 박스는 지금 근처에 나오는 사람 것만 받는다(사람마다 요청 하나)
  const bucket = Math.floor(t / 2);
  const trackIds = useMemo(() => {
    const now = bucket * 2;
    const near = people
      .filter((p) => p.startSec <= now + PREFETCH_AFTER && p.endSec >= now - PREFETCH_BEFORE)
      .map((p) => p.id)
      .slice(0, MAX_TRACK_FETCH);
    if (selectedId && !near.includes(selectedId)) near.push(selectedId);
    return near;
  }, [people, bucket, selectedId]);
  const tracks = usePeopleTracks(trackIds);

  const numberOf = useMemo(() => new Map(people.map((p, i) => [p.id, i + 1])), [people]);
  const visible = useMemo(
    () =>
      people
        .map((p) => ({ person: p, box: tracks[p.id] ? boxAtTime(tracks[p.id], t) : null }))
        .filter((x): x is { person: VideoPersonView; box: BoxView } => !!x.box),
    [people, tracks, t],
  );
  const visibleIds = new Set(visible.map((x) => x.person.id));
  const selected = people.find((p) => p.id === selectedId) ?? null;

  const pick = (p: VideoPersonView, seek: boolean) => {
    setSelectedId(p.id);
    const v = videoRef.current;
    if (seek && v) {
      v.pause();
      // 박스가 확실히 있는 시점(구간 처음 조금 뒤)으로 옮긴다
      v.currentTime = Math.min(p.endSec, p.startSec + 0.2);
    }
  };

  const confirm = () => {
    if (!selected) return;
    setQuery.mutate(selected.id, {
      onSuccess: () => {
        message.success(
          `인물 #${numberOf.get(selected.id)}을 기준 대상으로 정하고 검색을 시작했어요.`,
        );
        onClose();
      },
      onError: (e) => message.error(isApiError(e) ? e.detail : '기준 대상을 정하지 못했어요.'),
    });
  };

  const groups = (['case', 'scene', 'global'] as const)
    .map((g) => ({
      label: GROUP_LABEL[g],
      options: videos.filter((v) => v.group === g).map((v) => ({ value: v.id, label: v.label })),
    }))
    .filter((g) => g.options.length);

  const player = !video ? null : !video.playbackUrl || failed ? (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        display: 'grid',
        placeItems: 'center',
        color: 'rgba(255,255,255,0.8)',
        fontSize: 13,
        textAlign: 'center',
        padding: 16,
      }}
    >
      <div>
        <VideoCameraOutlined style={{ fontSize: 28, marginBottom: 8 }} />
        <div>영상을 재생할 수 없어요. 오른쪽 목록에서 사진을 보고 고르세요.</div>
      </div>
    </div>
  ) : (
    <>
      <video
        key={video.id}
        ref={videoRef}
        src={video.playbackUrl}
        controls
        muted
        playsInline
        onLoadedMetadata={(e) => {
          const v = e.currentTarget;
          if (v.videoWidth && v.videoHeight) setRatio(v.videoWidth / v.videoHeight);
        }}
        onError={() => setFailed(true)}
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }}
      />
      {showBoxes &&
        visible.map(({ person, box }) => {
          const active = person.id === selectedId;
          return (
            <button
              key={person.id}
              type="button"
              aria-label={`인물 #${numberOf.get(person.id)} 고르기`}
              onClick={() => pick(person, false)}
              style={{
                position: 'absolute',
                left: `${box.x * 100}%`,
                top: `${box.y * 100}%`,
                width: `${box.w * 100}%`,
                height: `${box.h * 100}%`,
                padding: 0,
                background: active ? 'rgba(22,119,255,0.15)' : 'transparent',
                border: `${active ? 3 : 2}px solid ${active ? PRIMARY : '#facc15'}`,
                borderRadius: 2,
                boxShadow: '0 0 0 1px rgba(0,0,0,0.4)',
                cursor: 'pointer',
              }}
            >
              <span
                className="num"
                style={{
                  position: 'absolute',
                  left: -2,
                  top: -22,
                  padding: '0 5px',
                  lineHeight: '20px',
                  fontSize: 12,
                  fontWeight: 600,
                  color: active ? '#fff' : '#111827',
                  background: active ? PRIMARY : '#facc15',
                  borderRadius: 2,
                  whiteSpace: 'nowrap',
                }}
              >
                #{numberOf.get(person.id)}
              </span>
            </button>
          );
        })}
    </>
  );

  return (
    <Modal
      open={open}
      onCancel={onClose}
      width={1040}
      destroyOnHidden
      title="영상에서 인물 고르기"
      footer={
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <span style={{ flex: 1, textAlign: 'left', fontSize: 13 }}>
            {selected ? (
              <Space>
                <img
                  src={selected.thumbnailUrl}
                  alt=""
                  style={{ width: 28, height: 36, objectFit: 'cover', borderRadius: 3 }}
                />
                <span className="num">
                  인물 #{numberOf.get(selected.id)} · {fmtSec(selected.startSec)}~
                  {fmtSec(selected.endSec)}
                </span>
              </Space>
            ) : (
              <span style={{ color: 'rgba(0,0,0,0.55)' }}>
                영상의 박스나 오른쪽 목록에서 한 명을 고르세요.
              </span>
            )}
          </span>
          <Button onClick={onClose}>닫기</Button>
          <Tooltip title={locked ? '확정한 장면이 있어 기준 대상을 바꿀 수 없어요.' : undefined}>
            <Button
              type="primary"
              icon={<AimOutlined />}
              disabled={!selected || locked}
              loading={setQuery.isPending}
              onClick={confirm}
            >
              이 사람을 기준으로 검색
            </Button>
          </Tooltip>
        </div>
      }
    >
      {hasQuery && !locked && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          message="기준 대상을 바꾸면 지금 검색 결과는 낡고, 고른 사람으로 다시 검색해요."
        />
      )}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12 }}>
        <Select
          style={{ flex: 1 }}
          placeholder={videosLoading ? '영상을 불러오는 중' : '영상을 고르세요'}
          loading={videosLoading}
          value={videoId}
          onChange={chooseVideo}
          options={groups}
          notFoundContent="고를 수 있는 영상이 없어요. 사건 영상을 추가하거나 후보를 검색하세요."
        />
        <span style={{ fontSize: 13 }}>
          인물 박스 <Switch size="small" checked={showBoxes} onChange={setShowBoxes} />
        </span>
      </div>

      <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
        <div style={{ flex: 1, minWidth: 0 }}>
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
            {player}
          </div>
          <div className="num" style={{ fontSize: 12, color: 'rgba(0,0,0,0.55)', marginTop: 4 }}>
            {video
              ? `지금 화면에 ${visible.length}명 · 영상 전체 ${people.length}명. 박스를 누르면 그 사람을 골라요.`
              : '영상을 고르면 재생하면서 사람마다 박스를 그려요.'}
          </div>
        </div>

        <div
          style={{
            width: 240,
            flex: 'none',
            height: 420,
            overflowY: 'auto',
            border: '1px solid #f0f0f0',
            borderRadius: 6,
          }}
        >
          {!video ? null : peopleLoading ? (
            <div style={{ padding: 24, textAlign: 'center' }}>
              <Spin />
            </div>
          ) : peopleError ? (
            <div style={{ padding: 16, fontSize: 13, color: 'rgba(0,0,0,0.65)' }}>
              {isApiError(peopleError) ? peopleError.detail : '인물 목록을 받지 못했어요.'}
            </div>
          ) : people.length === 0 ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description="이 영상에서 찾은 사람이 없어요."
            />
          ) : (
            people.map((p) => {
              const active = p.id === selectedId;
              const onScreen = visibleIds.has(p.id);
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => pick(p, true)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    width: '100%',
                    padding: '6px 8px',
                    border: 'none',
                    borderBottom: '1px solid #f0f0f0',
                    borderLeft: `3px solid ${active ? PRIMARY : 'transparent'}`,
                    background: active ? '#e6f4ff' : onScreen ? '#fffbe6' : '#fff',
                    cursor: 'pointer',
                    textAlign: 'left',
                  }}
                >
                  <img
                    src={p.thumbnailUrl}
                    alt=""
                    loading="lazy"
                    style={{
                      width: 36,
                      height: 48,
                      objectFit: 'cover',
                      borderRadius: 3,
                      flex: 'none',
                    }}
                  />
                  <span className="num" style={{ fontSize: 13 }}>
                    <b>#{numberOf.get(p.id)}</b>
                    <div style={{ fontSize: 12, color: 'rgba(0,0,0,0.55)' }}>
                      {fmtSec(p.startSec)}~{fmtSec(p.endSec)}
                      {onScreen ? ' · 지금 보임' : ''}
                    </div>
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </Modal>
  );
}
