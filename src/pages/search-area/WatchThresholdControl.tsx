import { useState } from 'react';
import { App, Button, Slider } from 'antd';
import { isApiError } from '@/api/client';
import { useSetWatchThreshold } from '@/api/search';
import type { WatchView } from '@/api/view';
import { formatSimilarity } from '@/utils/format';

const MIN = 0.3;
const MAX = 0.75;

/**
 * 실시간 출현 알림 기준(정확도). 이 사건의 실시간 감시에만 쓰고, 동선 추적 후보 기준은 바뀌지 않는다.
 * 슬라이더를 놓을 때 저장한다.
 */
export function WatchThresholdControl({
  caseId,
  watch,
  readOnly,
}: {
  caseId: string;
  watch: WatchView;
  readOnly: boolean;
}) {
  const { message } = App.useApp();
  const setThreshold = useSetWatchThreshold(caseId);
  // 끄는 중·저장 중에만 화면 값, 그 밖에는 서버 값(다른 담당자·재등장 시작으로 바뀐 것도 따라감)
  const [drag, setDrag] = useState<number | null>(null);
  const value = drag ?? watch.threshold;

  const save = (v: number | null) =>
    setThreshold.mutate(v, {
      onSuccess: (w) =>
        message.success(
          w.similarity_threshold_custom
            ? `실시간 알림 기준을 ${formatSimilarity(w.similarity_threshold)}(으)로 바꿨어요.`
            : `실시간 알림 기준을 사건 기준(${formatSimilarity(w.similarity_threshold)})으로 되돌렸어요.`,
        ),
      onSettled: () => setDrag(null),
      onError: (e) => {
        message.error(isApiError(e) ? e.detail : '기준을 바꾸지 못했어요.');
      },
    });

  return (
    <div style={{ marginBottom: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', fontSize: 13 }}>
        <span style={{ fontWeight: 600 }}>출현 알림 기준</span>
        <span className="num" style={{ marginLeft: 8 }}>
          유사도 {formatSimilarity(value)} 이상
        </span>
        {watch.thresholdCustom && !readOnly && (
          <Button
            type="link"
            size="small"
            style={{ marginLeft: 'auto', paddingInline: 0 }}
            disabled={setThreshold.isPending}
            onClick={() => save(null)}
          >
            사건 기준으로
          </Button>
        )}
      </div>
      <Slider
        min={MIN}
        max={MAX}
        step={0.01}
        value={value}
        disabled={readOnly || setThreshold.isPending}
        tooltip={{ formatter: (v) => (v == null ? '' : formatSimilarity(v)) }}
        onChange={setDrag}
        onChangeComplete={(v) => {
          if (Math.abs(v - watch.threshold) >= 0.005) save(Math.round(v * 100) / 100);
          else setDrag(null);
        }}
        style={{ margin: '4px 6px 2px' }}
      />
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          fontSize: 12,
          color: 'rgba(0,0,0,0.55)',
          marginBottom: 6,
        }}
      >
        <span>넓게 {formatSimilarity(MIN)}</span>
        <span>엄격하게 {formatSimilarity(MAX)}</span>
      </div>
      <div style={{ fontSize: 12, color: 'rgba(0,0,0,0.55)' }}>
        낮추면 놓치는 일은 줄지만 다른 사람 알림도 늘어요. 동선 추적 후보 기준은 그대로예요.
      </div>
    </div>
  );
}
