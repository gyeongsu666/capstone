# LEFT

> CCTV 영상 기반 실종자 재식별(Re-ID) 및 동선 추적 시스템. 캡스톤디자인 프로젝트(팀 LJ2K)

실종 신고가 들어오면 등록된 CCTV 영상에서 실종자를 찾아 **과거 이동 경로를 복원**하고, 마지막 목격 지점과 경과 시간을 바탕으로 **현재 있을 만한 수색 우선 구역**을 제시한다.
카메라 간 도보 경로로 검색 범위를 좁혀, 모든 영상을 뒤지지 않고 **실종 시각 이후 도달 가능한 카메라·시간대만** 검색하는 것이 핵심이다.

## 주요 특징

- **사전 분석**: 영상을 등록할 때 등장하는 모든 사람을 미리 분석해 DB에 저장하고, 검색은 DB 조회로 처리한다.
- **시공간 제약 검색**: 도보 최단 거리 ÷ 유형별 최대 보행 속도로 최소 이동 시간을 구해, 시간상 갈 수 있는 카메라·시간대의 장면만 유사도 검색한다.
- **경로 일관성 검사**: 장면에서 나간 방향·들어온 방향이 도보 경로와 맞지 않으면 순위를 낮춘다.
- **사람 확인 루프**: 유사도 기준 이상의 후보를 보여 주고, 담당자가 확정(예)한 장면을 기준으로 다음 구간을 다시 검색한다. 모든 판단은 기록에 남고 번복할 수 있다.
- **현재 위치 추정**: 경과 시간 × 보행 속도만큼 길을 따라 퍼진 3단계 범위를 그리고, 나타나지 않은 카메라 너머는 가능성을 낮춘다. 위험 지역과 겹치면 경고한다.
- **실시간 감시**: 확정된 실종자 특징으로 스트림 카메라를 감시해, 나타나면 출현 알림을 보낸다.

## 사용 시나리오

| 구분 | 시나리오 | 행위자 | 수행 시점 | 결과 |
| --- | --- | --- | --- | --- |
| S1 | 사전 준비 | 관리자 | 평소 1회 | 검색 가능한 영상 DB |
| S2 | 과거 동선 추적 | 수색 담당자 | 실종 신고 접수 후 | 타임라인·지도 이동 경로 |
| S3 | 현재 위치 수색 | 수색 담당자 | S2 확정 후, 발견 때마다 재계산 | 수색 우선 구역·출현 알림 |

## 기술 스택

| 구분 | 사용 기술 |
| --- | --- |
| Frontend | Vite + React 18 + TypeScript, Ant Design 5, TanStack Query, Zustand, react-kakao-maps-sdk, MSW 2(가짜 서버) |
| Backend | FastAPI, SQLAlchemy 2, Alembic, Celery + Redis |
| DB | PostgreSQL 18 + PostGIS(좌표) + pgvector(Re-ID 벡터) |
| 영상 분석 | YOLO26n(사람 검출) + ByteTrack(추적) + Intel person-reidentification-retail-0287(OpenVINO, 256차원) |
| 지도 | 카카오맵 SDK |
| 도보 경로 | OpenStreetMap 길 지도(`import-osm`으로 가져옴) + 요청 때 최단 거리 계산. 길 지도가 없으면 직선 거리 × 1.3 추정. Tmap은 캠퍼스가 서비스 지역 밖이라 쓰지 않음 |
| 배포 | Docker Compose(GPU 서버, NVIDIA Container Toolkit), Tailscale(서버 접속) |

## 브랜치

| 브랜치 | 내용 |
| --- | --- |
| `backend` | 백엔드(FastAPI·DB·워커)와 배포 구성. `model` 브랜치를 합쳐 모델 코드도 들어 있다 |
| `frontend` | 웹 화면(React) |
| `docs` | 공통 문서: API 명세 `docs/api/openapi.json`(1.8.1), 프론트 요청서, 기능 요구사항 |
| `model` | 모델 벤치마크와 트랙렛 DB 파이프라인(모델 팀) |
| `develop` → `main` | 이 문서(프로젝트 소개와 실행 방법). `develop`에서 고치고 `main`에 합친다 |

