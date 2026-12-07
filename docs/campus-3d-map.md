# 국립목포대학교 도림캠퍼스 3D 지도 개발 문서

> LEFT 실종자 CCTV 추적 시스템의 지도 엔진을 **2025 국토지리정보원 수치지도 DXF(EPSG:5186)** 기반의 **1:1 실제 미터 3D 캠퍼스 지도**로 개발·고도화한 설계 및 구현 정리 문서입니다.

---

## 1. 개발 배경 및 목표

기존 카카오맵 + OpenStreetMap(OSM) 기반 지도는 교내 보행로·건물 윤곽이 부정확하거나 건물 간 입체 관계(층고·가림·시야각)를 직관적으로 파악하기 어려웠습니다. 이를 해결하기 위해 다음 목표를 세우고 단계적으로 개발했습니다.

1. **실측 1:1m 목포대 도림캠퍼스 3D 지도**: 2025 국토지리정보원 수치지도 DXF 원본에서 건물·도로·광장·운동장·녹지·저수지를 1:1 실제 미터 비율로 추출해 구현.
2. **기존 레이어 100% 호환 + 다중 모드 전환**: 기존 카카오맵용 레이어(`CameraLayer`, `WalkEdgeLayer`, `RouteLayer`, `DangerZoneLayer`, `SearchAreaLayer`) 코드를 중복 작성하지 않고 **3D 캠퍼스 / 평면 / 카카오 일반 / 카카오 위성** 4가지 모드를 즉시 전환.
3. **입체 3D 경로 및 직접 편집**: 이동 동선과 도보 경로를 한눈에 볼 수 있는 공중 3D 파이프·그림자·지지 핀·화살표로 시각화하고, 지도를 클릭해 경유지를 직접 수정 가능하게 구성.
4. **현장 피드백 반영(CCTV 시야각·가림)**:
   - 카메라 부채꼴(FOV)이 건물에 파묻히지 않고 건물 위로 선명하게 표시
   - 3D 시점에서 건물 뒤에 있는 카메라 마커는 자연스럽게 가려짐 처리
   - 카메라 시야각이 건물 외벽을 뚫지 않고 실제 건물 윤곽에 맞게 클리핑
5. **저사양/원격 환경에서도 끊김 없는 렌더링**: 지오메트리 병합 캐싱 및 이벤트 기반(Demand-driven) 렌더링으로 초기 진입 및 조작 랙 제거.

---

## 2. 전체 아키텍처 및 파일 구조

```text
[2025 국토지리정보원 수치지도 DXF (EPSG:5186, CP949)]
        │
        ▼  scripts/extract_mnu_dxf.py
        ├──▶ frontend/src/map/campus3d/campus-geometry.ts   (프론트 3D 렌더링용 1:1m 벡터)
        └──▶ backend/app/data/mnu_campus_geometry.json      (백엔드 보행로 그래프 구축용)

[공용 지도 레이어 (CameraLayer, RouteLayer, WalkEdgeLayer, DangerZoneLayer, SearchAreaLayer)]
        │  MapPolygon / MapPolyline / MapOverlay (frontend/src/map/primitives.tsx)
        ▼
  KakaoMap.tsx (지도 모드 전환기 + WebGL 성능 감지)
   ├── campus3d / campus2d ──▶ Campus3DMap.tsx (Three.js 3D/평면 엔진)
   │                             ├── campusGeo.ts          (EPSG:5186 ↔ WGS84 정밀 변환)
   │                             ├── campusStaticCache.ts  (정적 지오메트리 1회 병합 캐시)
   │                             ├── routeMesh.ts          (입체 3D 경로 생성기)
   │                             ├── cameraVisibility.ts   (FOV 건물 클리핑 · 마커 가림 판정)
   │                             └── webglSupport.ts       (GPU/소프트웨어 WebGL 감지)
   └── kakao-road / kakao-hybrid ──▶ react-kakao-maps-sdk (기존 카카오 지도)
```

### 주요 파일 목록

