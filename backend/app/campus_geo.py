"""국립목포대학교 도림캠퍼스 2025 수치지도 DXF(EPSG:5186) ↔ WGS84(EPSG:4326) 정밀 좌표 변환.

- 1 씬 단위 = 실제 1미터(1:1), +X = 동쪽, -Z = 정북
- GRS80 횡메르카토르(중부원점 2010: 위도 38°, 경도 127°, x0=200000, y0=600000)
- PostGIS ST_Transform(4326 ↔ 5186) 및 프론트엔드(campusGeo.ts) 대비 오차 < 0.1mm
"""
from __future__ import annotations

import logging
import math
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)

CAMPUS_GEOMETRY_FILE = Path(__file__).resolve().parent / "data" / "mnu_campus_geometry.json"
ORIGIN_X5186 = 148550.0
ORIGIN_Y5186 = 257320.0


def verify_geometry_origin(data: dict[str, Any]) -> None:
    """JSON에 기록된 원점(origin)과 코드 상수(ORIGIN_X5186/Y5186)가 일치하는지 대조한다."""
    origin = data.get("origin")
    if not isinstance(origin, dict):
        return
    ox, oy = origin.get("x"), origin.get("y")
    if ox is None or oy is None:
        return
    if abs(float(ox) - ORIGIN_X5186) > 1e-3 or abs(float(oy) - ORIGIN_Y5186) > 1e-3:
        logger.warning(
            "Campus geometry origin mismatch: json=(%s, %s) != code=(%s, %s)",
            ox, oy, ORIGIN_X5186, ORIGIN_Y5186,
        )

_A = 6378137.0
_F = 1.0 / 298.257222101
_E2 = 2.0 * _F - _F * _F
_E4 = _E2 * _E2
_E6 = _E4 * _E2
_EP2 = _E2 / (1.0 - _E2)
_LAT0 = math.radians(38.0)
_LON0 = math.radians(127.0)
_X0 = 200000.0
_Y0 = 600000.0


def _meridional_arc(phi: float) -> float:
    return _A * (
        (1.0 - _E2 / 4.0 - 3.0 * _E4 / 64.0 - 5.0 * _E6 / 256.0) * phi
        - (3.0 * _E2 / 8.0 + 3.0 * _E4 / 32.0 + 45.0 * _E6 / 1024.0) * math.sin(2.0 * phi)
        + (15.0 * _E4 / 256.0 + 45.0 * _E6 / 1024.0) * math.sin(4.0 * phi)
        - (35.0 * _E6 / 3072.0) * math.sin(6.0 * phi)
    )


_M0 = _meridional_arc(_LAT0)
_E1 = (1.0 - math.sqrt(1.0 - _E2)) / (1.0 + math.sqrt(1.0 - _E2))


def latlng_to_scene(lat: float, lng: float) -> tuple[float, float]:
    """WGS84 (위도, 경도) → 1:1 미터 3D 캠퍼스 씬 (x, z)."""
    phi = math.radians(lat)
    lam = math.radians(lng)
    sin_p = math.sin(phi)
    cos_p = math.cos(phi)
    tan_p = math.tan(phi)
    n_val = _A / math.sqrt(1.0 - _E2 * sin_p * sin_p)
    t_val = tan_p * tan_p
    c_val = _EP2 * cos_p * cos_p
    aa = cos_p * (lam - _LON0)
    aa2 = aa * aa
    m_val = _meridional_arc(phi)

    x5186 = _X0 + n_val * (
        aa
        + (1.0 - t_val + c_val) * aa * aa2 / 6.0
        + (5.0 - 18.0 * t_val + t_val * t_val + 72.0 * c_val - 58.0 * _EP2) * aa * aa2 * aa2 / 120.0
    )
    y5186 = _Y0 + (
        m_val
        - _M0
        + n_val
        * tan_p
        * (
            aa2 / 2.0
            + (5.0 - t_val + 9.0 * c_val + 4.0 * c_val * c_val) * aa2 * aa2 / 24.0
            + (61.0 - 58.0 * t_val + t_val * t_val + 600.0 * c_val - 330.0 * _EP2) * aa2 * aa2 * aa2 / 720.0
        )
    )
    return (x5186 - ORIGIN_X5186, -(y5186 - ORIGIN_Y5186))


def scene_to_latlng(x: float, z: float) -> tuple[float, float]:
    """1:1 미터 3D 캠퍼스 씬 (x, z) → WGS84 (위도, 경도)."""
    x5186 = x + ORIGIN_X5186
    y5186 = ORIGIN_Y5186 - z
    m_val = _M0 + (y5186 - _Y0)
    mu = m_val / (_A * (1.0 - _E2 / 4.0 - 3.0 * _E4 / 64.0 - 5.0 * _E6 / 256.0))
    phi1 = (
        mu
        + (3.0 * _E1 / 2.0 - 27.0 * (_E1 ** 3) / 32.0) * math.sin(2.0 * mu)
        + (21.0 * (_E1 ** 2) / 16.0 - 55.0 * (_E1 ** 4) / 32.0) * math.sin(4.0 * mu)
        + (151.0 * (_E1 ** 3) / 96.0) * math.sin(6.0 * mu)
        + (1097.0 * (_E1 ** 4) / 512.0) * math.sin(8.0 * mu)
    )

    sin_p = math.sin(phi1)
    cos_p = math.cos(phi1)
    tan_p = math.tan(phi1)
    c1 = _EP2 * cos_p * cos_p
    t1 = tan_p * tan_p
    n1 = _A / math.sqrt(1.0 - _E2 * sin_p * sin_p)
    r1 = _A * (1.0 - _E2) / ((1.0 - _E2 * sin_p * sin_p) ** 1.5)
    d_val = (x5186 - _X0) / n1
    d2 = d_val * d_val

    lat = phi1 - (n1 * tan_p / r1) * (
        d2 / 2.0
        - (5.0 + 3.0 * t1 + 10.0 * c1 - 4.0 * c1 * c1 - 9.0 * _EP2) * d2 * d2 / 24.0
        + (61.0 + 90.0 * t1 + 298.0 * c1 + 45.0 * t1 * t1 - 252.0 * _EP2 - 3.0 * c1 * c1) * d2 * d2 * d2 / 720.0
    )
    lon = _LON0 + (
        d_val
        - (1.0 + 2.0 * t1 + c1) * d_val * d2 / 6.0
        + (5.0 - 2.0 * c1 + 28.0 * t1 - 3.0 * c1 * c1 + 8.0 * _EP2 + 24.0 * t1 * t1) * d_val * d2 * d2 / 120.0
    ) / cos_p
    return (math.degrees(lat), math.degrees(lon))


def scene_to_lonlat(x: float, z: float) -> tuple[float, float]:
    """1:1 미터 3D 캠퍼스 씬 (x, z) → GeoJSON (경도, 위도)."""
    lat, lng = scene_to_latlng(x, z)
    return (round(lng, 7), round(lat, 7))
