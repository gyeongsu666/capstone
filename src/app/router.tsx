import { createBrowserRouter, Navigate } from 'react-router-dom';
import { NotFound, RequireAdmin, RequireAuth } from '@/app/guards';
import { AppLayout } from '@/app/layout/AppLayout';
import { CaseLayout } from '@/app/layout/CaseLayout';
import { RouteErrorPage } from '@/app/RouteErrorPage';
import { LoginPage } from '@/pages/login/LoginPage';

export const router = createBrowserRouter([
  { path: '/login', element: <LoginPage />, errorElement: <RouteErrorPage /> },
  {
    element: <RequireAuth />,
    errorElement: <RouteErrorPage />,
    children: [
      {
        element: <AppLayout />,
        children: [
          { index: true, element: <Navigate to="/cases" replace /> },
          {
            path: 'cases',
            lazy: async () => ({
              Component: (await import('@/pages/cases/CaseListPage')).CaseListPage,
            }),
          },
          {
            path: 'cases/:caseId',
            element: <CaseLayout />,
            children: [
              { index: true, element: <Navigate to="tracking" replace /> },
              {
                path: 'tracking',
                lazy: async () => ({
                  Component: (await import('@/pages/route-tracking/RouteTrackingPage'))
                    .RouteTrackingPage,
                }),
              },
              {
                path: 'search-area',
                lazy: async () => ({
                  Component: (await import('@/pages/search-area/SearchAreaPage')).SearchAreaPage,
                }),
              },
            ],
          },
          {
            path: 'admin',
            element: <RequireAdmin />,
            children: [
              { index: true, element: <Navigate to="camera-map" replace /> },
              {
                path: 'camera-map',
                lazy: async () => ({
                  Component: (await import('@/pages/admin/camera-map/CameraMapPage'))
                    .CameraMapPage,
                }),
              },
              {
                path: 'videos',
                lazy: async () => ({
                  Component: (await import('@/pages/admin/videos/VideosPage')).VideosPage,
                }),
              },
              {
                path: 'settings',
                element: <Navigate to="system" replace />,
              },
              {
                path: 'settings/:tab',
                lazy: async () => ({
                  Component: (await import('@/pages/admin/settings/SettingsPage')).SettingsPage,
                }),
              },
            ],
          },
          // 공통 부품 확인 페이지(개발 모드에서만, 배포 빌드에는 포함되지 않음)
          ...(import.meta.env.DEV
            ? [
                {
                  path: 'dev/components',
                  lazy: async () => ({
                    Component: (await import('@/pages/dev/ComponentsPage')).ComponentsPage,
                  }),
                },
              ]
            : []),
          { path: '*', element: <NotFound /> },
        ],
      },
    ],
  },
]);
