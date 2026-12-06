import type { LatLngView, WalkEdgeView } from '@/api/view';

export interface EdgePathDraft {
  edge: WalkEdgeView;
  from: LatLngView;
  to: LatLngView;
  waypoints: LatLngView[];
}

export function edgeDraftFullPath(draft: EdgePathDraft | null): LatLngView[] {
  if (!draft) return [];
  return [draft.from, ...draft.waypoints, draft.to];
}
