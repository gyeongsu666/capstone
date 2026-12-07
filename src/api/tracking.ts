// 동선 추적: 기준 대상 · 검색 조건 · 후보 검색(search_id) · 판단 · 번복 · 동선 · 장면 (openapi.json)
import { useCallback, useEffect, useMemo, useRef } from 'react';
import dayjs from 'dayjs';
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
import { getCase, getCaseVideos } from '@/api/cases';
import { isApiError, request } from '@/api/client';
import { useSettings, useTaskPolling } from '@/api/common';
import { fetchAll, idServer, PAGE_LIMIT } from '@/api/convert';
import { POLL_FAST_MS, POLL_SHARED_MS, STALE_STATIC_MS } from '@/api/polling';
import { queryKeys } from '@/api/queryKeys';
import type { S, ServerCase, ServerDecisionReverseRequest } from '@/api/server';
import {
  fromServerDecision,
  fromServerSearchRun,
  cameraLabel,
  fromServerTracklet,
  fromServerTrackletScene,
  fromServerVideo,
  fromServerVideoPerson,
  splitCameraName,
  toQueryView,
  toQueue,
  toRoute,
  type CandidateView,
  type DecisionView,
  type SceneView,
  type PickableVideoView,
  type TaskView,
  type TrackPointView,
  type VerdictView,
} from '@/api/view';
import { useTrackingStore } from '@/stores/tracking';

/** 공동 담당자의 판단이 보이도록 대기열·동선·기록을 주기적으로 다시 받는다 */
const VERDICT: Record<VerdictView, S['DecisionCreateRequest']['verdict']> = {
  yes: 'confirmed',
  no: 'rejected',
  hold: 'deferred',
};

const cid = (caseId: string) => idServer(caseId, '사건을 찾을 수 없거나 접근 권한이 없습니다.');

// ---------- 엔드포인트 ----------

export const patchConditions = (caseId: string, body: S['SearchConditionPatch']) =>
  request<S['SearchConditions']>('PATCH', `/cases/${cid(caseId)}/search-conditions`, { body });

export function uploadQueryPhoto(caseId: string, file: File, expectedQueryVersion: number) {
  const form = new FormData();
  form.append('photo', file);
  form.append('expected_query_version', String(expectedQueryVersion));
  return request<S['QueryAccepted']>('POST', `/cases/${cid(caseId)}/query/photo`, {
    formData: form,
  });
}

export const setQueryTracklet = (caseId: string, body: S['TrackletQueryRequest']) =>
  request<S['QueryTarget']>('POST', `/cases/${cid(caseId)}/query/tracklet`, { body });

export const createSearch = (caseId: string, body: S['SearchRequest']) =>
  request<S['SearchRun']>('POST', `/cases/${cid(caseId)}/searches`, { body });

export const getSearch = (caseId: string, searchId: string) =>
  request<S['SearchRun']>('GET', `/cases/${cid(caseId)}/searches/${searchId}`);

/** 한 검색의 후보(최대 100개 요청이라 한 페이지면 끝) */
export const getCandidates = (caseId: string, searchId: string) =>
  request<S['CandidatePage']>('GET', `/cases/${cid(caseId)}/candidates`, {
    query: { search_id: searchId, limit: PAGE_LIMIT },
  });

export const postDecision = (caseId: string, body: S['DecisionCreateRequest']) =>
  request<S['Decision']>('POST', `/cases/${cid(caseId)}/decisions`, { body });

export const getDecisions = (caseId: string) =>
  fetchAll<S['Decision']>(`/cases/${cid(caseId)}/decisions`);

export const postReverse = (
  caseId: string,
  decisionId: string,
  body: ServerDecisionReverseRequest,
) =>
  request<S['DecisionReverseResponse']>(
    'POST',
    `/cases/${cid(caseId)}/decisions/${decisionId}/reverse`,
    { body },
  );

export const getRoute = (caseId: string) =>
  request<S['ConfirmedRoute']>('GET', `/cases/${cid(caseId)}/route`);

export const getTrackletScene = (trackletId: string) =>
  request<S['TrackletScene']>('GET', `/tracklets/${trackletId}`);

export const getVideoTracklets = (videoId: string) =>
  fetchAll<S['Tracklet']>(
    `/videos/${idServer(videoId, '영상을 찾을 수 없거나 접근 권한이 없습니다.')}/tracklets`,
  );

