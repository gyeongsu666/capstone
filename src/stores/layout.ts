import { create } from 'zustand';
import { persist } from 'zustand/middleware';

interface LayoutState {
  /** 왼쪽 사이드바 접힘. null이면 창 너비에 맞춰 자동 */
  siderCollapsed: boolean | null;
  /** 사건 수색 화면의 오른쪽 감시 칸 접힘 */
  panelCollapsed: boolean;
  setSiderCollapsed: (v: boolean) => void;
  setPanelCollapsed: (v: boolean) => void;
}

/** 양쪽 바 접힘 상태(브라우저에 기억) */
export const useLayoutStore = create<LayoutState>()(
  persist(
    (set) => ({
      siderCollapsed: null,
      panelCollapsed: false,
      setSiderCollapsed: (siderCollapsed) => set({ siderCollapsed }),
      setPanelCollapsed: (panelCollapsed) => set({ panelCollapsed }),
    }),
    { name: 'left-layout' },
  ),
);
