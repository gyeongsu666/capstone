import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Button, Tooltip } from 'antd';
import {
  CompassOutlined,
  HomeOutlined,
  MinusOutlined,
  PlusOutlined,
  QuestionCircleOutlined,
  TagOutlined,
} from '@ant-design/icons';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { CameraView, LatLngView } from '@/api/view';
import { buildings, colors, type Category } from '@/map/campus3d/campus-data';
import { surveyGeometry } from '@/map/campus3d/campus-geometry';
import { latLngToScene, sceneToLatLng } from '@/map/campus3d/campusGeo';
import { isOccludedByBuildings, snapOutsideBuilding } from '@/map/campus3d/cameraVisibility';
import {
  acquireCampusStaticAssets,
  BUILDING_BY_ID,
  releaseCampusStaticAssets,
} from '@/map/campus3d/campusStaticCache';
import { build3DRouteGroup, routeGeometryKey, update3DRouteStyle } from '@/map/campus3d/routeMesh';
import {
  MapEngineProvider,
  type Campus3DContextValue,
  type MapPolygonProps,
  type MapPolylineProps,
  type OverlayRegistration,
} from '@/map/primitives';

import { CampusPlaceSearch, PlanDistanceTool, type MeasureClick } from './CampusMapTools';
import './campusTools.css';

interface CachedOverlay extends OverlayRegistration {
  sx: number;
  sz: number;
  occX: number;
  occZ: number;
  lastVisible: boolean;
  lastTransform: string;
}

interface ClickablePolylineEntry {
  id: string;
  pts: { x: number; z: number }[];
  onClick: () => void;
}

interface Campus3DMapProps {
  campusToolCameras?: CameraView[];
  children?: ReactNode;
  center?: LatLngView;
  fitTo?: LatLngView[];
  topView: boolean;
  showTrees?: boolean;
  cursor?: 'grab' | 'crosshair';
  onClick?: (pos: LatLngView) => void;
}

function disposeDynamicObject(obj: THREE.Object3D) {
  obj.traverse((child) => {
    if (child instanceof THREE.Mesh || child instanceof THREE.Line) {
      child.geometry.dispose();
      const mats = Array.isArray(child.material) ? child.material : [child.material];
      mats.forEach((m) => m.dispose());
    }
  });
}

function isNestedRings(path: LatLngView[] | LatLngView[][]): path is LatLngView[][] {
  return Array.isArray(path[0]);
}

function buildPolygonGroup(spec: MapPolygonProps): THREE.Group {
  const group = new THREE.Group();
  const zIdx = spec.zIndex ?? 1;
  const y = 0.8 + zIdx * 0.15;
  const rings: LatLngView[][] = isNestedRings(spec.path) ? spec.path : [spec.path];
  const outer = rings[0];
  if (!outer || outer.length < 3) return group;

  const shape = new THREE.Shape();
  outer.forEach((p, idx) => {
    const pt = latLngToScene(p);
    if (idx === 0) shape.moveTo(pt.x, -pt.z);
    else shape.lineTo(pt.x, -pt.z);
  });
  shape.closePath();

  for (let h = 1; h < rings.length; h++) {
    const ring = rings[h];
    if (ring.length < 3) continue;
    const hole = new THREE.Path();
    ring.forEach((p, idx) => {
      const pt = latLngToScene(p);
      if (idx === 0) hole.moveTo(pt.x, -pt.z);
      else hole.lineTo(pt.x, -pt.z);
    });
    hole.closePath();
    shape.holes.push(hole);
  }

  const fillOpacity = spec.fillOpacity ?? 0.25;
  const onTop = Boolean(spec.alwaysOnTop);
  if (spec.fillColor && fillOpacity > 0) {
    const geom = new THREE.ShapeGeometry(shape);
    geom.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      color: spec.fillColor,
      transparent: true,
      opacity: fillOpacity,
      side: THREE.DoubleSide,
      depthWrite: false,
      depthTest: !onTop,
    });
    const mesh = new THREE.Mesh(geom, mat);
    mesh.position.y = onTop ? 1.6 : y;
    mesh.renderOrder = onTop ? 32 + zIdx : 10 + zIdx;
    group.add(mesh);
  }

  const strokeWeight = spec.strokeWeight ?? 0;
  const strokeOpacity = spec.strokeOpacity ?? 0.9;
  if (strokeWeight > 0 && spec.strokeColor && strokeOpacity > 0) {
    const pts = outer.map((p) => {
      const s = latLngToScene(p);
      return new THREE.Vector3(s.x, onTop ? 1.68 : y + 0.08, s.z);
    });
    if (pts.length >= 2) {
      pts.push(pts[0].clone());
      const lineGeom = new THREE.BufferGeometry().setFromPoints(pts);
      const dashed = spec.strokeStyle && spec.strokeStyle !== 'solid';
      const mat = dashed
        ? new THREE.LineDashedMaterial({
            color: spec.strokeColor,
            transparent: strokeOpacity < 1,
            opacity: strokeOpacity,
            dashSize: 4.5,
            gapSize: 3.0,
            depthWrite: false,
            depthTest: !onTop,
          })
        : new THREE.LineBasicMaterial({
            color: spec.strokeColor,
            transparent: strokeOpacity < 1,
            opacity: strokeOpacity,
            depthWrite: false,
            depthTest: !onTop,
          });
      const line = new THREE.Line(lineGeom, mat);
      if (dashed) line.computeLineDistances();
      line.renderOrder = onTop ? 33 + zIdx : 15 + zIdx;
      group.add(line);
    }
  }

  return group;
}

const PAN_BOUNDS = (() => {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const [x, z] of surveyGeometry.boundary) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  const pad = 80;
  return {
    minX: minX + pad,
    maxX: maxX - pad,
    minZ: minZ + pad,
    maxZ: maxZ - pad,
  };
})();

