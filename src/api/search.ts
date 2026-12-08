// 현재 위치 범위 · 실시간 감시 · 출현 알림 (openapi.json + 요청서 R2)
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { getCase } from '@/api/cases';
import { isApiError, request } from '@/api/client';
import { idServer, idView, PAGE_LIMIT } from '@/api/convert';
import { AREA_REFRESH_MS, POLL_FAST_MS, POLL_SHARED_MS, POLL_SLOW_MS, STALE_STATIC_MS } from '@/api/polling';
import { queryKeys } from '@/api/queryKeys';
import type { S, ServerCase, ServerPendingCount } from '@/api/server';
import {
  fromServerAlert,
  fromServerCaseScene,
  fromServerSearchArea,
  fromServerWatch,
} from '@/api/view';

const cid = (caseId: string) => idServer(caseId, '사건을 찾을 수 없거나 접근 권한이 없습니다.');

// ---------- 엔드포인트 ----------

export const getSearchArea = (caseId: string, asOf?: string) =>
  request<S['SearchArea']>('GET', `/cases/${cid(caseId)}/search-area`, {
    query: { as_of: asOf },
  });
export const getWatch = (caseId: string) =>
  request<S['WatchState']>('GET', `/cases/${cid(caseId)}/watch`);
export const putWatch = (caseId: string, body: S['WatchPut']) =>
  request<S['WatchState']>('PUT', `/cases/${cid(caseId)}/watch`, { body });
export const getAlerts = (caseId: string, status?: S['Alert']['status']) =>
  request<S['AlertPage']>('GET', `/cases/${cid(caseId)}/alerts`, {
    query: { status, limit: PAGE_LIMIT },
  });
export const getPendingCount = () => request<ServerPendingCount>('GET', '/alerts/pending-count');
export const postAlertDecision = (
  caseId: string,
  alertId: string,
  body: S['AlertDecisionRequest'],
) =>
  request<S['AlertDecisionResponse']>('POST', `/cases/${cid(caseId)}/alerts/${alertId}/decision`, {
    body,
  });
export const getCaseScene = (caseId: string, sceneId: string) =>
  request<S['CaseScene']>('GET', `/cases/${cid(caseId)}/scenes/${sceneId}`);

// ---------- 훅 ----------

/** 현재 위치 범위를 계산할 수 없는 경우(기준 위치 없음·경로 계산 불가·설정 미입력) */
export const areaUnavailableReason = (e: unknown): string | null => {
  if (isApiError(e, 'ORIGIN_MISSING')) return '기준 위치가 없어 현재 위치 범위를 계산할 수 없어요.';
  if (isApiError(e, 'ROUTE_UNAVAILABLE'))
    return '도보 경로를 계산할 수 없어 범위를 그릴 수 없어요.';
  if (isApiError(e, 'SETTINGS_NOT_CONFIGURED'))
    return '관리자가 시스템 설정(보행 속도·범위 비율)을 먼저 입력해야 해요.';
  return null;
};

/** 현재 위치 범위. 조회할 때 서버가 계산하므로 "새로고침" = 다시 조회 */
/** 지금 기준 범위. live=false(과거 시점을 보는 중)면 3분 자동 갱신을 멈춘다 */
export function useSearchArea(caseId: string, live = true) {
  return useQuery({
    queryKey: queryKeys.search.area(caseId),
    queryFn: () => getSearchArea(caseId),
    select: fromServerSearchArea,
    refetchInterval: live ? AREA_REFRESH_MS : false,
    retry: (n, e) => !areaUnavailableReason(e) && n < 2,
  });
}

/**
 * 과거 시점(as_of)들의 범위(재생 막대). 시점은 바뀌지 않으므로 한 번 받은 것은 다시 요청하지 않는다.
 * B: enabled가 켜져도 한 번에 12개를 쏟아붓지 않고 최대 3개씩 순차 배치(및 사용자가 고른 시점 우선)로 요청한다.
 */
const TIMELINE_BATCH_SIZE = 3;

export function useSearchAreasAt(
  caseId: string,
  asOfs: string[],
  enabled: boolean,
  priorityIndex: number | null = null,
) {
  const qc = useQueryClient();
  let prefixSettled = 0;
  for (const asOf of asOfs) {
    const st = qc.getQueryState([...queryKeys.search.area(caseId), asOf]);
    if (st && (st.status === 'success' || st.status === 'error')) {
      prefixSettled += 1;
    } else {
      break;
    }
  }
  const activeLimit = prefixSettled + TIMELINE_BATCH_SIZE;
  return useQueries({
    queries: asOfs.map((asOf, idx) => ({
      queryKey: [...queryKeys.search.area(caseId), asOf] as const,
      queryFn: () => getSearchArea(caseId, asOf),
      select: fromServerSearchArea,
      enabled: enabled && (idx < activeLimit || (priorityIndex !== null && idx === priorityIndex)),
      staleTime: Infinity,
      gcTime: 30 * 60_000,
      retry: 1,
    })),
  });
}

