import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router-dom';
import { Alert, App, Button, Card, Progress, Segmented, Spin, Tabs } from 'antd';
import { AimOutlined, CameraOutlined, SearchOutlined, UserOutlined } from '@ant-design/icons';
import { useCaseView } from '@/api/cases';
import { queryKeys } from '@/api/queryKeys';
import { isApiError } from '@/api/client';
import {
  getCandidates,
  useCurrentSearchId,
  useDecide,
  useDecisions,
  useEmbedTask,
  useLatestSearchId,
  useQueryConditions,
  useQueue,
  useRevert,
  useRoute,
  useRunSearch,
  useSearchRun,
  useSearchTask,
  useUploadQueryPhoto,
} from '@/api/tracking';
import {
  toQueue,
  type CandidateView,
  type DecisionView,
  type QueueView,
  type VerdictView,
} from '@/api/view';
import { PageHeader } from '@/app/layout/PageHeader';
import { paths } from '@/app/paths';
import { ConfirmArea } from '@/components/ConfirmArea';
import { DecisionLog } from '@/components/DecisionLog';
import { EmptyState } from '@/components/EmptyState';
import { CaseManageMenu } from '@/pages/cases/manage/CaseManageMenu';
import { CandidateQueue } from '@/pages/route-tracking/CandidateQueue';
import { PersonPickerModal } from '@/pages/route-tracking/PersonPickerModal';
import { QueryBar } from '@/pages/route-tracking/QueryBar';
import { SearchProgress } from '@/pages/route-tracking/SearchProgress';
import { TimelineTab } from '@/pages/route-tracking/TimelineTab';
import { TrackingMap } from '@/pages/route-tracking/TrackingMap';
import { useTrackingStore, type TrackingMode } from '@/stores/tracking';
import { useUndoToastStore } from '@/stores/undoToast';
import { PANEL_WIDTH } from '@/theme';
import { checkUploadFileSize, MAX_QUERY_PHOTO_BYTES } from '@/utils/uploadLimits';
import { formatElapsedSince, formatTime } from '@/utils/format';
import { useNow } from '@/utils/useNow';

/** 마지막 후보 검색 결과(화면 위 안내와 "새 후보" 표시) */
interface SearchResult {
  caseId: string;
  at: string;
  total: number;
  newIds: string[];
  cameraCount: number | null;
  anchorLabel: string | null;
}

const VERDICT_TEXT: Record<VerdictView, string> = { yes: '확정함', no: '제외함', hold: '보류함' };
const BOTTOM_HEIGHT = 230;

function Center({ children }: { children: ReactNode }) {
  return (
    <div
      style={{
        height: '100%',
        display: 'grid',
        placeItems: 'center',
        background: '#fff',
        borderRadius: 8,
      }}
    >
      {children}
    </div>
  );
}

/** 확정 장면이 없을 때의 첫 검색, 전체 시간 다시 검색 */
const ALL_TIMES_LABEL = '모든 카메라·모든 시간(시각 순)';

/**
 * 동선 추적: 후보 검색 · 장면 확인 · 경로 확인을 한 화면에서.
 * 질의 바 → 검토/지도 전환(확인 영역 · 미니맵 · 대기열) → 아래 탭(타임라인 | 결정 기록)
 * 후보는 검색(search_id) 단위다. 기준·조건·확정이 바뀌면 검색이 낡아(stale) 다시 검색해야 판단할 수 있다.
 */