| 구분 | 경로 | 역할 |
| :--- | :--- | :--- |
| **DXF 추출** | `scripts/extract_mnu_dxf.py` | 2025 수치지도 DXF 파싱 및 1:1m 프론트/백엔드 지오메트리 생성 |
| **공용 래퍼** | `frontend/src/map/KakaoMap.tsx` | 4모드 전환(`campus3d`/`campus2d`/`kakao-road`/`kakao-hybrid`), `localStorage` 저장, WebGL 감지 |
| **추상화 레이어** | `frontend/src/map/primitives.tsx` | `MapPolygon`, `MapPolyline`, `MapOverlay` (엔진에 따라 Three.js 또는 카카오맵으로 자동 라우팅) |
| **3D 엔진** | `frontend/src/map/campus3d/Campus3DMap.tsx` | Three.js 씬, `OrbitControls`, 동적 레이어 동기화, 건물 라벨·오버레이 투영 |
| **정적 캐시** | `frontend/src/map/campus3d/campusStaticCache.ts` | 444동 건물·도로·광장·운동장·녹지·수계·등고선·옹벽·담장을 세션당 1회 병합 캐싱 |
| **좌표 변환** | `frontend/src/map/campus3d/campusGeo.ts` | GRS80 횡메르카토르(EPSG:5186 ↔ WGS84) 정밀 변환 |
| **캠퍼스 데이터** | `frontend/src/map/campus3d/campus-geometry.ts` / `campus-assignments.ts` / `campus-data.ts` | 1:1m 실측 지형 벡터, 45개 주요 대학 건물 DXF 핸들 매핑 및 카테고리·층고 정의 |
| **3D 경로** | `frontend/src/map/campus3d/routeMesh.ts` | 6종 스타일(`route`/`pending`/`selected`/`draft`/`detour`/`edge`) 입체 3D 튜브·화살표 생성 |
| **시야각/가림** | `frontend/src/map/campus3d/cameraVisibility.ts` | 2D 광선-다각형 교차 FOV 클리핑, 외벽 보정(`snapOutsideBuilding`), 3D 가림 판정(`isOccludedByBuildings`) |
| **경로 편집 UI** | `frontend/src/pages/admin/camera-map/CameraMapPage.tsx`, `WalkEdgePanel.tsx`, `edgeDraft.ts` | 지도 클릭으로 도보 경로 경유지 추가·취소·거리/시간 자동 산출 및 `PATCH /walk-graph/{id}` 저장 |
| **백엔드 좌표/도로** | `backend/app/campus_geo.py`, `backend/app/campus_road_import.py` | 프론트와 동일한 EPSG:5186 변환 + 건물 회피 캠퍼스 보행 네트워크 생성 및 DB 반영 |

---

## 3. 1:1 실제 미터 좌표계 및 DXF 파이프라인

### 3.1 왜 기존 지도를 1:1m로 재구축했는가
초기 프로토타입(`MNU_3D_Campus_Local`)은 평면 X/Z 좌표를 약 `0.23`배로 축소하고 `45°` 회전한 반면 건물 높이(`5~13` 단위)는 그대로 유지해, 실제 비율로 환산하면 건물 높이가 `22~57m`에 달하고 도로가 과도하게 좁고 답답해 보이는 왜곡이 있었습니다. 또한 근사 평면 변환으로 약 `~3m`의 GPS 오차가 발생했습니다.

이를 근본적으로 해결하기 위해 원본 2025 국토지리정보원 수치지도 `(B010)수치지도_34602038_2025_00000218610294.dxf`에서 **회전·축소 없는 1:1 실제 미터 좌표**로 전면 재구축했습니다.

### 3.2 좌표계 정의 및 정밀도
- **원본 좌표계**: EPSG:5186 (Korea 2000 / Central Belt 2010, GRS80 타원체, 원점 위도 `38°`, 경도 `127°`, 가산수치 `X0 = 200,000`, `Y0 = 600,000`)
- **씬 원점 (도림캠퍼스 중앙)**: `ORIGIN_X = 148550.0`, `ORIGIN_Y = 257320.0`
- **씬 축 매핑**: `x = x5186 - ORIGIN_X` (+X = 동쪽 m), `z = -(y5186 - ORIGIN_Y)` (-Z = 정북 m), `1 씬 단위 = 1m`
- **변환 정밀도**: `campusGeo.ts`와 `campus_geo.py`에 동일한 GRS80 횡메르카토르 순·역변환 공식을 직접 구현했으며, PostGIS `ST_Transform(4326 <-> 5186)` 대비 **전체 8개 실제 CCTV 좌표 기준 최대 오차 `0.040mm`**를 검증했습니다.

