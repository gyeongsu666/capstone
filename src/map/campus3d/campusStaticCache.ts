import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { buildings, type Building, type Category } from '@/map/campus3d/campus-data';
import { surveyGeometry } from '@/map/campus3d/campus-geometry';
import { campusFootprints } from '@/map/campus3d/campus-assignments';

export const BUILDING_BY_ID = new Map<string, Building>(buildings.map((b) => [b.id, b]));

/** 수치지도 가건물·연결통로·캐노피·필로티 레이어(백엔드 campus_buildings.py PASSAGE_LAYER와 동일) */
export const PASSAGE_LAYER = 'B0014116';

/** ⑥ 건물 높이 계산 단일 출처(3D 렌더링·시야각·마커 가림 판정 공용) */
export function computeBuildingHeight(
  foot: { campus?: boolean; area: number },
  b?: Building,
): number {
  if (b) return Math.max(4, b.h);
  if (foot.campus) return Math.max(6, Math.min(14, Math.sqrt(foot.area) * 0.32));
  return Math.max(5.5, Math.min(10.5, Math.sqrt(foot.area) * 0.38));
}

export interface CampusStaticAssets {
  baseGeometry: THREE.BufferGeometry;
  borderGeometry: THREE.BufferGeometry;
  forestGreensGeometry: THREE.BufferGeometry | null;
  lawnGreensGeometry: THREE.BufferGeometry | null;
  contoursGeometry: THREE.BufferGeometry | null;
  indexContoursGeometry: THREE.BufferGeometry | null;
  slopesGeometry: THREE.BufferGeometry | null;
  fencesGeometry: THREE.BufferGeometry | null;
  roadPolygonsGeometry: THREE.BufferGeometry | null;
  plazasGeometry: THREE.BufferGeometry | null;
  plazaOutlineGeometry: THREE.BufferGeometry | null;
  roadRibbonGeometry: THREE.BufferGeometry | null;
  surveyRoadGeometry: THREE.BufferGeometry | null;
  centerlineGeometry: THREE.BufferGeometry | null;
  waterGeometry: THREE.BufferGeometry | null;
  waterShoreGeometry: THREE.BufferGeometry | null;
  sportsGeometry: THREE.BufferGeometry | null;
  sportsOutlineGeometry: THREE.BufferGeometry | null;
  stadiumTrackGeometry: THREE.BufferGeometry | null;
  buildingShadowGeometry: THREE.BufferGeometry | null;
  roofGeometry: THREE.BufferGeometry | null;
  wallGeometries: Partial<Record<Category, THREE.BufferGeometry>>;
  surroundingRoofGeometry: THREE.BufferGeometry | null;
  surroundingWallGeometry: THREE.BufferGeometry | null;
  passageCanopyGeometry: THREE.BufferGeometry | null;
  passageOutlineGeometry: THREE.BufferGeometry | null;
  buildingEdgeGeometry: THREE.BufferGeometry | null;
  roofBoxes: { x: number; y: number; z: number; w: number; d: number }[];
  trees: { x: number; z: number; size: number; heightRatio: number; rot: number; hue: number; sat: number; lit: number }[];
  lightPoles: { x: number; z: number }[];
}

function splitRoofAndWalls(geom: THREE.BufferGeometry): {
  roof: THREE.BufferGeometry | null;
  walls: THREE.BufferGeometry | null;
} {
  const nonIdx = geom.index ? geom.toNonIndexed() : geom;
  const pos = nonIdx.getAttribute('position');
  const norm = nonIdx.getAttribute('normal');
  const groups = nonIdx.groups;
  const extract = (matIdx: number): THREE.BufferGeometry | null => {
    const pArr: number[] = [];
    const nArr: number[] = [];
    for (const g of groups) {
      if (g.materialIndex !== matIdx) continue;
      const end = g.start + g.count;
      for (let i = g.start; i < end; i++) {
        pArr.push(pos.getX(i), pos.getY(i), pos.getZ(i));
        nArr.push(norm.getX(i), norm.getY(i), norm.getZ(i));
      }
    }
    if (!pArr.length) return null;
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.Float32BufferAttribute(pArr, 3));
    out.setAttribute('normal', new THREE.Float32BufferAttribute(nArr, 3));
    return out;
  };
  const roof = extract(0);
  const walls = extract(1);
  if (nonIdx !== geom) nonIdx.dispose();
  return { roof, walls };
}