export function RouteTrackingPage() {
  const { caseId = '' } = useParams<{ caseId: string }>();
  const navigate = useNavigate();
  const { message } = App.useApp();
  const now = useNow();
  const fileInput = useRef<HTMLInputElement>(null);
  const qc = useQueryClient();

  const { data: caseView } = useCaseView(caseId, { poll: true });
  const { data: query } = useQueryConditions(caseId);
  // 지금 보는 검색: 화면에서 만든 검색, 없으면 사건의 최근 검색(새로고침 복원, R6)
  const searchId = useCurrentSearchId(caseId);
  const latestSearchId = useLatestSearchId(caseId);
  const setSearchId = useTrackingStore((s) => s.setSearchId);
  const searchDirection = useTrackingStore((s) => s.searchDirection);
  const { data: search } = useSearchRun(caseId, searchId);
  const searchDone = search?.status === 'done';
  const {
    data: queue,
    isLoading: queueLoading,
    error: queueError,
    refetch: refetchQueue,
  } = useQueue(caseId, searchId, searchDone);
  const { data: route, error: routeError, refetch: refetchRoute } = useRoute(caseId);
  // 결정 기록에는 장면 정보가 없어서 화면이 아는 장면(동선·대기열)으로 채운다
  const knownScenes = useMemo(
    () => [
      ...(route?.scenes.map((x) => x.scene) ?? []),
      ...(queue?.items.map((c) => c.scene) ?? []),
    ],
    [route, queue],
  );
  const {
    data: decisions,
    isLoading: decisionsLoading,
    error: decisionsError,
    refetch: refetchDecisions,
  } = useDecisions(caseId, knownScenes);
  const decide = useDecide(caseId, searchId);
  const revert = useRevert(caseId);
  const runSearch = useRunSearch(caseId);
  const upload = useUploadQueryPhoto(caseId);
  const showUndo = useUndoToastStore((s) => s.show);

  // 검색 전 대기열(새 후보를 가려내기 위해)
  const queueRef = useRef<QueueView | undefined>(undefined);
  useEffect(() => {
    if (queue) queueRef.current = queue;
  }, [queue]);
  const anchorLabelRef = useRef<string | null>(null);
  const [searchResult, setSearchResult] = useState<SearchResult | null>(null);
  const announceSearchId = useTrackingStore((s) => s.announceSearchId[caseId] ?? null);
  const setAnnounceSearchId = useTrackingStore((s) => s.setAnnounceSearchId);

  // A1: 백엔드가 동기(status=done, task_id=null)로 검색을 완료할 때도 새 후보 안내(newIds·토스트)를 표시한다
  useEffect(() => {
    if (!announceSearchId || announceSearchId !== searchId || !searchDone) return;
    setAnnounceSearchId(caseId, null);
    let cancelled = false;
    void (async () => {
      try {
        const before = new Set((queueRef.current?.items ?? []).map((c) => c.id));
        const raw = await qc.fetchQuery({
          queryKey: queryKeys.tracking.queue(caseId, announceSearchId),
          queryFn: () => getCandidates(caseId, announceSearchId),
        });
        if (cancelled) return;
        const after = toQueue(raw.search, raw.items).items;
        const newIds = after.filter((c) => !before.has(c.id)).map((c) => c.id);
        setSearchResult({
          caseId,
          at: new Date().toISOString(),
          total: after.length,
          newIds,
          cameraCount: null,
          anchorLabel:
            useTrackingStore.getState().searchDirection[announceSearchId] === 'all'
              ? ALL_TIMES_LABEL
              : anchorLabelRef.current,
        });
        message.success(
          `검색이 끝났어요. 후보 ${after.length}개${newIds.length ? ` · 새 후보 ${newIds.length}개` : ' · 새 후보 없음'}`,
        );
      } catch {
        // 대기열 조회 오류는 아래 queueError 배너에서 안내한다
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [announceSearchId, caseId, message, qc, searchDone, searchId, setAnnounceSearchId]);

  const searchRunning = search?.status === 'pending' || search?.status === 'running';
  const searchTask = useSearchTask(
    caseId,
    searchRunning ? (search?.taskId ?? null) : null,
    async (t) => {
      if (t.status === 'failed') {
        message.error(`후보 검색이 실패했어요. ${t.error ?? ''}`);
        return;
      }
      if (!searchId) return;
      const before = new Set((queueRef.current?.items ?? []).map((c) => c.id));
      const raw = await qc.fetchQuery({
        queryKey: queryKeys.tracking.queue(caseId, searchId),
        queryFn: () => getCandidates(caseId, searchId),
      });
      const after = toQueue(raw.search, raw.items).items;
      const newIds = after.filter((c) => !before.has(c.id)).map((c) => c.id);
      setSearchResult({
        caseId,
        at: new Date().toISOString(),
        total: after.length,
        newIds,
        cameraCount: Number(t.result?.searched_camera_count ?? 0) || null,
        anchorLabel:
          useTrackingStore.getState().searchDirection[searchId] === 'all'
            ? ALL_TIMES_LABEL
            : anchorLabelRef.current,
      });
      message.success(
        `검색이 끝났어요. 후보 ${after.length}개${newIds.length ? ` · 새 후보 ${newIds.length}개` : ' · 새 후보 없음'}`,
      );
    },
  );
  const { task: embedTask } = useEmbedTask(caseId, (t) => {
    if (t.status === 'done') message.success('기준 사진 특징을 뽑았어요. 후보 검색을 시작해요.');
    else message.error(t.error ?? '사진에서 사람을 찾지 못했어요. 다른 사진을 올려 주세요.');
  });

  const mode = useTrackingStore((s) => s.mode);
  const setMode = useTrackingStore((s) => s.setMode);
  const selectedId = useTrackingStore((s) => s.selectedCandidateId);
  const select = useTrackingStore((s) => s.select);
  const focused = useTrackingStore((s) => s.focused);
  const setFocused = useTrackingStore((s) => s.setFocused);
  const myDecidedIds = useTrackingStore((s) => s.myDecidedIds);
  const addMyDecided = useTrackingStore((s) => s.addMyDecided);

  // 사건을 바꾸면 선택을 비운다
  useEffect(() => {
    select(null);
    setFocused(null);
  }, [caseId, select, setFocused]);

  const readOnly = !!caseView?.closed;
  // 낡은 검색(기준·조건·확정이 바뀜)으로는 판단할 수 없다
  const stale = !!search?.stale || !!queue?.search.stale;
  // 공동 담당자가 새 검색을 만들었으면 판단 중인 화면을 바꾸지 않고 안내만 한다(요청서 R6)
  const newerSearch = !!latestSearchId && !!searchId && latestSearchId !== searchId;
  // 검색 기준점: 마지막 확정 장면(없으면 최초 목격)
  const lastConfirmed = route?.scenes.filter((x) => x.status === 'confirmed').at(-1);
  const anchorDecisionId = lastConfirmed?.decisionId ?? null;
  const anchorLabel = lastConfirmed
    ? `${lastConfirmed.scene.cameraCode} ${formatTime(lastConfirmed.scene.startAt)} 이후`
    : ALL_TIMES_LABEL;
  useEffect(() => {
    anchorLabelRef.current = anchorLabel;
  }, [anchorLabel]);
  const result = searchResult?.caseId === caseId ? searchResult : null;
  // 지금 보는 검색이 이 화면에서 시작한 모든 시간대 검색인지(새로 고치면 모른다 → 기준 문구로 돌아감)
  const viewingAll = !!searchId && searchDirection[searchId] === 'all';
  const searching = searchRunning || runSearch.isPending;
  const items = searchDone ? (queue?.items ?? []) : [];

  // 공동 담당자가 먼저 판단해 대기열에서 빠진 후보는 "OO님이 확정함"으로 그대로 보여준다
  const otherDecision =
    focused && !items.some((c) => c.id === focused.id) && !myDecidedIds.includes(focused.id)
      ? decisions.find((d) => d.candidateId === focused.id && !d.revert)
      : undefined;
  const current: CandidateView | undefined = otherDecision
    ? (focused ?? undefined)
    : (items.find((c) => c.id === selectedId) ?? items[0]);

  useEffect(() => {
    if (!otherDecision && current && current.id !== focused?.id) setFocused(current);
  }, [current, focused, otherDecision, setFocused]);

  const startSearch = () =>
    runSearch.mutate(
      { anchorDecisionId },
      { onError: (e) => message.error(isApiError(e) ? e.detail : '검색을 시작하지 못했어요.') },
    );

  const onDecide = (verdict: VerdictView) => {
    if (!current || decide.isPending || stale) return;
    const c = current;
    addMyDecided(c.id);
    select(null);
    setFocused(null);
    decide.mutate(
      { candidate: c, verdict },
      {
        onSuccess: (d) => {
          showUndo(
            `${c.scene.cameraCode} ${formatTime(c.scene.startAt)} ${VERDICT_TEXT[verdict]}`,
            // 8초 되돌리기는 사유 없이 번복(요청서 R3)
            () =>
              revert.mutate(
                { decisionId: d.decision_id, version: d.version },
                {
                  onSuccess: (res) =>
                    message.info(
                      res.invalidated_search_ids.length
                        ? '판단을 되돌렸어요. 다시 검색하면 후보가 다시 나와요.'
                        : '판단을 되돌렸어요.',
                    ),
                  onError: (e) => message.error(isApiError(e) ? e.detail : '되돌리지 못했어요.'),
                },
              ),
          );
        },
        onError: (e) => {
          // 먼저 판단한 사람 안내를 보여주기 위해 이 후보를 계속 보여준다
          const keep = () =>
            useTrackingStore.setState((s) => ({
              myDecidedIds: s.myDecidedIds.filter((id) => id !== c.id),
              focused: c,
            }));
          if (isApiError(e, 'ALREADY_DECIDED')) {
            message.warning(e.detail);
            keep();
          } else if (isApiError(e, 'VERSION_CONFLICT')) {
            message.warning(
              '다른 담당자의 판단이 먼저 저장됐어요. 최신 상태를 불러왔으니 다시 눌러 주세요.',
            );
            keep();
          } else if (isApiError(e, 'SEARCH_STALE')) {
            message.warning('검색 결과가 낡았어요. 다시 검색한 뒤 판단하세요.');
          } else {
            message.error(isApiError(e) ? e.detail : '판단을 저장하지 못했어요.');
          }
        },
      },
    );
  };

  const onRevert = (d: DecisionView, reason: string) =>
    revert.mutate(
      { decisionId: d.id, version: d.version, reason },
      {
        onSuccess: (res) =>
          message.success(
            res.affected_scenes.length
              ? `번복했어요. 이후 확정 장면 ${res.affected_scenes.length}개는 '재확인 필요'로 바뀌었어요. 다시 검색하세요.`
              : res.invalidated_search_ids.length
                ? '번복했어요. 다시 검색하면 후보가 다시 나와요.'
                : '번복했어요. 후보가 대기열로 돌아왔어요.',
          ),
        onError: (e) =>
          message.error(
            isApiError(e, 'VERSION_CONFLICT')
              ? '기록이 바뀌었어요. 다시 불러왔으니 확인 후 다시 번복하세요.'
              : isApiError(e)
                ? e.detail
                : '번복하지 못했어요.',
          ),
      },
    );

  const onPick = (c: CandidateView) => {
    select(c.id);
    setFocused(c);
  };

  const openUpload = () => fileInput.current?.click();

  // 영상에서 인물 고르기: 후보·확정 동선 장면이 나온 영상을 고를 수 있게 장면 id를 넘긴다
  const [pickerOpen, setPickerOpen] = useState(false);
  const pickerSceneIds = useMemo(
    () => [
      ...new Set([
        ...(route?.scenes.map((x) => x.scene.id) ?? []),
        ...(queue?.items.slice(0, 10).map((c) => c.scene.id) ?? []),
      ]),
    ],
    [route, queue],
  );

  // ---------- 가운데(확인 영역 자리) ----------

  const centerContent = (compact: boolean): ReactNode => {
    if (!query || (searchDone && queueLoading)) {
      return (
        <Center>
          <Spin />
        </Center>
      );
    }
    if (query.status === 'not_set') {
      return (
        <Center>
          <div style={{ textAlign: 'center' }}>
            <EmptyState
              icon={<CameraOutlined />}
              message="기준 사진을 올리거나 영상에서 사람을 고르면 후보 검색을 시작해요"
              actionLabel={readOnly ? undefined : '사진 올리기'}
              onAction={openUpload}
              style={{ paddingBottom: 12 }}
            />
            {!readOnly && (
              <Button icon={<UserOutlined />} onClick={() => setPickerOpen(true)}>
                영상에서 사람 고르기
              </Button>
            )}
          </div>
        </Center>
      );
    }
    if (embedTask && query.status !== 'ready') {
      return (
        <Center>
          <div style={{ width: 280, textAlign: 'center' }}>
            <div style={{ marginBottom: 8 }}>기준 사진에서 특징을 뽑고 있어요</div>
            <Progress percent={embedTask.progress} status="active" />
          </div>
        </Center>
      );
    }
    if (searching) {
      return (
        <Center>
          <SearchProgress
            task={searchTask}
            anchorLabel={viewingAll ? ALL_TIMES_LABEL : anchorLabel}
          />
        </Center>
      );
    }
    if (current) {
      return (
        <div style={{ height: '100%', overflowY: 'auto' }}>
          <ConfirmArea
            candidate={current}
            queryImageUrl={query.imageUrl ?? ''}
            onDecide={onDecide}
            pending={decide.isPending ? (decide.variables?.verdict ?? null) : null}
            decidedBy={
              otherDecision
                ? { name: otherDecision.decidedByName, verdict: otherDecision.verdict }
                : null
            }
            readOnly={readOnly || stale}
            readOnlyReason={
              readOnly
                ? undefined
                : '검색 결과가 낡아 판단할 수 없어요. 위의 "다시 검색"을 눌러 주세요.'
            }
            remaining={items.filter((c) => c.status !== 'held').length}
            compact={compact}
          />
          {otherDecision && (
            <div style={{ textAlign: 'right', marginTop: 8 }}>
              <Button
                type="primary"
                onClick={() => {
                  setFocused(null);
                  select(null);
                }}
              >
                다음 후보 보기
              </Button>
            </div>
          )}
        </div>
      );
    }
    if (!route || route.scenes.length === 0) {
      return (
        <Center>
          <EmptyState
            icon={<SearchOutlined />}
            message={
              searchId
                ? '검색했지만 후보가 없어요. 유사도 기준을 낮추거나 기준 사진을 바꿔 다시 검색하세요'
                : '아직 후보가 없어요. 후보 검색을 시작하세요'
            }
            actionLabel={readOnly ? undefined : searchId ? '다시 검색' : '후보 검색'}
            onAction={startSearch}
          />
        </Center>
      );
    }
    if (!searchId || stale) {
      return (
        <Center>
          <EmptyState
            icon={<SearchOutlined />}
            message={`${anchorLabel} 구간을 검색해 다음 장면을 찾으세요`}
            actionLabel={readOnly ? undefined : '다음 구간 검색'}
            onAction={startSearch}
          />
        </Center>
      );
    }
    return (
      <Center>
        <EmptyState
          icon={<AimOutlined />}
          message="더 이상 후보가 없어요. 현재 위치 수색으로 넘어가세요"
          actionLabel="현재 위치 수색"
          onAction={() => navigate(paths.caseSearchArea(caseId))}
        />
      </Center>
    );
  };

  const queuePanel = (
    <Card
      size="small"
      title={
        <span>
          후보 대기열{' '}
          <span
            className="num"
            style={{ fontWeight: 400, fontSize: 12, color: 'rgba(0,0,0,0.55)' }}
          >
            {viewingAll ? ALL_TIMES_LABEL : lastConfirmed ? `${anchorLabel} · 도보 가능` : ''}
          </span>
        </span>
      }
      style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}
      styles={{ body: { padding: 0, overflowY: 'auto', flex: 1 } }}
    >
      {queueError ? (
        <div style={{ padding: 12 }}>
          <Alert
            type="error"
            showIcon
            message="후보 대기열을 불러오지 못했어요."
            description={isApiError(queueError) ? queueError.detail : undefined}
            action={
              <Button size="small" onClick={() => void refetchQueue()}>
                다시 시도
              </Button>
            }
          />
        </div>
      ) : queue && query && items.length > 0 ? (
        <CandidateQueue
          newIds={result?.newIds}
          queue={queue}
          threshold={query.threshold}
          activeId={current?.id ?? null}
          onSelect={onPick}
          dimmed={searching || stale}
        />
      ) : (
        <div style={{ padding: 16, fontSize: 12, color: 'rgba(0,0,0,0.55)' }}>
          {searching ? '검색이 끝나면 후보가 나와요.' : '대기 중인 후보가 없어요.'}
        </div>
      )}
    </Card>
  );

  // 마지막 확정 목격은 사건 응답에 없어서 동선에서 가져온다
  const lastSeen = lastConfirmed
    ? ` · 마지막 목격 ${lastConfirmed.scene.cameraCode} ${formatTime(lastConfirmed.scene.startAt)} (${formatElapsedSince(lastConfirmed.scene.startAt, now)})`
    : '';

  return (
    <>
      <PageHeader
        title="동선 추적"
        summary={
          caseView
            ? `확정 ${caseView.confirmedCount} · 확인 대기 ${caseView.pendingCount ?? '—'}${lastSeen}`
            : undefined
        }
        extra={
          <>
            {route && route.scenes.length > 0 && (
              <Button
                icon={<AimOutlined />}
                onClick={() => navigate(paths.caseSearchArea(caseId))}
              >
                현재 위치 수색
              </Button>
            )}
            <CaseManageMenu caseId={caseId} />
          </>
        }
      />
      {query && (
        <QueryBar
          caseId={caseId}
          query={query}
          readOnly={readOnly}
          searchTask={searching ? (searchTask ?? undefined) : undefined}
          embedTask={embedTask}
          onUpload={openUpload}
          onPickFromVideo={() => setPickerOpen(true)}
          anchorDecisionId={anchorDecisionId}
        />
      )}
      {query && !readOnly && (
        <PersonPickerModal
          caseId={caseId}
          open={pickerOpen}
          onClose={() => setPickerOpen(false)}
          sceneIds={pickerSceneIds}
          locked={query.locked}
          hasQuery={query.status !== 'not_set'}
        />
      )}
      <input
        ref={fileInput}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file) return;
          const sizeErr = checkUploadFileSize(file, MAX_QUERY_PHOTO_BYTES, {
            label: '기준 사진',
            binary: true,
          });
          if (sizeErr) {
            message.error(sizeErr);
            return;
          }
          upload.mutate(file, {
            onError: (err) =>
              message.error(isApiError(err) ? err.detail : '사진을 올리지 못했어요.'),
          });
        }}
      />

      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          padding: '12px 16px 0',
        }}
      >
        {(() => {
          const panelError = routeError ?? decisionsError;
          if (!panelError) return null;
          return (
            <Alert
              type="error"
              showIcon
              style={{ marginBottom: 8 }}
              message="동선 또는 결정 기록을 불러오지 못했어요."
              description={isApiError(panelError) ? panelError.detail : undefined}
              action={
                <Button
                  size="small"
                  onClick={() => {
                    if (routeError) void refetchRoute();
                    if (decisionsError) void refetchDecisions();
                  }}
                >
                  다시 시도
                </Button>
              }
            />
          );
        })()}
        {stale && !searching && !readOnly && (
          <Alert
            type="warning"
            showIcon
            style={{ marginBottom: 8 }}
            message="기준이 바뀌어 이 검색 결과로는 판단할 수 없어요. 다시 검색하세요."
            action={
              <Button
                size="small"
                type="primary"
                loading={runSearch.isPending}
                onClick={startSearch}
              >
                다시 검색
              </Button>
            }
          />
        )}
        {newerSearch && !searching && (
          <Alert
            type="info"
            showIcon
            style={{ marginBottom: 8 }}
            message="공동 담당자가 새로 검색했어요."
            action={
              <Button size="small" onClick={() => setSearchId(caseId, latestSearchId)}>
                새 결과 보기
              </Button>
            }
          />
        )}
        {result && !searching && !stale && (
          <Alert
            type="info"
            showIcon
            closable
            onClose={() => setSearchResult(null)}
            style={{ marginBottom: 8 }}
            message={
              <span className="num">
                {formatTime(result.at)} 검색 완료 · {result.anchorLabel}
                {result.cameraCount && result.anchorLabel !== ALL_TIMES_LABEL
                  ? ` 도보로 갈 수 있는 카메라 ${result.cameraCount}대에서`
                  : ''}{' '}
                후보 <b>{result.total}개</b>를 찾았어요 ·{' '}
                {result.newIds.length ? (
                  <b>새 후보 {result.newIds.length}개</b>
                ) : (
                  '새 후보 없음(이전 검색과 같아요)'
                )}
              </span>
            }
          />
        )}
        <Segmented<TrackingMode>
          value={mode}
          onChange={setMode}
          options={[
            { label: '검토', value: 'review' },
            { label: '지도', value: 'map' },
          ]}
          style={{ alignSelf: 'flex-start', marginBottom: 8 }}
        />
        <div style={{ flex: 1, minHeight: 0, display: 'flex', gap: 16 }}>
          <div style={{ flex: 1, minWidth: 0, borderRadius: 8, overflow: 'hidden' }}>
            {mode === 'review' ? (
              centerContent(false)
            ) : (
              <TrackingMap
                caseId={caseId}
                route={route}
                pending={current && !current.outOfFilter ? current : null}
                activeCameraId={current?.scene.cameraId ?? null}
              />
            )}
          </div>
          <aside
            style={{
              width: PANEL_WIDTH,
              flex: 'none',
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
              minHeight: 0,
            }}
          >
            {mode === 'review' ? (
              <Card size="small" styles={{ body: { padding: 0, height: 190 } }}>
                <TrackingMap
                  caseId={caseId}
                  route={route}
                  pending={current && !current.outOfFilter ? current : null}
                  activeCameraId={current?.scene.cameraId ?? null}
                  mini
                />
              </Card>
            ) : (
              <div style={{ maxHeight: '60%', overflowY: 'auto', flex: 'none' }}>
                {centerContent(true)}
              </div>
            )}
            {queuePanel}
          </aside>
        </div>
      </div>

      <div style={{ height: BOTTOM_HEIGHT, flex: 'none', padding: '12px 16px 16px' }}>
        <Card
          size="small"
          style={{ height: '100%' }}
          styles={{ body: { paddingTop: 0, height: '100%', overflow: 'hidden' } }}
        >
          <Tabs
            size="small"
            items={[
              {
                key: 'timeline',
                label: '타임라인',
                children: (
                  <div style={{ height: BOTTOM_HEIGHT - 90, overflow: 'auto' }}>
                    <TimelineTab
                      caseId={caseId}
                      route={route}
                      pending={!stale && current && !current.outOfFilter ? current : null}
                    />
                  </div>
                ),
              },
              {
                key: 'decisions',
                label: `결정 기록 ${decisions.length ? decisions.length : ''}`,
                children: (
                  <div style={{ height: BOTTOM_HEIGHT - 90, overflow: 'auto' }}>
                    <DecisionLog
                      decisions={decisions}
                      onRevert={onRevert}
                      revertingId={revert.isPending ? (revert.variables?.decisionId ?? null) : null}
                      readOnly={readOnly}
                      loading={decisionsLoading}
                    />
                  </div>
                ),
              },
            ]}
          />
        </Card>
      </div>
    </>
  );
}