// ---------- 무효화 ----------

function useInvalidateTracking(caseId: string) {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: ['tracking', caseId] });
    // 사이드바 사건 카드·사건 목록의 확정·대기 수, 사건 버전
    qc.invalidateQueries({ queryKey: queryKeys.cases.all });
  };
}

/** 사건(버전·기준 대상·검색 조건)을 서버에서 새로 받는다 */
function useFreshCase(caseId: string) {
  const qc = useQueryClient();
  return () =>
    qc.fetchQuery({
      queryKey: queryKeys.cases.detail(caseId),
      queryFn: () => getCase(caseId),
      staleTime: 0,
    });
}

// ---------- 조회 훅 ----------

/** 기준 대상 + 검색 조건(사건 응답에 들어 있다) */
export function useQueryConditions(caseId: string) {
  const { data: settings } = useSettings();
  const thresholdDefault = settings?.similarityThresholdDefault ?? null;
  return useQuery({
    queryKey: queryKeys.cases.detail(caseId),
    queryFn: () => getCase(caseId),
    select: (c: ServerCase) => toQueryView(c, thresholdDefault),
  });
}

/** 지금 보고 있는 검색: 화면에서 고른 것, 없으면 사건의 최근 검색(R6) */
export function useCurrentSearchId(caseId: string) {
  const picked = useTrackingStore((s) => s.searchId[caseId] ?? null);
  const { data: latest } = useQuery({
    queryKey: queryKeys.cases.detail(caseId),
    queryFn: () => getCase(caseId),
    select: (c: ServerCase) => c.latest_search?.search_id ?? null,
  });
  return picked ?? latest ?? null;
}

/** 사건의 최근 검색 id(공동 담당자가 새 검색을 만들었는지 알아보기용) */
export function useLatestSearchId(caseId: string) {
  const { data } = useQuery({
    queryKey: queryKeys.cases.detail(caseId),
    queryFn: () => getCase(caseId),
    select: (c: ServerCase) => c.latest_search?.search_id ?? null,
  });
  return data ?? null;
}

/** 검색 실행 상태. 실행 중일 때만 2.5초 폴링하고, 끝나면 폴링을 멈춘다(B). */
export function useSearchRun(caseId: string, searchId: string | null) {
  return useQuery({
    queryKey: queryKeys.tracking.search(caseId, searchId ?? ''),
    queryFn: () => getSearch(caseId, searchId!),
    enabled: !!searchId,
    select: fromServerSearchRun,
    refetchInterval: (q) => {
      const s = q.state.data?.status;
      return s === 'queued' || s === 'running' ? POLL_FAST_MS : false;
    },
  });
}

/** 후보 대기열(검색이 끝났을 때만). 보류 후보의 최신 판단 버전(decisionVersion)을 함께 채운다(A7). */
export function useQueue(caseId: string, searchId: string | null, ready: boolean) {
  const { data: decisions } = useServerDecisions(caseId);
  const query = useQuery({
    queryKey: queryKeys.tracking.queue(caseId, searchId),
    queryFn: () => getCandidates(caseId, searchId!),
    enabled: !!searchId && ready,
    select: (p) => toQueue(p.search, p.items),
    refetchInterval: POLL_SHARED_MS,
  });
  const data = useMemo(() => {
    if (!query.data || !decisions?.length) return query.data;
    const versionById = new Map(decisions.map((d) => [d.decision_id, d.version]));
    return {
      ...query.data,
      items: query.data.items.map((item) =>
        item.decisionId && versionById.has(item.decisionId)
          ? { ...item, decisionVersion: versionById.get(item.decisionId) ?? null }
          : item,
      ),
    };
  }, [query.data, decisions]);
  return { ...query, data };
}

function useServerDecisions(caseId: string) {
  return useQuery({
    queryKey: queryKeys.tracking.decisions(caseId),
    queryFn: () => getDecisions(caseId),
    refetchInterval: POLL_SHARED_MS,
  });
}

