/** 화면 경로. 라우트 정의는 router.tsx */
export const paths = {
  login: '/login',
  cases: '/cases',
  caseTracking: (caseId: string | number) => `/cases/${caseId}/tracking`,
  caseSearchArea: (caseId: string | number) => `/cases/${caseId}/search-area`,
  adminCameraMap: '/admin/camera-map',
  adminVideos: '/admin/videos',
  adminSettings: (tab = 'system') => `/admin/settings/${tab}`,
} as const;