### 3.3 DXF 추출 레이어 (`1120m × 1290m` 범위)
| 레이어 | DXF 코드 | 개수 | 3D 표현 |
| :--- | :--- | ---: | :--- |
| 건물 윤곽 | 건물 폴리곤 | 444동 | 캠퍼스 주요 45동(100% 핸들 매칭, 실제 층고 `5~24m`, 카테고리색) + 주변 건물(연회색 `5.5~10.5m`) + 연결통로·캐노피·필로티 `B0014116` 103개(벽 없이 `y = 4.4m` 반투명 캐노피 지붕, 시야각/가림 통과) |
| 도로 경계선 | `A0013110/3112/3117/3118` | 317선 | 도로 윤곽선 (`#8f998a`) |
| 도로 중심선 | `A0023210/3119` | 294선 | 폭 `7.5m` 포장 리본 (`#f2f0e6`) + 중심선 (`#d8d5c7`) |
| 도로 포장·광장·운동장 | `A0033324`, `A0053326` | 69면 | 광장/주차장(`#e8e6dc`) + **A2 종합운동장**(`124m × 152.6m`, `#c8997c`) 자동 분리 |
| 녹지·산림 | `D0015112` | 88면 | 캠퍼스 녹지 (`#b8cca0`) |
| 구기장/체육시설 | `C0523121` | 2면 | 코트/필드 (`#9ab88a`) |
| 수계·도림저수지 | `E0022112`, `E0052114` | 11개 | 도림저수지 및 수로 (`#8bb8ca`) |

---

## 4. 핵심 기능 구현 상세

### 4.1 4가지 지도 모드 & WebGL 자동 대응 (`KakaoMap.tsx`, `webglSupport.ts`)
- 오른쪽 위 `Segmented` 컨트롤로 **3D 캠퍼스 / 평면 / 카카오 일반 / 카카오 위성**을 즉시 전환하며 선택한 모드는 `localStorage('left_map_mode')`에 저장됩니다.
- `webglSupport.ts`가 GPU 가속 여부를 판별해 소프트웨어 WebGL(`SwiftShader`/`llvmpipe`) 환경이면 자동으로 카카오 지도로 전환해 화면 멈춤을 방지하고, 사용자가 원하면 수동으로 3D 전환도 가능합니다.
- `primitives.tsx`의 `MapPolygon`, `MapPolyline`, `MapOverlay`가 `MapEngineContext` 유무에 따라 Three.js 3D 씬 또는 카카오맵 SDK 컴포넌트로 투명하게 분기되므로 모든 상위 도메인 레이어가 한 벌의 코드로 동작합니다.

### 4.2 렌더링 성능 최적화 (랙 제거)
초기 3D 구현에서는 건물 수백 동을 개별 `Mesh`로 생성하고 `MeshStandardMaterial` + 실시간 그림자(`PCFSoftShadowMap`) + 매 프레임 연속 `requestAnimationFrame` 루프를 돌려 진입·조작 시 랙이 발생했습니다. 이를 아래와 같이 최적화했습니다.