/** 재확인 필요 장면은 동선 응답에 없어서 트랙렛 상세로 채운다 */
function useRecheckScenes(decisions: S['Decision'][] | undefined) {
  const ids = (decisions ?? [])
    .filter((d) => d.status === 'active' && d.needs_reconfirmation && d.tracklet_id)
    .map((d) => d.tracklet_id!);
  // combine 결과는 내용이 같으면 같은 참조로 유지된다(TanStack 구조 공유)
  return useQueries({
    queries: ids.map((id) => ({
      queryKey: queryKeys.tracking.tracklet(id),
      queryFn: () => getTrackletScene(id),
      staleTime: STALE_STATIC_MS,
    })),
    combine: (results) =>
      results
        .map((r) => r.data)
        .filter((d): d is S['TrackletScene'] => !!d)
        .map((d) => fromServerTracklet(d.tracklet)),
  });
}

/** 확정 동선(타임라인 + 지도). 5초마다 /route를 폴링하지 않고 확정 판단 변경 시에만 재조회(B). */
export function useRoute(caseId: string) {
  const qc = useQueryClient();
  const route = useQuery({
    queryKey: queryKeys.tracking.route(caseId),
    queryFn: () => getRoute(caseId),
  });
  const { data: decisions } = useServerDecisions(caseId);
  const confirmedKey = useMemo(
    () =>
      (decisions ?? [])
        .filter((d) => d.status === 'active' && d.verdict === 'confirmed' && !d.needs_reconfirmation)
        .map((d) => `${d.decision_id}:${d.version}`)
        .join(','),
    [decisions],
  );
  const prevConfirmedRef = useRef<string | null>(null);
  useEffect(() => {
    if (decisions === undefined) return;
    if (prevConfirmedRef.current !== null && prevConfirmedRef.current !== confirmedKey) {
      void qc.invalidateQueries({ queryKey: queryKeys.tracking.route(caseId) });
    }
    prevConfirmedRef.current = confirmedKey;
  }, [caseId, confirmedKey, decisions, qc]);

  const recheck = useRecheckScenes(decisions);
  const data = useMemo(
    () => (route.data ? toRoute(route.data, decisions ?? [], recheck) : undefined),
    [route.data, decisions, recheck],
  );
  return { ...route, data };
}

/**
 * 결정 기록. 서버 기록에는 장면 정보가 없어서 화면이 아는 장면(동선·대기열)으로 채운다(요청서 3.4).
 */
export function useDecisions(caseId: string, knownScenes: SceneView[]) {
  const q = useServerDecisions(caseId);
  const data = useMemo<DecisionView[]>(() => {
    const byId = new Map(knownScenes.map((s) => [s.id, s]));
    return (q.data ?? []).map((d) => fromServerDecision(d, (id) => byId.get(id)));
  }, [q.data, knownScenes]);
  return { ...q, data };
}

/** 장면 상세(영상 재생기: 장면 + 인물 박스 궤적) */
export function useSceneDetail(trackletId: string | null) {
  return useQuery({
    queryKey: queryKeys.tracking.tracklet(trackletId ?? ''),
    queryFn: () => getTrackletScene(trackletId!),
    enabled: !!trackletId,
    select: fromServerTrackletScene,
    staleTime: STALE_STATIC_MS,
  });
}

// ---------- 작업 폴링 ----------

/** 검색 작업 진행률(단계 표시용). 끝나면 검색·대기열·사건을 다시 받는다 */
export function useSearchTask(
  caseId: string,
  taskId: string | null,
  onFinish?: (t: TaskView) => void,
) {
  const invalidate = useInvalidateTracking(caseId);
  const query = useTaskPolling(taskId, (t) => {
    invalidate();
    onFinish?.(t);
  });
  return taskId ? query.data : undefined;
}

/**
 * 기준 사진 특징 추출 작업 폴링. 끝나면 자동으로 후보 검색을 시작한다.
 * A5: 새로고침·화면 이동 후에도 사건 응답의 query.task_id로 진행 중 작업을 자동 복원한다.
 */