---

# 프로토타입 실행 방법

실행 방법은 세 가지다. 처음 보는 사람은 **A(화면만)**, 실제 기능을 확인하려면 **B(GPU 서버 배포) + C(화면을 서버에 연결)** 순서로 본다.

| 방법 | 무엇이 동작하나 | 필요한 것 |
| --- | --- | --- |
| A. 화면만(가짜 서버) | 12/3 이전 화면과 흐름. 데이터는 브라우저 안 가짜 서버(MSW) | Node.js, 카카오 JavaScript 키 |
| B. GPU 서버 배포 | 백엔드 전체: API, DB, 영상 분석, 사진 특징 추출, 실시간 감시 | Docker, NVIDIA GPU, 서버 계정(docker 그룹) |
| C. 화면을 실제 서버에 연결 | A의 화면 + B의 실제 데이터 | A + B |
| D. 로컬 백엔드(서버 없이) | API와 화면 흐름(워커 없음) | Python 3.11 |

## A. 화면만 실행(가짜 서버)

백엔드 없이 브라우저 안의 가짜 서버(MSW)로 화면이 동작한다. 12/3 이후 추가한 기능(길 위로 퍼지는 범위·재생 막대, 안 찍힌 카메라, 시연용 실시간 영상 등)은 가짜 서버에 없으므로 B + C로 확인한다.

**준비물**: Node.js 22.12 이상(또는 20.19 이상), 크롬, 카카오 JavaScript 키

```bash
git clone -b frontend https://github.com/gyeongsu666/capstone.git left-frontend
cd left-frontend
npm install
cp .env.example .env.local      # 아래 값을 채운다
npm run dev                     # http://localhost:5173
```

`.env.local`(저장소에 올리지 않는다):

```bash
VITE_KAKAO_MAP_KEY=카카오_JavaScript_키
VITE_USE_MOCK=true
VITE_API_BASE_URL=/api
API_PROXY_TARGET=
```

- 카카오 개발자 사이트 → 내 애플리케이션 → JavaScript SDK 도메인에 `http://localhost:5173`을 등록해야 지도가 뜬다. 주소창에는 `127.0.0.1`이 아니라 `localhost`로 들어간다.
- 가짜 서버 계정(비밀번호 모두 `test1234`): `admin`(관리자), `user1`·`user2`(수색 담당자, user2는 첫 로그인 때 비밀번호 변경).
- 화면 왼쪽 아래 **DEV** 버튼으로 계정 전환, 데이터 초기화를 할 수 있다.

## B. GPU 서버에 백엔드 배포

### B-1. 서버 접속

서버는 Tailscale 네트워크 안에 있다. 서버 관리자에게 Tailscale 노드 공유(또는 tailnet 초대)를 받은 뒤 SSH로 접속한다. 서버 주소와 계정은 팀 문서(Notion)를 본다.

```bash
# 내 PC에서 한 번: SSH 키를 만들고 서버 계정에 등록
ssh-keygen -t ed25519
# Windows PowerShell
Get-Content $HOME\.ssh\id_ed25519.pub | ssh <계정>@<서버 Tailscale 주소> "mkdir -p ~/.ssh && chmod 700 ~/.ssh && cat >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys"

ssh <계정>@<서버 Tailscale 주소>
```

- 배포하는 계정은 서버의 `docker` 그룹에 있어야 한다(관리자: `sudo usermod -aG docker <계정>`). 한 번 띄운 컨테이너는 팀 전체가 같이 쓰므로, 계정마다 따로 올릴 필요는 없다.
- 서버에 NVIDIA 드라이버와 NVIDIA Container Toolkit이 있어야 한다.

### B-2. 코드와 모델 가중치 받기

```bash
git clone -b backend https://github.com/gyeongsu666/capstone.git left
cd left
```

모델 가중치(`모델벤치/yolo26n.pt`, `모델벤치/models/person-reidentification-retail-0287/FP32/*.bin`)는 Git LFS 파일이다.

