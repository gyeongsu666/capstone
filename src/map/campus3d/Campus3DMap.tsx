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
import { latLngToScene, sceneToLatLng } from '@/map/campus3d/campusGeo';
import { isOccludedByBuildings, snapOutsideBuilding } from '@/map/campus3d/cameraVisibility';
import { BUILDING_BY_ID, getCampusStaticAssets } from '@/map/campus3d/campusStaticCache';
import { build3DRouteGroup } from '@/map/campus3d/routeMesh';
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
  campusToolCameras,
  cursor = 'grab',
  onClick,
}: Campus3DMapProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [overlayContainer, setOverlayContainer] = useState<HTMLDivElement | null>(null);
  const [failed, setFailed] = useState(false);
  const [showBuildingLabels, setShowBuildingLabels] = useState(true);

  const northRef = useRef<HTMLSpanElement>(null);
  const scaleRef = useRef<HTMLSpanElement>(null);
  const measureClickRef = useRef<MeasureClick>(null);
  const onClickRef = useRef(onClick);
  const topViewRef = useRef(topView);
  const showLabelsRef = useRef(showBuildingLabels);
  const cursorRef = useRef<'grab' | 'crosshair'>(cursor);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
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
    if (prev) {
      group.remove(prev);
      disposeDynamicObject(prev);
      polylineObjsRef.current.delete(id);
    }
    clickablePolylinesRef.current.delete(id);
    const spec = polylineSpecsRef.current.get(id);
    if (spec) {
      const { group: obj, scenePts } = build3DRouteGroup(spec);
      group.add(obj);
      polylineObjsRef.current.set(id, obj);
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
        overlaysRef.current.set(reg.id, {
          ...reg,
          sx: pt.x,
          sz: pt.z,
          occX: occ.x,
          occZ: occ.z,
          lastVisible: false,
          lastTransform: '',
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
    const clickLines = clickablePolylinesRef.current;

    renderer.setPixelRatio(1);
    renderer.shadowMap.enabled = false;
    renderer.setClearColor('#edf1e9');
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    canvasRef.current = renderer.domElement;
    el.prepend(renderer.domElement);

    const scene = new THREE.Scene();
    scene.fog = new THREE.Fog('#edf1e9', 1800, 4600);

    const camera = new THREE.PerspectiveCamera(40, 1, 2, 6000);
    if (topViewRef.current) {
      camera.position.set(0.01, 950, 0.01);
    } else {
      camera.position.set(80, 520, 480);
    }

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 0, 0);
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
    controls.maxDistance = 2400;
    controls.maxPolarAngle = Math.PI / 2.12;
    renderer.domElement.style.cursor = cursorRef.current;

    scene.add(new THREE.HemisphereLight('#ffffff', '#94a682', 1.65));
    const sun = new THREE.DirectionalLight('#fff7e8', 1.55);
    sun.position.set(-450, 900, 420);
    scene.add(sun);

    const localMaterials: THREE.Material[] = [];
    const localGeometries: THREE.BufferGeometry[] = [];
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

    const assets = getCampusStaticAssets();

    // 주변 지면 (1:1 실제 미터 스케일)
    const bgGeom = new THREE.PlaneGeometry(8000, 8000);
    localGeometries.push(bgGeom);
    const background = new THREE.Mesh(bgGeom, lambert('#edf1e9'));
    background.rotation.x = -Math.PI / 2;
    background.position.y = -10.5;
    scene.add(background);

    // 캠퍼스 대지 & 외곽 경계 (depth=10 → y=-10에 놓아 상면이 y=0.0)
    const base = new THREE.Mesh(assets.baseGeometry, [lambert('#d2dec2'), lambert('#b3c39f')]);
    base.position.y = -10.0;
    scene.add(base);
    scene.add(new THREE.LineLoop(assets.borderGeometry, lineMat('#9ab08d', 0.55)));

    // 수치지도 지형·녹지·수계·광장·운동장·도로 (모두 1:1 실측 미터)
    if (assets.greensGeometry) {
      scene.add(new THREE.Mesh(assets.greensGeometry, lambert('#b8cca0', true)));
    }
    if (assets.waterGeometry) {
      scene.add(new THREE.Mesh(assets.waterGeometry, lambert('#8bb8ca', true)));
    }
    if (assets.roadPolygonsGeometry) {
      scene.add(new THREE.Mesh(assets.roadPolygonsGeometry, lambert('#e8e6dc', true)));
    }
    if (assets.stadiumTrackGeometry) {
      scene.add(new THREE.Mesh(assets.stadiumTrackGeometry, lambert('#c8997c', true)));
    }
    if (assets.roadRibbonGeometry) {
      scene.add(new THREE.Mesh(assets.roadRibbonGeometry, lambert('#f2f0e6', true)));
    }
    if (assets.sportsGeometry) {
      scene.add(new THREE.Mesh(assets.sportsGeometry, lambert('#9ab88a', true)));
    }
    if (assets.centerlineGeometry) {
      scene.add(new THREE.LineSegments(assets.centerlineGeometry, lineMat('#d8d5c7', 0.6)));
    }
    if (assets.surveyRoadGeometry) {
      scene.add(new THREE.LineSegments(assets.surveyRoadGeometry, lineMat('#8f998a', 0.5)));
    }

    // 나무 (2 InstancedMeshes, 1:1 미터 비율)
    const crownGeom = new THREE.IcosahedronGeometry(1.4, 0);
    const trunkGeom = new THREE.CylinderGeometry(0.18, 0.28, 2.0, 4);
    localGeometries.push(crownGeom, trunkGeom);
    const crowns = new THREE.InstancedMesh(crownGeom, lambert('#7d9865'), assets.trees.length);
    const trunks = new THREE.InstancedMesh(trunkGeom, lambert('#93816b'), assets.trees.length);
    const dummy = new THREE.Object3D();
    assets.trees.forEach((tr, i) => {
      crowns.setColorAt(i, new THREE.Color().setHSL(tr.hue, tr.sat, tr.lit));
      dummy.rotation.set(0, tr.rot, 0);
      dummy.position.set(tr.x, 2.6 * tr.size, tr.z);
      dummy.scale.set(tr.size, 1.25 * tr.size, tr.size);
      dummy.updateMatrix();
      crowns.setMatrixAt(i, dummy.matrix);
      dummy.position.set(tr.x, 1.0 * tr.size, tr.z);
      dummy.scale.set(tr.size, tr.size, tr.size);
      dummy.updateMatrix();
      trunks.setMatrixAt(i, dummy.matrix);
    });
    scene.add(crowns, trunks);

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
      const target = new THREE.Vector3(tx, 0, tz);
      const dist = Math.max(220, Math.min(1300, span * 1.45));
      const offset = top
        ? new THREE.Vector3(0.01, dist * 1.35, 0.01)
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
        frameTarget(0, 0, 560, top, immediate);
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
      const safeDist = Math.max(180, Math.min(1600, dist));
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
    controls.addEventListener('change', invalidate);

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.5);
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
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      // 동적 레이어와 이 인스턴스 전용 머티리얼/지오메트리만 정리(전역 정적 캐시는 유지)
      polyObjs.forEach((obj) => disposeDynamicObject(obj));
      lineObjs.forEach((obj) => disposeDynamicObject(obj));
      polyObjs.clear();
      lineObjs.clear();
      clickLines.clear();
      dynamicGroupRef.current = null;
      localGeometries.forEach((g) => g.dispose());
      localMaterials.forEach((m) => m.dispose());
      renderer.dispose();
      renderer.domElement.remove();
      canvasRef.current = null;
      isDraggingRef.current = false;
      sceneActionsRef.current = null;
    };
  }, [syncPolygon, syncPolyline]);

  useEffect(() => {
    showLabelsRef.current = showBuildingLabels;
    sceneActionsRef.current?.invalidate();
  }, [showBuildingLabels]);

  // 초기 진입 시 즉시 프레이밍(fly-in 애니메이션으로 인한 초기 버벅임 제거)
  const fitKey = fitTo?.map((p) => `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`).join('|') ?? '';
  const lastFitKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!sceneActionsRef.current) return;
    if (fitTo && fitTo.length > 0) {
      if (lastFitKeyRef.current === fitKey) return;
      const isInitial = lastFitKeyRef.current === null;
      lastFitKeyRef.current = fitKey;
      sceneActionsRef.current.fitPoints(fitTo, topViewRef.current, isInitial);
    } else if (center && lastFitKeyRef.current === null) {
      lastFitKeyRef.current = 'center';
      sceneActionsRef.current.fitPoints([center], topViewRef.current, true);
    }
  }, [fitKey, fitTo, center]);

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

        {children}
      </div>
    </MapEngineProvider>
  );
}
