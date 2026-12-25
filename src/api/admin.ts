import { useCallback, useRef, useState } from 'react';
import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { isApiError, request } from '@/api/client';
import { queryKeys } from '@/api/queryKeys';
import { fetchAll, idServer, pointServer, polygonServer } from '@/api/convert';
import type {
  S,
  ServerSystemSettings,
  ServerSystemSettingsPatch,
  ServerVideoStats,
} from '@/api/server';
import {
  fromServerAudit,
  fromServerDemoAlign,
  fromServerDeletionCandidate,
  fromServerRetention,
  fromServerSettingsForm,
  fromServerUser,
  fromServerVideo,
  fromServerVideoStats,
  type AnalysisStatusView,
  type CameraView,
  type DangerKindView,
  type LatLngView,
  type PersonTypeView,
  type RetentionView,
  type RoleView,
  type SettingsFormView,
  type SeverityView,
} from '@/api/view';

const VIDEO_STATUS_SERVER = {
  waiting: 'queued',
  processing: 'running',
  done: 'done',
  failed: 'failed',
} as const;

// ---------- 카메라·도보 경로·위험 지역 ----------

export interface CameraInput {
  /** 짧은 코드(C3). 서버에는 이름 앞에 붙여 "C3 학생회관"으로 보낸다 */
  code: string;
  name: string;
  location: LatLngView;
  directionDeg: number;
  fovDeg: number;
}

const cameraName = (code: string | undefined, name: string | undefined) =>
  [code?.trim().toUpperCase(), name?.trim()].filter(Boolean).join(' ') || undefined;

/** 다각형(화면) → GeoJSON Polygon([lng, lat], 닫힌 고리) */
export const toGeoJsonPolygon = polygonServer;

function useInvalidateMap() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ['map'] });
}

export function useCreateCamera() {
  const invalidate = useInvalidateMap();
  return useMutation({
    mutationFn: (v: CameraInput) =>
      request<S['CameraCreated']>('POST', '/cameras', {
        body: {
          kind: 'camera',
          name: cameraName(v.code, v.name)!,
          location: pointServer(v.location),
          direction_deg: v.directionDeg,
          field_of_view_deg: v.fovDeg,
        } satisfies S['CameraCreateRequest'],
      }),
    onSuccess: invalidate,
  });
}

export function useUpdateCamera() {
  const invalidate = useInvalidateMap();
  return useMutation({
    mutationFn: ({ id, version, ...v }: Partial<CameraInput> & { id: string; version: number }) =>
      request<S['Camera']>('PATCH', `/cameras/${idServer(id)}`, {
        body: {
          name:
            v.code !== undefined || v.name !== undefined ? cameraName(v.code, v.name) : undefined,
          location: v.location ? pointServer(v.location) : undefined,
          direction_deg: v.directionDeg,
          field_of_view_deg: v.fovDeg,
          expected_version: version,
        } satisfies S['CameraPatch'],
      }),
    onSuccess: invalidate,
  });
}

export function useDeleteCamera() {
  const invalidate = useInvalidateMap();
  return useMutation({
    mutationFn: (id: string) => request<S['DeletedResponse']>('DELETE', `/cameras/${idServer(id)}`),
    onSuccess: invalidate,
  });
}

// ---------- 시연용 실시간 영상 ----------
// 카메라에 영상을 올리고 시작 시각을 정하면 그 시각부터 실시간 카메라처럼 감시한다(시작 전 대기, 끝나면 멈춤).

/** 영상 올리기(서버가 브라우저용 MP4로 바꾸느라 몇 초 걸릴 수 있다). `progress`로 업로드 진행을 알려 준다 */
export function useUploadLiveVideo() {
  const invalidate = useInvalidateMap();
  const [progress, setProgress] = useState<UploadProgressView | null>(null);
  const mutation = useMutation({
    mutationFn: (v: { id: string; version: number; file: File; startsAt: string }) => {
      const form = new FormData();
      form.append('file', v.file);
      form.append('starts_at', v.startsAt);
      form.append('expected_version', String(v.version));
      setProgress({ sent: 0, total: v.file.size });
      return request<S['Camera']>('PUT', `/cameras/${idServer(v.id)}/live-video`, {
        formData: form,
        onUploadProgress: (sent, total) => setProgress({ sent, total }),
      });
    },
    onSuccess: invalidate,
  });
  return { ...mutation, progress };
}

