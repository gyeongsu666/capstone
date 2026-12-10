import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Alert, App, Badge, Button, Card, List, Modal, Spin, Tag, type BadgeProps } from 'antd';
import { NodeIndexOutlined, ReloadOutlined, WarningFilled } from '@ant-design/icons';
import { useScheduleDemoLive } from '@/api/admin';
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
import { EmptyState } from '@/components/EmptyState';
import { LiveAlertCard } from '@/components/LiveAlertCard';
import { SceneThumbnail } from '@/components/SceneThumbnail';
import { VideoPlayerModal } from '@/components/VideoPlayer';
import { AreaTimeline } from '@/pages/search-area/AreaTimeline';
import { DemoReappearButton } from '@/pages/search-area/DemoReappearButton';
import { LiveFeed, LiveFeeds } from '@/pages/search-area/LiveFeeds';
import { WatchThresholdControl } from '@/pages/search-area/WatchThresholdControl';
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
import { TIMELINE_STEP_MS, TIMELINE_STEPS, timelineSteps } from '@/utils/areaTimeline';
import { useIsAdmin } from '@/stores/auth';
import { formatSimilarity, formatTime, severityLabel } from '@/utils/format';
import { useNow } from '@/utils/useNow';

/** 실시간 출현 표시를 지도에 두는 시간(사람이 찍힌 시각부터). 그 뒤엔 화면 밖으로 지나간 것으로 본다 */
const ALERT_MARKER_MS = 30_000;

/** 기준 장면부터 지금까지 지난 분 */
const elapsedMin = (at: string, now: number) =>
  Math.max(0, Math.floor((now - new Date(at).getTime()) / 60_000));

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

type LayerKey = 'area' | 'danger' | 'route' | 'camera';
const OPTIONS: LayerOption<LayerKey>[] = [
  { key: 'area', label: '현재 위치 범위' },
  { key: 'danger', label: '위험 지역' },
  { key: 'route', label: '동선' },
  { key: 'camera', label: '카메라' },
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
  // 재생 막대: null이면 '지금'(3분 자동 갱신), 숫자면 과거 시점 칸
  const [rawStepIdx, setStepIdx] = useState<number | null>(null);
  const [rawPlaying, setAreaPlaying] = useState(false);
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
  const { data: watch } = useWatch(caseId);
  const { data: alerts = [] } = useAlerts(caseId);
  // 범위는 몇십 초마다 새로 받지만 경과 시간은 시계에 맞춰 바로 늘린다
  const now = useNow(10_000);
  const markerNow = useNow(2_000);
  // 알림 카드에 마우스를 올리면 지도의 그 카메라를 더 크게 강조
  const [hoveredAlertId, setHoveredAlertId] = useState<string | null>(null);
  // 출현 카메라 팝업 영상을 누르면 큰 화면으로 본다
  const [bigLiveCameraId, setBigLiveCameraId] = useState<string | null>(null);
  const { data: pastAlerts = [] } = usePastAlerts(caseId);
  const setWatch = useSetWatch(caseId);
  const isAdmin = useIsAdmin();
  const scheduleLive = useScheduleDemoLive();
  const decideAlert = useDecideAlert(caseId);
  const { layers, toggle } = useLayerToggle<LayerKey>({
    area: true,
    danger: true,
    route: true,
    camera: true,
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

  const routeMap = useMemo(() => toRouteMap(route, cameras), [route, cameras]);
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
      onSuccess: () => {
        message.success(turnOn ? '실시간 감시를 시작했어요.' : '실시간 감시를 멈췄어요.');
        // 시연: 감시를 켜는 순간 안 찍힘 카메라(none) 실시간 영상을 시작한다(관리자만 바꿀 수 있음)
        if (turnOn && isAdmin) scheduleLive.mutate({ cameras, mode: 'watch' });
      },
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

  // 현재 위치 수색 화면에 들어오면 실시간 감시를 자동으로 켠다(진행 중인 사건, 화면을 열 때 한 번)
  const autoWatchTried = useRef(false);
  useEffect(() => {
    if (autoWatchTried.current || !caseView || caseView.closed || !watch || watch.enabled) return;
    autoWatchTried.current = true;
    onToggleWatch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [caseView, watch]);

  const header = (
    <PageHeader
      title="현재 위치 수색"
      summary={
        area
          ? `기준 시각 ${formatTime(area.asOf)} · 마지막 목격 ${basisLabel} (${elapsedMin(area.basisObservedAt, now)}분 경과)`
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
            onAction={() => navigate(`/cases/${caseId}/tracking`)}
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
            topLeft={<LayerToggle options={OPTIONS} value={layers} onToggle={toggle} />}
            belowTopLeft={
              liveArea && (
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
        }
        panel={
          <>
            {alerts.map((a) => (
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
                  onPlay={() => setPlaying({ kind: 'case', id: a.sceneId })}
                />
              </div>
            ))}

            <Card size="small" title="마지막 목격">
              {areaLoading || !area ? (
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
                      {elapsedMin(area.basisObservedAt, now)}분 경과
                    </div>
                    <div style={{ fontSize: 12, color: 'rgba(0,0,0,0.55)' }}>
                      {basisLabel} 이후 · 보행 {area.walkingSpeedMps} m/s
                    </div>
                  </div>
                </div>
              )}
            </Card>

            {/* 안 찍힌 카메라 안내는 지도에 '미포함'으로 보이니 글로는 띄우지 않음 */}
            {area?.warnings
              .filter((w) => w.code !== 'ABSENCE_APPLIED')
              .map((w) => (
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

            <LiveFeeds
              cameras={cameras}
              extra={
                readOnly ? undefined : <DemoReappearButton caseId={caseId} cameras={cameras} />
              }
            />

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
              {watch && <WatchThresholdControl caseId={caseId} watch={watch} readOnly={readOnly} />}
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
