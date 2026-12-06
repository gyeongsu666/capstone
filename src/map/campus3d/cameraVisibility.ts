import * as THREE from 'three';
import type { LatLngView } from '@/api/view';
import { offset } from '@/map/geo';
import { campusFootprints } from '@/map/campus3d/campus-assignments';
import { latLngToScene, sceneToLatLng } from '@/map/campus3d/campusGeo';
import { BUILDING_BY_ID } from '@/map/campus3d/campusStaticCache';

/** 캠퍼스 건물 크기에 맞춘 기본 CCTV 시야 반경(m) */
export const CAMPUS_FOV_RADIUS_M = 45;

interface BuildingCollider {
  points: readonly (readonly number[])[];
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  topY: number;
}

let cachedColliders: BuildingCollider[] | null = null;

function getBuildingColliders(): BuildingCollider[] {
  if (cachedColliders) return cachedColliders;
  cachedColliders = campusFootprints
    .filter((f) => f.points.length >= 3)
    .map((foot) => {
      const b = foot.buildingId ? BUILDING_BY_ID.get(foot.buildingId) : undefined;
      const isCampus = Boolean(b) || foot.campus;
      const height = b
        ? Math.max(4, b.h)
        : isCampus
          ? Math.max(6, Math.min(14, Math.sqrt(foot.area) * 0.32))
          : Math.max(5.5, Math.min(10.5, Math.sqrt(foot.area) * 0.38));
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (const p of foot.points) {
        if (p[0] < minX) minX = p[0];
        if (p[0] > maxX) maxX = p[0];
        if (p[1] < minZ) minZ = p[1];
        if (p[1] > maxZ) maxZ = p[1];
      }
      return {
        points: foot.points,
        minX,
        maxX,
        minZ,
        maxZ,
        topY: 0.5 + height,
      };
    });
  return cachedColliders;
}

function pointInPolygon(x: number, z: number, pts: readonly (readonly number[])[]): boolean {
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

/** 점이 건물 윤곽 내부에 살짝 걸쳐 있으면 가장 가까운 외벽 바깥(margin m)으로 밀어낸다 */
export function snapOutsideBuilding(x: number, z: number, margin = 1.2): { x: number; z: number } {
  const colliders = getBuildingColliders();
  for (let k = 0; k < colliders.length; k++) {
    const c = colliders[k];
    if (x < c.minX || x > c.maxX || z < c.minZ || z > c.maxZ) continue;
    if (!pointInPolygon(x, z, c.points)) continue;

    let bestD2 = Infinity;
    let bestPx = x;
    let bestPz = z;
    let bestNx = 0;
    let bestNz = 0;
    const pts = c.points;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const ax = pts[j][0];
      const az = pts[j][1];
      const bx = pts[i][0];
      const bz = pts[i][1];
      const dx = bx - ax;
      const dz = bz - az;
      const len2 = dx * dx + dz * dz;
      const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / len2));
      const px = ax + t * dx;
      const pz = az + t * dz;
      const d2 = (x - px) * (x - px) + (z - pz) * (z - pz);
      if (d2 < bestD2) {
        bestD2 = d2;
        bestPx = px;
        bestPz = pz;
        const len = Math.sqrt(len2) || 1;
        // 두 방향 법선 중 다각형 바깥쪽을 선택
        const nx1 = -dz / len;
        const nz1 = dx / len;
        if (!pointInPolygon(px + nx1 * 0.4, pz + nz1 * 0.4, pts)) {
          bestNx = nx1;
          bestNz = nz1;
        } else {
          bestNx = -nx1;
          bestNz = -nz1;
        }
      }
    }
    return { x: bestPx + bestNx * margin, z: bestPz + bestNz * margin };
  }
  return { x, z };
}

/** 2D 광선 (ox, oz) + t*(dx, dz) (t >= 0)과 선분 (ax, az)-(bx, bz) 교차 거리 t */
function raySegmentHit(
  ox: number,
  oz: number,
  dx: number,
  dz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): number | null {
  const sx = bx - ax;
  const sz = bz - az;
  const denom = dx * sz - dz * sx;
  if (Math.abs(denom) < 1e-9) return null;
  const qx = ax - ox;
  const qz = az - oz;
  const t = (qx * sz - qz * sx) / denom;
  const u = (qx * dz - qz * dx) / denom;
  if (t >= 0 && u >= 0 && u <= 1) return t;
  return null;
}

/**
 * 건물 윤곽에 맞춰 잘린 실제 가시 시야각(부채꼴) 폴리곤을 생성한다.
 * - 카메라 위치에서 시야각 범위로 다수의 광선을 쏘아 건물 외벽에 닿는 지점에서 멈춘다.
 * - 건물 내부에 살짝 걸친 좌표는 외벽 바깥으로 보정해 벽면에서 바깥으로 정상 방사된다.
 */
