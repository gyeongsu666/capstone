import { useEffect, useMemo, useState } from 'react';
import { Alert, App, Button, Modal } from 'antd';
import { ReloadOutlined, WarningFilled } from '@ant-design/icons';
import { useCaseView } from '@/api/cases';
import { isApiError } from '@/api/client';
import { useCameras, useDangerZones } from '@/api/map';
import {
  areaUnavailableReason,
  useAlerts,
  useCaseSceneDetail,
  useDecideAlert,
  useSearchArea,
  useSearchAreasAt,
} from '@/api/search';
import { useRoute } from '@/api/tracking';
import type { AlertView, AreaLevelView, CandidateView } from '@/api/view';
import { LiveAlertCard } from '@/components/LiveAlertCard';
import { VideoPlayerModal } from '@/components/VideoPlayer';
import { AreaTimeline } from '@/pages/search-area/AreaTimeline';
import { DemoReappearButton } from '@/pages/search-area/DemoReappearButton';
import { LiveFeed, LiveFeeds } from '@/pages/search-area/LiveFeeds';
import {
  CameraLayer,
  DangerZoneLayer,
  KakaoMap,
  LayerToggle,
  LiveAlertMarker,
  MapLegend,
  RouteLayer,
  SearchAreaLayer,
  useLayerToggle,
  type LayerOption,
  type LegendKey,
} from '@/map';
import { findCamera, toRouteMap } from '@/pages/route-tracking/routeMap';
import { TIMELINE_STEP_MS, TIMELINE_STEPS, timelineSteps } from '@/utils/areaTimeline';
import { useLayoutStore } from '@/stores/layout';
import { severityLabel } from '@/utils/format';
import { useNow } from '@/utils/useNow';

/** 실시간 출현 표시를 지도에 두는 시간(사람이 찍힌 시각부터). 그 뒤엔 화면 밖으로 지나간 것으로 본다 */
const ALERT_MARKER_MS = 30_000;

/** 지도 위 오른쪽에 얹는 알림·실시간 영상 너비 */
const SIDE_WIDTH = 260;

const OVERLAY = { position: 'relative', zIndex: 11, pointerEvents: 'auto' } as const;

/** 범위 안내 한 줄(범위 재생 막대와 같은 너비까지) */
const NOTICE = { padding: '4px 10px', fontSize: 13, maxWidth: 360 } as const;

const LEVEL_LABEL: Record<AreaLevelView, string> = { high: '높음', mid: '중간', low: '낮음' };

type LayerKey = 'area' | 'danger' | 'route' | 'camera';
const OPTIONS: LayerOption<LayerKey>[] = [
  { key: 'area', label: '현재 위치 범위' },
  { key: 'danger', label: '위험 지역' },
  { key: 'route', label: '동선' },
  { key: 'camera', label: '카메라' },
];

interface AreaSectionProps {
  caseId: string;
  /** 지금 확인 중인 후보(마지막 확정 지점에서 주황 점선) */
  pending: CandidateView | null;
  /** 지금 확인 중인 후보의 카메라(파란 링). 장면의 camera_id */
  activeCameraId: string | null;
  /** 펼친 대기열이 오른쪽을 덮은 너비(0이면 안 덮음). 그만큼 알림과 영상을 왼쪽으로 옮긴다 */
  coveredWidth?: number;
}

/**
 * 사건 수색 화면의 지도: 동선, 지금 후보, 보라 3단계 현재 위치 범위, 위험 지역. 출현 알림과 실시간 영상은
 * 지도 오른쪽에 얹는다(감시를 켜고 끄는 곳은 질의 바의 WatchChip).
 * 범위는 조회할 때 서버가 계산한다(재계산 API 없음). 화면을 열 때와 3분마다, 새로고침 단추로 다시 받는다.
 */
