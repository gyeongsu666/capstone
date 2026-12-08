/** 서버 query.py(MAX_PHOTO_BYTES = 20 * 1024 * 1024) 기준 사진 업로드 최대 용량(20 MiB) */
export const MAX_QUERY_PHOTO_BYTES = 20 * 1024 * 1024;

export function formatUploadLimit(maxBytes: number | null | undefined, binary = false): string {
  if (maxBytes === null || maxBytes === undefined) return '제한 없음';
  if (binary) {
    const mib = maxBytes / (1024 * 1024);
    return `${Number.isInteger(mib) ? mib : mib.toFixed(1)} MiB`;
  }
  const mb = maxBytes / 1_000_000;
  return mb >= 1000 && mb % 1000 === 0 ? `${mb / 1000} GB (${mb} MB)` : `${Math.round(mb)} MB`;
}

/** 업로드 전 파일 크기를 검사해 한도를 넘으면 안내 문구를 돌려준다(통과면 null). */
export function checkUploadFileSize(
  file: File,
  maxBytes: number | null | undefined,
  opts: { label?: string; binary?: boolean } = {},
): string | null {
  if (maxBytes === null || maxBytes === undefined) return null;
  if (file.size <= maxBytes) return null;
  const label = opts.label ?? '파일';
  const unit = opts.binary ? 1024 * 1024 : 1_000_000;
  const unitLabel = opts.binary ? 'MiB' : 'MB';
  const actual = (file.size / unit).toFixed(1);
  return `${label} 크기가 너무 커요(${actual} ${unitLabel}). 최대 ${formatUploadLimit(maxBytes, opts.binary)}까지 올릴 수 있어요.`;
}

/**
 * 영상 파일 선택 창의 accept. `video/*`만 두면 운영체제에 따라 .mkv·.avi에 MIME이 없어 목록에서 빠진다.
 */
export const VIDEO_ACCEPT = 'video/*,.mp4,.mov,.avi,.mkv';
