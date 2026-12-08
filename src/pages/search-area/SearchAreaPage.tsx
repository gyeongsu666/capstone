import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Alert, App, Badge, Button, Card, List, Spin, Tag, type BadgeProps } from 'antd';
import { NodeIndexOutlined, ReloadOutlined, WarningFilled } from '@ant-design/icons';
import { useCaseView } from '@/api/cases';
import { isApiError } from '@/api/client';
import { useCameras, useDangerZones } from '@/api/map';
import {
  areaUnavailableReason,
  useAlerts,
  useCaseSceneDetail,
  useDecideAlert,
  usePastAlerts,
  useSearchArea,
  useSearchAreasAt,
  useSetWatch,
  useWatch,
} from '@/api/search';
import { useRoute, useSceneDetail } from '@/api/tracking';
import type { AlertView, AreaLevelView, WatchCameraStatusView, WatchStatusView } from '@/api/view';
import { MapFrame } from '@/app/layout/frames';
import { PageHeader } from '@/app/layout/PageHeader';
import { paths } from '@/app/paths';
import { EmptyState } from '@/components/EmptyState';
import { LiveAlertCard } from '@/components/LiveAlertCard';
import { SceneThumbnail } from '@/components/SceneThumbnail';
import { VideoPlayerModal } from '@/components/VideoPlayer';
import { AreaTimeline } from '@/pages/search-area/AreaTimeline';
import { LiveFeeds } from '@/pages/search-area/LiveFeeds';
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
} from '@/map';
import { CaseManageMenu } from '@/pages/cases/manage/CaseManageMenu';
import { findCamera, toRouteMap } from '@/pages/route-tracking/routeMap';
import { areaLevelColor, statusColor } from '@/theme';
import { requestNotificationPermission } from '@/utils/alertSignals';
import {
  buildRouteFrames,
  PLAYBACK_SPEEDS,
  ROUTE_FRAME_MS,
  TIMELINE_STEP_MS,
  TIMELINE_STEPS,
  timelineSteps,
  type PlaybackSpeed,
} from '@/utils/areaTimeline';
import { formatSimilarity, formatTime, severityLabel } from '@/utils/format';

const LEVEL_LABEL: Record<AreaLevelView, string> = { high: '높음', mid: '중간', low: '낮음' };

/** 감시 상태 6가지(서버 WatchState.status) */
const WATCH_STATUS: Record<WatchStatusView, { text: string; badge: BadgeProps['status'] }> = {
  starting: { text: '시작 중', badge: 'processing' },
  watching: { text: '감시 중', badge: 'processing' },
  degraded: { text: '일부 카메라 장애', badge: 'warning' },
  stopped: { text: '꺼짐', badge: 'default' },
  blocked: { text: '시작할 수 없음', badge: 'error' },
  unknown: { text: '상태 알 수 없음', badge: 'default' },
};

/** 장애로 보지 않는 카메라 상태(waiting·ended는 시연용 실시간 영상의 시작 전·끝) */
const CAMERA_OK = new Set<WatchCameraStatusView>(['watching', 'starting', 'waiting', 'ended']);

type LayerKey = 'area' | 'danger' | 'route' | 'camera' | 'trees';
const OPTIONS: LayerOption<LayerKey>[] = [
  { key: 'area', label: '현재 위치 범위' },
  { key: 'danger', label: '위험 지역' },
  { key: 'route', label: '동선' },
  { key: 'camera', label: '카메라' },
  { key: 'trees', label: '나무' },
];

/** 재생 중인 장면: 동선 장면(트랙렛) 또는 출현 알림 장면 */
type Playing = { kind: 'tracklet'; id: string } | { kind: 'case'; id: string } | null;

/**
 * 현재 위치 수색·실시간 감시: 보라 3단계 범위 + 위험 지역 겹침 + 우선 수색 구역 + 출현 알림.
 * 범위는 조회할 때 서버가 계산한다(재계산 API 없음). 화면을 열 때와 3분마다, "새로고침"으로 다시 받는다.
 */
