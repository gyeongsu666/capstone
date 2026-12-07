import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { latLngToScene } from '@/map/campus3d/campusGeo';
import { type MapPolylineProps, type RouteVisualVariant } from '@/map/primitives';
import { ringKey } from '@/map/ringKey';

export interface BuiltRoute {
  group: THREE.Group;
  scenePts: { x: number; z: number }[];
}

interface VariantStyle {
  elevation: number;
  radius: number;
  dashed: boolean;
  dashLen: number;
  gapLen: number;
  shadowWidth: number;
  shadowOpacity: number;
  showArrows: boolean;
  arrowSpacing: number;
  showPillars: boolean;
  emissiveIntensity: number;
  tubeSegments: number;
}

function resolveVariant(spec: MapPolylineProps): RouteVisualVariant {
  if (spec.variant) return spec.variant;
  const w = spec.strokeWeight ?? 3;
  const dashed = Boolean(spec.strokeStyle && spec.strokeStyle !== 'solid');
  if (w >= 5 && !dashed) return 'route';
  if (w >= 5 && dashed) return 'pending';
  if (w >= 4) return 'selected';
  if (dashed && w >= 3) return 'detour';
  return 'edge';
}

const STYLES: Record<RouteVisualVariant, VariantStyle> = {
  route: {
    elevation: 10.5,
    radius: 1.65,
    dashed: false,
    dashLen: 0,
    gapLen: 0,
    shadowWidth: 4.4,
    shadowOpacity: 0.24,
    showArrows: true,
    arrowSpacing: 46,
    showPillars: true,
    emissiveIntensity: 0.32,
    tubeSegments: 8,
  },
  pending: {
    elevation: 9.8,
    radius: 1.8,
    dashed: true,
    dashLen: 11,
    gapLen: 6.5,
    shadowWidth: 5.0,
    shadowOpacity: 0.2,
    showArrows: true,
    arrowSpacing: 46,
    showPillars: true,
    emissiveIntensity: 0.35,
    tubeSegments: 7,
  },
  selected: {
    elevation: 9.2,
    radius: 1.85,
    dashed: false,
    dashLen: 0,
    gapLen: 0,
    shadowWidth: 5.2,
    shadowOpacity: 0.24,
    showArrows: true,
    arrowSpacing: 44,
    showPillars: true,
    emissiveIntensity: 0.34,
    tubeSegments: 8,
  },
  draft: {
    elevation: 10.0,
    radius: 1.8,
    dashed: true,
    dashLen: 10,
    gapLen: 5.5,
    shadowWidth: 5.0,
    shadowOpacity: 0.22,
    showArrows: true,
    arrowSpacing: 42,
    showPillars: true,
    emissiveIntensity: 0.38,
    tubeSegments: 7,
  },
  detour: {
    elevation: 5.5,
    radius: 1.0,
    dashed: true,
    dashLen: 9,
    gapLen: 6,
    shadowWidth: 3.0,
    shadowOpacity: 0.14,
    showArrows: false,
    arrowSpacing: 60,
    showPillars: false,
    emissiveIntensity: 0.25,
    tubeSegments: 6,
  },
  edge: {
    elevation: 4.5,
    radius: 0.75,
    dashed: false,
    dashLen: 0,
    gapLen: 0,
    shadowWidth: 2.2,
    shadowOpacity: 0.11,
    showArrows: false,
    arrowSpacing: 70,
    showPillars: false,
    emissiveIntensity: 0.2,
    tubeSegments: 5,
  },
};

const UP = new THREE.Vector3(0, 1, 0);

/** 두 3D 점 사이를 잇는 원통(파이프) 지오메트리(연속 파이프는 openEnded=true로 내부 끝면 제거) */
function cylinderBetween(
  a: THREE.Vector3,
  b: THREE.Vector3,
  radius: number,
  radialSegments: number,
  openEnded = false,
): THREE.BufferGeometry | null {
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = dir.length();
  if (len < 0.15) return null;
  const geom = new THREE.CylinderGeometry(radius, radius, len, radialSegments, 1, openEnded);
  const mid = new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5);
  const quat = new THREE.Quaternion().setFromUnitVectors(UP, dir.normalize());
  const mat4 = new THREE.Matrix4().compose(mid, quat, new THREE.Vector3(1, 1, 1));
  geom.applyMatrix4(mat4);
  return geom;
}