export function useEmbedTask(caseId: string, onFinish?: (t: TaskView) => void) {
  const storeTaskId = useTrackingStore((s) => s.embedTask[caseId] ?? null);
  const setEmbedTask = useTrackingStore((s) => s.setEmbedTask);
  const { data: serverTaskId } = useQuery({
    queryKey: queryKeys.cases.detail(caseId),
    queryFn: () => getCase(caseId),
    select: (c: ServerCase) =>
      c.query.status === 'queued' || c.query.status === 'running' ? c.query.task_id : null,
  });
  const taskId = storeTaskId ?? serverTaskId ?? null;
  const invalidate = useInvalidateTracking(caseId);
  const runSearch = useRunSearch(caseId);
  const query = useTaskPolling(taskId, (t) => {
    setEmbedTask(caseId, null);
    invalidate();
    // 특징 추출이 끝나면 새 기준·조건 버전으로 검색(요청서 3.2)
    if (t.status === 'done') runSearch.mutate({});
    onFinish?.(t);
  });
  return { taskId, task: taskId ? query.data : undefined };
}

// ---------- 변경 훅 ----------

/**
 * 후보 검색 실행. 기준·조건 버전은 사건을 새로 받아 보낸다.
 * anchorDecisionId를 주면 그 확정 장면 기준 앞으로 검색.
 * 없으면(확정 장면이 없는 첫 검색) 모든 카메라·모든 시간을 검색한다(direction=all, 결과는 시각 순).
 */
export function useRunSearch(caseId: string) {
  const setSearchId = useTrackingStore((s) => s.setSearchId);
  const setSearchDirection = useTrackingStore((s) => s.setSearchDirection);
  const setAnnounceSearchId = useTrackingStore((s) => s.setAnnounceSearchId);
  const freshCase = useFreshCase(caseId);
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: {
      anchorDecisionId?: string | null;
      direction?: 'forward' | 'backward' | 'all';
    }) => {
      const c = await freshCase();
      const direction = v.direction ?? (v.anchorDecisionId ? 'forward' : 'all');
      const run = await createSearch(caseId, {
        direction,
        anchor_decision_id: v.anchorDecisionId ?? undefined,
        max_candidates: PAGE_LIMIT,
        expected_query_version: c.query.query_version,
        expected_conditions_version: c.search_conditions.version,
      });
      setSearchDirection(run.search_id, direction);
      return run;
    },
    onSuccess: (run) => {
      setSearchId(caseId, run.search_id);
      qc.setQueryData(queryKeys.tracking.search(caseId, run.search_id), run);
      if (run.status === 'done') {
        setAnnounceSearchId(caseId, run.search_id);
      }
      qc.invalidateQueries({ queryKey: queryKeys.cases.detail(caseId) });
    },
  });
}

/** 유사도 기준을 바꾸고 그 자리에서 다시 검색 */
export function useUpdateThreshold(caseId: string) {
  const freshCase = useFreshCase(caseId);
  const runSearch = useRunSearch(caseId);
  const invalidate = useInvalidateTracking(caseId);
  return useMutation({
    mutationFn: async (threshold: number) => {
      const c = await freshCase();
      await patchConditions(caseId, {
        similarity_threshold: threshold,
        expected_version: c.search_conditions.version,
      });
      return runSearch.mutateAsync({});
    },
    onSettled: invalidate,
  });
}

/** 기준 사진 올리기(한 장. 새로 올리면 바뀐다). 특징 추출이 끝나면 자동 검색 */
export function useUploadQueryPhoto(caseId: string) {
  const setEmbedTask = useTrackingStore((s) => s.setEmbedTask);
  const freshCase = useFreshCase(caseId);
  const invalidate = useInvalidateTracking(caseId);
  return useMutation({
    mutationFn: async (file: File) => {
      const c = await freshCase();
      return uploadQueryPhoto(caseId, file, c.query.query_version);
    },
    onSuccess: (res) => {
      setEmbedTask(caseId, res.task_id);
      invalidate();
    },
  });
}

/** 영상 속 인물(트랙렛)을 기준 대상으로. 특징을 복사하므로 바로 검색한다 */
export function useSetQueryTracklet(caseId: string) {
  const freshCase = useFreshCase(caseId);
  const runSearch = useRunSearch(caseId);
  const invalidate = useInvalidateTracking(caseId);
  return useMutation({
    mutationFn: async (trackletId: string) => {
      const c = await freshCase();
      await setQueryTracklet(caseId, {
        tracklet_id: trackletId,
        expected_query_version: c.query.query_version,
      });
      return runSearch.mutateAsync({});
    },
    onSettled: invalidate,
  });
}