function flatShapeGeom(
  points: readonly (readonly number[])[],
  y: number,
  offsetX = 0,
  offsetZ = 0,
): THREE.BufferGeometry | null {
  if (points.length < 3) return null;
  const sh = new THREE.Shape();
  points.forEach((p, i) =>
    i ? sh.lineTo(p[0] + offsetX, -(p[1] + offsetZ)) : sh.moveTo(p[0] + offsetX, -(p[1] + offsetZ)),
  );
  sh.closePath();
  const g = new THREE.ShapeGeometry(sh);
  g.rotateX(-Math.PI / 2);
  g.translate(0, y, 0);
  const nonIdx = g.index ? g.toNonIndexed() : g;
  if (nonIdx !== g) g.dispose();
  nonIdx.deleteAttribute('uv');
  return nonIdx;
}

function ribbonFromPolyline(
  points: readonly (readonly number[])[],
  width: number,
  y: number,
): THREE.BufferGeometry | null {
  if (points.length < 2) return null;
  const half = width * 0.5;
  const pArr: number[] = [];
  const nArr: number[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const ax = points[i][0];
    const az = points[i][1];
    const bx = points[i + 1][0];
    const bz = points[i + 1][1];
    const dx = bx - ax;
    const dz = bz - az;
    const len = Math.hypot(dx, dz);
    if (len < 0.2) continue;
    const nx = (-dz / len) * half;
    const nz = (dx / len) * half;
    pArr.push(
      ax + nx, y, az + nz,
      bx + nx, y, bz + nz,
      ax - nx, y, az - nz,
      ax - nx, y, az - nz,
      bx + nx, y, bz + nz,
      bx - nx, y, bz - nz,
    );
    for (let k = 0; k < 6; k++) nArr.push(0, 1, 0);
  }
  if (!pArr.length) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pArr, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nArr, 3));
  return g;
}

/** 옹벽·석축·담장 폴리라인을 입체 3D 벽체 리본(상면 + 양옆 벽면)으로 생성 */
function wallRibbonFromPolyline(
  points: readonly (readonly number[])[],
  width: number,
  height: number,
  baseY: number,
): THREE.BufferGeometry | null {
  if (points.length < 2) return null;
  const half = width * 0.5;
  const topY = baseY + height;
  const pArr: number[] = [];
  const nArr: number[] = [];
  const pushTri = (
    x1: number, y1: number, z1: number,
    x2: number, y2: number, z2: number,
    x3: number, y3: number, z3: number,
    nx: number, ny: number, nz: number,
  ) => {
    pArr.push(x1, y1, z1, x2, y2, z2, x3, y3, z3);
    nArr.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
  };
  for (let i = 0; i < points.length - 1; i++) {
    const ax = points[i][0];
    const az = points[i][1];
    const bx = points[i + 1][0];
    const bz = points[i + 1][1];
    const dx = bx - ax;
    const dz = bz - az;
    const len = Math.hypot(dx, dz);
    if (len < 0.25) continue;
    const ux = -dz / len;
    const uz = dx / len;
    const nx = ux * half;
    const nz = uz * half;

    // 상면
    pushTri(ax + nx, topY, az + nz, bx + nx, topY, bz + nz, ax - nx, topY, az - nz, 0, 1, 0);
    pushTri(ax - nx, topY, az - nz, bx + nx, topY, bz + nz, bx - nx, topY, bz - nz, 0, 1, 0);
    // +normal 측면
    pushTri(ax + nx, baseY, az + nz, bx + nx, baseY, bz + nz, bx + nx, topY, bz + nz, ux, 0, uz);
    pushTri(ax + nx, baseY, az + nz, bx + nx, topY, bz + nz, ax + nx, topY, az + nz, ux, 0, uz);
    // -normal 측면
    pushTri(bx - nx, baseY, bz - nz, ax - nx, baseY, az - nz, ax - nx, topY, az - nz, -ux, 0, -uz);
    pushTri(bx - nx, baseY, bz - nz, ax - nx, topY, az - nz, bx - nx, topY, bz - nz, -ux, 0, -uz);
  }
  if (!pArr.length) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pArr, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nArr, 3));
  return g;
}

function lineSegmentsFromPolylines(
  lines: readonly (readonly (readonly number[])[])[],
  y: number,
): THREE.BufferGeometry | null {
  const verts: number[] = [];
  for (const line of lines) {
    for (let i = 0; i < line.length - 1; i++) {
      verts.push(line[i][0], y, line[i][1], line[i + 1][0], y, line[i + 1][1]);
    }
  }
  if (!verts.length) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  return g;
}

function polygonArea2D(pts: readonly (readonly number[])[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p1 = pts[i];
    const p2 = pts[(i + 1) % pts.length];
    a += p1[0] * p2[1] - p2[0] * p1[1];
  }
  return Math.abs(a) * 0.5;
}

