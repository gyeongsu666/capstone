import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { buildings, type Building, type Category } from '@/map/campus3d/campus-data';
import { surveyGeometry } from '@/map/campus3d/campus-geometry';
import { campusFootprints } from '@/map/campus3d/campus-assignments';

export const BUILDING_BY_ID = new Map<string, Building>(buildings.map((b) => [b.id, b]));

export interface CampusStaticAssets {
  baseGeometry: THREE.BufferGeometry;
  borderGeometry: THREE.BufferGeometry;
  greensGeometry: THREE.BufferGeometry | null;
  roadPolygonsGeometry: THREE.BufferGeometry | null;
  roadRibbonGeometry: THREE.BufferGeometry | null;
  surveyRoadGeometry: THREE.BufferGeometry | null;
  centerlineGeometry: THREE.BufferGeometry | null;
  waterGeometry: THREE.BufferGeometry | null;
  sportsGeometry: THREE.BufferGeometry | null;
  stadiumTrackGeometry: THREE.BufferGeometry | null;
  roofGeometry: THREE.BufferGeometry | null;
  wallGeometries: Partial<Record<Category, THREE.BufferGeometry>>;
  surroundingRoofGeometry: THREE.BufferGeometry | null;
  surroundingWallGeometry: THREE.BufferGeometry | null;
  buildingEdgeGeometry: THREE.BufferGeometry | null;
  roofBoxes: { x: number; y: number; z: number; w: number; d: number }[];
  trees: { x: number; z: number; size: number; rot: number; hue: number; sat: number; lit: number }[];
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

function flatShapeGeom(points: readonly (readonly number[])[], y: number): THREE.BufferGeometry | null {
  if (points.length < 3) return null;
  const sh = new THREE.Shape();
  points.forEach((p, i) => (i ? sh.lineTo(p[0], -p[1]) : sh.moveTo(p[0], -p[1])));
  sh.closePath();
  const g = new THREE.ShapeGeometry(sh);
  g.rotateX(-Math.PI / 2);
  g.translate(0, y, 0);
  const nonIdx = g.index ? g.toNonIndexed() : g;
  if (nonIdx !== g) g.dispose();
  // Ensure consistent attributes (position + normal)
  nonIdx.deleteAttribute('uv');
  return nonIdx;
}

function ribbonFromPolyline(points: readonly (readonly number[])[], width: number, y: number): THREE.BufferGeometry | null {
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
    // 2 triangles (non-indexed)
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

let cachedAssets: CampusStaticAssets | null = null;

/**
 * 2025 국토지리정보원 수치지도 DXF(EPSG:5186, 1:1 실제 미터) 기반 정적 캠퍼스 지오메트리를
 * 세션당 최초 1회 생성·병합해 캐시한다.
 */
export function getCampusStaticAssets(): CampusStaticAssets {
  if (cachedAssets) return cachedAssets;

  const boundary = surveyGeometry.boundary;
  const campusShape = new THREE.Shape();
  boundary.forEach((p, i) => (i ? campusShape.lineTo(p[0], -p[1]) : campusShape.moveTo(p[0], -p[1])));
  campusShape.closePath();
  const baseGeometry = new THREE.ExtrudeGeometry(campusShape, {
    depth: 10,
    bevelEnabled: false,
    steps: 1,
  });
  baseGeometry.rotateX(-Math.PI / 2);

  const borderGeometry = new THREE.BufferGeometry().setFromPoints(
    boundary.map((p) => new THREE.Vector3(p[0], 0.2, p[1])),
  );

  // 1) 녹지·산림 구역(D0015112)
  const greenGeoms: THREE.BufferGeometry[] = [];
  for (const poly of surveyGeometry.greens) {
    const g = flatShapeGeom(poly, 0.14);
    if (g) greenGeoms.push(g);
  }
  const greensGeometry = greenGeoms.length ? mergeGeometries(greenGeoms, false) : null;
  greenGeoms.forEach((g) => g.dispose());

  // 2) 도로 포장면·광장·주차장(A0033324 / A0053326) + 종합운동장(A2) 분리
  const roadPolyGeoms: THREE.BufferGeometry[] = [];
  const stadiumTrackGeoms: THREE.BufferGeometry[] = [];
  for (const poly of surveyGeometry.roadPolygons) {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const p of poly) {
      if (p[0] < minX) minX = p[0];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] < minZ) minZ = p[1];
      if (p[1] > maxZ) maxZ = p[1];
    }
    const cx = (minX + maxX) * 0.5;
    const cz = (minZ + maxZ) * 0.5;
    const isStadium = Math.hypot(cx - -500.5, cz - 354.3) < 40 && maxX - minX > 90;
    const g = flatShapeGeom(poly, isStadium ? 0.36 : 0.26);
    if (!g) continue;
    if (isStadium) stadiumTrackGeoms.push(g);
    else roadPolyGeoms.push(g);
  }
  const roadPolygonsGeometry = roadPolyGeoms.length ? mergeGeometries(roadPolyGeoms, false) : null;
  const stadiumTrackGeometry = stadiumTrackGeoms.length ? mergeGeometries(stadiumTrackGeoms, false) : null;
  roadPolyGeoms.forEach((g) => g.dispose());
  stadiumTrackGeoms.forEach((g) => g.dispose());

  // 3) 도로 중심선 기반 도로 포장 띠(폭 7.5m, 시원한 실제 폭) + 도로 경계선(A001*) + 중심선(A002*)
  const ribbonGeoms: THREE.BufferGeometry[] = [];
  const centerVerts: number[] = [];
  for (const line of surveyGeometry.roadCenterlines) {
    const rb = ribbonFromPolyline(line, 7.5, 0.3);
    if (rb) ribbonGeoms.push(rb);
    for (let i = 0; i < line.length - 1; i++) {
      centerVerts.push(line[i][0], 0.38, line[i][1], line[i + 1][0], 0.38, line[i + 1][1]);
    }
  }
  const roadRibbonGeometry = ribbonGeoms.length ? mergeGeometries(ribbonGeoms, false) : null;
  ribbonGeoms.forEach((g) => g.dispose());

  let centerlineGeometry: THREE.BufferGeometry | null = null;
  if (centerVerts.length > 0) {
    centerlineGeometry = new THREE.BufferGeometry();
    centerlineGeometry.setAttribute('position', new THREE.Float32BufferAttribute(centerVerts, 3));
  }

  const surveyRoadVerts: number[] = [];
  for (const line of surveyGeometry.roads) {
    for (let i = 0; i < line.length - 1; i++) {
      surveyRoadVerts.push(line[i][0], 0.42, line[i][1], line[i + 1][0], 0.42, line[i + 1][1]);
    }
  }
  let surveyRoadGeometry: THREE.BufferGeometry | null = null;
  if (surveyRoadVerts.length > 0) {
    surveyRoadGeometry = new THREE.BufferGeometry();
    surveyRoadGeometry.setAttribute('position', new THREE.Float32BufferAttribute(surveyRoadVerts, 3));
  }

  // 4) 구기장/운동장(C0523121) & 수계/도림저수지(E002/E005)
  const sportsGeoms: THREE.BufferGeometry[] = [];
  for (const poly of surveyGeometry.sports) {
    const g = flatShapeGeom(poly, 0.38);
    if (g) sportsGeoms.push(g);
  }
  const sportsGeometry = sportsGeoms.length ? mergeGeometries(sportsGeoms, false) : null;
  sportsGeoms.forEach((g) => g.dispose());

  const waterGeoms: THREE.BufferGeometry[] = [];
  for (const line of surveyGeometry.water) {
    if (line.length >= 4 && Math.hypot(line[0][0] - line[line.length - 1][0], line[0][1] - line[line.length - 1][1]) < 8) {
      const g = flatShapeGeom(line, 0.22);
      if (g) waterGeoms.push(g);
    } else {
      const rb = ribbonFromPolyline(line, 6.0, 0.22);
      if (rb) waterGeoms.push(rb);
    }
  }
  const waterGeometry = waterGeoms.length ? mergeGeometries(waterGeoms, false) : null;
  waterGeoms.forEach((g) => g.dispose());

  // 5) 건물 466동 (캠퍼스 건물 = 카테고리 색상, 주변 민가/원룸 = 은은한 연회색)
  const roofGeoms: THREE.BufferGeometry[] = [];
  const wallGeomsByCat: Record<Category, THREE.BufferGeometry[]> = {
    학술: [],
    행정: [],
    생활: [],
    문화: [],
  };
  const surrRoofGeoms: THREE.BufferGeometry[] = [];
  const surrWallGeoms: THREE.BufferGeometry[] = [];
  const edgeVerts: number[] = [];
  const roofBoxes: CampusStaticAssets['roofBoxes'] = [];

  campusFootprints.forEach((foot) => {
    const b = foot.buildingId ? BUILDING_BY_ID.get(foot.buildingId) : undefined;
    const isCampus = Boolean(b) || foot.campus;
    const category: Category = b?.category ?? '행정';
    // 1:1 실제 미터 높이(대학 건물 7~24m, 주변 건물 6~10m)
    const height = b
      ? Math.max(4, b.h)
      : isCampus
        ? Math.max(6, Math.min(14, Math.sqrt(foot.area) * 0.32))
        : Math.max(5.5, Math.min(10.5, Math.sqrt(foot.area) * 0.38));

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

  let buildingEdgeGeometry: THREE.BufferGeometry | null = null;
  if (edgeVerts.length > 0) {
    buildingEdgeGeometry = new THREE.BufferGeometry();
    buildingEdgeGeometry.setAttribute('position', new THREE.Float32BufferAttribute(edgeVerts, 3));
  }

  // 6) 자연스러운 캠퍼스 나무(1:1 미터 비율, 건물·도로와 충분한 여백 확보)
  let seed = 2281;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const trees: CampusStaticAssets['trees'] = [];
  const roadPts: { x: number; z: number }[] = [];
  for (const line of surveyGeometry.roadCenterlines) {
    for (let i = 0; i < line.length; i += 2) {
      roadPts.push({ x: line[i][0], z: line[i][1] });
    }
  }
  for (let k = 0; k < 1800 && trees.length < 220; k++) {
    const x = -560 + rnd() * 1120;
    const z = -540 + rnd() * 1120;
    if (
      campusFootprints.some((f) => Math.abs(x - f.x) < f.w * 0.5 + 8 && Math.abs(z - f.z) < f.d * 0.5 + 8)
    ) {
      continue;
    }
    if (Math.hypot(x - -500.5, z - 354.3) < 90) continue;
    if (roadPts.some((p) => (p.x - x) ** 2 + (p.z - z) ** 2 < 16 * 16)) continue;
    trees.push({
      x,
      z,
      size: 2.6 + rnd() * 1.6,
      rot: rnd() * 6,
      hue: 0.24 + rnd() * 0.04,
      sat: 0.22 + rnd() * 0.08,
      lit: 0.42 + rnd() * 0.12,
    });
  }

  cachedAssets = {
    baseGeometry,
    borderGeometry,
    greensGeometry,
    roadPolygonsGeometry,
    roadRibbonGeometry,
    surveyRoadGeometry,
    centerlineGeometry,
    waterGeometry,
    sportsGeometry,
    stadiumTrackGeometry,
    roofGeometry,
    wallGeometries,
    surroundingRoofGeometry,
    surroundingWallGeometry,
    buildingEdgeGeometry,
    roofBoxes,
    trees,
  };
  return cachedAssets;
}
