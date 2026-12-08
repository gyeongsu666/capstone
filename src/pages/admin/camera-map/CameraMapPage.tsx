import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { App, Button } from 'antd';
import { PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import {
  MapOverlay as CustomOverlayMap,
  MapPolygon as Polygon,
  MapPolyline as Polyline,
} from '@/map/primitives';
import { useQueryClient } from '@tanstack/react-query';
import { useRecalculateWalkEdges, useVideoStats } from '@/api/admin';
import { isApiError } from '@/api/client';
import { useTaskPolling } from '@/api/common';
import { useCameras, useDangerZones, useWalkEdges } from '@/api/map';
import type { CameraView, LatLngView, WalkEdgeView } from '@/api/view';
import { MapFrame } from '@/app/layout/frames';
import { PageHeader } from '@/app/layout/PageHeader';
import {
  CameraLayer,
  DangerZoneLayer,
  KakaoMap,
  LayerToggle,
  MapLegend,
  useLayerToggle,
  WalkEdgeLayer,
  type LayerOption,
} from '@/map';
import { buildClippedSectorLatLng } from '@/map/campus3d/cameraVisibility';
import { CameraPanel } from '@/pages/admin/camera-map/CameraPanel';
import { DangerZonePanel } from '@/pages/admin/camera-map/DangerZonePanel';
import { VideoStatusPanel } from '@/pages/admin/camera-map/VideoStatusPanel';
import {
  edgeDraftFullPath,
  type EdgePathDraft,
} from '@/pages/admin/camera-map/edgeDraft';
import { WalkEdgePanel } from '@/pages/admin/camera-map/WalkEdgePanel';
import { draftToPolygon, type ZoneDraft } from '@/pages/admin/camera-map/zoneDraft';
import { PRIMARY, statusColor } from '@/theme';

type LayerKey = 'camera' | 'trees' | 'danger' | 'edges';
const LAYER_OPTIONS: LayerOption<LayerKey>[] = [
  { key: 'camera', label: '카메라' },
  { key: 'trees', label: '나무' },
  { key: 'danger', label: '위험 지역' },
  { key: 'edges', label: '경로 보기' },
];

/** 카메라 패널: 닫힘 / 새 카메라 / 선택한 카메라 */
type CameraEdit = { mode: 'none' } | { mode: 'new' } | { mode: 'edit'; camera: CameraView };

/** 카메라·지도 설정: 카메라 등록·수정, 도보 경로 계산·보정, 위험 지역 (SYS01-001~003) */
export function CameraMapPage() {
  const { message } = App.useApp();
  const qc = useQueryClient();
  const { data: rawCameras = [], isPending: camerasPending } = useCameras();
  // 서버 카메라에는 영상 정보가 없어서 전체 영상 현황(R7)으로 "분석 전(회색)"과 영상 수를 채운다
  const { data: videoStats } = useVideoStats();
  const cameras = useMemo(
    () =>
      rawCameras.map((c) => {
        const s = videoStats?.byCamera[c.cameraId ?? c.id];
        return videoStats ? { ...c, analyzed: (s?.done ?? 0) > 0, videoCount: s?.total ?? 0 } : c;
      }),
    [rawCameras, videoStats],
  );

  const { data: zones = [] } = useDangerZones();
  const { data: edges = [], isPending: edgesPending } = useWalkEdges();
  const { layers, toggle } = useLayerToggle<LayerKey>({
    camera: true,
    trees: true,
    danger: true,
    edges: true,
  });

  const [cameraEdit, setCameraEdit] = useState<CameraEdit>({ mode: 'none' });
  const [picking, setPicking] = useState(false);
  const [draftLocation, setDraftLocation] = useState<LatLngView | null>(null);
  const [preview, setPreview] = useState<{ directionDeg: number; fovDeg: number } | null>(null);
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null);
  const [edgeDraft, setEdgeDraft] = useState<EdgePathDraft | null>(null);
  const [zoneDraft, setZoneDraft] = useState<ZoneDraft | null>(null);
  const [recalcTask, setRecalcTask] = useState<string | null>(null);
  const polylineHandledRef = useRef(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      // 입력칸·선택 상자·확인 창에서 누른 Esc는 그쪽을 닫는 용도라 그리던 초안을 지우지 않는다
      const target = e.target instanceof Element ? e.target : null;
      if (
        target?.closest(
          'input, textarea, select, [contenteditable="true"], [role="combobox"], .ant-popover, .ant-modal, .ant-select-dropdown',
        )
      ) {
        return;
      }
      if (edgeDraft) {
        setEdgeDraft(null);
        return;
      }
      if (picking) {
        setPicking(false);
        return;
      }
      if (selectedEdge !== null) {
        setSelectedEdge(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [edgeDraft, picking, selectedEdge]);

  const recalc = useRecalculateWalkEdges();
  const recalcQuery = useTaskPolling(recalcTask, (t) => {
    setRecalcTask(null);
    qc.invalidateQueries({ queryKey: ['map'] });
    if (t.status === 'done') message.success('도보 경로를 다시 계산했어요.');
    else message.error('도보 경로를 계산하지 못했어요.');
  });

  const codeById = useMemo(() => Object.fromEntries(cameras.map((c) => [c.id, c.code])), [cameras]);
  const locationById = useMemo(
    () => Object.fromEntries(cameras.map((c) => [c.id, c.location])),
    [cameras],
  );
  const draftEdgePath = useMemo(() => edgeDraftFullPath(edgeDraft), [edgeDraft]);
  // 처음 카메라·경로가 모두 들어왔을 때 한 번만 화면을 맞춘다.
  // 카메라 등록·이동·삭제나 경로 재계산 뒤 목록이 바뀔 때마다 다시 맞추면 작업 중인 시점이 전체 보기로 튄다.
  const [fitTo, setFitTo] = useState<LatLngView[] | undefined>(undefined);
  if (fitTo === undefined && !camerasPending && !edgesPending) {
    setFitTo([...rawCameras.map((c) => c.location), ...edges.flatMap((e) => e.path)]);
  }
  const draftPolygon = useMemo(() => draftToPolygon(zoneDraft), [zoneDraft]);
  // 고르는 순간의 값이 아니라 최신 목록의 값을 쓴다(시연용 영상을 올리면 버전·영상 정보가 바뀐다)
  const editingCamera =
    cameraEdit.mode === 'edit'
      ? (cameras.find((c) => c.id === cameraEdit.camera.id) ?? cameraEdit.camera)
      : null;
  const onPreview = useCallback((p: { directionDeg: number; fovDeg: number }) => setPreview(p), []);

  const closeCameraPanel = () => {
    setCameraEdit({ mode: 'none' });
    setPicking(false);
    setDraftLocation(null);
    setPreview(null);
  };

  const onMapClick = (pos: LatLngView) => {
    if (edgeDraft) {
      setEdgeDraft({ ...edgeDraft, waypoints: [...edgeDraft.waypoints, pos] });
      return;
    }
    if (zoneDraft) {
      setZoneDraft(
        zoneDraft.shape === 'polygon'
          ? { ...zoneDraft, points: [...zoneDraft.points, pos] }
          : { ...zoneDraft, center: pos },
      );
      return;
    }
    if (picking) {
      setDraftLocation(pos);
      return;
    }
    if (polylineHandledRef.current) {
      polylineHandledRef.current = false;
      return;
    }
    if (selectedEdge !== null) {
      setSelectedEdge(null);
    }
  };

  // 등록·수정 중인 카메라 위치(촬영 방향 미리보기 — ⑤ 광선 클리핑 메모이제이션)
  const previewLocation = draftLocation ?? editingCamera?.location ?? null;
  const previewSectorPath = useMemo(
    () =>
      cameraEdit.mode !== 'none' && previewLocation && preview
        ? buildClippedSectorLatLng(previewLocation, preview.directionDeg, preview.fovDeg)
        : null,
    [cameraEdit.mode, previewLocation, preview],
  );
  const recalcRunning = !!recalcTask;
  const fixedCount = cameras.filter((c) => c.source === 'fixed').length;

  return (
    <>
      <PageHeader
        title="카메라·지도 설정"
        summary={`카메라 ${fixedCount}대 · 경로 ${edges.length}쌍 · 위험 지역 ${zones.length}곳`}
        extra={
          <>
            <Button
              icon={<ReloadOutlined />}
              loading={recalcRunning || recalc.isPending}
              onClick={() =>
                recalc.mutate(undefined, {
                  onSuccess: (r) => setRecalcTask(r.task_id),
                  onError: (e) =>
                    message.error(isApiError(e) ? e.detail : '다시 계산하지 못했어요.'),
                })
              }
            >
              {recalcRunning
                ? `계산 중 ${recalcQuery.data?.progress ?? 0}%`
                : '도보 경로 다시 계산'}
            </Button>
            <Button
              type="primary"
              icon={<PlusOutlined />}
              onClick={() => {
                setEdgeDraft(null);
                setZoneDraft(null);
                setCameraEdit({ mode: 'new' });
                setDraftLocation(null);
                setPicking(true);
              }}
            >
              카메라 추가
            </Button>
          </>
        }
      />
      <MapFrame
        map={
          <KakaoMap
            fitTo={fitTo}
            campusToolCameras={cameras}
            cursor={picking || zoneDraft || edgeDraft ? 'crosshair' : 'grab'}
            showTrees={layers.trees}
            onClick={onMapClick}
            topLeft={<LayerToggle options={LAYER_OPTIONS} value={layers} onToggle={toggle} />}
            bottomLeft={
              picking || zoneDraft || edgeDraft ? (
                <span
                  style={{
                    padding: '4px 10px',
                    background: PRIMARY,
                    color: '#fff',
                    borderRadius: 4,
                    fontSize: 13,
                  }}
                >
                  {edgeDraft
                    ? '지도를 눌러 도보 경로 경유점을 찍으세요'
                    : zoneDraft
                      ? '지도를 눌러 위험 지역을 그리세요'
                      : draftLocation
                        ? '지도를 다시 눌러 위치를 미세 조정하세요 (완료: 위치 확정 또는 등록 · Esc)'
                        : '지도를 눌러 카메라 위치를 찍으세요'}
                </span>
              ) : (
                <MapLegend
                  items={[
                    ...(layers.camera ? (['camera', 'cameraNotAnalyzed', 'sector'] as const) : []),
                    ...(layers.edges ? (['walkEdge', 'detour'] as const) : []),
                    ...(layers.danger ? (['danger'] as const) : []),
                  ]}
                />
              )
            }
          >
            {layers.danger && <DangerZoneLayer zones={zones} />}
            {layers.edges && (
              <WalkEdgeLayer
                edges={edges}
                cameraCodeById={codeById}
                selectedEdgeId={selectedEdge}
                onSelect={(e: WalkEdgeView) => {
                  if (picking || zoneDraft || edgeDraft) return;
                  polylineHandledRef.current = true;
                  queueMicrotask(() => {
                    polylineHandledRef.current = false;
                  });
                  setSelectedEdge((prev) => (prev === e.id ? null : e.id));
                }}
              />
            )}
            {layers.camera && (
              <CameraLayer
                cameras={cameras}
                selectedCameraId={editingCamera?.id}
                onSelect={(c) => {
                  if (picking || zoneDraft || edgeDraft) return;
                  setCameraEdit({ mode: 'edit', camera: c });
                  setDraftLocation(null);
                }}
              />
            )}
            {previewSectorPath && (
              <Polygon
                path={previewSectorPath}
                strokeWeight={1.5}
                strokeColor={PRIMARY}
                strokeOpacity={0.85}
                fillColor={PRIMARY}
                fillOpacity={0.36}
                zIndex={8}
                alwaysOnTop
              />
            )}
            {cameraEdit.mode !== 'none' && draftLocation && (
              <CustomOverlayMap position={draftLocation} zIndex={60}>
                <span
                  style={{
                    display: 'block',
                    width: 16,
                    height: 16,
                    borderRadius: '50%',
                    background: PRIMARY,
                    border: '3px solid #fff',
                    boxShadow: `0 0 0 2px ${PRIMARY}`,
                  }}
                />
              </CustomOverlayMap>
            )}
            {draftPolygon.length >= 3 && (
              <Polygon
                path={draftPolygon}
                strokeWeight={2}
                strokeColor={statusColor.danger}
                strokeStyle="dash"
                fillColor={statusColor.danger}
                fillOpacity={0.15}
                zIndex={9}
              />
            )}
            {zoneDraft?.shape === 'polygon' && zoneDraft.points.length === 2 && (
              <Polyline path={zoneDraft.points} strokeColor={statusColor.danger} strokeWeight={2} />
            )}
            {zoneDraft?.shape === 'polygon' &&
              zoneDraft.points.map((p, i) => (
                <CustomOverlayMap key={i} position={p} zIndex={61}>
                  <span
                    style={{
                      display: 'block',
                      width: 10,
                      height: 10,
                      borderRadius: '50%',
                      background: '#fff',
                      border: `2px solid ${statusColor.danger}`,
                    }}
                  />
                </CustomOverlayMap>
              ))}
            {draftEdgePath.length >= 2 && (
              <Polyline
                path={draftEdgePath}
                strokeColor="#1677ff"
                strokeWeight={5}
                strokeStyle="dash"
                strokeOpacity={0.98}
                variant="draft"
                zIndex={10}
              />
            )}
            {edgeDraft?.waypoints.map((p, i) => (
              <CustomOverlayMap key={`wp-${i}`} position={p} zIndex={62}>
                <span
                  style={{
                    display: 'grid',
                    placeItems: 'center',
                    width: 18,
                    height: 18,
                    borderRadius: '50%',
                    background: '#1677ff',
                    color: '#fff',
                    fontSize: 11,
                    fontWeight: 700,
                    border: '2px solid #fff',
                    boxShadow: '0 1px 3px rgba(0,0,0,0.35)',
                  }}
                >
                  {i + 1}
                </span>
              </CustomOverlayMap>
            ))}
          </KakaoMap>
        }
        panel={
          <>
            {cameraEdit.mode !== 'none' && (
              <CameraPanel
                key={editingCamera?.id ?? 'new'}
                camera={editingCamera}
                draftLocation={draftLocation}
                picking={picking}
                onPickLocation={() => setPicking((p) => !p)}
                onDone={closeCameraPanel}
                onPreview={onPreview}
              />
            )}
            <WalkEdgePanel
              edges={edges}
              codeById={codeById}
              locationById={locationById}
              selectedId={selectedEdge}
              onSelect={(e) => setSelectedEdge(e.id)}
              onClearSelection={() => setSelectedEdge(null)}
              edgeDraft={edgeDraft}
              onEdgeDraftChange={(d) => {
                if (d) {
                  closeCameraPanel();
                  setZoneDraft(null);
                }
                setEdgeDraft(d);
              }}
            />
            <DangerZonePanel
              zones={zones}
              draft={zoneDraft}
              onDraftChange={(d) => {
                if (d) {
                  closeCameraPanel();
                  setEdgeDraft(null);
                }
                setZoneDraft(d);
              }}
              draftPolygon={draftPolygon}
            />
            <VideoStatusPanel />
          </>
        }
      />
    </>
  );
}