function pointInPolygon2D(x: number, z: number, pts: readonly (readonly number[])[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i];
    const b = pts[j];
    if (a[1] > z !== b[1] > z && x < ((b[0] - a[0]) * (z - a[1])) / (b[1] - a[1]) + a[0]) {
      inside = !inside;
    }
  }
  return inside;
}

interface PolyBox {
  pts: readonly (readonly number[])[];
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  area: number;
}

function toPolyBox(pts: readonly (readonly number[])[]): PolyBox {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const p of pts) {
    if (p[0] < minX) minX = p[0];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] < minZ) minZ = p[1];
    if (p[1] > maxZ) maxZ = p[1];
  }
  return { pts, minX, maxX, minZ, maxZ, area: polygonArea2D(pts) };
}

function inAnyPoly(x: number, z: number, boxes: PolyBox[], pad = 0): boolean {
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i];
    if (x < b.minX - pad || x > b.maxX + pad || z < b.minZ - pad || z > b.maxZ + pad) continue;
    if (pad === 0) {
      if (pointInPolygon2D(x, z, b.pts)) return true;
    } else {
      if (pointInPolygon2D(x, z, b.pts)) return true;
      // 경계선과의 거리 확인
      const pts = b.pts;
      const pad2 = pad * pad;
      for (let k = 0, prev = pts.length - 1; k < pts.length; prev = k++) {
        const ax = pts[prev][0];
        const az = pts[prev][1];
        const bx = pts[k][0];
        const bz = pts[k][1];
        const dx = bx - ax;
        const dz = bz - az;
        const len2 = dx * dx + dz * dz;
        const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / len2));
        const px = ax + t * dx;
        const pz = az + t * dz;
        if ((x - px) ** 2 + (z - pz) ** 2 <= pad2) return true;
      }
    }
  }
  return false;
}

let cachedAssets: CampusStaticAssets | null = null;
let activeAssetUsers = 0;

function disposeStaticAssets(assets: CampusStaticAssets): void {
  const singleGeoms: (THREE.BufferGeometry | null)[] = [
    assets.baseGeometry,
    assets.borderGeometry,
    assets.forestGreensGeometry,
    assets.lawnGreensGeometry,
    assets.contoursGeometry,
    assets.indexContoursGeometry,
    assets.slopesGeometry,
    assets.fencesGeometry,
    assets.roadPolygonsGeometry,
    assets.plazasGeometry,
    assets.plazaOutlineGeometry,
    assets.roadRibbonGeometry,
    assets.surveyRoadGeometry,
    assets.centerlineGeometry,
    assets.waterGeometry,
    assets.waterShoreGeometry,
    assets.sportsGeometry,
    assets.sportsOutlineGeometry,
    assets.stadiumTrackGeometry,
    assets.buildingShadowGeometry,
    assets.roofGeometry,
    assets.surroundingRoofGeometry,
    assets.surroundingWallGeometry,
    assets.passageCanopyGeometry,
    assets.passageOutlineGeometry,
    assets.buildingEdgeGeometry,
  ];
  for (const g of singleGeoms) g?.dispose();
  for (const g of Object.values(assets.wallGeometries)) g?.dispose();
}

/** ④ 3D 지도 마운트 시 정적 캐시 참조를 획득한다(언마운트 시 releaseCampusStaticAssets 호출). */
export function acquireCampusStaticAssets(): CampusStaticAssets {
  activeAssetUsers += 1;
  return getCampusStaticAssets();
}

/** ④ 사용 중인 3D 지도가 0개가 되면 공유 지오메트리를 dispose해 WebGL 문맥·버퍼 누수를 막는다. */
export function releaseCampusStaticAssets(): void {
  activeAssetUsers = Math.max(0, activeAssetUsers - 1);
  if (activeAssetUsers === 0 && cachedAssets) {
    disposeStaticAssets(cachedAssets);
    cachedAssets = null;
  }
}

/**
 * 2025 국토지리정보원 수치지도 DXF(EPSG:5186, 1:1 실제 미터) 기반 정적 캠퍼스 지오메트리를
 * 세션당 최초 1회 생성·병합해 캐시한다.
 */