/** 시작 시각만 바꾸기 */
export function useRescheduleLiveVideo() {
  const invalidate = useInvalidateMap();
  return useMutation({
    mutationFn: (v: { id: string; version: number; startsAt: string }) =>
      request<S['Camera']>('PATCH', `/cameras/${idServer(v.id)}/live-video`, {
        body: { starts_at: v.startsAt, expected_version: v.version } satisfies S['LiveVideoPatch'],
      }),
    onSuccess: invalidate,
  });
}

/**
 * 시연 시나리오: 현재 위치 수색 화면의 "재등장 시작"을 누르면 이 카메라들의 실시간 영상에서
 * 대상이 누른 뒤 afterPressS초에 나타나도록 시작 시각을 맞춘다(appearAtS = 영상 안 등장 위치).
 * 목록에 없는 실시간 카메라는 실시간 감시를 켤 때 시작해 "안 찍힘"을 보여 준다.
 * 카메라 이름은 관리 화면에서 바뀔 수 있어 지도 노드 ID로 찾는다(label은 안내 문구용).
 */
export const DEMO_REAPPEAR = [
  { cameraId: '2', label: '공대 4호관', appearAtS: 70, afterPressS: 15 },
  { cameraId: '5', label: '공대 4호관 우측', appearAtS: 47, afterPressS: 40 },
] as const;

/** 재등장 시작을 누르면 사건 유사도 기준을 이 값까지 낮춘다(실시간 영상은 녹화보다 점수가 낮게 나와서) */
export const DEMO_REAPPEAR_THRESHOLD = 0.4;

/** 시연 시각 맞추기 때 실시간 영상을 미뤄 두는 시간(감시·버튼 전에 재생되지 않게) */
const PARK_S = 24 * 3600;

const reappearOf = (c: CameraView) => DEMO_REAPPEAR.find((r) => r.cameraId === c.id);

/**
 * 시연용 실시간 영상 시작 시각을 한꺼번에 바꾼다(카메라마다 PATCH live-video).
 * - align: 모두 하루 뒤로 미룸
 * - watch(감시 켬): 안 찍힘 카메라만 지금 시작
 * - reappear(재등장 시작): 재등장 카메라만 DEMO_REAPPEAR대로
 */
export function useScheduleDemoLive() {
  const invalidate = useInvalidateMap();
  return useMutation({
    mutationFn: async (v: { cameras: CameraView[]; mode: 'align' | 'watch' | 'reappear' }) => {
      const now = Date.now();
      // 한꺼번에 보낸다(하나씩 보내면 터널 너머에서 10초 넘게 걸린다). 시각은 누른 순간 기준
      return Promise.all(
        v.cameras
          .filter(
            (x) =>
              x.liveVideo &&
              (v.mode === 'align' || (v.mode === 'reappear') === Boolean(reappearOf(x))),
          )
          .map(async (c) => {
            const r = reappearOf(c);
            const startMs =
              v.mode === 'align'
                ? now + PARK_S * 1000
                : r
                  ? now + (r.afterPressS - r.appearAtS) * 1000
                  : now;
            const startsAt = new Date(startMs).toISOString();
            await request<S['Camera']>('PATCH', `/cameras/${idServer(c.id)}/live-video`, {
              body: {
                starts_at: startsAt,
                expected_version: c.version,
              } satisfies S['LiveVideoPatch'],
            });
            return { name: c.name, startsAt };
          }),
      );
    },
    onSettled: invalidate,
  });
}

export function useDeleteLiveVideo() {
  const invalidate = useInvalidateMap();
  return useMutation({
    mutationFn: (v: { id: string; version: number }) =>
      request<S['Camera']>('DELETE', `/cameras/${idServer(v.id)}/live-video`, {
        query: { expected_version: v.version },
      }),
    onSuccess: invalidate,
  });
}

/** 도보 경로 다시 계산(수동 보정한 구간은 건드리지 않음) */
export function useRecalculateWalkEdges() {
  return useMutation({
    mutationFn: () =>
      request<S['TaskAccepted']>('POST', '/walk-graph/recalculations', {
        body: { include_manual: false } satisfies S['WalkRecalculateRequest'],
      }),
  });
}

