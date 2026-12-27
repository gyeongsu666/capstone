import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import { Alert, App, Button, Card, Progress, Spin } from 'antd';
import {
  AimOutlined,
  CameraOutlined,
  DownOutlined,
  LeftOutlined,
  RightOutlined,
  SearchOutlined,
  UpOutlined,
  UserOutlined,
} from '@ant-design/icons';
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
import { ConfirmArea } from '@/components/ConfirmArea';
import { DecisionLog } from '@/components/DecisionLog';
import { EmptyState } from '@/components/EmptyState';
import { CaseManageMenu } from '@/pages/cases/manage/CaseManageMenu';
import { CandidateQueue } from '@/pages/route-tracking/CandidateQueue';
import { PersonPickerModal } from '@/pages/route-tracking/PersonPickerModal';
import { QueryBar } from '@/pages/route-tracking/QueryBar';
import { ExportButton } from '@/pages/route-tracking/ExportButton';
import { SearchProgress } from '@/pages/route-tracking/SearchProgress';
import { TimelineTab } from '@/pages/route-tracking/TimelineTab';
import { AreaSection } from '@/pages/search-area/AreaSection';
import { WatchChip } from '@/pages/search-area/WatchChip';
import { useLayoutStore } from '@/stores/layout';
import { useTrackingStore } from '@/stores/tracking';
import { useUndoToastStore } from '@/stores/undoToast';
import { formatElapsedSince, formatSimilarity, formatTime } from '@/utils/format';
import { useNow } from '@/utils/useNow';

/** 마지막 후보 검색에서 새로 나온 후보("새 후보" 표시) */
interface SearchResult {
  caseId: string;
  newIds: string[];
}

const VERDICT_TEXT: Record<VerdictView, string> = { yes: '확정함', no: '제외함', hold: '보류함' };
/** 왼쪽 확인 칸·대기열 너비, 아래 타임라인 높이. 남는 자리는 모두 지도가 쓴다 */
const CONFIRM_WIDTH = 230;
const QUEUE_WIDTH = 260;
const BOTTOM_HEIGHT = 170;