/**
 * 예/아니오/보류 저장.
 * - 사건 버전(expected_case_version)은 화면이 가진 값으로 보내고, 성공하면 1 올려 둔다(서버도 1 올림).
 *   버전이 다르면(공동 담당자 판단) 409 VERSION_CONFLICT → 사건을 다시 받고 사용자가 다시 누른다.
 * - 보류한 후보는 보류를 번복한 뒤 새로 저장한다(한 트랙렛에 유효 판단은 하나).
 * - "예"면 그 확정 장면을 기준으로 다음 구간을 바로 검색한다.
 */
export function useDecide(caseId: string, searchId: string | null) {
  const qc = useQueryClient();
  const invalidate = useInvalidateTracking(caseId);
  const freshCase = useFreshCase(caseId);
  const runSearch = useRunSearch(caseId);
  return useMutation({
    mutationFn: async (v: { candidate: CandidateView; verdict: VerdictView }) => {
      if (!searchId) throw new Error('검색이 없어요.');
      const c = qc.getQueryData<ServerCase>(queryKeys.cases.detail(caseId)) ?? (await freshCase());
      let version = c.version;
      if (v.candidate.status === 'held' && v.candidate.decisionId) {
        let heldVersion =
          v.candidate.decisionVersion ??
          qc
            .getQueryData<S['Decision'][]>(queryKeys.tracking.decisions(caseId))
            ?.find((d) => d.decision_id === v.candidate.decisionId)?.version;
        if (heldVersion === undefined) {
          const freshDecisions = await qc.fetchQuery({
            queryKey: queryKeys.tracking.decisions(caseId),
            queryFn: () => getDecisions(caseId),
            staleTime: 0,
          });
          heldVersion = freshDecisions.find(
            (d) => d.decision_id === v.candidate.decisionId,
          )?.version;
        }
        const res = await postReverse(caseId, v.candidate.decisionId, {
          expected_version: heldVersion ?? 1,
        });
        version = res.case_version;
      }
      const decision = await postDecision(caseId, {
        tracklet_id: v.candidate.id,
        search_id: searchId,
        verdict: VERDICT[v.verdict],
        expected_case_version: version,
      });
      qc.setQueryData<ServerCase>(queryKeys.cases.detail(caseId), (old) =>
        old ? { ...old, version: version + 1 } : old,
      );
      return decision;
    },
    onSuccess: (d, v) => {
      // 판단한 후보를 대기열에서 바로 뺀다(다시 받기 전까지 같은 후보가 다시 보이지 않게)
      qc.setQueryData<S['CandidatePage']>(queryKeys.tracking.queue(caseId, searchId), (old) =>
        old
          ? {
              ...old,
              items: old.items.map((x) =>
                x.tracklet.tracklet_id === v.candidate.id
                  ? { ...x, decision: d.verdict, decision_id: d.decision_id }
                  : x,
              ),
            }
          : old,
      );
      invalidate();
      if (v.verdict === 'yes') runSearch.mutate({ anchorDecisionId: d.decision_id });
    },
    onError: (e) => {
      if (isApiError(e, 'VERSION_CONFLICT')) void freshCase();
      invalidate();
    },
  });
}

/** 판단 번복(되돌리기 알림은 사유 없이, 결정 기록 탭은 사유와 함께). 재검색은 하지 않는다 */
export function useRevert(caseId: string) {
  const invalidate = useInvalidateTracking(caseId);
  return useMutation({
    mutationFn: (v: { decisionId: string; version: number; reason?: string }) =>
      postReverse(caseId, v.decisionId, {
        expected_version: v.version,
        reason: v.reason?.trim() || undefined,
      }),
    onSettled: invalidate,
  });
}

// ---------- 영상에서 인물 고르기 ----------

const videoLabel = (camera: string, recordedAt: string, videoId: string) =>
  `${camera} · ${dayjs(recordedAt).format('MM/DD HH:mm')} · 영상 #${videoId}`;

/**
 * 인물을 고를 수 있는 영상: 사건 영상 + 후보·동선 장면이 나온 영상 + (관리자) 분석이 끝난 녹화 영상.
 * 사용자는 전역 영상 목록을 볼 수 없어서(관리자 전용) 장면이 나온 영상으로 고른다.
 */
