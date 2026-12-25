import { useState } from 'react';
import { App, Button } from 'antd';
import { DownloadOutlined } from '@ant-design/icons';
import { isApiError } from '@/api/client';
import { useTaskPolling } from '@/api/common';
import { exportFileUrl, useCreateExport } from '@/api/export';

/** 브라우저 내려받기로 넘긴다(큰 파일이라 메모리에 올리지 않는다) */
function download(url: string) {
  const a = document.createElement('a');
  a.href = url;
  a.download = '';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/** 확정 동선 내려받기: 서버가 ZIP(보고서.pdf, 동선.csv, 영상)을 만들면 바로 내려받는다 */
export function ExportButton({ caseId, disabled }: { caseId: string; disabled: boolean }) {
  const { message } = App.useApp();
  const [taskId, setTaskId] = useState<string | null>(null);
  const create = useCreateExport(caseId);
  const { data: task, isError } = useTaskPolling(taskId, (t) => {
    if (t.status === 'done') {
      download(exportFileUrl(caseId, t.id));
      message.success('내려받기를 시작했어요.');
    } else {
      message.error(t.error ?? '내려받기 파일을 만들지 못했어요.');
    }
    setTaskId(null);
  });
  const busy = create.isPending || (!!taskId && !isError);

  return (
    <Button
      icon={<DownloadOutlined />}
      loading={busy}
      disabled={disabled}
      title={
        disabled ? '확정한 장면이 있어야 해요' : '보고서(PDF) · 동선(CSV) · 영상(MP4)을 ZIP으로'
      }
      onClick={() =>
        create.mutate(undefined, {
          onSuccess: (r) => setTaskId(r.task_id),
          onError: (e) => {
            message.error(isApiError(e) ? e.detail : '내려받기 파일을 만들지 못했어요.');
          },
        })
      }
    >
      {busy ? <span className="num">만드는 중 {task?.progress ?? 0}%</span> : '내려받기'}
    </Button>
  );
}