function Center({ children }: { children: ReactNode }) {
  return (
    <div
      style={{
        height: '100%',
        display: 'grid',
        gridTemplateColumns: 'minmax(0, 1fr)',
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
/** 대기열을 위로 펼치고 접는 단추 */
function ExpandButton({ expanded, onToggle }: { expanded: boolean; onToggle: () => void }) {
  return (
    <Button
      size="small"
      type="text"
      icon={expanded ? <DownOutlined /> : <UpOutlined />}
      aria-expanded={expanded}
      onClick={onToggle}
    >
      {expanded ? '접기' : '펼치기'}
    </Button>
  );
}

const ALL_TIMES_LABEL = '모든 카메라·모든 시간(시각 순)';

/**
 * 사건 수색: 후보 확인과 현재 위치 수색을 한 화면에서.
 * 질의 바 → 확인 영역 · 지도 · 결정 기록 → 아래 줄(타임라인 · 대기열)
 * 후보는 검색(search_id) 단위다. 기준·조건·확정이 바뀌면 검색이 낡아(stale) 다시 검색해야 판단할 수 있다.
 */
export function RouteTrackingPage() {
  const { caseId = '' } = useParams<{ caseId: string }>();
  const { message } = App.useApp();
  const now = useNow();
  // 대기열을 위로 쭉 펼친 상태(결정 기록 칸을 덮는다)
  const [queueExpanded, setQueueExpanded] = useState(false);
  // 오른쪽 결정 기록 칸 접힘(접으면 지도가 그만큼 넓어진다)
  const logCollapsed = useLayoutStore((st) => st.logCollapsed);
  const setLogCollapsed = useLayoutStore((st) => st.setLogCollapsed);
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
  const { data: queue, isLoading: queueLoading } = useQueue(caseId, searchId, searchDone);
  const { data: route } = useRoute(caseId);
  // 결정 기록에는 장면 정보가 없어서 화면이 아는 장면(동선·대기열)으로 채운다
  const knownScenes = useMemo(
    () => [
      ...(route?.scenes.map((x) => x.scene) ?? []),
      ...(queue?.items.map((c) => c.scene) ?? []),
    ],
    [route, queue],
  );
  const { data: decisions, isLoading: decisionsLoading } = useDecisions(caseId, knownScenes);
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
  const [searchResult, setSearchResult] = useState<SearchResult | null>(null);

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
      setSearchResult({ caseId, newIds });
      message.success(
        `검색이 끝났어요. 후보 ${after.length}개${newIds.length ? ` · 새 후보 ${newIds.length}개` : ' · 새 후보 없음'}`,
      );
    },
  );
  const { task: embedTask } = useEmbedTask(caseId, (t) => {
    if (t.status === 'done') message.success('기준 사진 특징을 뽑았어요. 후보 검색을 시작해요.');
    else message.error(t.error ?? '사진에서 사람을 찾지 못했어요. 다른 사진을 올려 주세요.');
  });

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

  const centerContent = (): ReactNode => {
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
          <div style={{ width: 190, textAlign: 'center' }}>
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
        <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
          <div style={{ flex: 1, minHeight: 0 }}>
            <ConfirmArea
              candidate={current}
              onDecide={onDecide}
              pending={decide.isPending ? (decide.variables?.verdict ?? null) : null}
              decidedBy={
                otherDecision
                  ? { name: otherDecision.decidedByName, verdict: otherDecision.verdict }
                  : null
              }
              readOnly={readOnly || stale}
              readOnlyReason={readOnly ? undefined : '다시 검색해야 판단할 수 있어요.'}
            />
          </div>
          {otherDecision && (
            <div style={{ marginTop: 8 }}>
              <Button
                block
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
          message="후보를 모두 확인했어요. 실시간 감시로 현재 위치를 찾아요"
        />
      </Center>
    );
  };

  const queuePanel = (
    <Card
      size="small"
      title={
        <span className="num" title={viewingAll ? ALL_TIMES_LABEL : anchorLabel}>
          대기열 {items.length}
          {query && (
            <span
              title="이 유사도보다 낮은 후보는 보여 주지 않아요"
              style={{ marginLeft: 8, fontSize: 12, fontWeight: 400, color: 'rgba(0,0,0,0.55)' }}
            >
              기준 {formatSimilarity(query.threshold)}
            </span>
          )}
        </span>
      }
      extra={
        <ExpandButton expanded={queueExpanded} onToggle={() => setQueueExpanded(!queueExpanded)} />
      }
      style={{
        position: 'absolute',
        right: 0,
        bottom: 0,
        width: QUEUE_WIDTH,
        height: queueExpanded ? '100%' : BOTTOM_HEIGHT,
        zIndex: 20,
        display: 'flex',
        flexDirection: 'column',
        boxShadow: queueExpanded ? '0 4px 16px rgba(0,0,0,0.18)' : undefined,
      }}
      styles={{ body: { padding: 0, overflowY: 'auto', flex: 1, minHeight: 0 } }}
    >
      {queue && query && items.length > 0 ? (
        <CandidateQueue
          newIds={result?.newIds}
          queue={queue}
          activeId={current?.id ?? null}
          onSelect={onPick}
          dimmed={searching || stale}
          expanded={queueExpanded}
        />
      ) : (
        <div style={{ padding: 8, fontSize: 12, color: 'rgba(0,0,0,0.55)' }}>
          {searching ? '검색 중' : '없음'}
        </div>
      )}
    </Card>
  );

  const logTitle = `결정 기록${decisions.length ? ` ${decisions.length}` : ''}`;

  // 마지막 확정 목격은 사건 응답에 없어서 동선에서 가져온다
  const lastSeen = lastConfirmed
    ? `마지막 목격 ${lastConfirmed.scene.cameraCode} ${formatTime(lastConfirmed.scene.startAt)} (${formatElapsedSince(lastConfirmed.scene.startAt, now)})`
    : '';

  return (
    <>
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
          lastSeen={lastSeen}
          watch={
            <WatchChip
              key={caseId}
              caseId={caseId}
              autoWatch={!!lastConfirmed && searchDone && !stale && !!queue && items.length === 0}
            />
          }
          actions={
            <>
              <ExportButton key={caseId} caseId={caseId} disabled={!route?.scenes.length} />
              <CaseManageMenu caseId={caseId} />
            </>
          }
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
          if (file)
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
          padding: 8,
        }}
      >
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
        <div
          style={{
            flex: 1,
            minHeight: 0,
            position: 'relative',
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          <div
            style={{
              flex: 1,
              minHeight: 0,
              display: 'flex',
              gap: 8,
              marginBottom: BOTTOM_HEIGHT + 8,
            }}
          >
            <div style={{ width: CONFIRM_WIDTH, flex: 'none' }}>{centerContent()}</div>
            <AreaSection
              key={caseId}
              caseId={caseId}
              pending={current && !current.outOfFilter ? current : null}
              activeCameraId={current?.scene.cameraId ?? null}
              coveredWidth={queueExpanded && logCollapsed ? QUEUE_WIDTH : 0}
            />
            {!logCollapsed && (
              <Card
                size="small"
                title={<span className="num">{logTitle}</span>}
                extra={
                  <Button
                    size="small"
                    type="text"
                    icon={<RightOutlined />}
                    title="접으면 지도가 넓어져요"
                    onClick={() => setLogCollapsed(true)}
                  >
                    접기
                  </Button>
                }
                style={{
                  width: QUEUE_WIDTH,
                  flex: 'none',
                  display: 'flex',
                  flexDirection: 'column',
                }}
                styles={{ body: { padding: 0, overflowY: 'auto', flex: 1, minHeight: 0 } }}
              >
                <DecisionLog
                  decisions={decisions}
                  onRevert={onRevert}
                  revertingId={revert.isPending ? (revert.variables?.decisionId ?? null) : null}
                  readOnly={readOnly}
                  loading={decisionsLoading}
                />
              </Card>
            )}
          </div>
          <Card
            size="small"
            title="타임라인"
            extra={
              logCollapsed && (
                <Button
                  size="small"
                  type="text"
                  className="num"
                  icon={<LeftOutlined />}
                  onClick={() => setLogCollapsed(false)}
                >
                  {logTitle} 펼치기
                </Button>
              )
            }
            style={{
              position: 'absolute',
              left: 0,
              right: QUEUE_WIDTH + 8,
              bottom: 0,
              height: BOTTOM_HEIGHT,
              display: 'flex',
              flexDirection: 'column',
            }}
            styles={{ body: { flex: 1, minHeight: 0, overflow: 'auto', padding: '6px 12px 0' } }}
          >
            <TimelineTab
              caseId={caseId}
              route={route}
              pending={!stale && current && !current.outOfFilter ? current : null}
            />
          </Card>
          {queuePanel}
        </div>
      </div>
    </>
  );
}
