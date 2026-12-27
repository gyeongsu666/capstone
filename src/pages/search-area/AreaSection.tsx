import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, App, Badge, Button, Card, Modal, Switch, type BadgeProps } from 'antd';
import { LeftOutlined, ReloadOutlined, RightOutlined, WarningFilled } from '@ant-design/icons';
import { useScheduleDemoLive } from '@/api/admin';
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
  useSetWatch,
  useWatch,
} from '@/api/search';
import { useRoute } from '@/api/tracking';
import type {
  AlertView,
  AreaLevelView,
  CandidateView,
  WatchCameraStatusView,
  WatchStatusView,
} from '@/api/view';
import { LiveAlertCard } from '@/components/LiveAlertCard';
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
import { findCamera, toRouteMap } from '@/pages/route-tracking/routeMap';
import { statusColor } from '@/theme';
import { requestNotificationPermission } from '@/utils/alertSignals';
import { TIMELINE_STEP_MS, TIMELINE_STEPS, timelineSteps } from '@/utils/areaTimeline';
import { useIsAdmin } from '@/stores/auth';
import { useLayoutStore } from '@/stores/layout';
import { severityLabel } from '@/utils/format';
import { useNow } from '@/utils/useNow';

/** 실시간 출현 표시를 지도에 두는 시간(사람이 찍힌 시각부터). 그 뒤엔 화면 밖으로 지나간 것으로 본다 */
const ALERT_MARKER_MS = 30_000;

/** 오른쪽 감시 칸 너비 */
const SIDE_WIDTH = 260;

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

interface AreaSectionProps {
  caseId: string;
  /** 지금 확인 중인 후보(마지막 확정 지점에서 주황 점선) */
  pending: CandidateView | null;
  /** 지금 확인 중인 후보의 카메라(파란 링). 장면의 camera_id */
  activeCameraId: string | null;
  /** 확정 장면이 있고 볼 후보가 더 없으면 실시간 감시를 자동으로 켠다 */
  autoWatch: boolean;
  /** 펼친 대기열이 오른쪽을 덮은 너비(0이면 안 덮음). 덮이면 출현 알림을 지도 위로 옮긴다 */
  coveredWidth?: number;
}

/**
 * 사건 수색 화면의 지도 + 오른쪽 감시 칸: 동선, 지금 후보, 보라 3단계 현재 위치 범위, 위험 지역, 출현 알림.
 * 범위는 조회할 때 서버가 계산한다(재계산 API 없음). 화면을 열 때와 3분마다, 새로고침 단추로 다시 받는다.
 */