export function usePickableVideos(
  caseId: string,
  sceneIds: string[],
  options: { enabled: boolean; isAdmin: boolean },
) {
  const caseVideos = useQuery({
    queryKey: queryKeys.cases.videos(caseId),
    queryFn: () => getCaseVideos(caseId),
    select: (p) => p.items.map(fromServerVideo),
    enabled: options.enabled,
  });
  const globalVideos = useQuery({
    queryKey: ['tracking', 'pickable-global-videos'] as const,
    queryFn: () =>
      request<S['VideoPage']>('GET', '/videos', {
        query: { scope: 'global', status: 'done', limit: PAGE_LIMIT },
      }),
    select: (p) => ({ items: p.items.map(fromServerVideo), hasMore: p.has_more }),
    enabled: options.enabled && options.isAdmin,
  });
  const sceneVideos = useQueries({
    queries: (options.enabled ? sceneIds : []).map((id) => ({
      queryKey: queryKeys.tracking.tracklet(id),
      queryFn: () => getTrackletScene(id),
      staleTime: STALE_STATIC_MS,
    })),
    combine: (results) => results.map((r) => r.data).filter((d): d is S['TrackletScene'] => !!d),
  });
  const loading = caseVideos.isLoading || (options.isAdmin && globalVideos.isLoading);
  const globalItems = globalVideos.data?.items;
  const hasMoreGlobal = !!globalVideos.data?.hasMore;
  const items = useMemo(() => {
    const seen = new Set<string>();
    const out: PickableVideoView[] = [];
    for (const v of caseVideos.data ?? []) {
      if (v.status !== 'done' || seen.has(v.id)) continue;
      seen.add(v.id);
      out.push({
        id: v.id,
        label: videoLabel(
          cameraLabel({ code: v.cameraCode, name: v.cameraName }),
          v.recordedAt,
          v.id,
        ),
        group: 'case',
        playbackUrl: v.playbackUrl,
        recordedAt: v.recordedAt,
      });
    }
    for (const d of sceneVideos) {
      const id = String(d.media.video_id);
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({
        id,
        label: videoLabel(
          cameraLabel(splitCameraName(d.tracklet.camera_name)),
          d.media.recorded_start_at,
          id,
        ),
        group: 'scene',
        playbackUrl: d.media.playback_url,
        recordedAt: d.media.recorded_start_at,
      });
    }
    for (const v of globalItems ?? []) {
      if (seen.has(v.id)) continue;
      seen.add(v.id);
      out.push({
        id: v.id,
        label: videoLabel(
          cameraLabel({ code: v.cameraCode, name: v.cameraName }),
          v.recordedAt,
          v.id,
        ),
        group: 'global',
        playbackUrl: v.playbackUrl,
        recordedAt: v.recordedAt,
      });
    }
    return out;
  }, [caseVideos.data, sceneVideos, globalItems]);
  return { items, loading, hasMoreGlobal };
}

/** 영상 속 인물(트랙렛) 목록. 시간은 영상 시작 기준 초 */
export function useVideoPeople(video: PickableVideoView | null) {
  return useQuery({
    queryKey: queryKeys.tracking.videoPeople(video?.id ?? ''),
    queryFn: () => getVideoTracklets(video!.id),
    enabled: !!video,
    select: (list) => list.map((t) => fromServerVideoPerson(t, video!.recordedAt)),
    staleTime: 60_000,
  });
}

/** 인물마다 프레임별 박스(0~1). 받은 것만 들어 있다(combine 참조 안정화, B). */
export function usePeopleTracks(ids: string[]): Record<string, TrackPointView[]> {
  const idsKey = ids.join(',');
  const combine = useCallback(
    (results: UseQueryResult<S['TrackletScene'], Error>[]) => {
      const idList = idsKey ? idsKey.split(',') : [];
      const out: Record<string, TrackPointView[]> = {};
      results.forEach((r, i) => {
        if (r.data && idList[i]) {
          out[idList[i]] = [...fromServerTrackletScene(r.data).track].sort((a, b) => a.t - b.t);
        }
      });
      return out;
    },
    [idsKey],
  );
  return useQueries({
    queries: ids.map((id) => ({
      queryKey: queryKeys.tracking.tracklet(id),
      queryFn: () => getTrackletScene(id),
      staleTime: STALE_STATIC_MS,
    })),
    combine,
  });
}