1. **정적 지오메트리 참조 카운트 캐싱 (`campusStaticCache.ts`)**: `mergeGeometries`로 444동 건물 지붕·4개 카테고리 벽면·주변 건물·연결통로 캐노피(`B0014116`)·윤곽선·도로·녹지·광장을 소수 draw call로 압축하고 참조 카운트(`acquireCampusStaticAssets`/`releaseCampusStaticAssets`)로 관리합니다. 동시에 열린 3D 지도가 모두 닫히면 공유 지오메트리를 `dispose()`하고 `renderer.forceContextLoss()`로 WebGL 컨텍스트를 즉시 반환합니다. 나무와 가로등·옥상 구조물은 `InstancedMesh` 사용(나무 ON/OFF 토글 지원).
2. **경량 셰이딩 & 픽셀비 고정**: `MeshLambertMaterial`, `shadowMap.enabled = false`, `renderer.setPixelRatio(1)`.
3. **이벤트 기반 렌더링 (Demand-driven) & 스타일 전용 갱신**: `enableDamping = false`로 두고 카메라 조작·리사이즈·레이어 변경·목표 이동 애니메이션 중에만 `invalidate()`로 필요한 프레임을 렌더링. 경로의 색상·투명도만 바뀐 경우 튜브 지오메트리를 재생성하지 않고 `update3DRouteStyle()`로 머티리얼만 갱신합니다.
4. **React 재렌더 방어 (`primitives.tsx`)**: 전체 점 좌표를 FNV-1a로 해싱하는 `ringKey()`를 적용해 배열 참조만 바뀌면 재생성을 생략하고, 화각(`fov`)이나 다각형 형상이 바뀌면 누락 없이 즉시 다시 그립니다.

### 4.3 입체 3D 경로 시각화 (`routeMesh.ts`)
경로가 바닥에 납작하게 붙어 시인성이 떨어지는 문제를 해결하기 위해, 모든 경로를 4개 입체 요소가 결합된 단일 3D 그룹으로 생성합니다.
1. **지면 투영 그림자 리본**: 지표면(`y ≈ 0.7m`)에 반투명 어두운 띠를 깔아 공중 부유감과 실제 지상 위치를 동시에 전달.
2. **공중 3D 파이프 + 꺾임점 이음새 구**: 원통(`CylinderGeometry`)과 꺾임점 구(`SphereGeometry`)를 1개 지오메트리로 병합(`1 draw call`). 점선 스타일은 부동소수점 누적 무한 루프를 방지하기 위해 정수 인덱스 `k` 기반 구간 분할 적용.
3. **수직 지지 핀 + 바닥 링**: 시작·끝점 및 `28m` 간격 주요 꺾임점에 수직 기둥과 바닥 링을 배치.
4. **진행 방향 3D 화살표 콘**: 파이프 위쪽에 흰색 `ConeGeometry`를 진행 방향으로 배치해 이동 방향을 한눈에 인지.

### 4.4 CCTV 시야각 클리핑 · 상단 표시 · 건물 가림 (`cameraVisibility.ts`)
현장 피드백 3가지를 수학적·렌더링 레벨에서 모두 구현했습니다.
1. **부채꼴이 건물 위로 표시**: `CameraLayer.tsx`의 시야각 폴리곤에 `alwaysOnTop` 옵션을 적용해 `depthTest: false`, `renderOrder: 32+`로 건물에 파묻히지 않고 상단에 또렷하게 렌더링.
2. **시야각이 건물 윤곽에 맞게 클리핑**: `buildClippedSectorLatLng()`가 카메라 위치에서 화각 범위로 28~72개 광선을 쏘아 주변 건물 외벽 선분과 2D 교차점(`raySegmentHit`)을 계산해 건물 벽면에서 시야각이 정확히 멈추도록 다각형 생성. 건물 외벽에 설치되어 좌표가 건물 안쪽에 살짝 걸친 카메라(예: 공과대학4호관 외벽 카메라)는 `snapOutsideBuilding(x, z, 1.2)`으로 가장 가까운 외벽 바깥 `1.2m`로 보정해 정상 방사.
3. **3D 건물 뒤 카메라 마커 가림**: `isOccludedByBuildings()`가 3D 카메라 시점(`camPos`)에서 마커(`elevation = 7.5m`)까지 시선 선분을 쏘아 앞쪽 건물 외벽과 교차하는 구간 `[tMin, tMax]`에서 시선 높이가 건물 지붕(`topY = 0.5 + height`) 이하로 내려가면 DOM 마커를 숨김 처리. 평면(탑뷰) 전환 시에는 가림 판정을 비활성화해 모든 카메라가 보이도록 유지.