export function AreaSection({
  caseId,
  pending,
  activeCameraId,
  autoWatch,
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
  const { data: watch } = useWatch(caseId);
  const { data: alerts = [] } = useAlerts(caseId);
  const markerNow = useNow(2_000);
  // 알림 카드에 마우스를 올리면 지도의 그 카메라를 더 크게 강조
  const [hoveredAlertId, setHoveredAlertId] = useState<string | null>(null);
  // 출현 카메라 팝업 영상을 누르면 큰 화면으로 본다
  const [bigLiveCameraId, setBigLiveCameraId] = useState<string | null>(null);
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
  const [playingSceneId, setPlayingSceneId] = useState<string | null>(null);
  const { data: playingDetail } = useCaseSceneDetail(caseId, playingSceneId);
  const collapsed = useLayoutStore((s) => s.panelCollapsed);
  const setCollapsed = useLayoutStore((s) => s.setPanelCollapsed);

  const readOnly = !!caseView?.closed;
  const unavailable = areaUnavailableReason(areaError);
  const absentIds = useMemo(
    () => new Set(area?.absentCameras.map((c) => c.cameraId) ?? []),
    [area],
  );

  const routeMap = useMemo(() => toRouteMap(route, cameras, pending), [route, cameras, pending]);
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

  // 볼 후보가 더 없으면 현재 위치를 찾는 단계다: 실시간 감시를 자동으로 켠다(화면을 열고 한 번만)
  const autoWatchTried = useRef(false);
  useEffect(() => {
    if (
      !autoWatch ||
      autoWatchTried.current ||
      !caseView ||
      caseView.closed ||
      !watch ||
      watch.enabled
    )
      return;
    autoWatchTried.current = true;
    onToggleWatch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoWatch, caseView, watch]);

  const watchStatus = watch ? WATCH_STATUS[watch.status] : null;
  const troubled = watch?.enabled ? watch.cameras.filter((c) => !CAMERA_OK.has(c.status)) : [];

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
                ...(layers.route
                  ? (['route', ...(pending ? (['routePending'] as const) : [])] as const)
                  : []),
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
              activeCameraId={findCamera(cameras, activeCameraId)?.id ?? null}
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
        {/* 접는 단추는 감시 칸 제목에 있다. 접으면 칸이 있던 쪽(지도 오른쪽 위)에 펼치기만 남긴다 */}
        {collapsed && (
          <Button
            size="small"
            icon={<LeftOutlined />}
            aria-label="감시 칸 펼치기"
            title="실시간 감시 펼치기"
            onClick={() => setCollapsed(false)}
            style={{ position: 'absolute', right: 0, top: 48, height: 40, zIndex: 10 }}
          />
        )}
        {/* 감시 칸을 접거나 대기열이 덮어도 출현 알림은 놓치지 않게 지도 위에 띄운다 */}
        {(collapsed || coveredWidth > 0) && alertCards.length > 0 && (
          <div
            style={{
              position: 'absolute',
              top: 52,
              right: collapsed && coveredWidth > 0 ? coveredWidth + 12 : 52,
              width: SIDE_WIDTH,
              maxHeight: 'calc(100% - 64px)',
              overflowY: 'auto',
              zIndex: 30, // 펼친 결정 기록보다 위
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            {alertCards}
          </div>
        )}
      </div>

      {!collapsed && (
        <aside
          aria-label="실시간 감시"
          style={{
            width: SIDE_WIDTH,
            flex: 'none',
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          {coveredWidth === 0 && alertCards}
          <Card
            size="small"
            title={
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <Button
                  size="small"
                  type="text"
                  icon={<RightOutlined />}
                  aria-label="감시 칸 접기"
                  title="감시 칸 접기"
                  onClick={() => setCollapsed(true)}
                  style={{ marginLeft: -6 }}
                />
                실시간 감시
              </span>
            }
            extra={
              <Switch
                size="small"
                aria-label="실시간 감시"
                checked={!!watch?.enabled}
                disabled={readOnly || !watch}
                loading={setWatch.isPending}
                onChange={onToggleWatch}
              />
            }
          >
            {watch && watchStatus && (
              <div className="num" style={{ fontSize: 13, marginBottom: 8 }}>
                <Badge status={watchStatus.badge} text={watchStatus.text} />
                {watch.enabled && ` ${watch.watchingCount}/${watch.cameras.length}대`}
              </div>
            )}
            {troubled.length > 0 && (
              <div style={{ fontSize: 12, color: statusColor.pending, marginBottom: 8 }}>
                {troubled
                  .map((c) => {
                    const cam = findCamera(cameras, c.cameraId);
                    return `${cam?.code ?? c.cameraId} ${c.reason ?? c.status}`;
                  })
                  .join(' · ')}
              </div>
            )}
            {watch && <WatchThresholdControl caseId={caseId} watch={watch} readOnly={readOnly} />}
          </Card>

          {unavailable && <Alert type="info" message={unavailable} />}
          {/* 안 찍힌 카메라 안내는 지도에 '미포함'으로 보이니 글로는 띄우지 않음 */}
          {area?.warnings
            .filter((w) => w.code !== 'ABSENCE_APPLIED')
            .map((w) => (
              <Alert key={w.code} type="info" message={w.message} />
            ))}
          {area && area.dangerOverlaps.length > 0 && (
            <Alert
              type="error"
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

          <LiveFeeds
            cameras={cameras}
            extra={readOnly ? undefined : <DemoReappearButton caseId={caseId} cameras={cameras} />}
          />
        </aside>
      )}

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