export function SearchAreaPage() {
  const { caseId = '' } = useParams<{ caseId: string }>();
  const navigate = useNavigate();
  const { message } = App.useApp();

  const { data: caseView } = useCaseView(caseId);
  const { data: route } = useRoute(caseId);
  const { data: cameras = [] } = useCameras(caseId);
  const routeMap = useMemo(() => toRouteMap(route, cameras), [route, cameras]);
  const routeFrames = useMemo(() => buildRouteFrames(route, routeMap), [route, routeMap]);
  const routeCount = routeFrames.length;
  const totalTimelineSteps = routeCount + TIMELINE_STEPS;

  // 재생 막대: null이면 '지금'(3분 자동 갱신), 0..routeCount-1은 확정 동선 그리기, routeCount..total-1은 과거 범위 칸
  const [rawStepIdx, setStepIdx] = useState<number | null>(null);
  const [rawPlaying, setAreaPlaying] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState<PlaybackSpeed>(1);
  const cyclePlaybackSpeed = () => {
    setPlaybackSpeed((cur) => {
      const idx = PLAYBACK_SPEEDS.indexOf(cur);
      return PLAYBACK_SPEEDS[(idx + 1) % PLAYBACK_SPEEDS.length];
    });
  };
  // 재생·이동을 처음 할 때 기준 시각과 끝 시각을 고정한다(같은 시점을 다시 받지 않게)
  const [timeline, setTimeline] = useState<{ basis: string; endMs: number } | null>(null);
  const {
    data: liveArea,
    error: areaError,
    isLoading: areaLoading,
    isFetching: areaFetching,
    refetch: refetchArea,
  } = useSearchArea(caseId, rawStepIdx === null);
  // 기준(마지막 확정 장면)이 바뀌면 고정해 둔 시점들은 버리고 '지금'으로 돌아간다
  const tl = timeline && liveArea && timeline.basis === liveArea.basisObservedAt ? timeline : null;
  const stepIdx = tl ? rawStepIdx : null;
  const areaPlaying = !!tl && rawPlaying;
  const inRoutePhase = stepIdx !== null && stepIdx >= 0 && stepIdx < routeCount;
  const areaStepIdx = stepIdx !== null && stepIdx >= routeCount ? stepIdx - routeCount : null;
  const activeAreaPriority = inRoutePhase ? 0 : areaStepIdx;
  const steps = useMemo(() => (tl ? timelineSteps(tl.basis, tl.endMs) : []), [tl]);
  const pastAreas = useSearchAreasAt(caseId, steps, !!tl, activeAreaPriority);
  const loadedSteps = pastAreas.filter((q) => q.data).length;
  const startTimeline = () => {
    if (!tl && liveArea)
      setTimeline({ basis: liveArea.basisObservedAt, endMs: new Date(liveArea.asOf).getTime() });
  };
  // 고른 시점을 아직 못 받았으면 그 앞의 받아 둔 시점을 그대로 보여 준다(깜빡임 없음)
  const area =
    areaStepIdx === null
      ? liveArea
      : (pastAreas
          .slice(0, areaStepIdx + 1)
          .reverse()
          .find((q) => q.data)?.data ?? liveArea);
  const displayedRouteMap = useMemo(() => {
    if (!inRoutePhase || stepIdx === null) return routeMap;
    const frame = routeFrames[stepIdx];
    if (!frame) return routeMap;
    return { stops: frame.stops, path: frame.path, pending: null };
  }, [inRoutePhase, stepIdx, routeFrames, routeMap]);
  // 재생: pastAreas 배열 참조가 바뀔 때마다 타이머가 취소되지 않도록 다음 칸 준비 여부(boolean)만 의존한다
  const nextStepIdx = stepIdx === null || stepIdx < 0 ? 0 : stepIdx + 1;
  const nextAreaIdx = nextStepIdx - routeCount;
  const nextStepReady =
    nextStepIdx < routeCount ||
    nextStepIdx >= totalTimelineSteps ||
    !!pastAreas[nextAreaIdx]?.data;
  const nextStepFailed =
    nextAreaIdx >= 0 && nextAreaIdx < TIMELINE_STEPS && !!pastAreas[nextAreaIdx]?.isError;

  useEffect(() => {
    if (!areaPlaying) return;
    if (nextStepIdx < totalTimelineSteps && !nextStepReady && !nextStepFailed) {
      return; // 다음 칸 데이터 도착 시 nextStepReady가 true로 바뀌며 즉시 재진입한다
    }
    const baseDelay = nextStepIdx <= routeCount ? ROUTE_FRAME_MS : TIMELINE_STEP_MS;
    const delay = stepIdx === -1 ? 0 : Math.round(baseDelay / playbackSpeed);
    const t = setTimeout(() => {
      if (nextStepIdx >= totalTimelineSteps) {
        setStepIdx(null);
        setAreaPlaying(false);
      } else {
        setStepIdx(nextStepIdx);
      }
    }, delay);
    return () => clearTimeout(t);
  }, [
    areaPlaying,
    stepIdx,
    nextStepIdx,
    routeCount,
    totalTimelineSteps,
    nextStepReady,
    nextStepFailed,
    playbackSpeed,
  ]);
  const toggleAreaPlay = () => {
    if (areaPlaying) {
      setAreaPlaying(false);
      return;
    }
    startTimeline();
    const restartFromStart = stepIdx === null || stepIdx >= totalTimelineSteps - 1;
    if (restartFromStart) {
      setStepIdx(routeCount > 0 || pastAreas[0]?.data ? 0 : -1);
    }
    setAreaPlaying(true);
  };
  const moveTimeline = (i: number) => {
    setAreaPlaying(false);
    if (i >= totalTimelineSteps) {
      setStepIdx(null);
      return;
    }
    startTimeline();
    setStepIdx(i);
  };
  const { data: zones = [] } = useDangerZones();
  const { data: watch } = useWatch(caseId);
  const { data: alerts = [] } = useAlerts(caseId);
  const { data: pastAlerts = [] } = usePastAlerts(caseId);
  const setWatch = useSetWatch(caseId);
  const decideAlert = useDecideAlert(caseId);
  const { layers, toggle } = useLayerToggle<LayerKey>({
    area: true,
    danger: true,
    route: true,
    camera: true,
    trees: true,
  });
  const [playing, setPlaying] = useState<Playing>(null);
  const { data: trackletDetail } = useSceneDetail(playing?.kind === 'tracklet' ? playing.id : null);
  const { data: caseSceneDetail } = useCaseSceneDetail(
    caseId,
    playing?.kind === 'case' ? playing.id : null,
  );
  const playingDetail = playing?.kind === 'tracklet' ? trackletDetail : caseSceneDetail;

  const readOnly = !!caseView?.closed;
  const unavailable = areaUnavailableReason(areaError);
  const absentIds = useMemo(
    () => new Set(area?.absentCameras.map((c) => c.cameraId) ?? []),
    [area],
  );

  // 기준이 된 확정 장면(없으면 사건의 마지막 목격 위치·시각 기준)
  const basisScene = area?.basisDecisionId
    ? route?.scenes.find((s) => s.decisionId === area.basisDecisionId)?.scene
    : undefined;
  const basisLabel = basisScene
    ? `${basisScene.cameraCode} ${formatTime(basisScene.startAt)}`
    : `${caseView?.lastSeenPlace.name ?? '마지막 목격 장소'} ${area ? formatTime(area.basisObservedAt) : ''}`;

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

  const onToggleWatch = () => {
    if (!watch) return;
    const turnOn = !watch.enabled;
    // 사용자 동작 안에서 브라우저 알림 권한을 묻는다(권한 창을 기다리지 않고 감시는 바로 시작)
    if (turnOn) void requestNotificationPermission();
    setWatch.mutate(turnOn, {
      onSuccess: () =>
        message.success(turnOn ? '실시간 감시를 시작했어요.' : '실시간 감시를 멈췄어요.'),
      onError: (e) =>
        message.error(
          isApiError(e, 'VERSION_CONFLICT')
            ? '사건이 바뀌었어요. 다시 불러왔으니 한 번 더 눌러 주세요.'
            : isApiError(e)
              ? e.detail
              : '감시 상태를 바꾸지 못했어요.',
        ),
    });
  };

  const header = (
    <PageHeader
      title="현재 위치 수색"
      summary={
        area
          ? `기준 시각 ${formatTime(area.asOf)} · 마지막 목격 ${basisLabel} (${area.elapsedMinutes}분 경과)`
          : undefined
      }
      extra={
        <>
          {!unavailable && (
            <Button
              icon={<ReloadOutlined />}
              loading={areaFetching}
              onClick={() => void refetchArea()}
            >
              새로고침
            </Button>
          )}
          <CaseManageMenu caseId={caseId} />
        </>
      }
    />
  );

  if (unavailable) {
    return (
      <>
        {header}
        <div style={{ flex: 1, display: 'grid', placeItems: 'center' }}>
          <EmptyState
            icon={<NodeIndexOutlined />}
            message={unavailable}
            actionLabel="동선 추적으로"
            onAction={() => navigate(paths.caseTracking(caseId))}
          />
        </div>
      </>
    );
  }

  const watchStatus = watch ? WATCH_STATUS[watch.status] : null;

  return (
    <>
      {header}
      <MapFrame
        map={
          <KakaoMap
            fitTo={fitTo}
            campusToolCameras={cameras}
            showTrees={layers.trees}
            topLeft={<LayerToggle options={OPTIONS} value={layers} onToggle={toggle} />}
            belowTopLeft={
              liveArea && (
                <AreaTimeline
                  basisIso={tl?.basis ?? liveArea.basisObservedAt}
                  routeFrames={routeFrames}
                  steps={
                    steps.length
                      ? steps
                      : timelineSteps(liveArea.basisObservedAt, new Date(liveArea.asOf).getTime())
                  }
                  index={stepIdx === null ? totalTimelineSteps : stepIdx < 0 ? 0 : stepIdx}
                  onIndex={moveTimeline}
                  playing={areaPlaying}
                  onTogglePlay={toggleAreaPlay}
                  loaded={loadedSteps}
                  started={!!tl}
                  speed={playbackSpeed}
                  onCycleSpeed={cyclePlaybackSpeed}
                />
              )
            }
            bottomLeft={
              <MapLegend
                items={[
                  ...(layers.area ? (['area'] as const) : []),
                  ...(layers.danger ? (['danger'] as const) : []),
                  ...(layers.route ? (['route'] as const) : []),
                  ...(layers.camera ? (['camera'] as const) : []),
                  ...(alerts.length ? (['liveAlert'] as const) : []),
                ]}
              />
            }
          >
            {layers.area && !inRoutePhase && area && (
              <SearchAreaLayer
                levels={area.levels}
                priorityZones={area.priorityZones}
                dataEdges={area.dataEdges}
              />
            )}
            {layers.danger && <DangerZoneLayer zones={zones} />}
            {layers.route && <RouteLayer route={displayedRouteMap} />}
            {layers.camera && (
              <CameraLayer cameras={cameras} showSectors={false} absentCameraIds={absentIds} />
            )}
            {alerts.map((a) => {
              const pos = findCamera(cameras, a.cameraId)?.location;
              return pos ? (
                <LiveAlertMarker key={a.id} position={pos} label={`${a.cameraCode} 출현`} />
              ) : null;
            })}
          </KakaoMap>
        }
        panel={
          <>
            {alerts.map((a) => (
              <LiveAlertCard
                key={a.id}
                alert={a}
                onRespond={readOnly ? undefined : (k) => onRespond(a, k === 'yes')}
                responding={
                  decideAlert.isPending && decideAlert.variables?.alertId === a.id
                    ? decideAlert.variables.yes
                      ? 'yes'
                      : 'no'
                    : null
                }
                onPlay={() => setPlaying({ kind: 'case', id: a.sceneId })}
              />
            ))}

            <Card size="small" title="마지막 목격">
              {areaError && !area ? (
                <Alert
                  type="error"
                  showIcon
                  message="현재 위치 범위를 불러오지 못했어요."
                  description={isApiError(areaError) ? areaError.detail : '잠시 후 다시 시도해 주세요.'}
                  action={
                    <Button size="small" onClick={() => void refetchArea()}>
                      다시 시도
                    </Button>
                  }
                />
              ) : areaLoading || !area ? (
                <Spin />
              ) : (
                <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
                  {basisScene && (
                    <SceneThumbnail
                      scene={basisScene}
                      status="confirmed"
                      onClick={() => setPlaying({ kind: 'tracklet', id: basisScene.id })}
                    />
                  )}
                  <div>
                    <div className="num" style={{ fontSize: 20, fontWeight: 700 }}>
                      {area.elapsedMinutes}분 경과
                    </div>
                    <div style={{ fontSize: 12, color: 'rgba(0,0,0,0.55)' }}>
                      {basisLabel} 이후 · 보행 {area.walkingSpeedMps} m/s
                    </div>
                  </div>
                </div>
              )}
            </Card>

            {area?.warnings.map((w) => (
              <Alert key={w.code} type="info" showIcon message={w.message} />
            ))}

            {area && area.dangerOverlaps.length > 0 && (
              <Alert
                type="error"
                showIcon
                icon={<WarningFilled />}
                message={`가능 범위가 위험 지역(${area.dangerOverlaps.map((o) => o.name).join(', ')})과 겹쳐요`}
                description={area.dangerOverlaps
                  .map(
                    (o) =>
                      `${o.name}(위험도 ${severityLabel[o.severity]}): 가능성 ${LEVEL_LABEL[o.level]} 단계와 겹침`,
                  )
                  .join(' · ')}
              />
            )}

            {area && (
              <Card size="small" title="우선 수색 구역" styles={{ body: { padding: 0 } }}>
                <List
                  size="small"
                  dataSource={area.priorityZones}
                  locale={{ emptyText: '우선 수색 구역이 없어요.' }}
                  renderItem={(z) => (
                    <List.Item>
                      <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                        <span
                          className="num"
                          style={{
                            flex: 'none',
                            display: 'grid',
                            placeItems: 'center',
                            width: 22,
                            height: 22,
                            borderRadius: 4,
                            border: `2px solid ${areaLevelColor.HIGH}`,
                            color: areaLevelColor.HIGH,
                            fontWeight: 700,
                            fontSize: 12,
                          }}
                        >
                          {z.rank}
                        </span>
                        <div>
                          <div style={{ fontWeight: 600 }}>{z.name}</div>
                          {z.reason && (
                            <div style={{ fontSize: 12, color: 'rgba(0,0,0,0.55)' }}>
                              {z.reason}
                            </div>
                          )}
                        </div>
                      </div>
                    </List.Item>
                  )}
                />
              </Card>
            )}

            <LiveFeeds cameras={cameras} />

            <Card
              size="small"
              title="실시간 감시"
              extra={watchStatus && <Badge status={watchStatus.badge} text={watchStatus.text} />}
            >
              {watch?.enabled ? (
                <div className="num" style={{ fontSize: 13, marginBottom: 12 }}>
                  카메라 {watch.watchingCount}/{watch.cameras.length}대 감시 중 ·{' '}
                  {formatTime(watch.updatedAt)}부터
                  {watch.cameras.some((c) => !CAMERA_OK.has(c.status)) && (
                    <div style={{ fontSize: 12, color: statusColor.pending, marginTop: 4 }}>
                      {watch.cameras
                        .filter((c) => !CAMERA_OK.has(c.status))
                        .map((c) => {
                          const cam = findCamera(cameras, c.cameraId);
                          return `${cam?.code ?? c.cameraId} ${c.reason ?? c.status}`;
                        })
                        .join(' · ')}
                    </div>
                  )}
                  <div style={{ fontSize: 12, color: 'rgba(0,0,0,0.55)', marginTop: 4 }}>
                    나타나면 이 화면 맨 위와 사이드바, 알림음, 브라우저 알림으로 알려요.
                  </div>
                </div>
              ) : (
                <div style={{ fontSize: 13, marginBottom: 12, color: 'rgba(0,0,0,0.65)' }}>
                  기준 대상의 특징으로 카메라를 실시간 감시해요. 담당자 전원에게 알림이 가요.
                </div>
              )}
              <Button
                block
                type={watch?.enabled ? 'default' : 'primary'}
                danger={watch?.enabled}
                disabled={readOnly || !watch}
                loading={setWatch.isPending}
                onClick={onToggleWatch}
              >
                {watch?.enabled ? '감시 중지' : '실시간 감시 시작'}
              </Button>
              {readOnly && (
                <div style={{ fontSize: 12, color: 'rgba(0,0,0,0.55)', marginTop: 8 }}>
                  종료된 사건이라 감시할 수 없어요.
                </div>
              )}
            </Card>

            {pastAlerts.length > 0 && (
              <Card size="small" title="지난 출현 알림" styles={{ body: { padding: 0 } }}>
                <List
                  size="small"
                  dataSource={pastAlerts}
                  renderItem={(a) => (
                    <List.Item
                      extra={
                        a.status === 'confirmed' ? (
                          <Tag color="green">맞음</Tag>
                        ) : (
                          <Tag
                            style={{ textDecoration: 'line-through', color: statusColor.excluded }}
                          >
                            아님
                          </Tag>
                        )
                      }
                    >
                      <span className="num" style={{ fontSize: 13 }}>
                        {a.cameraCode} {formatTime(a.seenAt)} · {formatSimilarity(a.similarity)} ·{' '}
                        {a.respondedByName}
                      </span>
                    </List.Item>
                  )}
                />
              </Card>
            )}
          </>
        }
      />
      <VideoPlayerModal
        scene={playing ? (playingDetail?.scene ?? null) : null}
        track={playingDetail?.track}
        onClose={() => setPlaying(null)}
      />
    </>
  );
}