- git-lfs가 있으면: `git lfs pull --include="모델벤치/*.pt,모델벤치/models/**"`
- git-lfs가 없으면(관리자 권한 없이): GitHub가 LFS 파일을 내려주는 주소에서 받고, 포인터 파일에 적힌 SHA-256과 대조한다.

```bash
fetch() {
  f="$1"; oid=$(sed -n 's/^oid sha256://p' "$f")
  url="https://media.githubusercontent.com/media/gyeongsu666/capstone/backend/$(python3 -c 'import sys,urllib.parse;print(urllib.parse.quote(sys.argv[1]))' "$f")"
  curl -fsSL -o "$f.download" "$url" && [ "$(sha256sum "$f.download" | cut -d' ' -f1)" = "$oid" ] \
    && mv "$f.download" "$f" && echo "ok $f" || { echo "fail $f"; rm -f "$f.download"; }
}
fetch 모델벤치/yolo26n.pt
fetch "모델벤치/models/person-reidentification-retail-0287/FP32/person-reidentification-retail-0287.bin"
```

### B-3. 실행

운영 명령은 `scripts/left.sh`로 감싸 두었다(저장소 루트에서 실행).

```bash
scripts/left.sh gpu-check                  # 컨테이너에서 GPU가 보이는지
scripts/left.sh init                       # .env 생성(DB 비밀번호·세션 키 자동, 화면에 출력 안 함)
scripts/left.sh up                         # 이미지 빌드 후 전체 실행(처음 10~30분)
scripts/left.sh migrate                    # DB 스키마 생성
scripts/left.sh create-admin admin 관리자   # 첫 관리자. 임시 비밀번호가 한 번만 출력된다
scripts/left.sh seed-demo-settings         # 시연용 임시 설정값(팀 확정값 아님)
docker compose exec -T api python -m app.cli import-osm   # 카메라 주변 OpenStreetMap 길 지도 가져오기(카메라 등록 후)
scripts/left.sh check                      # /api/health + CPU·GPU 워커 왕복 확인
```

그 밖의 명령: `scripts/left.sh ps`(상태), `logs [서비스]`(로그), `down`(중지, 데이터 유지), `psql`(DB 접속).

**`.env` 주요 값**(`scripts/left.sh init`이 만든다. 저장소에 올리지 않는다):

| 키 | 기본값 | 뜻 |
| --- | --- | --- |
| `API_BIND`, `API_PORT` | `127.0.0.1`, `8000` | API를 여는 주소. 기본은 서버 안에서만. 팀원에게 열 때 서버 Tailscale 주소로 바꾼다 |
| `ALLOWED_ORIGINS` | `http://localhost:5173` | 화면 주소(쉼표 구분). 다른 주소로 화면을 띄우면 추가 |
| `WALK_ROUTE_PROVIDER`, `TMAP_APP_KEY` | `tmap`, 비어 있음 | 카메라 쌍 도보 구간 계산 방식. 목포대 캠퍼스는 Tmap 서비스 지역 밖이라 `straight`(직선 × 1.3)로 둔다. `import-osm`으로 길 지도를 넣으면 범위·이동 시간은 길 지도 최단 거리를 쓴다 |
| `MEDIA_ROOT_HOST` | `./data/media` | 영상·썸네일·스냅샷 저장 폴더 |
| `LEFT_UID`, `LEFT_GID` | 실행한 계정의 uid·gid | 컨테이너를 서버 계정과 같은 uid로 돌린다(저장 폴더 쓰기 권한) |

**컨테이너 구성**(compose 프로젝트 이름 `left`):

| 서비스 | 역할 |
| --- | --- |
| db | PostgreSQL 18 + PostGIS + pgvector |
| redis | 작업 대기열 |
| api | FastAPI(`/api/...`, 문서 `/api/docs`) |
| worker-gpu | 영상 사전 분석(YOLO26n + ByteTrack + Intel Re-ID, GPU) |
| worker-cpu | 사진 질의 특징 추출, 도보 경로 계산 |
| watch | 실시간 감시(스트림 카메라 → 출현 알림) |