export function buildClippedSectorLatLng(
  location: LatLngView,
  directionDeg: number,
  fovDeg: number,
  radiusM = CAMPUS_FOV_RADIUS_M,
): LatLngView[] {
  const rawOrigin = latLngToScene(location);
  const origin = snapOutsideBuilding(rawOrigin.x, rawOrigin.z, 1.2);
  const colliders = getBuildingColliders();

  // 광선 수: 화각이 넓을수록 촘촘하게 (최소 28개, 최대 72개)
  const rays = Math.max(28, Math.min(72, Math.round(fovDeg * 0.65)));
  const startDeg = directionDeg - fovDeg / 2;

  // 씬 공간에서의 최대 반경 측정(북쪽 기준 10m 벡터로 정확한 씬 스케일 환산)
  const refPt = latLngToScene(offset(location, 0, radiusM));
  const maxDist = Math.hypot(refPt.x - rawOrigin.x, refPt.z - rawOrigin.z);

  // 광선과 교차할 가능성이 있는 주변 건물만 1차 필터링
  const nearColliders = colliders.filter(
    (c) =>
      c.maxX >= origin.x - maxDist &&
      c.minX <= origin.x + maxDist &&
      c.maxZ >= origin.z - maxDist &&
      c.minZ <= origin.z + maxDist,
  );

  const fullCircle = fovDeg >= 359.5;
  const originLatLng = sceneToLatLng(origin.x, origin.z);
  const out: LatLngView[] = fullCircle ? [] : [originLatLng];

  for (let i = 0; i <= rays; i++) {
    const bearing = startDeg + (fovDeg * i) / rays;
    const targetPt = latLngToScene(offset(location, bearing, radiusM));
    const vx = targetPt.x - rawOrigin.x;
    const vz = targetPt.z - rawOrigin.z;
    const len = Math.hypot(vx, vz) || 1;
    const dx = vx / len;
    const dz = vz / len;

    let bestT = maxDist;
    for (let k = 0; k < nearColliders.length; k++) {
      const c = nearColliders[k];
      const pts = c.points;
      for (let e = 0, prev = pts.length - 1; e < pts.length; prev = e++) {
        const t = raySegmentHit(
          origin.x,
          origin.z,
          dx,
          dz,
          pts[prev][0],
          pts[prev][1],
          pts[e][0],
          pts[e][1],
        );
        if (t !== null && t > 0.2 && t < bestT) {
          bestT = t;
        }
      }
    }

    out.push(sceneToLatLng(origin.x + dx * bestT, origin.z + dz * bestT));
  }

  out.push(fullCircle ? out[0] : originLatLng);
  return out;
}

/**
 * 3D 시점(camPos)에서 카메라 마커(mx, my, mz)를 바라볼 때
 * 앞쪽 건물(벽면 또는 지붕)에 가려지는지 빠르게 판정한다.
 */
export function isOccludedByBuildings(
  camPos: THREE.Vector3,
  mx: number,
  my: number,
  mz: number,
): boolean {
  const colliders = getBuildingColliders();
  const dx = mx - camPos.x;
  const dy = my - camPos.y;
  const dz = mz - camPos.z;
  const horizLen = Math.hypot(dx, dz);
  // 거의 수직 탑뷰(평면 보기)에서는 건물 측면에 가리지 않도록 통과
  if (horizLen < 4.0) return false;

  const minRx = Math.min(camPos.x, mx);
  const maxRx = Math.max(camPos.x, mx);
  const minRz = Math.min(camPos.z, mz);
  const maxRz = Math.max(camPos.z, mz);

  // 마커 자체에 매우 가까운 외벽(3.5m 이내)은 자체 설치 건물로 보고 제외
  const selfCutoff = Math.max(0, 1 - 3.5 / horizLen);

  for (let k = 0; k < colliders.length; k++) {
    const c = colliders[k];
    if (c.maxX < minRx || c.minX > maxRx || c.maxZ < minRz || c.minZ > maxRz) continue;

    // 2D 선분과 건물 외벽 교차 t ∈ (0, 1) 수집
    // 진입 벽(tMin)은 자체 설치 외벽 제외(selfCutoff), 이탈 벽(tMax)은 지붕 관통 판정을 위해 0.999까지 유지
    let tMin = Infinity;
    let tMax = -Infinity;
    const pts = c.points;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const t = raySegmentHit(
        camPos.x,
        camPos.z,
        dx,
        dz,
        pts[j][0],
        pts[j][1],
        pts[i][0],
        pts[i][1],
      );
      if (t !== null && t > 0.001 && t < 0.999) {
        if (t < tMin) tMin = t;
        if (t > tMax) tMax = t;
      }
    }

    if (tMin < selfCutoff && tMax >= tMin) {
      // 시선이 건물 구간 [tMin, tMax]를 통과하는 동안 건물 높이(topY) 아래로 내려가면 가려짐
      const yAtEnter = camPos.y + dy * tMin;
      const yAtExit = camPos.y + dy * tMax;
      if (Math.min(yAtEnter, yAtExit) <= c.topY) {
        return true;
      }
    }
  }

  return false;
}