/** 경로 바닥 투영 그림자 리본(입체 부유감을 만드는 핵심 요소) */
function buildGroundShadowGeom(
  pts: { x: number; z: number }[],
  width: number,
  y: number,
): THREE.BufferGeometry | null {
  if (pts.length < 2) return null;
  const half = width * 0.5;
  const verts: number[] = [];
  const indices: number[] = [];
  let v = 0;

  for (let i = 0; i < pts.length - 1; i++) {
    const ax = pts[i].x;
    const az = pts[i].z;
    const bx = pts[i + 1].x;
    const bz = pts[i + 1].z;
    const dx = bx - ax;
    const dz = bz - az;
    const len = Math.hypot(dx, dz);
    if (len < 0.15) continue;
    const nx = (-dz / len) * half;
    const nz = (dx / len) * half;
    verts.push(ax + nx, y, az + nz, ax - nx, y, az - nz, bx + nx, y, bz + nz, bx - nx, y, bz - nz);
    indices.push(v, v + 2, v + 1, v + 1, v + 2, v + 3);
    v += 4;
  }

  if (verts.length === 0) return null;
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geom.setIndex(indices);
  return geom;
}

/**
 * 입체 3D 경로 그룹 생성:
 * 1) 지면 투영 그림자 리본 (높이감·공간 위치 인지)
 * 2) 공중에 떠 있는 입체 3D 튜브 + 꺾임점 이음새 구(끊김 없는 깔끔한 파이프)
 * 3) 주요 지점 수직 지지 기둥 + 바닥 링 (지표면 위치 고정)
 * 4) 진행 방향 3D 화살표 콘 (이동 방향 한눈에 파악)
 */
/** ⑤ 지오메트리 재구축이 필요한지 판별하는 키(색상·투명도만 바뀌면 재질만 갱신한다). */
export function routeGeometryKey(spec: MapPolylineProps): string {
  return `${ringKey(spec.path)}|${resolveVariant(spec)}|${spec.zIndex ?? 4}`;
}

/** ⑤ 경로 지오메트리가 같을 때 튜브를 다시 만들지 않고 기존 머티리얼의 색상·투명도만 갱신한다. */
export function update3DRouteStyle(group: THREE.Group, spec: MapPolylineProps): void {
  const variant = resolveVariant(spec);
  const style = STYLES[variant];
  const opacity = spec.strokeOpacity ?? 0.95;
  const baseColor = new THREE.Color(spec.strokeColor ?? '#1677ff');

  group.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    const role = child.userData.role as string | undefined;
    const mat = child.material;
    if (role === 'shadow' && mat instanceof THREE.MeshBasicMaterial) {
      mat.opacity = style.shadowOpacity * opacity;
      mat.needsUpdate = true;
    } else if (role === 'tube' && mat instanceof THREE.MeshLambertMaterial) {
      mat.color.copy(baseColor);
      mat.emissive.copy(baseColor);
      mat.opacity = opacity;
      const nextTrans = opacity < 0.99;
      if (mat.transparent !== nextTrans) {
        mat.transparent = nextTrans;
        mat.needsUpdate = true;
      }
    } else if (role === 'pillar' && mat instanceof THREE.MeshBasicMaterial) {
      mat.color.copy(baseColor);
      mat.opacity = 0.42 * opacity;
    } else if (role === 'ring' && mat instanceof THREE.MeshBasicMaterial) {
      mat.color.copy(baseColor);
      mat.opacity = 0.7 * opacity;
    }
  });
}