export function AreaSection({
  caseId,
  pending,
  activeCameraId,
  coveredWidth = 0,
}: AreaSectionProps) {
  const { message } = App.useApp();

  const { data: caseView } = useCaseView(caseId);
  // 재생 막대: null이면 '지금'(3분 자동 갱신), 숫자면 과거 시점 칸
  const [rawStepIdx, setStepIdx] = useState<number | null>(null);
  const [rawPlaying, setAreaPlaying] = useState(false);
  // 재생·이동을 처음 할 때 기준 시각과 끝 시각을 고정한다(같은 시점을 다시 받지 않게)
  const [timeline, setTimeline] = useState<{ basis: string; endMs: number } | null>(null);
  const {
    data: liveArea,
    error: areaError,
    isFetching: areaFetching,
    refetch: refetchArea,
  } = useSearchArea(caseId, rawStepIdx === null);
  // 기준(마지막 확정 장면)이 바뀌면 고정해 둔 시점들은 버리고 '지금'으로 돌아간다
  const tl = timeline && liveArea && timeline.basis === liveArea.basisObservedAt ? timeline : null;
  const stepIdx = tl ? rawStepIdx : null;
  const areaPlaying = !!tl && rawPlaying;
  const steps = useMemo(() => (tl ? timelineSteps(tl.basis, tl.endMs) : []), [tl]);
  const pastAreas = useSearchAreasAt(caseId, steps, !!tl);
  const loadedSteps = pastAreas.filter((q) => q.data).length;
  const startTimeline = () => {
    if (!tl && liveArea)
      setTimeline({ basis: liveArea.basisObservedAt, endMs: new Date(liveArea.asOf).getTime() });
  };
  // 고른 시점을 아직 못 받았으면 그 앞의 받아 둔 시점을 그대로 보여 준다(깜빡임 없음)
  const area =
    stepIdx === null || stepIdx < 0
      ? liveArea
      : (pastAreas
          .slice(0, stepIdx + 1)
          .reverse()
          .find((q) => q.data)?.data ?? liveArea);
  // 재생: 다음 시점을 받았으면 넘어가고, 마지막 뒤에는 '지금'으로 돌아와 멈춘다
  useEffect(() => {
    if (!areaPlaying) return;
    const t = setTimeout(() => {
      const next = (stepIdx ?? -1) + 1;
      if (next >= TIMELINE_STEPS) {
        setStepIdx(null);
        setAreaPlaying(false);
      } else if (pastAreas[next]?.data) {
        setStepIdx(next);
      }
    }, TIMELINE_STEP_MS);
    return () => clearTimeout(t);
  }, [areaPlaying, stepIdx, pastAreas]);
  const toggleAreaPlay = () => {
    if (areaPlaying) {
      setAreaPlaying(false);
      return;
    }
    startTimeline();
    setStepIdx(null === stepIdx || stepIdx >= TIMELINE_STEPS - 1 ? -1 : stepIdx);
    setAreaPlaying(true);
  };
  const moveTimeline = (i: number) => {
    setAreaPlaying(false);
    if (i >= TIMELINE_STEPS) {
      setStepIdx(null);
      return;
    }
    startTimeline();
    setStepIdx(i);
  };
  const { data: route } = useRoute(caseId);
  const { data: cameras = [] } = useCameras(caseId);
  const { data: zones = [] } = useDangerZones();
  const { data: alerts = [] } = useAlerts(caseId);
  const markerNow = useNow(2_000);
  // 알림 카드에 마우스를 올리면 지도의 그 카메라를 더 크게 강조
  const [hoveredAlertId, setHoveredAlertId] = useState<string | null>(null);
  // 출현 카메라 팝업 영상을 누르면 큰 화면으로 본다
  const [bigLiveCameraId, setBigLiveCameraId] = useState<string | null>(null);
  const decideAlert = useDecideAlert(caseId);
  const { layers, toggle } = useLayerToggle<LayerKey>({
    area: true,
    danger: true,
    route: true,
    camera: true,
  });
  const [playingSceneId, setPlayingSceneId] = useState<string | null>(null);
  const { data: playingDetail } = useCaseSceneDetail(caseId, playingSceneId);
  const feedsCollapsed = useLayoutStore((s) => s.feedsCollapsed);
  const setFeedsCollapsed = useLayoutStore((s) => s.setFeedsCollapsed);

  const readOnly = !!caseView?.closed;
  const unavailable = areaUnavailableReason(areaError);
  const absentIds = useMemo(
    () => new Set(area?.absentCameras.map((c) => c.cameraId) ?? []),
    [area],
  );

  const routeMap = useMemo(() => toRouteMap(route, cameras, pending), [route, cameras, pending]);
  const activeCamera = findCamera(cameras, activeCameraId);
  // 지도 맞춤은 '지금' 범위의 낮음 단계에 맞춘다(재생 중에 화면이 움직이지 않게)
  const fitTo = useMemo(() => {
    const low = liveArea?.levels.find((l) => l.level === 'low');
    const pts = low?.polygons.flatMap((p) => p[0] ?? []) ?? [];
    return pts.length ? pts : cameras.map((c) => c.location);
  }, [liveArea, cameras]);

  const onRespond = (a: AlertView, yes: boolean) =>
    decideAlert.mutate(
      { alertId: a.id, version: a.version, yes },
      {
        onSuccess: () => {
          if (yes) message.success(`${a.cameraCode} 출현을 확정했어요. 동선과 범위가 바뀌어요.`);
          else message.info('아니라고 응답했어요.');
        },
        onError: (e) => {
          if (isApiError(e, 'ALERT_ALREADY_DECIDED')) message.warning(e.detail);
          else if (isApiError(e, 'VERSION_CONFLICT'))
            message.warning('알림이 바뀌었어요. 다시 불러왔으니 확인 후 다시 눌러 주세요.');
          else message.error(isApiError(e) ? e.detail : '응답을 저장하지 못했어요.');
        },
      },
    );

  const alertCards = alerts.map((a) => (
    <div
      key={a.id}
      onMouseEnter={() => setHoveredAlertId(a.id)}
      onMouseLeave={() => setHoveredAlertId(null)}
    >
      <LiveAlertCard
        alert={a}
        onRespond={readOnly ? undefined : (k) => onRespond(a, k === 'yes')}
        responding={
          decideAlert.isPending && decideAlert.variables?.alertId === a.id
            ? decideAlert.variables.yes
              ? 'yes'
              : 'no'
            : null
        }
        onPlay={() => setPlayingSceneId(a.sceneId)}
      />
    </div>
  ));

  // 범례: 지금 지도에 실제로 그려진 표시만(켜 둔 레이어에 그 표시가 있을 때)
  const shown: [LegendKey, boolean][] = [
    ['area', layers.area && !!area?.levels.some((l) => l.polygons.length > 0)],
    ['priority', layers.area && !!area?.priorityZones.length],
    ['danger', layers.danger && zones.length > 0],
    ['route', layers.route && routeMap.stops.some((s) => s.status === 'confirmed')],
    ['routePending', layers.route && !!routeMap.pending],
    ['routeRecheck', layers.route && routeMap.stops.some((s) => s.status !== 'confirmed')],
    ['camera', layers.camera && cameras.some((c) => c.source !== 'case' && c.analyzed)],
    ['caseCamera', layers.camera && cameras.some((c) => c.source === 'case')],
    ['cameraNotAnalyzed', layers.camera && cameras.some((c) => !c.analyzed)],
    ['liveCamera', layers.camera && cameras.some((c) => c.hasStream)],
    ['absentCamera', layers.camera && cameras.some((c) => absentIds.has(c.id))],
    ['currentCandidate', layers.camera && !!activeCamera],
    ['liveAlert', alerts.length > 0],
  ];
  const legend = shown.filter(([, on]) => on).map(([k]) => k);

  return (
    <>
      <div
        style={{
          flex: 1,
          minWidth: 0,
          position: 'relative',
          borderRadius: 8,
          overflow: 'hidden',
          background: '#e9edf2',
        }}
      >
        <KakaoMap
          fitTo={fitTo}
          topLeft={
            <div style={{ display: 'flex', gap: 8 }}>
              <LayerToggle options={OPTIONS} value={layers} onToggle={toggle} />
              {!unavailable && (
                <Button
                  icon={<ReloadOutlined />}
                  aria-label="범위 새로고침"
                  title="범위 새로고침"
                  loading={areaFetching}
                  onClick={() => void refetchArea()}
                />
              )}
            </div>
          }
          belowTopLeft={
            <>
              {liveArea && (
                <AreaTimeline
                  basisIso={tl?.basis ?? liveArea.basisObservedAt}
                  steps={
                    steps.length
                      ? steps
                      : timelineSteps(liveArea.basisObservedAt, new Date(liveArea.asOf).getTime())
                  }
                  index={stepIdx === null || stepIdx < 0 ? TIMELINE_STEPS : stepIdx}
                  onIndex={moveTimeline}
                  playing={areaPlaying}
                  onTogglePlay={toggleAreaPlay}
                  loaded={loadedSteps}
                  started={!!tl}
                />
              )}
              {/* 범위에 대한 안내라 범위 재생 막대 바로 아래에 둔다 */}
              {unavailable && <Alert type="info" message={unavailable} closable style={NOTICE} />}
              {/* 안 찍힌 카메라 안내는 지도에 '미포함'으로 보이니 글로는 띄우지 않음 */}
              {area?.warnings
                .filter((w) => w.code !== 'ABSENCE_APPLIED')
                .map((w) => (
                  <Alert key={w.code} type="info" message={w.message} closable style={NOTICE} />
                ))}
              {area && area.dangerOverlaps.length > 0 && (
                <Alert
                  type="error"
                  style={NOTICE}
                  showIcon
                  icon={<WarningFilled />}
                  message={
                    <span
                      title={area.dangerOverlaps
                        .map(
                          (o) =>
                            `${o.name}: 위험도 ${severityLabel[o.severity]}, 가능성 ${LEVEL_LABEL[o.level]}`,
                        )
                        .join('\n')}
                    >
                      위험 지역 겹침: {area.dangerOverlaps.map((o) => o.name).join(', ')}
                    </span>
                  }
                />
              )}
            </>
          }
          bottomLeft={<MapLegend items={legend} />}
        >
          {layers.area && area && (
            <SearchAreaLayer
              levels={area.levels}
              fades={area.levelFades}
              priorityZones={area.priorityZones}
              dataEdges={area.dataEdges}
            />
          )}
          {layers.danger && <DangerZoneLayer zones={zones} />}
          {layers.route && <RouteLayer route={routeMap} />}
          {layers.camera && (
            <CameraLayer
              cameras={cameras}
              activeCameraId={activeCamera?.id ?? null}
              showSectors={false}
              absentCameraIds={absentIds}
              // 실시간 카메라(none 포함)는 마우스를 올리면 영상을 보여 준다(누르면 크게)
              hoverContent={(cam) =>
                cam.liveVideo ? (
                  <div
                    role="button"
                    title="눌러서 크게 보기"
                    style={{ cursor: 'zoom-in' }}
                    onClick={() => setBigLiveCameraId(cam.id)}
                  >
                    <LiveFeed camera={cam} live={cam.liveVideo} />
                  </div>
                ) : undefined
              }
            />
          )}
          {alerts.map((a) => {
            const cam = findCamera(cameras, a.cameraId);
            // 지도 표시는 찍힌 뒤 잠깐만(지나가면 사라짐). 알림 카드에 마우스를 올리면 다시 보인다
            const fresh = markerNow - new Date(a.seenAt).getTime() < ALERT_MARKER_MS;
            return cam && (fresh || hoveredAlertId === a.id) ? (
              <LiveAlertMarker
                key={a.id}
                position={cam.location}
                label={`${a.cameraCode} 출현`}
                highlighted={hoveredAlertId === a.id}
                hoverContent={
                  cam.liveVideo ? (
                    <div
                      role="button"
                      title="눌러서 크게 보기"
                      style={{ cursor: 'zoom-in' }}
                      onClick={() => setBigLiveCameraId(cam.id)}
                    >
                      <LiveFeed camera={cam} live={cam.liveVideo} />
                    </div>
                  ) : undefined
                }
              />
            ) : null;
          })}
        </KakaoMap>
        {/* 지도 위 오른쪽: 위에 출현 알림, 아래에 실시간 영상. 빈 곳은 지도를 그대로 끌 수 있다 */}
        <div
          style={{
            position: 'absolute',
            top: 52,
            bottom: 12,
            right: coveredWidth > 0 ? coveredWidth + 12 : 52,
            width: SIDE_WIDTH,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            pointerEvents: 'none',
          }}
        >
          {alertCards.length > 0 && (
            <div
              aria-label="출현 알림"
              style={{
                ...OVERLAY,
                flex: '0 1 auto',
                minHeight: 120,
                overflowY: 'auto',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              {alertCards}
            </div>
          )}
          <div
            style={{
              ...OVERLAY,
              marginTop: 'auto',
              flex: '0 1000 auto', // 자리가 모자라면 알림보다 영상이 먼저 줄어든다
              minHeight: 40,
              overflowY: 'auto',
            }}
          >
            <LiveFeeds
              cameras={cameras}
              collapsed={feedsCollapsed}
              onToggle={() => setFeedsCollapsed(!feedsCollapsed)}
              extra={
                readOnly ? undefined : <DemoReappearButton caseId={caseId} cameras={cameras} />
              }
            />
          </div>
        </div>
      </div>

      <VideoPlayerModal
        scene={playingSceneId ? (playingDetail?.scene ?? null) : null}
        track={playingDetail?.track}
        preparing={playingDetail?.preparing}
        onClose={() => setPlayingSceneId(null)}
      />
      {(() => {
        const cam = cameras.find((c) => c.id === bigLiveCameraId);
        return (
          <Modal
            open={!!cam?.liveVideo}
            title={cam ? `${cam.code} 실시간` : undefined}
            // 화면 높이에 맞춰 영상(16:9)이 다 들어오게: 창이 넘쳐 스크롤이 생기지 않도록
            width="min(960px, calc((100vh - 190px) * 16 / 9 + 48px))"
            centered
            footer={null}
            destroyOnHidden
            onCancel={() => setBigLiveCameraId(null)}
          >
            {cam?.liveVideo && <LiveFeed camera={cam} live={cam.liveVideo} />}
          </Modal>
        );
      })()}
    </>
  );
}