### B-4. 테스트(서버 DB로)

운영 DB를 건드리지 않도록 별도 테스트 DB를 만든다.

```bash
docker compose exec -T db psql -U capstone -d capstone -c "CREATE DATABASE left_test"
PW=$(grep '^POSTGRES_PASSWORD=' .env | cut -d= -f2)
docker compose run --rm --no-deps -T -e TEST_DATABASE_URL="postgresql+psycopg://capstone:${PW}@db:5432/left_test" api \
  sh -c "pip install -q --user pytest==9.1.1 && python -m pytest -q"
```

## C. 화면을 실제 서버에 연결

화면(A)을 가짜 서버 대신 B의 백엔드에 붙인다. 서버 API는 기본으로 서버 안(127.0.0.1)에서만 열려 있으므로, 내 PC에서는 SSH 터널을 쓴다.

```bash
# 1) 터널: 내 PC 18000 → 서버 API 8000 (창을 열어 둔다)
ssh -N -L 18000:127.0.0.1:8000 <계정>@<서버 Tailscale 주소>
```

```bash
# 2) frontend 폴더에 .env.realapi.local(저장소에 올리지 않음)
VITE_USE_MOCK=false
API_PROXY_TARGET=http://127.0.0.1:18000
```

```bash
# 3) 실제 서버 모드로 화면 실행 (.env.local의 카카오 키도 함께 읽는다)
npx vite --mode realapi         # http://localhost:5173
```

- Vite 프록시가 `/api`를 서버로 넘기므로 브라우저 입장에서는 같은 주소라 세션 쿠키가 그대로 붙는다.
- B-3에서 만든 관리자 계정으로 로그인한다(첫 로그인 때 비밀번호 변경, 10자 이상).
- 팀원 여러 명이 같이 쓰려면 서버 `.env`의 `API_BIND`를 서버 Tailscale 주소로 바꾸고 `scripts/left.sh up`, 각자 `API_PROXY_TARGET=http://<서버 Tailscale 주소>:8000`으로 화면을 띄운다.

### 시연 데이터 준비 순서

서버 DB는 처음에 비어 있다.

1. 관리자 → **카메라·지도 설정**: 지도에서 카메라 위치·방향을 찍어 등록(도보 경로가 자동 계산된다), 위험 지역을 그린다.
2. 관리자 → **영상 등록·분석**: 카메라를 고르고 영상과 녹화 시작 시각을 올리면 GPU 워커가 분석한다(목포대 영상 하나 약 9천 프레임, 수 분). 목포대 실증 영상은 `model` 브랜치 `모델벤치/목포대학교 영상/`(LFS)에 있다.
3. 수색 담당자 → **사건 등록** → 기준 사진 업로드(한 사람만 나온 사진) 또는 영상 속 인물 선택 → **후보 검색** → 예·아니오·보류 판단 → 동선·현재 위치 범위 확인.

## D. 서버 없이 로컬에서 백엔드 실행(개발용)

내장 PostgreSQL(pgserver)과 Redis 대용(fakeredis)으로 API만 띄운다. 워커는 돌지 않아 영상 분석·사진 질의·감시는 접수까지만 되고, 도보 경로는 직선 추정이다. 도림캠퍼스 카메라 12대·도보 구간 20개·사건 1개의 시연 데이터가 들어간다.

```bash
# backend 브랜치에서. pgserver 휠이 Python 3.11까지만 있다
py -3.11 -m venv .venv311
.venv311/Scripts/python -m pip install -r backend/requirements.txt -r backend/requirements-dev.txt fakeredis==2.40.0
cd backend && ../.venv311/Scripts/python tools/dev_local.py --reset   # http://127.0.0.1:8000/api/docs
```

화면은 C와 같이 `API_PROXY_TARGET=http://127.0.0.1:8000`으로 띄운다. 로컬 계정: `admin`·`user1`·`user2`(비밀번호 `test1234`, 로컬 전용).