### 4.5 마우스 조작 방식 (`Campus3DMap.tsx`)
일반 지도 UX에 맞춰 `OrbitControls`를 재구성했습니다.
- **좌클릭 드래그**: 지도 수평 이동 (`THREE.MOUSE.PAN`, `screenSpacePanning = false`)
- **우클릭 드래그 / `Shift` + 좌클릭 드래그**: 3D 회전 (`THREE.MOUSE.ROTATE`)
- **마우스 휠**: 확대/축소 (`minDistance: 45m`, `maxDistance: 1450m`)
- **클릭 판정**: 드래그 이동 거리 `5px` 이하인 좌클릭만 지점/경로 선택으로 처리해 이동 중 오클릭 방지 (실제 지면 `y = 0` 평면 교차, 경로 클릭 허용 반경 `9m`).
- **WebGL 컨텍스트 손실 대응**: `webglcontextlost`/`webglcontextrestored` 이벤트 핸들러로 문맥 손실 시 안내 및 즉시 복구 버튼을 표시합니다.

---

## 5. 지도 색상 규칙 정의

### 5.1 경로·동선 색상 (`src/theme/colors.ts`)
| 색깔 | 형태 | 의미 | 표시 화면 |
| :--- | :--- | :--- | :--- |
| **회색** (`#9ca3af`) | 얇은 실선/짧은 점선 | **일반 도보 경로** (정상 연결된 카메라 간 보행로) | 관리자 지도 |
| **주황색** (`#d97706`) | 중간 점선 + `⚠` 라벨 | **우회 의심 경로** (직선 대비 크게 돌아가 보정 필요) | 관리자 지도 |
| **파란색** (`#1677ff`) | 굵은 실선 + 화살표 | **현재 선택된 도보 경로** | 관리자 지도 |
| **파란색** (`#1677ff`) | 굵은 점선 + 화살표 | **경유지 편집 중인 경로 초안** | 관리자 지도 |
| **초록색** (`#16a34a`) | 굵은 실선 + 화살표 + 순번 원 | **확정된 이동 동선** | 사건 추적 화면 |
| **주황색** (`#d97706`) | 굵은 점선 + 화살표 + `?` 원 | **확인 대기 후보 동선** | 사건 추적 화면 |

### 5.2 구역·시야각·건물 색상
- **위험 구역**: 빨간색 (`#dc2626`)
- **CCTV 시야각(FOV)**: 분석 완료 파란색 (`#1677ff`) / 분석 전 회색 (`#9ca3af`)
- **예상 탐색 범위**: 높음(`#6d28d9`) / 중간(`#8b5cf6`) / 낮음(`#c4b5fd`)
- **건물**: 캠퍼스 건물 — 학술 민트(`#a6c4c7`), 행정 베이지(`#dac6a8`), 생활 연보라(`#c9b9ce`), 문화 살구(`#d4b6a1`) / 캠퍼스 외곽 주변 건물 — 연회색(`#d3d5cf`)

---

## 6. 백엔드 1:1m 캠퍼스 보행로 그래프 (`backend/app/campus_road_import.py`)

기존 OSM 도로망 대신 1:1m 수치지도 DXF(`mnu_campus_geometry.json`)로 캠퍼스 전용 보행 네트워크를 구축했습니다.

1. **장애물 회피 버퍼**: 444동 건물 윤곽(`1.0m` 버퍼)과 함께 **담장(`fences`, `0.4m`), 옹벽·사면(`slopes`, `0.4m`), 수계(`water`, `0.8m`)**를 통합 장애물(`shapely.prepared.prep`)로 차단해 모든 보행 간선의 관통 `0건`을 보장합니다.
2. **실제 보행망 기반 노드 생성(전면 격자 배제)**:
   - 도로 중심선(`roadCenterlines`) `18m` 분할 (`snap 5.5m`)
   - 도로 경계/보행로(`roads`) `24m` 분할 (`snap 7.5m`)
   - 캠퍼스 건물 외곽 보행로(`2.5m` 둘레, `snap 8.0m`)
   - 실제 보행 광장(`plazas`) 내부 연결 노드 (`20m` 간격, `snap 12m`)
