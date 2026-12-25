import { Progress } from 'antd';
import { SearchOutlined } from '@ant-design/icons';
import type { TaskView } from '@/api/view';
import { PRIMARY } from '@/theme';

/** 후보 검색이 하는 일(SYS02-003). 진행률 구간으로 지금 단계를 보여준다 */
const STAGES = [
  { title: '검색 준비', from: 0 },
  { title: '시간·공간 필터', from: 40 },
  { title: '유사도·경로 비교', from: 80 },
] as const;

interface SearchProgressProps {
  task: TaskView | undefined;
  /** 검색 기준점 설명. 예: "C3 15:02 이후" */
  anchorLabel: string | null;
}

/** 후보 검색 진행(좁은 확인 칸): 지금 단계 + 진행률 */
export function SearchProgress({ task, anchorLabel }: SearchProgressProps) {
  const progress = task?.progress ?? 0;
  const stage = [...STAGES].reverse().find((s) => progress >= s.from) ?? STAGES[0];

  return (
    <div style={{ width: '100%', boxSizing: 'border-box', padding: 16, textAlign: 'center' }}>
      <SearchOutlined style={{ fontSize: 28, color: PRIMARY }} />
      <div style={{ fontWeight: 600, marginTop: 8 }}>후보 검색 중</div>
      {anchorLabel && (
        <div className="num" style={{ fontSize: 13, color: 'rgba(0,0,0,0.6)' }}>
          {anchorLabel}
        </div>
      )}
      <Progress percent={progress} status="active" style={{ marginTop: 12 }} />
      <div style={{ fontSize: 13, color: 'rgba(0,0,0,0.6)' }}>{stage.title}</div>
    </div>
  );
}