/** 구간 거리·시간 직접 수정(source=manual로 저장) */
export function useCorrectWalkEdge() {
  const invalidate = useInvalidateMap();
  return useMutation({
    mutationFn: (v: { id: string; version: number; distanceM: number; minutes: number }) =>
      request<S['WalkEdge']>('PATCH', `/walk-graph/${idServer(v.id)}`, {
        body: {
          distance_m: v.distanceM,
          duration_s: v.minutes * 60,
          expected_version: v.version,
        } satisfies S['WalkEdgePatch'],
      }),
    onSuccess: invalidate,
  });
}

export interface DangerZoneInput {
  name: string;
  kind: DangerKindView;
  severity: SeverityView;
  description?: string;
  polygon: LatLngView[];
}

export function useCreateDangerZone() {
  const invalidate = useInvalidateMap();
  return useMutation({
    mutationFn: (v: DangerZoneInput) =>
      request<S['DangerZone']>('POST', '/danger-zones', {
        body: {
          name: v.name,
          kind: v.kind,
          severity: v.severity,
          description: v.description,
          geometry: polygonServer(v.polygon),
        } satisfies S['DangerZoneCreateRequest'],
      }),
    onSuccess: invalidate,
  });
}

export function useDeleteDangerZone() {
  const invalidate = useInvalidateMap();
  return useMutation({
    mutationFn: (id: string) =>
      request<S['DeletedResponse']>('DELETE', `/danger-zones/${idServer(id)}`),
    onSuccess: invalidate,
  });
}

/** 녹화 영상 목록(cursor "더 보기"). 분석 중인 영상이 있으면 2.5초마다 다시 받는다 */
export function useVideos(params: { status?: AnalysisStatusView; cameraId?: string }) {
  const query = {
    scope: 'global',
    status: params.status ? VIDEO_STATUS_SERVER[params.status] : undefined,
    camera_id: params.cameraId ? idServer(params.cameraId) : undefined,
  } as const;
  const result = useInfiniteQuery({
    queryKey: queryKeys.admin.videos(query),
    queryFn: ({ pageParam }) =>
      request<S['VideoPage']>('GET', '/videos', {
        query: { ...query, cursor: pageParam, limit: 30 },
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => (last.has_more ? last.next_cursor : undefined),
    placeholderData: keepPreviousData,
    refetchInterval: (q) =>
      q.state.data?.pages.some((p) =>
        p.items.some((v) => v.analysis.status === 'queued' || v.analysis.status === 'running'),
      )
        ? 2500
        : false,
  });
  const items = result.data?.pages.flatMap((p) => p.items.map(fromServerVideo)) ?? [];
  return { ...result, items };
}

/**
 * 전역 녹화 영상 전체 현황(R7). 목록의 일부 페이지가 아니라 전체 집계.
 * 분석 중이면 2.5초, 아니면 30초마다(요청서 R7).
 */
export function useVideoStats(enabled = true) {
  return useQuery({
    queryKey: queryKeys.admin.videoStats,
    queryFn: () => request<ServerVideoStats>('GET', '/videos/stats'),
    select: fromServerVideoStats,
    enabled,
    refetchInterval: (q) => {
      const s = q.state.data?.by_status;
      return s && s.queued + s.running > 0 ? 2500 : 30_000;
    },
  });
}

function useInvalidateVideos() {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: queryKeys.admin.videosAll });
    qc.invalidateQueries({ queryKey: queryKeys.admin.videoStats });
  };
}

/** 녹화 영상 등록(전역 카메라). cameraId는 서버 camera_id */
/** 업로드 진행: 보낸 바이트·전체 바이트. 다 보낸 뒤 서버 응답을 기다리는 동안은 sent === total */
export interface UploadProgressView {
  sent: number;
  total: number;
}

/**
 * 영상 올리기. 업로드 진행(`progress`)을 알려 주고 `cancel()`로 취소할 수 있다.
 * 서버가 응답(202)하면 파일은 저장된 것이고 분석은 워커가 따로 하므로, 그 뒤에는 창을 닫아도 된다.
 */