/** 캠퍼스 대지용 은은한 자연 잔디·지형 미세 질감 텍스처(256x256 타일, 외부 이미지 불필요) */
function createGroundTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#cfdcc0';
  ctx.fillRect(0, 0, size, size);

  let s = 9137;
  const next = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
  // 부드러운 잔디·토양 톤 변화 패치
  for (let i = 0; i < 420; i++) {
    const x = next() * size;
    const y = next() * size;
    const r = 4 + next() * 14;
    ctx.fillStyle = next() > 0.5 ? 'rgba(164, 186, 142, 0.16)' : 'rgba(222, 232, 206, 0.18)';
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  // 아주 옅은 건축 도면 격자감(48m 타일 단위)
  ctx.strokeStyle = 'rgba(130, 152, 114, 0.10)';
  ctx.lineWidth = 1;
  ctx.strokeRect(0.5, 0.5, size - 1, size - 1);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function pointToSegmentDistSq(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): number {
  const dx = bx - ax;
  const dz = bz - az;
  const len2 = dx * dx + dz * dz;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / len2));
  const qx = ax + t * dx;
  const qz = az + t * dz;
  return (px - qx) * (px - qx) + (pz - qz) * (pz - qz);
}

export function Campus3DMap({
  children,
  center,
  fitTo,
  topView,
  showTrees = true,
  campusToolCameras,
  cursor = 'grab',
  onClick,
}: Campus3DMapProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [overlayContainer, setOverlayContainer] = useState<HTMLDivElement | null>(null);
  const [failed, setFailed] = useState(false);
  const [contextLost, setContextLost] = useState(false);
  const [mountNonce, setMountNonce] = useState(0);
  const [showBuildingLabels, setShowBuildingLabels] = useState(true);

  const northRef = useRef<HTMLSpanElement>(null);
  const scaleRef = useRef<HTMLSpanElement>(null);
  const measureClickRef = useRef<MeasureClick>(null);
  const onClickRef = useRef(onClick);
  const topViewRef = useRef(topView);
  const showTreesRef = useRef(showTrees);
  const showLabelsRef = useRef(showBuildingLabels);
  const cursorRef = useRef<'grab' | 'crosshair'>(cursor);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const treeGroupRef = useRef<THREE.Group | null>(null);
  const isDraggingRef = useRef(false);

  const sceneActionsRef = useRef<{
    fitPoints: (pts: LatLngView[], top: boolean, immediate?: boolean) => void;
    setTopView: (top: boolean) => void;
    zoom: (factor: number) => void;
    reset: () => void;
    faceNorth: () => void;
    focusPlace: (point: LatLngView) => void;
    invalidate: () => void;
  } | null>(null);

  useEffect(() => {
    onClickRef.current = onClick;
  }, [onClick]);

  useEffect(() => {
    topViewRef.current = topView;
  }, [topView]);

  useEffect(() => {
    cursorRef.current = cursor;
    if (!isDraggingRef.current && canvasRef.current) {
      canvasRef.current.style.cursor = cursor;
    }
  }, [cursor]);

  // Dynamic overlay registries
  const polygonSpecsRef = useRef(new Map<string, MapPolygonProps>());
  const polygonObjsRef = useRef(new Map<string, THREE.Group>());
  const polylineSpecsRef = useRef(new Map<string, MapPolylineProps>());
  const polylineObjsRef = useRef(new Map<string, THREE.Group>());
  const polylineGeomKeyRef = useRef(new Map<string, string>());
  const polylinePtsRef = useRef(new Map<string, { x: number; z: number }[]>());
  const clickablePolylinesRef = useRef(new Map<string, ClickablePolylineEntry>());
  const overlaysRef = useRef(new Map<string, CachedOverlay>());
  const dynamicGroupRef = useRef<THREE.Group | null>(null);

  const syncPolygon = useCallback((id: string) => {
    const group = dynamicGroupRef.current;
    if (!group) return;
    const prev = polygonObjsRef.current.get(id);
    if (prev) {
      group.remove(prev);
      disposeDynamicObject(prev);
      polygonObjsRef.current.delete(id);
    }
    const spec = polygonSpecsRef.current.get(id);
    if (spec) {
      const obj = buildPolygonGroup(spec);
      group.add(obj);
      polygonObjsRef.current.set(id, obj);
    }
    sceneActionsRef.current?.invalidate();
  }, []);

  const syncPolyline = useCallback((id: string) => {
    const group = dynamicGroupRef.current;
    if (!group) return;
    const prev = polylineObjsRef.current.get(id);
    const spec = polylineSpecsRef.current.get(id);

    // ⑤ 경로·종류·높이가 같고 색상/투명도 등 스타일만 바뀌었으면 기존 메쉬 머티리얼만 갱신
    if (prev && spec) {
      const nextGeomKey = routeGeometryKey(spec);
      if (polylineGeomKeyRef.current.get(id) === nextGeomKey) {
        update3DRouteStyle(prev, spec);
        clickablePolylinesRef.current.delete(id);
        const cachedPts = polylinePtsRef.current.get(id);
        if (spec.onClick && cachedPts && cachedPts.length >= 2) {
          clickablePolylinesRef.current.set(id, { id, pts: cachedPts, onClick: spec.onClick });
        }
        sceneActionsRef.current?.invalidate();
        return;
      }
    }

    if (prev) {
      group.remove(prev);
      disposeDynamicObject(prev);
      polylineObjsRef.current.delete(id);
      polylineGeomKeyRef.current.delete(id);
      polylinePtsRef.current.delete(id);
    }
    clickablePolylinesRef.current.delete(id);
    if (spec) {
      const { group: obj, scenePts } = build3DRouteGroup(spec);
      group.add(obj);
      polylineObjsRef.current.set(id, obj);
      polylineGeomKeyRef.current.set(id, routeGeometryKey(spec));
      polylinePtsRef.current.set(id, scenePts);
      if (spec.onClick && scenePts.length >= 2) {
        clickablePolylinesRef.current.set(id, { id, pts: scenePts, onClick: spec.onClick });
      }
    }
    sceneActionsRef.current?.invalidate();
  }, []);

  const ctxValue = useMemo<Campus3DContextValue>(
    () => ({
      engine: 'campus3d',
      overlayContainer,
      upsertPolygon: (id, spec) => {
        polygonSpecsRef.current.set(id, spec);
        syncPolygon(id);
      },
      removePolygon: (id) => {
        polygonSpecsRef.current.delete(id);
        syncPolygon(id);
      },
      upsertPolyline: (id, spec) => {
        polylineSpecsRef.current.set(id, spec);
        syncPolyline(id);
      },
      removePolyline: (id) => {
        polylineSpecsRef.current.delete(id);
        syncPolyline(id);
      },
      upsertOverlay: (reg) => {
        const pt = latLngToScene(reg.position);
        const occ = reg.occludeByBuildings ? snapOutsideBuilding(pt.x, pt.z, 1.2) : pt;
        const prev = overlaysRef.current.get(reg.id);
        // ③ 실제 DOM 표시 상태를 유지해 새 위치가 화면 밖·가림일 때 잔상이 남지 않게 한다
        const currentlyVisible = reg.el.style.display !== 'none';
        overlaysRef.current.set(reg.id, {
          ...reg,
          sx: pt.x,
          sz: pt.z,
          occX: occ.x,
          occZ: occ.z,
          lastVisible: currentlyVisible,
          lastTransform: prev && prev.el === reg.el ? prev.lastTransform : '',
        });
        sceneActionsRef.current?.invalidate();
      },
      removeOverlay: (id) => {
        overlaysRef.current.delete(id);
        sceneActionsRef.current?.invalidate();
      },
    }),
    [overlayContainer, syncPolygon, syncPolyline],
  );

  // Initialize Three.js MNU 3D Campus scene using cached static campus geometries (instant mount)
  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: false,
        powerPreference: 'high-performance',
      });
    } catch {
      queueMicrotask(() => setFailed(true));
      return;
    }

    const polyObjs = polygonObjsRef.current;
    const lineObjs = polylineObjsRef.current;
    const lineGeomKeys = polylineGeomKeyRef.current;
    const linePts = polylinePtsRef.current;
    const clickLines = clickablePolylinesRef.current;

    renderer.setPixelRatio(1);
    renderer.shadowMap.enabled = false;
    renderer.setClearColor('#e6ece1');
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    canvasRef.current = renderer.domElement;
    el.prepend(renderer.domElement);

    const scene = new THREE.Scene();
    scene.fog = new THREE.Fog('#e6ece1', 1100, 2500);

    const camera = new THREE.PerspectiveCamera(40, 1, 2, 4800);
    if (topViewRef.current) {
      camera.position.set(-20.0, 860, -20.0);
    } else {
      camera.position.set(50, 450, 420);
    }

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(-20, 0, -20);
    controls.enableDamping = false;
    controls.enablePan = true;
    controls.screenSpacePanning = false;
    controls.panSpeed = 1.25;
    controls.rotateSpeed = 0.75;
    controls.zoomSpeed = 1.1;
    controls.mouseButtons = {
      LEFT: THREE.MOUSE.PAN,
      MIDDLE: THREE.MOUSE.DOLLY,
      RIGHT: THREE.MOUSE.ROTATE,
    };
    controls.minDistance = 45;
    controls.maxDistance = 1450;
    controls.maxPolarAngle = Math.PI / 2.12;
    renderer.domElement.style.cursor = cursorRef.current;

    const clampCameraTarget = () => {
      const clampedX = Math.max(PAN_BOUNDS.minX, Math.min(PAN_BOUNDS.maxX, controls.target.x));
      const clampedZ = Math.max(PAN_BOUNDS.minZ, Math.min(PAN_BOUNDS.maxZ, controls.target.z));
      const dx = clampedX - controls.target.x;
      const dz = clampedZ - controls.target.z;
      if (dx !== 0 || dz !== 0) {
        controls.target.x = clampedX;
        controls.target.z = clampedZ;
        camera.position.x += dx;
        camera.position.z += dz;
      }
    };

    scene.add(new THREE.HemisphereLight('#ffffff', '#94a682', 1.65));
    const sun = new THREE.DirectionalLight('#fff7e8', 1.55);
    sun.position.set(-450, 900, 420);
    scene.add(sun);

    const localMaterials: THREE.Material[] = [];
    const localGeometries: THREE.BufferGeometry[] = [];
    const localTextures: THREE.Texture[] = [];
    const lambert = (c: string, doubleSide = false) => {
      const m = new THREE.MeshLambertMaterial({
        color: c,
        side: doubleSide ? THREE.DoubleSide : THREE.FrontSide,
      });
      localMaterials.push(m);
      return m;
    };
    const lineMat = (c: string, opacity = 1) => {
      const m = new THREE.LineBasicMaterial({ color: c, transparent: opacity < 1, opacity });
      localMaterials.push(m);
      return m;
    };

    const assets = acquireCampusStaticAssets();

    // 주변 외곽 지면(안개와 자연스럽게 어우러지는 연세이지 톤)
    const bgGeom = new THREE.PlaneGeometry(8000, 8000);
    localGeometries.push(bgGeom);
    const background = new THREE.Mesh(bgGeom, lambert('#e6ece1'));
    background.rotation.x = -Math.PI / 2;
    background.position.y = -10.5;
    scene.add(background);

    // 캠퍼스 대지 & 외곽 경계 (depth=10 → y=-10에 놓아 상면이 y=0.0, 미세 잔디·도면 질감 적용)
    const groundTex = createGroundTexture();
    if (groundTex) localTextures.push(groundTex);
    const baseTopMat = new THREE.MeshLambertMaterial({
      color: groundTex ? '#ffffff' : '#cfdcc0',
      map: groundTex,
    });
    localMaterials.push(baseTopMat);
    const base = new THREE.Mesh(assets.baseGeometry, [baseTopMat, lambert('#aec09a')]);
    base.position.y = -10.0;
    scene.add(base);
    scene.add(new THREE.LineLoop(assets.borderGeometry, lineMat('#8ca47e', 0.65)));

    // 수치지도 산림·녹지·등고선·옹벽·담장·수계·광장/주차장·운동장·도로 (모두 1:1 실측 미터)
    if (assets.forestGreensGeometry) {
      scene.add(new THREE.Mesh(assets.forestGreensGeometry, lambert('#a6bf8f', true)));
    }
    if (assets.lawnGreensGeometry) {
      scene.add(new THREE.Mesh(assets.lawnGreensGeometry, lambert('#bdd2a3', true)));
    }
    if (assets.contoursGeometry) {
      scene.add(new THREE.LineSegments(assets.contoursGeometry, lineMat('#7d966c', 0.36)));
    }
    if (assets.indexContoursGeometry) {
      scene.add(new THREE.LineSegments(assets.indexContoursGeometry, lineMat('#5b764c', 0.58)));
    }
    if (assets.slopesGeometry) {
      scene.add(new THREE.Mesh(assets.slopesGeometry, lambert('#bbb7a8')));
    }
    if (assets.fencesGeometry) {
      scene.add(new THREE.Mesh(assets.fencesGeometry, lambert('#9aa296')));
    }
    if (assets.waterGeometry) {
      scene.add(new THREE.Mesh(assets.waterGeometry, lambert('#78aec7', true)));
    }
    if (assets.waterShoreGeometry) {
      scene.add(new THREE.LineSegments(assets.waterShoreGeometry, lineMat('#b5ccbe', 0.75)));
    }
    if (assets.roadPolygonsGeometry) {
      scene.add(new THREE.Mesh(assets.roadPolygonsGeometry, lambert('#e6e4db', true)));
    }
    if (assets.plazasGeometry) {
      scene.add(new THREE.Mesh(assets.plazasGeometry, lambert('#dcd8ca', true)));
    }
    if (assets.plazaOutlineGeometry) {
      scene.add(new THREE.LineSegments(assets.plazaOutlineGeometry, lineMat('#a4a092', 0.48)));
    }
    if (assets.stadiumTrackGeometry) {
      scene.add(new THREE.Mesh(assets.stadiumTrackGeometry, lambert('#c88d6e', true)));
    }
    if (assets.roadRibbonGeometry) {
      scene.add(new THREE.Mesh(assets.roadRibbonGeometry, lambert('#f1efe6', true)));
    }
    if (assets.sportsGeometry) {
      scene.add(new THREE.Mesh(assets.sportsGeometry, lambert('#87ae7a', true)));
    }
    if (assets.sportsOutlineGeometry) {
      scene.add(new THREE.LineSegments(assets.sportsOutlineGeometry, lineMat('#f2f5ef', 0.78)));
    }
    if (assets.centerlineGeometry) {
      scene.add(new THREE.LineSegments(assets.centerlineGeometry, lineMat('#d6d3c4', 0.65)));
    }
    if (assets.surveyRoadGeometry) {
      scene.add(new THREE.LineSegments(assets.surveyRoadGeometry, lineMat('#8a9585', 0.55)));
    }

    // 나무 (2 InstancedMeshes, 실측 수목 + 산림·녹지 숲 + 가로수 + 교내 조경수)
    const crownGeom = new THREE.IcosahedronGeometry(1.4, 0);
    const trunkGeom = new THREE.CylinderGeometry(0.18, 0.28, 2.0, 4);
    localGeometries.push(crownGeom, trunkGeom);
    const crowns = new THREE.InstancedMesh(crownGeom, lambert('#8ca675'), assets.trees.length);
    const trunks = new THREE.InstancedMesh(trunkGeom, lambert('#8f7d68'), assets.trees.length);
    const dummy = new THREE.Object3D();
    assets.trees.forEach((tr, i) => {
      crowns.setColorAt(i, new THREE.Color().setHSL(tr.hue, tr.sat, tr.lit));
      dummy.rotation.set(0, tr.rot, 0);
      dummy.position.set(tr.x, (1.55 + tr.heightRatio * 0.85) * tr.size, tr.z);
      dummy.scale.set(tr.size, tr.heightRatio * tr.size, tr.size);
      dummy.updateMatrix();
      crowns.setMatrixAt(i, dummy.matrix);
      dummy.position.set(tr.x, 1.0 * tr.size, tr.z);
      dummy.scale.set(tr.size, tr.size, tr.size);
      dummy.updateMatrix();
      trunks.setMatrixAt(i, dummy.matrix);
    });
    const treeGroup = new THREE.Group();
    treeGroup.add(crowns, trunks);
    treeGroup.visible = showTreesRef.current;
    treeGroupRef.current = treeGroup;
    scene.add(treeGroup);

    // 실측 교내 가로등·기반시설(1 InstancedMesh)
    if (assets.lightPoles.length > 0) {
      const poleGeom = new THREE.CylinderGeometry(0.14, 0.22, 4.8, 4);
      localGeometries.push(poleGeom);
      const poles = new THREE.InstancedMesh(poleGeom, lambert('#667067'), assets.lightPoles.length);
      assets.lightPoles.forEach((lp, i) => {
        dummy.rotation.set(0, 0, 0);
        dummy.position.set(lp.x, 2.65, lp.z);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        poles.setMatrixAt(i, dummy.matrix);
      });
      scene.add(poles);
    }

    // 건물 접지 그림자 스커트(부드러운 건축 모형 입체감, 1 draw call)
    if (assets.buildingShadowGeometry) {
      const shadowMat = new THREE.MeshBasicMaterial({
        color: '#2b382e',
        transparent: true,
        opacity: 0.16,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      localMaterials.push(shadowMat);
      const shadowMesh = new THREE.Mesh(assets.buildingShadowGeometry, shadowMat);
      shadowMesh.renderOrder = 3;
      scene.add(shadowMesh);
    }

    // 건물 466동 (캠퍼스 건물 = 카테고리별 색상, 주변 민가/원룸 = 은은한 연회색)
    const buildingMeshes: THREE.Mesh[] = [];
    const addBuildingMesh = (geom: THREE.BufferGeometry | null | undefined, mat: THREE.Material) => {
      if (!geom) return;
      const mesh = new THREE.Mesh(geom, mat);
      scene.add(mesh);
      buildingMeshes.push(mesh);
    };
    addBuildingMesh(assets.roofGeometry, lambert('#f1f0e8'));
    (Object.keys(assets.wallGeometries) as Category[]).forEach((cat) => {
      addBuildingMesh(assets.wallGeometries[cat], lambert(colors[cat]));
    });
    addBuildingMesh(assets.surroundingRoofGeometry, lambert('#e6e6e2'));
    addBuildingMesh(assets.surroundingWallGeometry, lambert('#d3d5cf'));
    if (assets.buildingEdgeGeometry) {
      scene.add(new THREE.LineSegments(assets.buildingEdgeGeometry, lineMat('#5c7068', 0.28)));
    }
    // ⑧ 연결통로·캐노피·필로티(B0014116): 벽 없이 지면 위 반투명 지붕으로 표현
    if (assets.passageCanopyGeometry) {
      const canopyMat = new THREE.MeshLambertMaterial({
        color: '#b8c4cc',
        transparent: true,
        opacity: 0.48,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      localMaterials.push(canopyMat);
      const canopyMesh = new THREE.Mesh(assets.passageCanopyGeometry, canopyMat);
      canopyMesh.renderOrder = 6;
      scene.add(canopyMesh);
    }
    if (assets.passageOutlineGeometry) {
      scene.add(new THREE.LineSegments(assets.passageOutlineGeometry, lineMat('#8a99a4', 0.55)));
    }
    if (assets.roofBoxes.length > 0) {
      const rbGeom = new THREE.BoxGeometry(1, 1.6, 1);
      localGeometries.push(rbGeom);
      const instRoof = new THREE.InstancedMesh(rbGeom, lambert('#c8cdc0'), assets.roofBoxes.length);
      assets.roofBoxes.forEach((rb, i) => {
        dummy.rotation.set(0, 0, 0);
        dummy.position.set(rb.x, rb.y, rb.z);
        dummy.scale.set(rb.w, 1, rb.d);
        dummy.updateMatrix();
        instRoof.setMatrixAt(i, dummy.matrix);
      });
      scene.add(instRoof);
    }

    // Dynamic LEFT layers group (polygons + 3D elevated routes)
    const dynamicGroup = new THREE.Group();
    scene.add(dynamicGroup);
    dynamicGroupRef.current = dynamicGroup;

    // Demand-driven render loop
    let goal: { camera: THREE.Vector3; target: THREE.Vector3 } | null = null;
    let rafId = 0;
    let prevTime = performance.now();
    const viewport = { w: el.clientWidth || 1, h: el.clientHeight || 1 };

    const buildingLabels = Array.from(el.querySelectorAll<HTMLSpanElement>('[data-bldg-label]'))
      .map((node) => {
        const b = node.dataset.bldgLabel ? BUILDING_BY_ID.get(node.dataset.bldgLabel) : undefined;
        return b ? { node, b, lastVisible: false, lastTransform: '' } : null;
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    const projVec = new THREE.Vector3();

    const renderFrame = (now: number) => {
      rafId = 0;
      const dt = Math.min((now - prevTime) / 1000, 0.05);
      prevTime = now;

      let keepRunning = false;
      if (goal) {
        const t = 1 - Math.exp(-dt * 12);
        camera.position.lerp(goal.camera, t);
        controls.target.lerp(goal.target, t);
        if (camera.position.distanceTo(goal.camera) < 1.2 && controls.target.distanceTo(goal.target) < 1.2) {
          camera.position.copy(goal.camera);
          controls.target.copy(goal.target);
          goal = null;
        } else {
          keepRunning = true;
        }
        controls.update();
      }

      renderer.render(scene, camera);
      if (northRef.current) {
        northRef.current.style.transform = `rotate(${controls.getAzimuthalAngle()}rad)`;
      }
      if (scaleRef.current) {
        // 화면 중앙에서 지면과 만나는 깊이로 수평 픽셀 한 칸의 거리를 구한다.
        const depth = (camera.position.y - 0.5) / Math.cos(controls.getPolarAngle());
        const metersPerPixel = 2 * depth * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) / viewport.h;
        if (metersPerPixel > 0) {
          const limit = metersPerPixel * 90;
          const unit = 10 ** Math.floor(Math.log10(limit));
          const meters = unit * (limit >= 5 * unit ? 5 : limit >= 2 * unit ? 2 : 1);
          scaleRef.current.style.width = `${meters / metersPerPixel}px`;
          scaleRef.current.textContent = `${meters} m`;
        }
      }

      const w = viewport.w;
      const h = viewport.h;
      const camDist = camera.position.distanceTo(controls.target);

      const showLabels = showLabelsRef.current;
      for (let i = 0; i < buildingLabels.length; i++) {
        const item = buildingLabels[i];
        const b = item.b;
        const visible = showLabels && (Boolean(b.landmark) || camDist < 750);
        if (!visible) {
          if (item.lastVisible) {
            item.node.style.display = 'none';
            item.lastVisible = false;
          }
          continue;
        }
        projVec.set(b.labelX ?? b.x, b.h + 4.5, b.labelZ ?? b.z).project(camera);
        const onScreen = projVec.z < 1 && Math.abs(projVec.x) <= 0.98 && Math.abs(projVec.y) <= 0.96;
        if (!onScreen) {
          if (item.lastVisible) {
            item.node.style.display = 'none';
            item.lastVisible = false;
          }
          continue;
        }
        const sx = Math.round((projVec.x * 0.5 + 0.5) * w);
        const sy = Math.round((-projVec.y * 0.5 + 0.5) * h);
        const tf = `translate(-50%,-100%) translate(${sx}px,${sy}px)`;
        if (!item.lastVisible) {
          item.node.style.display = 'block';
          item.lastVisible = true;
        }
        if (item.lastTransform !== tf) {
          item.node.style.transform = tf;
          item.lastTransform = tf;
        }
      }

      overlaysRef.current.forEach((reg) => {
        // ⑦ 화면 안 여부를 먼저 투영 판정한 뒤, 보이는 마커에만 건물 가림 판정 수행
        projVec.set(reg.sx, reg.elevation, reg.sz).project(camera);
        const onScreen =
          projVec.z < 1 && projVec.x >= -1.1 && projVec.x <= 1.1 && projVec.y >= -1.1 && projVec.y <= 1.1;
        if (!onScreen) {
          if (reg.lastVisible) {
            reg.el.style.display = 'none';
            reg.lastVisible = false;
          }
          return;
        }
        if (
          reg.occludeByBuildings &&
          !topViewRef.current &&
          isOccludedByBuildings(camera.position, reg.occX, reg.elevation, reg.occZ)
        ) {
          if (reg.lastVisible) {
            reg.el.style.display = 'none';
            reg.lastVisible = false;
          }
          return;
        }
        const sx = Math.round((projVec.x * 0.5 + 0.5) * w);
        const sy = Math.round((-projVec.y * 0.5 + 0.5) * h);
        const tf = `translate(${(-reg.xAnchor * 100).toFixed(0)}%,${(-reg.yAnchor * 100).toFixed(0)}%) translate(${sx}px,${sy}px)`;
        if (!reg.lastVisible) {
          reg.el.style.display = 'block';
          reg.lastVisible = true;
        }
        if (reg.lastTransform !== tf) {
          reg.el.style.transform = tf;
          reg.lastTransform = tf;
        }
      });

      // 위의 controls.update()가 'change' → invalidate()로 이미 다음 프레임을 예약했을 수 있다.
      // 또 예약하면 그리기 고리가 매 프레임 두 배로 늘어(1→2→4…) 화면이 멈추므로 하나만 둔다.
      if (keepRunning && !rafId) {
        rafId = requestAnimationFrame(renderFrame);
      }
    };

    const invalidate = () => {
      if (!rafId) {
        prevTime = performance.now();
        rafId = requestAnimationFrame(renderFrame);
      }
    };

    const frameTarget = (tx: number, tz: number, span: number, top: boolean, immediate = false) => {
      const clampedX = Math.max(PAN_BOUNDS.minX, Math.min(PAN_BOUNDS.maxX, tx));
      const clampedZ = Math.max(PAN_BOUNDS.minZ, Math.min(PAN_BOUNDS.maxZ, tz));
      const target = new THREE.Vector3(clampedX, 0, clampedZ);
      const dist = Math.max(220, Math.min(1150, span * 1.45));
      const offset = top
        ? new THREE.Vector3(0.01, dist * 1.25, 0.01)
        : new THREE.Vector3(dist * 0.22, dist * 0.78, dist * 0.92);
      const nextCam = target.clone().add(offset);
      if (immediate) {
        goal = null;
        camera.position.copy(nextCam);
        controls.target.copy(target);
        controls.update();
      } else {
        goal = { camera: nextCam, target };
      }
      invalidate();
    };

    const fitPoints = (pts: LatLngView[], top: boolean, immediate = false) => {
      if (!pts.length) {
        frameTarget(-20, -20, 520, top, immediate);
        return;
      }
      const mapped = pts.map(latLngToScene);
      let minX = Infinity,
        maxX = -Infinity,
        minZ = Infinity,
        maxZ = -Infinity;
      for (const p of mapped) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.z < minZ) minZ = p.z;
        if (p.z > maxZ) maxZ = p.z;
      }
      const cx = (minX + maxX) / 2;
      const cz = (minZ + maxZ) / 2;
      const span = Math.max(180, Math.hypot(maxX - minX, maxZ - minZ));
      frameTarget(cx, cz, span, top, immediate);
    };

    const setTopView = (top: boolean) => {
      const dist = camera.position.distanceTo(controls.target);
      const safeDist = Math.max(180, Math.min(1350, dist));
      const offset = top
        ? new THREE.Vector3(0.01, safeDist, 0.01)
        : new THREE.Vector3(safeDist * 0.2, safeDist * 0.65, safeDist * 0.72);
      goal = { camera: controls.target.clone().add(offset), target: controls.target.clone() };
      invalidate();
    };

    sceneActionsRef.current = {
      fitPoints,
      setTopView,
      zoom: (factor: number) => {
        goal = null;
        camera.position.copy(
          controls.target.clone().add(camera.position.clone().sub(controls.target).multiplyScalar(factor)),
        );
        controls.update();
        invalidate();
      },
      faceNorth: () => {
        goal = null;
        const offset = camera.position.clone().sub(controls.target);
        offset.set(0, offset.y, Math.hypot(offset.x, offset.z));
        camera.position.copy(controls.target).add(offset);
        controls.update();
        invalidate();
      },
      focusPlace: (point) => {
        const { x, z } = latLngToScene(point);
        const target = new THREE.Vector3(x, 0, z);
        const offset = camera.position.clone().sub(controls.target);
        offset.setLength(Math.min(offset.length(), 220));
        goal = { camera: target.clone().add(offset), target };
        invalidate();
      },
      reset: () => fitPoints([], topViewRef.current, false),
      invalidate,
    };

    for (const id of polygonSpecsRef.current.keys()) syncPolygon(id);
    for (const id of polylineSpecsRef.current.keys()) syncPolyline(id);

    controls.addEventListener('start', () => {
      goal = null;
      isDraggingRef.current = true;
      renderer.domElement.style.cursor = 'grabbing';
    });
    controls.addEventListener('end', () => {
      isDraggingRef.current = false;
      renderer.domElement.style.cursor = cursorRef.current;
    });
    controls.addEventListener('change', () => {
      clampCameraTarget();
      invalidate();
    });

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const hitPoint = new THREE.Vector3();
    let down = { x: 0, y: 0 };

    const onPointerDown = (e: PointerEvent) => {
      down = { x: e.clientX, y: e.clientY };
    };

    const onPointerUp = (e: PointerEvent) => {
      if (e.button !== 0 || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      raycaster.setFromCamera(pointer, camera);

      const hasGroundHit = raycaster.ray.intersectPlane(groundPlane, hitPoint) !== null;
      if (measureClickRef.current) {
        if (hasGroundHit) measureClickRef.current(sceneToLatLng(hitPoint.x, hitPoint.z));
        return;
      }
      const groundDist = hasGroundHit ? camera.position.distanceTo(hitPoint) : Infinity;

      // 3D 비스듬한 시점에서 건물 외벽·지붕 클릭 시 건물을 뚫고 뒤쪽 바닥에 찍히는 시차 오차 방지
      let hitBuilding = false;
      const bldgHits = raycaster.intersectObjects(buildingMeshes, false);
      if (bldgHits.length > 0 && bldgHits[0].distance < groundDist) {
        const hit = bldgHits[0];
        hitPoint.copy(hit.point);
        // 외벽 클릭이면 법선 바깥쪽 0.6m 지점으로 보정해 건물 표면에 정확히 부착
        if (hit.face && Math.abs(hit.face.normal.y) < 0.5) {
          const nLen = Math.hypot(hit.face.normal.x, hit.face.normal.z);
          if (nLen > 1e-4) {
            hitPoint.x += (hit.face.normal.x / nLen) * 0.6;
            hitPoint.z += (hit.face.normal.z / nLen) * 0.6;
          }
        }
        hitBuilding = true;
      } else if (!hasGroundHit) {
        return;
      }

      if (!hitBuilding && clickablePolylinesRef.current.size > 0) {
        let bestEntry: ClickablePolylineEntry | null = null;
        let bestD2 = 9 * 9;
        clickablePolylinesRef.current.forEach((entry) => {
          const pts = entry.pts;
          for (let i = 0; i < pts.length - 1; i++) {
            const d2 = pointToSegmentDistSq(
              hitPoint.x,
              hitPoint.z,
              pts[i].x,
              pts[i].z,
              pts[i + 1].x,
              pts[i + 1].z,
            );
            if (d2 < bestD2) {
              bestD2 = d2;
              bestEntry = entry;
            }
          }
        });
        if (bestEntry) {
          (bestEntry as ClickablePolylineEntry).onClick();
        }
      }

      onClickRef.current?.(sceneToLatLng(hitPoint.x, hitPoint.z));
    };

    const onContextLost = (e: Event) => {
      e.preventDefault();
      setContextLost(true);
    };
    const onContextRestored = () => {
      setContextLost(false);
      invalidate();
    };
    renderer.domElement.addEventListener('webglcontextlost', onContextLost);
    renderer.domElement.addEventListener('webglcontextrestored', onContextRestored);
    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointerup', onPointerUp);

    const resize = () => {
      const w = el.clientWidth || 1;
      const h = el.clientHeight || 1;
      viewport.w = w;
      viewport.h = h;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      invalidate();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    resize();

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      ro.disconnect();
      controls.dispose();
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      // 동적 레이어와 이 인스턴스 전용 머티리얼/지오메트리 정리
      polyObjs.forEach((obj) => disposeDynamicObject(obj));
      lineObjs.forEach((obj) => disposeDynamicObject(obj));
      polyObjs.clear();
      lineObjs.clear();
      lineGeomKeys.clear();
      linePts.clear();
      clickLines.clear();
      dynamicGroupRef.current = null;
      treeGroupRef.current = null;
      localGeometries.forEach((g) => g.dispose());
      localMaterials.forEach((m) => m.dispose());
      localTextures.forEach((t) => t.dispose());
      // ④ 마지막 3D 지도가 닫히면 공유 정적 지오메트리도 해제하고 WebGL 컨텍스트를 즉시 반환
      releaseCampusStaticAssets();
      renderer.dispose();
      try {
        renderer.forceContextLoss();
      } catch {
        // 이미 컨텍스트가 손실된 경우 무시
      }
      renderer.domElement.remove();
      canvasRef.current = null;
      isDraggingRef.current = false;
      sceneActionsRef.current = null;
    };
  }, [syncPolygon, syncPolyline, mountNonce]);

  useEffect(() => {
    showLabelsRef.current = showBuildingLabels;
    sceneActionsRef.current?.invalidate();
  }, [showBuildingLabels]);

  useEffect(() => {
    showTreesRef.current = showTrees;
    if (treeGroupRef.current) {
      treeGroupRef.current.visible = showTrees;
    }
    sceneActionsRef.current?.invalidate();
  }, [showTrees]);

  // 초기 진입 시 즉시 프레이밍(fly-in 애니메이션으로 인한 초기 버벅임 제거)
  const fitKey = fitTo?.map((p) => `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`).join('|') ?? '';
  const centerKey = center ? `${center.lat.toFixed(6)},${center.lng.toFixed(6)}` : '';
  const lastFitKeyRef = useRef<string | null>(null);
  const lastCenterKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!sceneActionsRef.current) return;
    if (fitTo && fitTo.length > 0) {
      if (lastFitKeyRef.current === fitKey) return;
      const isInitial = lastFitKeyRef.current === null && lastCenterKeyRef.current === null;
      lastFitKeyRef.current = fitKey;
      sceneActionsRef.current.fitPoints(fitTo, topViewRef.current, isInitial);
    } else if (center) {
      // ② fitTo가 비어 있을 때 center 좌표가 바뀌면 3D 카메라도 새 중심으로 이동
      if (lastCenterKeyRef.current === centerKey && lastFitKeyRef.current === 'center') return;
      const isInitial = lastFitKeyRef.current === null && lastCenterKeyRef.current === null;
      lastCenterKeyRef.current = centerKey;
      lastFitKeyRef.current = 'center';
      sceneActionsRef.current.fitPoints([center], topViewRef.current, isInitial);
    }
  }, [fitKey, fitTo, centerKey, center, mountNonce]);

  const prevTopRef = useRef(topView);
  useEffect(() => {
    if (prevTopRef.current === topView) return;
    prevTopRef.current = topView;
    sceneActionsRef.current?.setTopView(topView);
  }, [topView]);

  const invalidateTools = useCallback(() => sceneActionsRef.current?.invalidate(), []);

  if (failed) {
    return (
      <div
        style={{
          position: 'absolute',
          inset: 0,
          display: 'grid',
          placeItems: 'center',
          background: '#edf1e9',
          color: 'rgba(0,0,0,0.65)',
          textAlign: 'center',
          padding: 24,
        }}
      >
        <div>
          <div style={{ fontWeight: 600, marginBottom: 4 }}>3D 캠퍼스 지도를 열 수 없어요</div>
          <div style={{ fontSize: 12 }}>
            브라우저의 WebGL(하드웨어 가속)을 켜거나 오른쪽 위에서 카카오 지도로 전환해 주세요.
          </div>
        </div>
      </div>
    );
  }

  return (
    <MapEngineProvider value={ctxValue}>
      <div
        ref={hostRef}
        style={{
          position: 'absolute',
          inset: 0,
          overflow: 'hidden',
          background: '#edf1e9',
          userSelect: 'none',
        }}
      >
        {/* 건물 라벨 */}
        <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 2 }}>
          {buildings.map((b) => (
            <span
              key={b.id}
              data-bldg-label={b.id}
              style={{
                position: 'absolute',
                left: 0,
                top: 0,
                display: 'none',
                padding: '1px 6px',
                borderRadius: 999,
                background: 'rgba(255,255,255,0.85)',
                border: '1px solid rgba(55,80,68,0.2)',
                color: '#22362d',
                fontSize: 11,
                fontWeight: 600,
                whiteSpace: 'nowrap',
                willChange: 'transform',
              }}
            >
              <span style={{ color: '#2b6f5c', marginRight: 3 }}>{b.id}</span>
              {b.name}
            </span>
          ))}
        </div>

        {/* 동적 LEFT 마커·오버레이 호스트 */}
        <div
          data-map-overlays
          ref={setOverlayContainer}
          style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 5 }}
        />

        {campusToolCameras && <>
          <CampusPlaceSearch cameras={campusToolCameras} onFocus={(p) => sceneActionsRef.current?.focusPlace(p)} />
          {topView && <>
            <div className="campus-scale" aria-label="화면 중앙 축척"><span ref={scaleRef} /></div>
            {cursor !== 'crosshair' && <PlanDistanceTool clickRef={measureClickRef}
              hostRef={hostRef} groupRef={dynamicGroupRef} invalidate={invalidateTools} />}
          </>}
        </>}

        {/* 오른쪽 아래 3D 캠퍼스 조작 버튼 */}
        <div
          style={{
            position: 'absolute',
            right: 12,
            bottom: 12,
            zIndex: 12,
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <Tooltip title={showBuildingLabels ? '건물 이름 숨기기' : '건물 이름 보기'} placement="left">
            <Button
              size="small"
              type={showBuildingLabels ? 'primary' : 'default'}
              icon={<TagOutlined />}
              onClick={() => setShowBuildingLabels((v) => !v)}
            />
          </Tooltip>
          <Tooltip title="확대" placement="left">
            <Button size="small" icon={<PlusOutlined />} onClick={() => sceneActionsRef.current?.zoom(0.8)} />
          </Tooltip>
          <Tooltip title="축소" placement="left">
            <Button size="small" icon={<MinusOutlined />} onClick={() => sceneActionsRef.current?.zoom(1.25)} />
          </Tooltip>
          <Tooltip title="캠퍼스 전체 보기" placement="left">
            <Button size="small" icon={<HomeOutlined />} onClick={() => sceneActionsRef.current?.reset()} />
          </Tooltip>
          {campusToolCameras && <Tooltip title="북쪽으로 정렬" placement="left">
            <Button size="small" aria-label="북쪽으로 정렬" onClick={() => sceneActionsRef.current?.faceNorth()}>
              <span ref={northRef} aria-hidden="true" style={{ display: 'inline-block', color: '#a8071a', fontWeight: 700 }}>↑N</span>
            </Button>
          </Tooltip>}
          <Tooltip title="좌클릭 드래그: 이동 · 우클릭(또는 Shift+드래그): 회전 · 휠: 확대/축소" placement="left">
            <Button size="small" aria-label="지도 조작 안내" icon={campusToolCameras ? <QuestionCircleOutlined /> : <CompassOutlined />} style={{ cursor: 'default' }} />
          </Tooltip>
        </div>

        {contextLost && (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              zIndex: 30,
              display: 'grid',
              placeItems: 'center',
              background: 'rgba(237, 241, 233, 0.92)',
              color: 'rgba(0,0,0,0.75)',
              textAlign: 'center',
              padding: 24,
            }}
          >
            <div>
              <div style={{ fontWeight: 600, marginBottom: 6 }}>3D 그래픽 컨텍스트가 일시 중단됐어요</div>
              <div style={{ fontSize: 12, marginBottom: 12, color: 'rgba(0,0,0,0.58)' }}>
                다시 불러오거나 오른쪽 위에서 카카오 지도로 전환해 계속 볼 수 있습니다.
              </div>
              <Button
                size="small"
                type="primary"
                onClick={() => {
                  lastFitKeyRef.current = null;
                  lastCenterKeyRef.current = null;
                  setContextLost(false);
                  setMountNonce((n) => n + 1);
                }}
              >
                3D 지도 다시 불러오기
              </Button>
            </div>
          </div>
        )}

        {children}
      </div>
    </MapEngineProvider>
  );
}
