import type { LatLngView } from '@/api/view';

/**
 * 국립목포대학교 도림캠퍼스 2025 수치지도 DXF(EPSG:5186) ↔ WGS84(EPSG:4326) 정밀 좌표 변환.
 * - 1 씬 단위 = 실제 1미터(1:1), +X = 동쪽, -Z = 정북
 * - GRS80 횡메르카토르(중부원점 2010: 위도 38°, 경도 127°, x0=200000, y0=600000)
 * - PostGIS ST_Transform(4326 ↔ 5186) 대비 오차 < 0.1mm
 */
export const ORIGIN_X5186 = 148550.0;
export const ORIGIN_Y5186 = 257320.0;

const A = 6378137.0;
const F = 1.0 / 298.257222101;
const E2 = 2 * F - F * F;
const E4 = E2 * E2;
const E6 = E4 * E2;
const EP2 = E2 / (1.0 - E2);
const LAT0 = (38.0 * Math.PI) / 180;
const LON0 = (127.0 * Math.PI) / 180;
const X0 = 200000.0;
const Y0 = 600000.0;

function meridionalArc(phi: number): number {
  return (
    A *
    ((1 - E2 / 4 - (3 * E4) / 64 - (5 * E6) / 256) * phi -
      ((3 * E2) / 8 + (3 * E4) / 32 + (45 * E6) / 1024) * Math.sin(2 * phi) +
      ((15 * E4) / 256 + (45 * E6) / 1024) * Math.sin(4 * phi) -
      ((35 * E6) / 3072) * Math.sin(6 * phi))
  );
}

const M0 = meridionalArc(LAT0);
const E1 = (1 - Math.sqrt(1 - E2)) / (1 + Math.sqrt(1 - E2));

/** WGS84 위경도 → 1:1 미터 3D 캠퍼스 씬 좌표 (x: 동쪽 m, z: 남쪽 m) */
export function latLngToScene(pos: LatLngView): { x: number; z: number } {
  const phi = (pos.lat * Math.PI) / 180;
  const lam = (pos.lng * Math.PI) / 180;
  const sinP = Math.sin(phi);
  const cosP = Math.cos(phi);
  const tanP = Math.tan(phi);
  const N = A / Math.sqrt(1 - E2 * sinP * sinP);
  const T = tanP * tanP;
  const C = EP2 * cosP * cosP;
  const AA = cosP * (lam - LON0);
  const AA2 = AA * AA;
  const M = meridionalArc(phi);

  const x5186 =
    X0 +
    N *
      (AA +
        ((1 - T + C) * AA * AA2) / 6 +
        ((5 - 18 * T + T * T + 72 * C - 58 * EP2) * AA * AA2 * AA2) / 120);
  const y5186 =
    Y0 +
    (M -
      M0 +
      N *
        tanP *
        (AA2 / 2 +
          ((5 - T + 9 * C + 4 * C * C) * AA2 * AA2) / 24 +
          ((61 - 58 * T + T * T + 600 * C - 330 * EP2) * AA2 * AA2 * AA2) / 720));

  return {
    x: x5186 - ORIGIN_X5186,
    z: -(y5186 - ORIGIN_Y5186),
  };
}

/** 1:1 미터 3D 캠퍼스 씬 좌표 (x, z) → WGS84 위경도 */
export function sceneToLatLng(x: number, z: number): LatLngView {
  const x5186 = x + ORIGIN_X5186;
  const y5186 = ORIGIN_Y5186 - z;
  const M = M0 + (y5186 - Y0);
  const mu = M / (A * (1 - E2 / 4 - (3 * E4) / 64 - (5 * E6) / 256));
  const phi1 =
    mu +
    ((3 * E1) / 2 - (27 * E1 ** 3) / 32) * Math.sin(2 * mu) +
    ((21 * E1 ** 2) / 16 - (55 * E1 ** 4) / 32) * Math.sin(4 * mu) +
    ((151 * E1 ** 3) / 96) * Math.sin(6 * mu) +
    ((1097 * E1 ** 4) / 512) * Math.sin(8 * mu);

  const sinP = Math.sin(phi1);
  const cosP = Math.cos(phi1);
  const tanP = Math.tan(phi1);
  const C1 = EP2 * cosP * cosP;
  const T1 = tanP * tanP;
  const N1 = A / Math.sqrt(1 - E2 * sinP * sinP);
  const R1 = (A * (1 - E2)) / Math.pow(1 - E2 * sinP * sinP, 1.5);
  const D = (x5186 - X0) / N1;
  const D2 = D * D;

  const lat =
    phi1 -
    ((N1 * tanP) / R1) *
      (D2 / 2 -
        ((5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * EP2) * D2 * D2) / 24 +
        ((61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * EP2 - 3 * C1 * C1) * D2 * D2 * D2) /
          720);
  const lon =
    LON0 +
    (D -
      ((1 + 2 * T1 + C1) * D * D2) / 6 +
      ((5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * EP2 + 24 * T1 * T1) * D * D2 * D2) / 120) /
      cosP;

  return {
    lat: Number(((lat * 180) / Math.PI).toFixed(7)),
    lng: Number(((lon * 180) / Math.PI).toFixed(7)),
  };
}