export function useUploadVideo() {
  const invalidate = useInvalidateVideos();
  const [progress, setProgress] = useState<UploadProgressView | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const mutation = useMutation({
    mutationFn: (v: { cameraId: string; file: File; recordedAt: string }) => {
      const form = new FormData();
      form.append('file', v.file);
      form.append('camera_id', String(idServer(v.cameraId)));
      form.append('recorded_start_at', v.recordedAt);
      const abort = new AbortController();
      abortRef.current = abort;
      setProgress({ sent: 0, total: v.file.size });
      return request<S['VideoAccepted']>('POST', '/videos', {
        formData: form,
        signal: abort.signal,
        onUploadProgress: (sent, total) => setProgress({ sent, total }),
      });
    },
    onSuccess: invalidate,
    onSettled: () => {
      abortRef.current = null;
    },
  });
  const cancel = useCallback(() => abortRef.current?.abort(), []);
  const resetMutation = mutation.reset;
  const reset = useCallback(() => {
    setProgress(null);
    resetMutation();
  }, [resetMutation]);
  return { ...mutation, progress, cancel, reset };
}

/** 실패한 영상 분석 재처리(새 task_id) */
export function useRetryVideo() {
  const invalidate = useInvalidateVideos();
  return useMutation({
    mutationFn: (id: string) =>
      request<S['VideoAccepted']>('POST', `/videos/${idServer(id)}/analysis`, {
        body: {} satisfies S['VideoRetryRequest'],
      }),
    onSuccess: invalidate,
  });
}

/** 영상·분석 결과 삭제(R9, 되돌릴 수 없음). 판단·기준 대상 참조나 분석 중이면 409 */
export function useDeleteVideo() {
  const invalidate = useInvalidateVideos();
  return useMutation({
    mutationFn: (id: string) => request<S['DeletedResponse']>('DELETE', `/videos/${idServer(id)}`),
    onSuccess: invalidate,
  });
}

/**
 * 영상 정보 수정(R10, 관리자): 카메라(서버 camera_id)·녹화 시작 시각. 바뀐 항목만 보낸다.
 * 서버가 장면 시각·카메라를 함께 옮기고 이 영상 장면이 있던 검색을 낡게 만들어서 동선 추적 쿼리도 다시 받는다.
 */
export function useUpdateVideo() {
  const qc = useQueryClient();
  const invalidate = useInvalidateVideos();
  return useMutation({
    mutationFn: (v: { id: string; cameraId?: string; recordedAt?: string }) =>
      request<S['Video']>('PATCH', `/videos/${idServer(v.id)}`, {
        body: {
          camera_id: v.cameraId ? Number(idServer(v.cameraId)) : undefined,
          recorded_start_at: v.recordedAt,
        },
      }),
    onSuccess: () => {
      invalidate();
      qc.invalidateQueries({ queryKey: ['tracking'] });
    },
  });
}

/**
 * 시연 시각 맞추기(시연 도구, 관리자). 전역 녹화 영상과 그 장면·판단·사건 마지막 목격 시각을
 * 같은 만큼 옮겨 가장 늦게 끝나는 영상의 끝을 지금 - endOffsetSeconds로 맞춘다.
 * 서버 설정 DEMO_TOOLS_ENABLED=true일 때만 동작(꺼져 있으면 403 DEMO_TOOLS_DISABLED).
 */
export function useAlignDemoTimes() {
  const qc = useQueryClient();
  const invalidate = useInvalidateVideos();
  return useMutation({
    mutationFn: async (endOffsetSeconds: number = 60) => {
      const r = fromServerDemoAlign(
        await request<S['DemoTimeAlignment']>('POST', '/admin/demo/time-alignment', {
          body: { end_offset_s: endOffsetSeconds } satisfies S['DemoTimeAlignmentRequest'],
        }),
      );
      // 옮긴 뒤 카메라별 녹화 시작 시각(결과 안내용)
      const page = await request<S['VideoPage']>('GET', '/videos', {
        query: { scope: 'global', limit: 100 },
      });
      const moved = page.items
        .map(fromServerVideo)
        .map((v) => ({ camera: v.cameraCode, startsAt: v.recordedAt }))
        .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
      return { ...r, moved };
    },
    onSuccess: () => {
      invalidate();
      qc.invalidateQueries({ queryKey: ['tracking'] });
      qc.invalidateQueries({ queryKey: queryKeys.cases.all });
    },
  });
}

