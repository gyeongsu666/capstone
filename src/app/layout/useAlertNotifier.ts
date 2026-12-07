import { useEffect, useRef } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useAlerts, usePendingCount } from '@/api/search';
import { paths } from '@/app/paths';
import { playAlertSound, showBrowserNotification } from '@/utils/alertSignals';

/**
 * 미처리 출현 알림 수(R2 pending-count)를 모든 화면에서 폴링하고, 새 알림이 생기면 알림음 + 브라우저 알림.
 * 현재 열려 있는 사건은 개별 알림 ID 집합도 함께 추적해, 같은 폴링 주기 안에 처리+신규 발생으로 개수가 같아도 놓치지 않는다(C).
 */
export function useAlertNotifier() {
  const navigate = useNavigate();
  const { caseId: activeCaseId } = useParams<{ caseId: string }>();
  const { data } = usePendingCount();
  const { data: activeAlerts } = useAlerts(activeCaseId ?? '');
  const prevCounts = useRef<Map<string, number> | null>(null);
  const prevAlertIds = useRef<Set<string> | null>(null);
  const prevCaseId = useRef<string | undefined>(activeCaseId);
  const lastNotifiedAt = useRef(0);

  const notify = (caseId: string) => {
    const nowMs = Date.now();
    if (nowMs - lastNotifiedAt.current < 1500) return; // 두 감지기 동시 트리거 중복 방지
    lastNotifiedAt.current = nowMs;
    playAlertSound();
    showBrowserNotification(
      '실시간 출현 알림',
      '실종자로 보이는 사람이 나타났어요. 눌러서 확인하세요.',
      () => navigate(paths.caseSearchArea(caseId)),
    );
  };

  useEffect(() => {
    if (!data) return;
    const now = new Map(data.byCase.map((x) => [x.caseId, x.count]));
    if (prevCounts.current) {
      for (const [caseId, count] of now) {
        if (count > (prevCounts.current.get(caseId) ?? 0)) {
          notify(caseId);
          break;
        }
      }
    }
    prevCounts.current = now;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- notify는 navigate만 사용
  }, [data, navigate]);

  useEffect(() => {
    if (prevCaseId.current !== activeCaseId) {
      prevCaseId.current = activeCaseId;
      prevAlertIds.current = null;
    }
    if (!activeCaseId || !activeAlerts) return;
    const ids = new Set(activeAlerts.map((a) => a.id));
    if (prevAlertIds.current) {
      const hasNew = [...ids].some((id) => !prevAlertIds.current!.has(id));
      if (hasNew) notify(activeCaseId);
    }
    prevAlertIds.current = ids;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- notify는 navigate만 사용
  }, [activeCaseId, activeAlerts, navigate]);

  return data;
}