export function build3DRouteGroup(spec: MapPolylineProps): BuiltRoute {
  const group = new THREE.Group();
  if (!spec.path || spec.path.length < 2) return { group, scenePts: [] };

  // 연속 중복 점 제거
  const rawPts = spec.path.map((p) => latLngToScene(p));
  const scenePts: { x: number; z: number }[] = [rawPts[0]];
  for (let i = 1; i < rawPts.length; i++) {
    const prev = scenePts[scenePts.length - 1];
    if (Math.hypot(rawPts[i].x - prev.x, rawPts[i].z - prev.z) >= 0.3) {
      scenePts.push(rawPts[i]);
    }
  }
  if (scenePts.length < 2) return { group, scenePts };

  const variant = resolveVariant(spec);
  const style = STYLES[variant];
  const zIdx = spec.zIndex ?? 4;
  const opacity = spec.strokeOpacity ?? 0.95;
  const baseColor = new THREE.Color(spec.strokeColor ?? '#1677ff');
  const y = style.elevation + (zIdx - 4) * 0.3;
  const groundY = 0.7 + Math.min(zIdx, 10) * 0.04;

  // 1) 지면 투영 그림자 리본
  const shadowGeom = buildGroundShadowGeom(scenePts, style.shadowWidth, groundY);
  if (shadowGeom) {
    const shadowMat = new THREE.MeshBasicMaterial({
      color: '#1b2822',
      transparent: true,
      opacity: style.shadowOpacity * opacity,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const shadowMesh = new THREE.Mesh(shadowGeom, shadowMat);
    shadowMesh.userData.role = 'shadow';
    shadowMesh.renderOrder = 8 + zIdx;
    group.add(shadowMesh);
  }

  // 2) 입체 3D 튜브 / 점선 캡슐(모든 구간을 1개 지오메트리로 병합 → 1 draw call)
  const tubeParts: THREE.BufferGeometry[] = [];
  const pts3D = scenePts.map((p) => new THREE.Vector3(p.x, y, p.z));

  if (!style.dashed) {
    for (let i = 0; i < pts3D.length - 1; i++) {
      const seg = cylinderBetween(pts3D[i], pts3D[i + 1], style.radius, style.tubeSegments, true);
      if (seg) tubeParts.push(seg);
    }
    // 꺾임점 이음새 구(각진 모서리 없이 매끄러운 3D 파이프)
    if (style.radius >= 1.2) {
      for (let i = 0; i < pts3D.length; i++) {
        const joint = new THREE.SphereGeometry(style.radius * 1.04, style.tubeSegments, 5);
        joint.translate(pts3D[i].x, pts3D[i].y, pts3D[i].z);
        tubeParts.push(joint);
      }
    }
  } else {
    // 점선 k번째 조각은 경로 전체 거리 [k*cycle, k*cycle + dashLen] 구간이다.
    // 거리를 누적(phase += step)하면 부동소수점 오차로 step이 0에 수렴해 무한 루프가 나므로
    // 정수 k로 조각을 세어 반드시 끝나게 한다.
    const cycle = Math.max(0.5, style.dashLen + style.gapLen);
    let walked = 0;
    for (let i = 0; i < pts3D.length - 1; i++) {
      const a = pts3D[i];
      const b = pts3D[i + 1];
      const segLen = a.distanceTo(b);
      const segStart = walked;
      const segEnd = walked + segLen;
      walked = segEnd;
      if (segLen < 0.2) continue;
      for (let k = Math.floor(segStart / cycle); k * cycle < segEnd; k++) {
        const s = Math.max(k * cycle, segStart);
        const e = Math.min(k * cycle + style.dashLen, segEnd);
        if (e - s < 0.8) continue;
        const p1 = a.clone().lerp(b, (s - segStart) / segLen);
        const p2 = a.clone().lerp(b, (e - segStart) / segLen);
        const cyl = cylinderBetween(p1, p2, style.radius, style.tubeSegments);
        if (cyl) tubeParts.push(cyl);
      }
    }
  }

  if (tubeParts.length > 0) {
    const nonIdxParts = tubeParts.map((g) => (g.index ? g.toNonIndexed() : g));
    const mergedTube = mergeGeometries(nonIdxParts, false);
    tubeParts.forEach((g) => g.dispose());
    nonIdxParts.forEach((g) => g.dispose());
    if (mergedTube) {
      const tubeMat = new THREE.MeshLambertMaterial({
        color: baseColor,
        emissive: baseColor,
        emissiveIntensity: style.emissiveIntensity,
        transparent: opacity < 0.99,
        opacity,
      });
      const tubeMesh = new THREE.Mesh(mergedTube, tubeMat);
      tubeMesh.userData.role = 'tube';
      tubeMesh.renderOrder = 22 + zIdx;
      group.add(tubeMesh);
    }
  }

  // 3) 수직 지지 핀 + 바닥 링 (강조 경로의 시작·끝·주요 꺾임점)
  if (style.showPillars) {
    const pillarParts: THREE.BufferGeometry[] = [];
    const ringParts: THREE.BufferGeometry[] = [];
    const stemHeight = Math.max(0.2, y - groundY);
    const stemY = groundY + stemHeight * 0.5;

    // 너무 촘촘한 점은 건너뛰어 깔끔하게 표시(시작·끝은 항상 포함)
    const pinIndices: number[] = [0];
    let accDist = 0;
    for (let i = 1; i < scenePts.length - 1; i++) {
      accDist += Math.hypot(scenePts[i].x - scenePts[i - 1].x, scenePts[i].z - scenePts[i - 1].z);
      if (accDist >= 28.0) {
        pinIndices.push(i);
        accDist = 0;
      }
    }
    pinIndices.push(scenePts.length - 1);

    for (const idx of pinIndices) {
      const p = scenePts[idx];
      const isEnd = idx === 0 || idx === scenePts.length - 1;
      const stem = new THREE.CylinderGeometry(
        isEnd ? 0.55 : 0.38,
        isEnd ? 0.55 : 0.38,
        stemHeight,
        6,
      );
      stem.translate(p.x, stemY, p.z);
      pillarParts.push(stem);

      const ring = new THREE.RingGeometry(isEnd ? 2.0 : 1.3, isEnd ? 3.6 : 2.5, 16);
      ring.rotateX(-Math.PI / 2);
      ring.translate(p.x, groundY + 0.12, p.z);
      ringParts.push(ring);
    }

    if (pillarParts.length > 0) {
      const nonIdx = pillarParts.map((g) => (g.index ? g.toNonIndexed() : g));
      const mergedPillars = mergeGeometries(nonIdx, false);
      pillarParts.forEach((g) => g.dispose());
      nonIdx.forEach((g) => g.dispose());
      if (mergedPillars) {
        const pillarMat = new THREE.MeshBasicMaterial({
          color: baseColor,
          transparent: true,
          opacity: 0.42 * opacity,
          depthWrite: false,
        });
        const mesh = new THREE.Mesh(mergedPillars, pillarMat);
        mesh.userData.role = 'pillar';
        mesh.renderOrder = 18 + zIdx;
        group.add(mesh);
      }
    }

    if (ringParts.length > 0) {
      const nonIdx = ringParts.map((g) => (g.index ? g.toNonIndexed() : g));
      const mergedRings = mergeGeometries(nonIdx, false);
      ringParts.forEach((g) => g.dispose());
      nonIdx.forEach((g) => g.dispose());
      if (mergedRings) {
        const ringMat = new THREE.MeshBasicMaterial({
          color: baseColor,
          transparent: true,
          opacity: 0.7 * opacity,
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        const mesh = new THREE.Mesh(mergedRings, ringMat);
        mesh.userData.role = 'ring';
        mesh.renderOrder = 19 + zIdx;
        group.add(mesh);
      }
    }
  }

  // 4) 3D 진행 방향 화살표(흰색 입체 콘)
  if (style.showArrows) {
    const arrowParts: THREE.BufferGeometry[] = [];
    let totalLen = 0;
    for (let i = 0; i < pts3D.length - 1; i++) {
      totalLen += pts3D[i].distanceTo(pts3D[i + 1]);
    }
    const spacing = Math.min(style.arrowSpacing, Math.max(18, totalLen * 0.42));
    let nextArrowAt = Math.min(spacing * 0.55, totalLen * 0.5);
    let walked = 0;

    for (let i = 0; i < pts3D.length - 1; i++) {
      const a = pts3D[i];
      const b = pts3D[i + 1];
      const segLen = a.distanceTo(b);
      if (segLen < 0.8) {
        walked += segLen;
        continue;
      }
      const dir = new THREE.Vector3().subVectors(b, a).normalize();
      const quat = new THREE.Quaternion().setFromUnitVectors(UP, dir);

      while (nextArrowAt <= walked + segLen - 4.0) {
        const t = (nextArrowAt - walked) / segLen;
        const pos = a.clone().lerp(b, t);
        pos.y += style.radius + 1.5;
        const cone = new THREE.ConeGeometry(2.2, 5.5, 6);
        const m4 = new THREE.Matrix4().compose(pos, quat, new THREE.Vector3(1, 1, 1));
        cone.applyMatrix4(m4);
        arrowParts.push(cone);
        nextArrowAt += spacing;
      }
      walked += segLen;
    }

    if (arrowParts.length > 0) {
      const nonIdx = arrowParts.map((g) => (g.index ? g.toNonIndexed() : g));
      const mergedArrows = mergeGeometries(nonIdx, false);
      arrowParts.forEach((g) => g.dispose());
      nonIdx.forEach((g) => g.dispose());
      if (mergedArrows) {
        const arrowMat = new THREE.MeshLambertMaterial({
          color: '#ffffff',
          emissive: '#ffffff',
          emissiveIntensity: 0.45,
        });
        const mesh = new THREE.Mesh(mergedArrows, arrowMat);
        mesh.renderOrder = 26 + zIdx;
        group.add(mesh);
      }
    }
  }

  return { group, scenePts };
}