// ---------- 시스템 설정 ----------

export function useSettingsForm() {
  return useQuery({
    queryKey: queryKeys.settings,
    queryFn: () => request<ServerSystemSettings>('GET', '/settings'),
    select: fromServerSettingsForm,
  });
}

export type SettingsFormInput = Omit<SettingsFormView, 'updatedAt'>;

export function useSaveSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: SettingsFormInput) =>
      request<ServerSystemSettings>('PATCH', '/settings', {
        body: {
          walking_speed_presets: (
            Object.entries(v.walkSpeeds) as [
              PersonTypeView,
              SettingsFormInput['walkSpeeds']['adult'],
            ][]
          )
            .filter(([, p]) => p.speedMps !== null && p.maxSpeedMps !== null)
            .map(([t, p]) => ({
              person_type: t,
              speed_mps: p.speedMps!,
              max_speed_mps: p.maxSpeedMps!,
            })),
          default_similarity_threshold: v.similarityThresholdDefault ?? undefined,
          alert_high_threshold: v.alertHighThreshold ?? undefined,
          // R5: 비우면 null을 보내 예외 기준을 해제한다
          out_of_filter_threshold: v.outOfFilterThreshold ?? null,
          area_level_ratios: [v.areaLevelRatios.high, v.areaLevelRatios.mid, 1],
          area_buffer_m: v.areaBufferM ?? undefined,
          max_upload_bytes: v.maxUploadMb === null ? undefined : v.maxUploadMb * 1_000_000,
          expected_version: v.version,
        } satisfies ServerSystemSettingsPatch,
      }),
    onSuccess: (s) => qc.setQueryData(queryKeys.settings, s),
    // 버전 충돌: 최신 값을 다시 받는다(폼은 새 값으로 바뀌고, 사용자가 다시 저장한다)
    onError: (e) => {
      if (isApiError(e, 'VERSION_CONFLICT'))
        void qc.invalidateQueries({ queryKey: queryKeys.settings });
    },
  });
}

// ---------- 계정 ----------

/** 계정 목록(cursor "더 보기") */
export function useUsers(params: { q: string; role?: RoleView; active?: boolean }) {
  const query = { query: params.q || undefined, role: params.role, active: params.active };
  const result = useInfiniteQuery({
    queryKey: queryKeys.admin.users(query),
    queryFn: ({ pageParam }) =>
      request<S['UserPage']>('GET', '/users', {
        query: { ...query, cursor: pageParam, limit: 50 },
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => (last.has_more ? last.next_cursor : undefined),
    placeholderData: keepPreviousData,
  });
  const items = result.data?.pages.flatMap((p) => p.items.map(fromServerUser)) ?? [];
  return { ...result, items };
}

/** 계정 전체(이용 기록 필터의 사용자 선택용) */
export function useAllUsers() {
  return useQuery({
    queryKey: [...queryKeys.admin.usersAll, 'all'],
    queryFn: () => fetchAll<S['User']>('/users'),
    select: (list) => list.map(fromServerUser),
    staleTime: 60_000,
  });
}

function useInvalidateUsers() {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: queryKeys.admin.usersAll });
    qc.invalidateQueries({ queryKey: ['users', 'brief'] });
  };
}

/** 계정 만들기: 서버가 임시 비밀번호를 만들어 이 응답에서 한 번만 준다 */
export function useCreateUser() {
  const invalidate = useInvalidateUsers();
  return useMutation({
    mutationFn: (v: { username: string; name: string; role: RoleView }) =>
      request<S['TemporaryPasswordResponse']>('POST', '/users', {
        body: { username: v.username, display_name: v.name, role: v.role },
      }),
    onSuccess: invalidate,
  });
}