로컬 테스트: `cd backend && ../.venv311/Scripts/python -m pytest`(PostGIS 없는 DB라 좌표 칸만 바꿔 끼워 실행).

---

## 현재 상태(2026-12-08)

- API 명세(openapi 1.8.1) 77개 구현, 백엔드 테스트 107개 통과
- GPU 서버 배포: 컨테이너 6개(api, worker-cpu, worker-gpu, watch, db, redis), Alembic 0006까지 적용
- 목포대 영상 5개를 서버 GPU로 분석해 시연(기준 인물이 카메라 4대를 거치는 동선 복원)
- 12/3 이후 추가
  - 기준 장면 표시, 첫 검색은 모든 시간대
  - OpenStreetMap 길 지도 + 카메라를 길에 붙임, 범위가 길을 따라 퍼짐
  - 현재 위치 범위 재생 막대(시간에 따라 퍼지는 모습)
  - 안 찍힌 카메라 너머 차단, 감시 시간 기록, 시연용 실시간 영상
  - 카메라 시계 오차 여유 60초
  - 확인 영역: 후보 인물 썸네일 ↔ 앞뒤 5초 영상

**남은 것·제약**

- 실시간 감시 시연 리허설
- 보행 속도·유사도 기준·범위 비율 등 기준값은 임시값(관리자 화면에서 변경). 이 모델에서 같은 사람의 다른 카메라 유사도는 0.56~0.76이라 기준 0.58 정도가 맞다
- OSM에 빠진 길은 관리자가 카메라 쌍 구간을 직접(manual) 넣어 보완한다
- 사건은 삭제하지 않고 종결만 한다
- 하이라이트 영상은 만들지 않는다. 원본 구간 재생과 사람 박스로 강조한다
- 데이터 보관은 기간 설정·삭제 예정 조회만 하고 자동 삭제는 하지 않는다

## 문제 해결

| 증상 | 원인·해결 |
| --- | --- |
| `permission denied ... docker.sock` | 계정이 docker 그룹에 없다. 관리자에게 그룹 추가를 요청하고 다시 접속 |
| 서버에 SSH 연결 시간 초과 | Tailscale 로그인·노드 공유 확인(관리 콘솔 기계 목록에 서버가 보여야 함) |
| 영상 업로드는 되는데 썸네일·재생본이 안 생김 | `.env`의 `LEFT_UID`·`LEFT_GID`가 서버 계정과 다르다. `python3 scripts/init_env.py`로 추가 후 `scripts/left.sh up` |
| `env: use -[v]S ...`로 스크립트가 안 돈다 | Windows에서 복사한 파일의 CRLF 줄바꿈. `sed -i 's/\r$//' scripts/left.sh` |
| 지도가 안 뜬다 | 카카오 JavaScript SDK 도메인에 `http://localhost:5173` 등록, 주소창은 `localhost`로 |
| 로그인 후 바로 로그아웃·`CSRF_INVALID` | 화면 주소가 `ALLOWED_ORIGINS`에 없다. 서버 `.env`에 추가 후 `scripts/left.sh up` |
| 모델 로딩 실패(`MODEL_LOAD_FAILED`) | 가중치가 LFS 포인터 파일 그대로다. B-2로 받기 |

## 문서

- API 명세: `docs` 브랜치 `docs/api/openapi.json`(Swagger Editor에서 열기), `docs/api/README.md`
- 프론트 요청서(R1~R8): `docs` 브랜치 `docs/api/frontend-api-requests.md`
- 기능 요구사항: `docs` 브랜치 `docs/requirements.md`
- 백엔드 상세(스키마·알고리즘·공통 규칙): `backend` 브랜치 `backend/README.md`
- 프론트 상세: `frontend` 브랜치 `README.md`, `CLAUDE.md`, `docs/`

## 팀원

| 이름 | 역할 | GitHub |
| --- | --- | --- |
| 김경수 | 프론트엔드·API | [@gyeongsu666](https://github.com/gyeongsu666) |
| 이현강 | DB·모델 | - |
| 전수빈 | 백엔드 | - |