export function useWatch(caseId: string) {
  return useQuery({
    queryKey: queryKeys.search.watch(caseId),
    queryFn: () => getWatch(caseId),
    select: fromServerWatch,
    refetchInterval: POLL_SHARED_MS,
  });
}

/** 감시 시작·중지. 사건 버전(expected_case_version)을 함께 보낸다 */
export function useSetWatch(caseId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (enabled: boolean) => {
      const c = await qc.fetchQuery({
        queryKey: queryKeys.cases.detail(caseId),
        queryFn: () => getCase(caseId),
        staleTime: 0,
      });
      return putWatch(caseId, { enabled, expected_case_version: c.version });
    },
    onSuccess: (w) => {
      qc.setQueryData(queryKeys.search.watch(caseId), w);
      qc.setQueryData<ServerCase>(queryKeys.cases.detail(caseId), (old) =>
        old ? { ...old, version: old.version + 1, watch_enabled: w.enabled } : old,
      );
    },
    onSettled: () => qc.invalidateQueries({ queryKey: queryKeys.cases.detail(caseId) }),
  });
}

/** 확인을 기다리는 출현 알림(pending, 최신순). 2.5초마다 첫 페이지를 다시 받는다 */
export function useAlerts(caseId: string) {
  return useQuery({
    queryKey: queryKeys.search.alerts(caseId),
    queryFn: () => getAlerts(caseId, 'pending'),
    enabled: !!caseId,
    select: (p) => p.items.map(fromServerAlert),
    refetchInterval: POLL_FAST_MS,
  });
}

/** 지난 출현 알림(확인·거절된 것). 서버에서 status로 직접 걸러 대기 알림에 밀리지 않게 한다(C). */
export function usePastAlerts(caseId: string) {
  return useQuery({
    queryKey: queryKeys.search.pastAlerts(caseId),
    queryFn: async () => {
      const [confirmed, rejected] = await Promise.all([
        getAlerts(caseId, 'confirmed'),
        getAlerts(caseId, 'rejected'),
      ]);
      return [...confirmed.items, ...rejected.items].sort((a, b) =>
        b.detected_at.localeCompare(a.detected_at),
      );
    },
    select: (items) => items.map(fromServerAlert),
    refetchInterval: POLL_SLOW_MS,
  });
}

/** 사이드바 알림 숫자: 진행 중 사건의 미처리 알림(R2). 로그인 상태에서 모든 화면 폴링 */
export function usePendingCount(enabled = true) {
  return useQuery({
    queryKey: queryKeys.search.pending,
    queryFn: getPendingCount,
    enabled,
    select: (r) => ({
      count: r.count,
      byCase: r.by_case.map((x) => ({ caseId: idView(x.case_id), count: x.count })),
    }),
    refetchInterval: POLL_FAST_MS,
  });
}

/** 알림 예/아니오. 예면 확정 목격으로 동선에 들어가고 범위·검색이 바뀐다 */
export function useDecideAlert(caseId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { alertId: string; version: number; yes: boolean }) =>
      postAlertDecision(caseId, v.alertId, {
        decision: v.yes ? 'confirmed' : 'rejected',
        expected_version: v.version,
      }),
    // 알림·집계·사건·동선·검색 유효성을 다시 받는다(요청서 3.6)
    onSettled: () => {
      qc.invalidateQueries({ queryKey: queryKeys.search.alerts(caseId) });
      qc.invalidateQueries({ queryKey: queryKeys.search.pastAlerts(caseId) });
      qc.invalidateQueries({ queryKey: queryKeys.search.pending });
      // B: 과거 재생 시점 쿼리(12개)는 유지하고 '지금' 범위만 무효화
      qc.invalidateQueries({ queryKey: queryKeys.search.area(caseId), exact: true });
      qc.invalidateQueries({ queryKey: ['tracking', caseId] });
      qc.invalidateQueries({ queryKey: queryKeys.cases.all });
    },
  });
}

/** 사건 장면 상세(alert:{id} 등) → 재생할 장면 */
export function useCaseSceneDetail(caseId: string, sceneId: string | null) {
  return useQuery({
    queryKey: queryKeys.tracking.caseScene(caseId, sceneId ?? ''),
    queryFn: () => getCaseScene(caseId, sceneId!),
    enabled: !!sceneId,
    select: fromServerCaseScene,
    staleTime: STALE_STATIC_MS,
  });
}