export function getCampusStaticAssets(): CampusStaticAssets {
  if (cachedAssets) return cachedAssets;

  const boundary = surveyGeometry.boundary;
  const bMinX = Math.min(...boundary.map((p) => p[0]));
  const bMaxX = Math.max(...boundary.map((p) => p[0]));
  const bMinZ = Math.min(...boundary.map((p) => p[1]));
  const bMaxZ = Math.max(...boundary.map((p) => p[1]));

  const campusShape = new THREE.Shape();
  boundary.forEach((p, i) => (i ? campusShape.lineTo(p[0], -p[1]) : campusShape.moveTo(p[0], -p[1])));
  campusShape.closePath();
  const baseGeometry = new THREE.ExtrudeGeometry(campusShape, {
    depth: 10,
    bevelEnabled: false,
    steps: 1,
  });
  baseGeometry.rotateX(-Math.PI / 2);
  // UV를 실제 미터 기준으로 정규화해 지면 절차적 텍스처가 고르게 타일링되도록 설정
  const baseUv = baseGeometry.getAttribute('uv');
  const basePos = baseGeometry.getAttribute('position');
  if (baseUv && basePos) {
    for (let i = 0; i < basePos.count; i++) {
      baseUv.setXY(i, basePos.getX(i) / 48, basePos.getZ(i) / 48);
    }
    baseUv.needsUpdate = true;
  }

  const borderGeometry = new THREE.BufferGeometry().setFromPoints(
    boundary.map((p) => new THREE.Vector3(p[0], 0.22, p[1])),
  );

  // 1) 녹지·산림 구역(D0015112): 대형 야산/산림(>=2200㎡)과 교내 소규모 잔디·공원 톤 분리
  const forestGeoms: THREE.BufferGeometry[] = [];
  const lawnGeoms: THREE.BufferGeometry[] = [];
  const greenBoxes: PolyBox[] = [];
  for (const poly of surveyGeometry.greens) {
    const box = toPolyBox(poly);
    greenBoxes.push(box);
    const isForest = box.area >= 2200;
    const g = flatShapeGeom(poly, isForest ? 0.14 : 0.17);
    if (!g) continue;
    if (isForest) forestGeoms.push(g);
    else lawnGeoms.push(g);
  }
  const forestGreensGeometry = forestGeoms.length ? mergeGeometries(forestGeoms, false) : null;
  const lawnGreensGeometry = lawnGeoms.length ? mergeGeometries(lawnGeoms, false) : null;
  forestGeoms.forEach((g) => g.dispose());
  lawnGeoms.forEach((g) => g.dispose());

  // 1.5) 등고선(F0017111 주곡선 5m, F0017114 계곡선 25m)
  const contoursGeometry = lineSegmentsFromPolylines(
    surveyGeometry.contours.map((c) => c.points),
    0.22,
  );
  const indexContoursGeometry = lineSegmentsFromPolylines(
    surveyGeometry.indexContours.map((c) => c.points),
    0.24,
  );

  // 1.6) 옹벽·석축·경사 사면(F004*) & 담장·울타리(B002*/C007*)
  const slopeParts: THREE.BufferGeometry[] = [];
  for (const line of surveyGeometry.slopes) {
    const w = wallRibbonFromPolyline(line, 1.35, 1.55, 0.2);
    if (w) slopeParts.push(w);
  }
  const slopesGeometry = slopeParts.length ? mergeGeometries(slopeParts, false) : null;
  slopeParts.forEach((g) => g.dispose());

  const fenceParts: THREE.BufferGeometry[] = [];
  for (const line of surveyGeometry.fences) {
    const w = wallRibbonFromPolyline(line, 0.45, 1.25, 0.2);
    if (w) fenceParts.push(w);
  }
  const fencesGeometry = fenceParts.length ? mergeGeometries(fenceParts, false) : null;
  fenceParts.forEach((g) => g.dispose());

  // 2) 도로 포장면(A0033324) + 종합운동장(A2) 분리 & 주차장·광장(A0053326, C0536117)
  const roadPolyGeoms: THREE.BufferGeometry[] = [];
  const stadiumTrackGeoms: THREE.BufferGeometry[] = [];
  const roadPolyBoxes: PolyBox[] = [];
  for (const poly of surveyGeometry.roadPolygons) {
    const box = toPolyBox(poly);
    const cx = (box.minX + box.maxX) * 0.5;
    const cz = (box.minZ + box.maxZ) * 0.5;
    const isStadium = Math.hypot(cx - -500.5, cz - 354.3) < 40 && box.maxX - box.minX > 90;
    const g = flatShapeGeom(poly, isStadium ? 0.36 : 0.27);
    if (!g) continue;
    if (isStadium) {
      stadiumTrackGeoms.push(g);
    } else {
      roadPolyGeoms.push(g);
      roadPolyBoxes.push(box);
    }
  }
  const roadPolygonsGeometry = roadPolyGeoms.length ? mergeGeometries(roadPolyGeoms, false) : null;
  const stadiumTrackGeometry = stadiumTrackGeoms.length ? mergeGeometries(stadiumTrackGeoms, false) : null;
  roadPolyGeoms.forEach((g) => g.dispose());
  stadiumTrackGeoms.forEach((g) => g.dispose());

  const plazaGeoms: THREE.BufferGeometry[] = [];
  const plazaBoxes: PolyBox[] = [];
  for (const poly of surveyGeometry.plazas) {
    const g = flatShapeGeom(poly, 0.29);
    if (g) {
      plazaGeoms.push(g);
      plazaBoxes.push(toPolyBox(poly));
    }
  }
  const plazasGeometry = plazaGeoms.length ? mergeGeometries(plazaGeoms, false) : null;
  plazaGeoms.forEach((g) => g.dispose());
  const plazaOutlineGeometry = lineSegmentsFromPolylines(surveyGeometry.plazas, 0.34);

  // 3) 도로 중심선 기반 도로 포장 띠(폭 7.5m) + 도로 경계선(A001*) + 중심선(A002*)
  const ribbonGeoms: THREE.BufferGeometry[] = [];
  for (const line of surveyGeometry.roadCenterlines) {
    const rb = ribbonFromPolyline(line, 7.5, 0.31);
    if (rb) ribbonGeoms.push(rb);
  }
  const roadRibbonGeometry = ribbonGeoms.length ? mergeGeometries(ribbonGeoms, false) : null;
  ribbonGeoms.forEach((g) => g.dispose());

  const centerlineGeometry = lineSegmentsFromPolylines(surveyGeometry.roadCenterlines, 0.38);
  const surveyRoadGeometry = lineSegmentsFromPolylines(surveyGeometry.roads, 0.41);

  // 4) 구기장/운동장(C0523121) & 수계/도림저수지(E002/E005)
  const sportsGeoms: THREE.BufferGeometry[] = [];
  const sportsBoxes: PolyBox[] = [];
  for (const poly of surveyGeometry.sports) {
    const g = flatShapeGeom(poly, 0.39);
    if (g) {
      sportsGeoms.push(g);
      sportsBoxes.push(toPolyBox(poly));
    }
  }
  const sportsGeometry = sportsGeoms.length ? mergeGeometries(sportsGeoms, false) : null;
  sportsGeoms.forEach((g) => g.dispose());
  const sportsOutlineGeometry = lineSegmentsFromPolylines(surveyGeometry.sports, 0.45);

  const waterGeoms: THREE.BufferGeometry[] = [];
  const waterBoxes: PolyBox[] = [];
  const waterShoreLines: (readonly (readonly number[])[])[] = [];
  for (const line of surveyGeometry.water) {
    if (
      line.length >= 4 &&
      Math.hypot(line[0][0] - line[line.length - 1][0], line[0][1] - line[line.length - 1][1]) < 8
    ) {
      const g = flatShapeGeom(line, 0.25);
      if (g) {
        waterGeoms.push(g);
        waterBoxes.push(toPolyBox(line));
        waterShoreLines.push(line);
      }
    } else {
      const rb = ribbonFromPolyline(line, 5.5, 0.25);
      if (rb) waterGeoms.push(rb);
    }
  }
  const waterGeometry = waterGeoms.length ? mergeGeometries(waterGeoms, false) : null;
  waterGeoms.forEach((g) => g.dispose());
  const waterShoreGeometry = lineSegmentsFromPolylines(waterShoreLines, 0.31);

  // 5) 건물 444동 + 건물 접지 그림자 스커트(1 draw call)
  const roofGeoms: THREE.BufferGeometry[] = [];
  const wallGeomsByCat: Record<Category, THREE.BufferGeometry[]> = {
    학술: [],
    행정: [],
    생활: [],
    문화: [],
  };
  const surrRoofGeoms: THREE.BufferGeometry[] = [];
  const surrWallGeoms: THREE.BufferGeometry[] = [];
  const passageCanopyGeoms: THREE.BufferGeometry[] = [];
  const passageOutlineLines: (readonly (readonly number[])[])[] = [];
  const shadowGeoms: THREE.BufferGeometry[] = [];
  const edgeVerts: number[] = [];
  const roofBoxes: CampusStaticAssets['roofBoxes'] = [];
  const buildingBoxes: PolyBox[] = [];

  campusFootprints.forEach((foot) => {
    buildingBoxes.push(toPolyBox(foot.points));
    const b = foot.buildingId ? BUILDING_BY_ID.get(foot.buildingId) : undefined;
    // ⑧ 연결통로·캐노피·필로티(B0014116)는 벽체 대신 지면 위가 뚫린 반투명 캐노피 지붕으로 표현
    if (foot.layer === PASSAGE_LAYER && !b) {
      const canopy = flatShapeGeom(foot.points, 4.4);
      if (canopy) {
        passageCanopyGeoms.push(canopy);
        passageOutlineLines.push(foot.points);
      }
      const shGeom = flatShapeGeom(foot.points, 0.44, 1.2, -0.9);
      if (shGeom) shadowGeoms.push(shGeom);
      return;
    }
    const isCampus = Boolean(b) || foot.campus;
    const category: Category = b?.category ?? '행정';
    const height = computeBuildingHeight(foot, b);

    // 태양광 방향(-450, 900, 420)에 맞춘 부드러운 접지 그림자
    const shOff = Math.min(4.8, 1.4 + height * 0.18);
    const shGeom = flatShapeGeom(foot.points, 0.44, shOff, -shOff * 0.72);
    if (shGeom) shadowGeoms.push(shGeom);

    const outline = new THREE.Shape();
    foot.points.forEach((p, i) => (i ? outline.lineTo(p[0], -p[1]) : outline.moveTo(p[0], -p[1])));
    outline.closePath();
    const geometry = new THREE.ExtrudeGeometry(outline, { depth: height, bevelEnabled: false, steps: 1 });
    geometry.rotateX(-Math.PI / 2);
    geometry.translate(0, 0.5, 0);

    const { roof, walls } = splitRoofAndWalls(geometry);
    if (isCampus) {
      if (roof) roofGeoms.push(roof);
      if (walls) wallGeomsByCat[category].push(walls);
    } else {
      if (roof) surrRoofGeoms.push(roof);
      if (walls) surrWallGeoms.push(walls);
    }

    const edgesGeom = new THREE.EdgesGeometry(geometry, 35);
    const posAttr = edgesGeom.getAttribute('position');
    for (let i = 0; i < posAttr.count; i++) {
      edgeVerts.push(posAttr.getX(i), posAttr.getY(i) + 0.04, posAttr.getZ(i));
    }
    edgesGeom.dispose();
    geometry.dispose();

    if (isCampus && foot.area > 500) {
      roofBoxes.push({
        x: foot.x,
        y: height + 1.3,
        z: foot.z,
        w: Math.min(14, foot.w * 0.2),
        d: Math.min(10, foot.d * 0.2),
      });
    }
  });

  const buildingShadowGeometry = shadowGeoms.length ? mergeGeometries(shadowGeoms, false) : null;
  shadowGeoms.forEach((g) => g.dispose());

  const roofGeometry = roofGeoms.length ? mergeGeometries(roofGeoms, false) : null;
  roofGeoms.forEach((g) => g.dispose());

  const wallGeometries: Partial<Record<Category, THREE.BufferGeometry>> = {};
  (Object.keys(wallGeomsByCat) as Category[]).forEach((cat) => {
    const list = wallGeomsByCat[cat];
    if (!list.length) return;
    const merged = mergeGeometries(list, false);
    if (merged) wallGeometries[cat] = merged;
    list.forEach((g) => g.dispose());
  });

  const surroundingRoofGeometry = surrRoofGeoms.length ? mergeGeometries(surrRoofGeoms, false) : null;
  const surroundingWallGeometry = surrWallGeoms.length ? mergeGeometries(surrWallGeoms, false) : null;
  surrRoofGeoms.forEach((g) => g.dispose());
  surrWallGeoms.forEach((g) => g.dispose());

  const passageCanopyGeometry = passageCanopyGeoms.length
    ? mergeGeometries(passageCanopyGeoms, false)
    : null;
  passageCanopyGeoms.forEach((g) => g.dispose());
  const passageOutlineGeometry = lineSegmentsFromPolylines(passageOutlineLines, 4.45);

  let buildingEdgeGeometry: THREE.BufferGeometry | null = null;
  if (edgeVerts.length > 0) {
    buildingEdgeGeometry = new THREE.BufferGeometry();
    buildingEdgeGeometry.setAttribute('position', new THREE.Float32BufferAttribute(edgeVerts, 3));
  }

  // 6) 목포대 도림캠퍼스 실측 식생 + 산림·녹지 숲 + 가로수 + 교내 조경수 (2 InstancedMeshes)
  let seed = 2281;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  // 도로 중심선/경계선 공간 해시(셀 20m)로 O(1) 도로 간섭 검사
  const roadGrid = new Map<string, { x: number; z: number }[]>();
  const addRoadSample = (x: number, z: number) => {
    const key = `${Math.floor(x / 20)},${Math.floor(z / 20)}`;
    const bucket = roadGrid.get(key);
    if (bucket) bucket.push({ x, z });
    else roadGrid.set(key, [{ x, z }]);
  };
  for (const line of surveyGeometry.roadCenterlines) {
    for (let i = 0; i < line.length - 1; i++) {
      const ax = line[i][0];
      const az = line[i][1];
      const bx = line[i + 1][0];
      const bz = line[i + 1][1];
      const len = Math.hypot(bx - ax, bz - az);
      const steps = Math.max(1, Math.ceil(len / 8));
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        addRoadSample(ax + (bx - ax) * t, az + (bz - az) * t);
      }
    }
  }
  const nearRoad = (x: number, z: number, minDist: number): boolean => {
    const cx = Math.floor(x / 20);
    const cz = Math.floor(z / 20);
    const d2 = minDist * minDist;
    for (let gx = cx - 1; gx <= cx + 1; gx++) {
      for (let gz = cz - 1; gz <= cz + 1; gz++) {
        const pts = roadGrid.get(`${gx},${gz}`);
        if (!pts) continue;
        for (let i = 0; i < pts.length; i++) {
          if ((pts[i].x - x) ** 2 + (pts[i].z - z) ** 2 < d2) return true;
        }
      }
    }
    return false;
  };

  // 나무끼리 최소 간격 유지용 공간 해시(셀 16m)
  const treeGrid = new Map<string, { x: number; z: number }[]>();
  const trees: CampusStaticAssets['trees'] = [];
  const nearTree = (x: number, z: number, minDist: number): boolean => {
    const cx = Math.floor(x / 16);
    const cz = Math.floor(z / 16);
    const d2 = minDist * minDist;
    for (let gx = cx - 1; gx <= cx + 1; gx++) {
      for (let gz = cz - 1; gz <= cz + 1; gz++) {
        const pts = treeGrid.get(`${gx},${gz}`);
        if (!pts) continue;
        for (let i = 0; i < pts.length; i++) {
          if ((pts[i].x - x) ** 2 + (pts[i].z - z) ** 2 < d2) return true;
        }
      }
    }
    return false;
  };

  const isInsideBounds = (x: number, z: number) =>
    x >= bMinX + 10 && x <= bMaxX - 10 && z >= bMinZ + 10 && z <= bMaxZ - 10;

  const isClear = (x: number, z: number, bldgPad: number, roadPad: number): boolean => {
    if (!isInsideBounds(x, z)) return false;
    if (Math.hypot(x - -500.5, z - 354.3) < 88) return false; // 종합운동장
    if (nearRoad(x, z, roadPad)) return false;
    if (inAnyPoly(x, z, buildingBoxes, bldgPad)) return false;
    if (inAnyPoly(x, z, waterBoxes, 4.5)) return false;
    if (inAnyPoly(x, z, sportsBoxes, 4.0)) return false;
    if (inAnyPoly(x, z, plazaBoxes, 2.5)) return false;
    if (inAnyPoly(x, z, roadPolyBoxes, 2.0)) return false;
    return true;
  };

  const pushTree = (
    x: number,
    z: number,
    minTreeDist: number,
    style: 'surveyed' | 'forest' | 'avenue' | 'park',
  ) => {
    if (nearTree(x, z, minTreeDist)) return;
    const cx = Math.floor(x / 16);
    const cz = Math.floor(z / 16);
    const key = `${cx},${cz}`;
    const bucket = treeGrid.get(key);
    if (bucket) bucket.push({ x, z });
    else treeGrid.set(key, [{ x, z }]);

    if (style === 'forest') {
      trees.push({
        x,
        z,
        size: 3.1 + rnd() * 2.2,
        heightRatio: 1.15 + rnd() * 0.45,
        rot: rnd() * 6.28,
        hue: 0.24 + rnd() * 0.08,
        sat: 0.22 + rnd() * 0.12,
        lit: 0.34 + rnd() * 0.14,
      });
    } else if (style === 'avenue') {
      trees.push({
        x,
        z,
        size: 2.3 + rnd() * 0.9,
        heightRatio: 1.2 + rnd() * 0.2,
        rot: rnd() * 6.28,
        hue: 0.23 + rnd() * 0.04,
        sat: 0.26 + rnd() * 0.08,
        lit: 0.43 + rnd() * 0.09,
      });
    } else {
      trees.push({
        x,
        z,
        size: 2.6 + rnd() * 1.5,
        heightRatio: 1.15 + rnd() * 0.3,
        rot: rnd() * 6.28,
        hue: 0.24 + rnd() * 0.06,
        sat: 0.24 + rnd() * 0.1,
        lit: 0.39 + rnd() * 0.12,
      });
    }
  };

  // 6-1) 수치지도 실측 수목 위치(D0015211 / D0015212)
  for (const pt of surveyGeometry.treePoints) {
    const [x, z] = pt;
    if (isClear(x, z, 3.0, 5.0)) {
      pushTree(x, z, 5.0, 'surveyed');
    }
  }

  // 6-2) 산림·녹지(D0015112) 내부 집중 식재 — 빈 야산·공원 여백을 울창한 숲으로 채움
  for (const box of greenBoxes) {
    const step = box.area >= 3000 ? 15.5 : 13.0;
    for (let gx = box.minX + 5; gx <= box.maxX - 5; gx += step) {
      for (let gz = box.minZ + 5; gz <= box.maxZ - 5; gz += step) {
        if (trees.length >= 1050) break;
        const x = gx + (rnd() - 0.5) * step * 0.72;
        const z = gz + (rnd() - 0.5) * step * 0.72;
        if (!pointInPolygon2D(x, z, box.pts)) continue;
        if (!isClear(x, z, 5.5, 8.0)) continue;
        pushTree(x, z, box.area >= 3000 ? 10.5 : 9.0, box.area >= 2200 ? 'forest' : 'park');
      }
      if (trees.length >= 1050) break;
    }
  }

  // 6-3) 도림캠퍼스 동·북쪽 야산 구릉지(등고선 상승 구역) 자연 숲 보강
  for (let gx = bMinX + 18; gx <= bMaxX - 18; gx += 20) {
    for (let gz = bMinZ + 18; gz <= bMaxZ - 18; gz += 20) {
      if (trees.length >= 1260) break;
      // 동쪽 승달산 자락(x > 210), 북쪽 능선(z < -360), 남동쪽 숲(x > 80 && z > 320), 도림저수지 주변
      const isHillside =
        gx > 210 ||
        gz < -360 ||
        (gx > 80 && gz > 310) ||
        (gx < -240 && gz > 470);
      if (!isHillside) continue;
      if (rnd() > 0.72) continue;
      const x = gx + (rnd() - 0.5) * 14;
      const z = gz + (rnd() - 0.5) * 14;
      if (!isClear(x, z, 7.0, 9.5)) continue;
      pushTree(x, z, 12.0, 'forest');
    }
    if (trees.length >= 1260) break;
  }

  // 6-4) 캠퍼스 주요 도로변 가로수열
  for (const line of surveyGeometry.roadCenterlines) {
    let acc = 14;
    for (let i = 0; i < line.length - 1; i++) {
      if (trees.length >= 1420) break;
      const ax = line[i][0];
      const az = line[i][1];
      const bx = line[i + 1][0];
      const bz = line[i + 1][1];
      const segLen = Math.hypot(bx - ax, bz - az);
      if (segLen < 2) continue;
      const nx = -(bz - az) / segLen;
      const nz = (bx - ax) / segLen;
      let walked = 0;
      while (walked + acc <= segLen && trees.length < 1420) {
        walked += acc;
        const t = walked / segLen;
        const px = ax + (bx - ax) * t;
        const pz = az + (bz - az) * t;
        for (const side of [-1, 1]) {
          const tx = px + nx * side * 7.2;
          const tz = pz + nz * side * 7.2;
          if (isClear(tx, tz, 4.5, 5.6)) {
            pushTree(tx, tz, 14.0, 'avenue');
          }
        }
        acc = 28 + rnd() * 8;
      }
      acc -= segLen - walked;
    }
  }

  // 6-5) 교내 공터·잔디밭 포인트 조경수
  for (let k = 0; k < 1400 && trees.length < 1520; k++) {
    const x = bMinX + 20 + rnd() * (bMaxX - bMinX - 40);
    const z = bMinZ + 20 + rnd() * (bMaxZ - bMinZ - 40);
    if (!isClear(x, z, 7.5, 10.0)) continue;
    pushTree(x, z, 16.0, 'park');
  }

  // 7) 실측 캠퍼스 가로등·전주(C0285311) — 건물과 겹치지 않는 핵심 구역만 선별
  const lightPoles: { x: number; z: number }[] = [];
  for (const pt of surveyGeometry.lightPoles) {
    const [x, z] = pt;
    if (!isInsideBounds(x, z)) continue;
    if (inAnyPoly(x, z, buildingBoxes, 1.5)) continue;
    if (inAnyPoly(x, z, waterBoxes, 2.0)) continue;
    lightPoles.push({ x, z });
  }

  cachedAssets = {
    baseGeometry,
    borderGeometry,
    forestGreensGeometry,
    lawnGreensGeometry,
    contoursGeometry,
    indexContoursGeometry,
    slopesGeometry,
    fencesGeometry,
    roadPolygonsGeometry,
    plazasGeometry,
    plazaOutlineGeometry,
    roadRibbonGeometry,
    surveyRoadGeometry,
    centerlineGeometry,
    waterGeometry,
    waterShoreGeometry,
    sportsGeometry,
    sportsOutlineGeometry,
    stadiumTrackGeometry,
    buildingShadowGeometry,
    roofGeometry,
    wallGeometries,
    surroundingRoofGeometry,
    surroundingWallGeometry,
    passageCanopyGeometry,
    passageOutlineGeometry,
    buildingEdgeGeometry,
    roofBoxes,
    trees,
    lightPoles,
  };
  return cachedAssets;
}
