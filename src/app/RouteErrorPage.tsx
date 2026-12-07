import { isRouteErrorResponse, useNavigate, useRouteError } from 'react-router-dom';
import { Button, Result, Space } from 'antd';
import { paths } from '@/app/paths';

function isChunkLoadError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = `${err.name} ${err.message}`;
  return (
    msg.includes('ChunkLoadError') ||
    msg.includes('Failed to fetch dynamically imported module') ||
    msg.includes('Importing a module script failed') ||
    msg.includes('Unable to preload CSS')
  );
}

/** 최상위 라우트 오류 화면(A9): 배포 후 옛 JS 청크 로드 실패 및 예기치 않은 렌더 오류 안내 */
export function RouteErrorPage() {
  const error = useRouteError();
  const navigate = useNavigate();
  const chunkErr = isChunkLoadError(error);
  const status = isRouteErrorResponse(error) && error.status === 404 ? '404' : '500';

  return (
    <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 24 }}>
      <Result
        status={chunkErr ? 'warning' : status}
        title={chunkErr ? '화면이 새로 배포되었어요' : '화면을 불러오지 못했어요'}
        subTitle={
          chunkErr
            ? '최신 화면을 받기 위해 페이지를 새로고침해 주세요.'
            : '일시적인 오류가 발생했어요. 새로고침하거나 사건 목록으로 이동해 주세요.'
        }
        extra={
          <Space>
            <Button type="primary" onClick={() => window.location.reload()}>
              새로고침
            </Button>
            <Button onClick={() => navigate(paths.cases)}>사건 목록으로</Button>
          </Space>
        }
      />
    </div>
  );
}
