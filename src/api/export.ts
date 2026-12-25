import { useMutation } from '@tanstack/react-query';
import { API_BASE_URL } from '@/api/config';
import { request } from '@/api/client';
import type { S } from '@/api/server';

/** 확정 동선 내려받기 파일(ZIP) 만들기 접수. 끝나면 exportFileUrl에서 받는다 */
const createExport = (caseId: string) =>
  request<S['TaskAccepted']>('POST', `/cases/${caseId}/exports`);

export const useCreateExport = (caseId: string) =>
  useMutation({
    mutationFn: () => createExport(caseId),
  });

export const exportFileUrl = (caseId: string, taskId: string) =>
  `${API_BASE_URL}/cases/${caseId}/exports/${taskId}/file`;
