import { Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { Button, Result } from 'antd';
import { bootstrapSession } from '@/api/auth';
import { paths } from '@/app/paths';
import { useAuthStore } from '@/stores/auth';

/** 로그인 안 했거나 첫 로그인 비밀번호 변경 전이면 로그인 화면으로 */
export function RequireAuth() {
  const location = useLocation();
  const status = useAuthStore((s) => s.status);
  const user = useAuthStore((s) => s.user);

  if (status === 'error') {
    return (
      <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 24 }}>
        <Result
          status="warning"
          title="서버에 연결할 수 없어요"
          subTitle="네트워크나 서버 상태를 확인한 뒤 다시 시도해 주세요."
          extra={
            <Button type="primary" onClick={() => void bootstrapSession()}>
              다시 시도
            </Button>
          }
        />
      </div>
    );
  }

  if (status !== 'authenticated' || !user || user.mustChangePassword) {
    return (
      <Navigate to={paths.login} replace state={{ from: location.pathname + location.search }} />
    );
  }
  return <Outlet />;
}

/** 관리자 화면. 서버도 역할을 검사하지만 화면에서도 먼저 막는다. */
export function RequireAdmin() {
  const role = useAuthStore((s) => s.user?.role);
  if (role !== 'admin') return <Forbidden />;
  return <Outlet />;
}

/** 403 권한 없음 안내 */
export function Forbidden({ message }: { message?: string }) {
  const navigate = useNavigate();
  return (
    <Result
      status="403"
      title="권한이 없어요"
      subTitle={message ?? '이 화면을 볼 권한이 없어요. 필요하면 관리자에게 요청하세요.'}
      extra={
        <Button type="primary" onClick={() => navigate('/cases')}>
          사건 목록으로
        </Button>
      }
      style={{ margin: 'auto' }}
    />
  );
}

/** 404 */
export function NotFound({ message }: { message?: string }) {
  const navigate = useNavigate();
  return (
    <Result
      status="404"
      title="찾을 수 없어요"
      subTitle={message ?? '주소가 잘못됐거나 없어진 화면이에요.'}
      extra={
        <Button type="primary" onClick={() => navigate('/cases')}>
          사건 목록으로
        </Button>
      }
      style={{ margin: 'auto' }}
    />
  );
}