3. **인접 교차 연결 + 최소 컴포넌트 브리지**: 반경 `20m` 4방향 장애물 비관통 교차 연결 후, 분리된 덩어리만 최단 가시 브리지(`<= 48m`)로 최소 연결해 최대 연결 컴포넌트를 유지합니다.
4. **DB 벌크 반영 결과 (`left2-dev`)**:
   - `road_nodes`: **1,564개**, `road_edges`: **2,667개** (총 `49.1km`, 원본 도로 6m 이내 비율 `87.5%`, 건물·담장·옹벽·수계 관통 `0건`)
   - 전체 8개 실제 CCTV 56/56 쌍 상호 도달 및 고체 건물 관통 `0.00m` 검증 완료.

### 6.1 DXF 지오메트리 및 보행로 재생성 절차

원본 DXF 또는 건물 매핑(`campus-assignments.ts`)을 수정했을 때는 아래 4단계 순서로 재생성·반영합니다.

```bash
# 1) DXF에서 프론트 TS(campus-geometry.ts)와 백엔드 JSON(mnu_campus_geometry.json) 동시 재생성
python3 scripts/extract_mnu_dxf.py

# 2) 캠퍼스 보행로 그래프를 DB(road_nodes·road_edges)에 벌크 교체 반영
docker exec left2-dev-api-1 python3 -m app.cli import-campus-roads

# 3) 이미지 재빌드 및 API·워커·프론트엔드 재시작
#    (mnu_campus_geometry.json 수정 시각 변화 시 런타임 캐시는 자동 무효화되나, 이미지에 포함된 파일 갱신 필요)
docker compose build api worker-cpu frontend
docker compose up -d api worker-cpu worker-gpu watch frontend

# 4) 관리자 화면(또는 POST /api/walk-graph/recalculate)에서 카메라 쌍 도보 경로 재계산 실행
```

---

## 7. 주요 버그 수정 및 검증 결과

### 수정된 주요 이슈
- **경로 편집 중 클릭 충돌**: 경유지/위험구역/카메라 위치 지정 모드에서 `WalkEdgeLayer.onSelect`가 먼저 실행되던 문제 차단.
- **3D 건물 지붕 관통 가림 오판**: `isOccludedByBuildings`의 이탈 벽(`tMax`) 판정을 수정해 지붕 아래로 내려가는 시선을 정확히 가림 처리.
- **360° 시야각 폴리곤 이음새**: 전방향 카메라(`fovDeg >= 359.5`)에서 중심점 회귀로 생기던 쐐기 틈 제거.
- **초기 평면(탑뷰) 진입 카메라 위치**: 처음부터 평면 모드일 때 올바른 수직 시점으로 초기화.
- **React 19 ESLint 엄격 규칙 준수**: `sceneActionsRef` 선언 순서 정리, 렌더 중 ref 변경 제거, `edgeDraft.ts` 분리로 ESLint 경고/오류 `0` 달성.

### 최종 검증 결과
- **프론트엔드 정적 검사/빌드**: `npm run lint` (0 errors, 0 warnings), `tsc -b && vite build` 통과.
- **프론트엔드 1:1m 새니티 테스트**: 좌표 왕복 오차 `0.000mm`, 정적 캐시 빌드 `245.4ms`, 건물 뒤 가림/정면 가시 판정 정상, 6종 입체 경로 생성 정상.
- **백엔드/서비스 검증**: 프론트(`/`) `200`, `/api/health` `ok`, CPU/GPU 워커 정상, PostGIS 대비 좌표 최대 오차 `0.040mm`, 백엔드 단위 회귀 테스트 `23/23` 통과.

---

## 8. 팀원 실행 가이드

프론트엔드 3D 지도 브랜치(`feat/campus-3d-map`)는 **기존 백엔드 API와 그대로 호환**되므로 별도 백엔드 수정 없이 바로 연결해 사용할 수 있습니다.

```bash
git fetch origin
git checkout feat/campus-3d-map
npm install
npm run dev
```

*(배포용 빌드: `npm run build`)*
