import { create } from 'zustand';
import { persist } from 'zustand/middleware';

interface LayoutState {
  /** 왼쪽 사이드바 접힘. null이면 창 너비에 맞춰 자동 */
  siderCollapsed: boolean | null;
  /** 지도 위 실시간 영상 접힘 */
  feedsCollapsed: boolean;
  /** 사건 수색 화면의 오른쪽 결정 기록 칸 접힘 */
  logCollapsed: boolean;
  setSiderCollapsed: (v: boolean) => void;
  setFeedsCollapsed: (v: boolean) => void;
  setLogCollapsed: (v: boolean) => void;
}

/** 사이드바·실시간 영상·결정 기록 접힘 상태(브라우저에 기억) */
export const useLayoutStore = create<LayoutState>()(
  persist(
    (set) => ({
      siderCollapsed: null,
      feedsCollapsed: false,
      logCollapsed: false,
      setSiderCollapsed: (siderCollapsed) => set({ siderCollapsed }),
      setFeedsCollapsed: (feedsCollapsed) => set({ feedsCollapsed }),
      setLogCollapsed: (logCollapsed) => set({ logCollapsed }),
    }),
    { name: 'left-layout' },
  ),
);
