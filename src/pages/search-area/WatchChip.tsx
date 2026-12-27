import { useEffect, useRef } from 'react';
import { App, Badge, Popover, Switch, type BadgeProps } from 'antd';
import { DownOutlined } from '@ant-design/icons';
import { useScheduleDemoLive } from '@/api/admin';
import { useCaseView } from '@/api/cases';
import { isApiError } from '@/api/client';
import { useCameras } from '@/api/map';
import { useSetWatch, useWatch } from '@/api/search';
import type { WatchCameraStatusView, WatchStatusView } from '@/api/view';
import { findCamera } from '@/pages/route-tracking/routeMap';
import { WatchThresholdControl } from '@/pages/search-area/WatchThresholdControl';
import { useIsAdmin } from '@/stores/auth';
import { statusColor } from '@/theme';
import { requestNotificationPermission } from '@/utils/alertSignals';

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

interface WatchChipProps {
  caseId: string;
  /** 확정 장면이 있고 볼 후보가 더 없으면 실시간 감시를 자동으로 켠다 */
  autoWatch: boolean;
}

/** 질의 바의 실시간 감시 칩: 스위치로 켜고 끄고, 나머지를 누르면 카메라 상태와 알림 기준이 열린다 */
export function WatchChip({ caseId, autoWatch }: WatchChipProps) {
  const { message } = App.useApp();
  const { data: caseView } = useCaseView(caseId);
  const { data: cameras = [] } = useCameras(caseId);
  const { data: watch } = useWatch(caseId);
  const setWatch = useSetWatch(caseId);
  const isAdmin = useIsAdmin();
  const scheduleLive = useScheduleDemoLive();
  const readOnly = !!caseView?.closed;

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

  const status = watch ? WATCH_STATUS[watch.status] : null;
  const count = watch?.enabled ? ` ${watch.watchingCount}/${watch.cameras.length}대` : '';
  const troubled = watch?.enabled ? watch.cameras.filter((c) => !CAMERA_OK.has(c.status)) : [];

  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 8,
        height: 32,
        padding: '0 10px',
        border: '1px solid #d9d9d9',
        borderRadius: 16,
        background: '#fff',
        fontSize: 13,
        whiteSpace: 'nowrap',
        flex: 'none',
      }}
    >
      <Switch
        size="small"
        aria-label="실시간 감시"
        checked={!!watch?.enabled}
        disabled={readOnly || !watch}
        loading={setWatch.isPending}
        onChange={onToggleWatch}
      />
      <Popover
        trigger="click"
        placement="bottomLeft"
        title="실시간 감시"
        content={
          <div style={{ width: 240 }}>
            {status && (
              <div className="num" style={{ fontSize: 13, marginBottom: 8 }}>
                <Badge status={status.badge} text={status.text + count} />
              </div>
            )}
            {troubled.length > 0 && (
              <div style={{ fontSize: 12, color: statusColor.pending, marginBottom: 8 }}>
                {troubled
                  .map((c) => {
                    const cam = findCamera(cameras, c.cameraId);
                    return `${cam?.code ?? c.cameraId} ${c.reason ?? WATCH_STATUS.unknown.text}`;
                  })
                  .join(' · ')}
              </div>
            )}
            {watch && <WatchThresholdControl caseId={caseId} watch={watch} readOnly={readOnly} />}
          </div>
        }
      >
        <button
          type="button"
          aria-label="실시간 감시 설정"
          style={{
            all: 'unset',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            cursor: 'pointer',
          }}
        >
          실시간 감시
          {status && watch?.enabled && (
            <span
              className="num"
              style={{
                fontSize: 12,
                color: troubled.length > 0 ? statusColor.pending : 'rgba(0,0,0,0.55)',
              }}
            >
              {status.text}
              {count}
            </span>
          )}
          <DownOutlined style={{ fontSize: 10, color: 'rgba(0,0,0,0.45)' }} />
        </button>
      </Popover>
    </span>
  );
}
