import type { LatLngView } from '@/api/view';

/** ① 전체 꼭짓점을 FNV-1a 32비트로 해싱해 화각(fov)·다각형 미세 변경을 누락 없이 감지한다. */
export function ringKey(ring: LatLngView[]): string {
  const n = ring.length;
  if (n === 0) return '';
  let h = 0x811c9dc5;
  for (let i = 0; i < n; i++) {
    const lat = Math.round(ring[i].lat * 1e6);
    const lng = Math.round(ring[i].lng * 1e6);
    h = Math.imul(h ^ (lat & 0xffff), 0x01000193);
    h = Math.imul(h ^ ((lat >>> 16) & 0xffff), 0x01000193);
    h = Math.imul(h ^ (lng & 0xffff), 0x01000193);
    h = Math.imul(h ^ ((lng >>> 16) & 0xffff), 0x01000193);
  }
  return `${n}:${(h >>> 0).toString(36)}`;
}

export function polygonPathKey(path: LatLngView[] | LatLngView[][]): string {
  if (!path.length) return '';
  if (Array.isArray(path[0])) {
    return (path as LatLngView[][]).map(ringKey).join(';');
  }
  return ringKey(path as LatLngView[]);
}