/** 역할 변경(마지막 관리자는 바꿀 수 없음). 대상의 세션은 서버가 끊는다 */
export function useChangeRole() {
  const invalidate = useInvalidateUsers();
  return useMutation({
    mutationFn: (v: { id: string; role: RoleView; version: number }) =>
      request<S['User']>('PATCH', `/users/${idServer(v.id)}/role`, {
        body: { role: v.role, expected_version: v.version },
      }),
    onSettled: invalidate,
  });
}

/** 비활성화(되돌리는 기능 없음, D06). 사유 필수 */
export function useDeactivateUser() {
  const invalidate = useInvalidateUsers();
  return useMutation({
    mutationFn: (v: { id: string; reason: string; version: number }) =>
      request<S['User']>('POST', `/users/${idServer(v.id)}/deactivate`, {
        body: { reason: v.reason, expected_version: v.version },
      }),
    onSettled: invalidate,
  });
}

/** 비밀번호 초기화: 새 임시 비밀번호(한 번만 표시). 사유 필수 */
export function useResetPassword() {
  const invalidate = useInvalidateUsers();
  return useMutation({
    mutationFn: (v: { id: string; reason: string; version: number }) =>
      request<S['TemporaryPasswordResponse']>('POST', `/users/${idServer(v.id)}/password-reset`, {
        body: { reason: v.reason, expected_version: v.version },
      }),
    onSettled: invalidate,
  });
}

// ---------- 이용 기록 ----------

export interface AuditFilter {
  from?: string;
  to?: string;
  userId?: string;
  caseId?: string;
  action?: string;
}

/** 이용 기록(최신순, cursor "더 보기") */
export function useAuditLogs(f: AuditFilter) {
  const query = {
    from: f.from,
    to: f.to,
    user_id: f.userId ? idServer(f.userId) : undefined,
    case_id: f.caseId ? idServer(f.caseId) : undefined,
    action: f.action,
  };
  const result = useInfiniteQuery({
    queryKey: queryKeys.admin.audit(query),
    queryFn: ({ pageParam }) =>
      request<S['AuditPage']>('GET', '/audit-logs', {
        query: { ...query, cursor: pageParam, limit: 50 },
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => (last.has_more ? last.next_cursor : undefined),
    placeholderData: keepPreviousData,
  });
  const items = result.data?.pages.flatMap((p) => p.items.map(fromServerAudit)) ?? [];
  return { ...result, items };
}

// ---------- 데이터 보관 ----------

export function useRetention() {
  return useQuery({
    queryKey: queryKeys.admin.retention,
    queryFn: () => request<S['RetentionPolicy']>('GET', '/retention-policy'),
    select: fromServerRetention,
  });
}

export type RetentionInput = Pick<
  RetentionView,
  'videoDays' | 'closedCaseDays' | 'alertDays' | 'auditDays' | 'version'
> & { applyToExisting: boolean };

/** 보관 기간 저장. 이 요청으로 지우지는 않는다(D02) */
export function useSaveRetention() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: RetentionInput) =>
      request<S['RetentionPolicy']>('PATCH', '/retention-policy', {
        body: {
          video_retention_days: v.videoDays,
          closed_case_retention_days: v.closedCaseDays,
          alert_retention_days: v.alertDays,
          audit_retention_days: v.auditDays,
          apply_to_existing: v.applyToExisting,
          expected_version: v.version,
        } satisfies S['RetentionPatch'],
      }),
    onSuccess: (r) => {
      qc.setQueryData(queryKeys.admin.retention, r);
      qc.invalidateQueries({ queryKey: queryKeys.admin.pendingDeletionsAll });
    },
    onError: (e) => {
      if (isApiError(e, 'VERSION_CONFLICT'))
        void qc.invalidateQueries({ queryKey: queryKeys.admin.retention });
    },
  });
}

/** 삭제 예정·보호 대상(조회만, cursor "더 보기") */
export function useDeletionCandidates() {
  const result = useInfiniteQuery({
    queryKey: queryKeys.admin.pendingDeletionsAll,
    queryFn: ({ pageParam }) =>
      request<S['DeletionCandidatePage']>('GET', '/deletion-candidates', {
        query: { cursor: pageParam, limit: 30 },
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => (last.has_more ? last.next_cursor : undefined),
  });
  const items = result.data?.pages.flatMap((p) => p.items.map(fromServerDeletionCandidate)) ?? [];
  return { ...result, items };
}
