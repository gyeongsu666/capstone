# LEFT 백엔드

FastAPI + PostgreSQL(PostGIS, pgvector) + Redis + Celery. API 계약은 docs 브랜치 `docs/api/openapi.json`(1.1.0)이다.

## 구성

| 서비스 | 역할 | 이미지 |
|---|---|---|
| db | PostgreSQL 18 + PostGIS 3.6 + pgvector | `infra/db/Dockerfile` |
| redis | Celery 작업 대기열, 작업 진행 임시 저장 | redis:7.4-alpine |
| api | REST API(`/api/...`), 문서 `/api/docs` | `backend/Dockerfile` |
| worker-cpu | default 대기열: 사진 질의(YOLO로 사람 찾기 + Intel Re-ID, CPU), 도보 경로 재계산 (후보 검색은 `api`에서 동기 실행) | `backend/Dockerfile.gpu`(GPU 없이 실행) |
| worker-gpu | analysis 대기열: 영상 사전 분석(YOLO26n + ByteTrack + Intel Re-ID) | `backend/Dockerfile.gpu`(requirements-model.lock) |
| watch | 실시간 감시: 스트림 카메라 추적 → 감시 중인 사건과 비교 → 출현 알림 | `backend/Dockerfile.gpu` |
| frontend | 프론트 화면(React 빌드) + `/api`를 api로 넘기는 nginx (`compose.override.yaml` 정의) | `frontend/Dockerfile` |

- DB와 Redis는 서버 안(127.0.0.1)에서만 열린다. API도 기본은 127.0.0.1이고, 밖에 열 때 `.env`의 `API_BIND`를 바꾼다.
- 영상·썸네일·스냅샷은 `MEDIA_ROOT_HOST`(기본 `./data/media`)에 두고, DB에는 이 폴더 기준 **상대 경로**만 저장한다.
- 모델 가중치(`모델벤치/yolo26n.pt`, `모델벤치/models/...`)는 워커에 마운트한다. Git LFS로 받아 둬야 한다.

## 서버에서 처음 실행

```bash
git switch backend && git pull
git lfs pull --include="모델벤치/*.pt,모델벤치/models/**"
scripts/left.sh gpu-check            # 컨테이너에서 GPU가 보이는지(NVIDIA Container Toolkit 필요)
scripts/left.sh init                 # .env 생성(비밀값 자동, 화면에 출력 안 함)
# 카카오 JavaScript 키는 .env의 VITE_KAKAO_MAP_KEY=에 직접 적는다(화면 지도용)
scripts/left.sh up                   # 전체 빌드·실행
scripts/left.sh migrate              # 스키마 최신화
scripts/left.sh create-admin admin 관리자   # 임시 비밀번호를 한 번만 출력
scripts/left.sh seed-demo-settings   # 시연용 임시 설정값(팀 확정값 아님)
scripts/left.sh check                # /api/health + CPU·GPU 워커 왕복
```

## 고친 뒤 다시 올리기(배포)

```bash
scripts/left.sh up                   # 변경된 이미지 빌드 후 컨테이너 재기동
```

- 데이터(DB·Redis 볼륨, `data/media`)는 그대로 남는다. 멈추기만 할 때는 `scripts/left.sh down`.
- 화면은 서버 안 `127.0.0.1:${FRONTEND_PORT}`(`left2-dev` 기본 `18082`)에 열린다. 내 PC에서는 SSH 터널로 접속한다.

```bash
ssh -N -L 18082:127.0.0.1:18082 <서버 계정>@<서버 주소>
# 브라우저: http://localhost:18082
```

- 지도가 뜨려면 카카오 개발자 사이트의 플랫폼(Web) 도메인에 `http://localhost:18080`을 등록해야 한다.
- 다른 주소로 열 때(`WEB_BIND`를 Tailscale 주소로 바꾸는 등)는 그 주소를 `.env`의 `ALLOWED_ORIGINS`와 카카오 도메인에 더한다.

1단계 완료 기준: `/api/health`가 200(db·redis ok, postgis·vector 확장 확인), `check`에서 두 워커가 응답하고 GPU 워커의 `cuda.available`이 true.

## DB 스키마(총 23개 테이블: 초기 20 + 길 지도 2 + 감시 커버리지 1)

`backend/app/models.py`가 기준이고, 초기 마이그레이션 SQL은 `tools/dump_schema_sql.py`로 만든다(`alembic/versions/0001_initial.sql`). 모델 브랜치의 `db/001·003·004 SQL`은 이 스키마로 대체됐다(기록용으로 남김).

| 묶음 | 테이블 | 비고 |
|---|---|---|
| 계정 | users, sessions | 역할 user/admin, 비활성화, 첫 로그인 비밀번호 변경. 세션 토큰은 해시로만 저장 |
| 지도 | nodes, cameras, route_edges, hazard_zones | 사건 전용 카메라는 nodes.scope='case'. 도보 구간에 우회 의심·보정 계수. 위험 지역 kind·severity |
| 영상 | videos, tracklets, tracklet_embeddings | 분석 단계·진행률·보관 상태. 트랙렛 궤적은 `[offset_s, x, y, w, h]` |
| 수색 | cases, case_assignees, search_runs, search_candidates, decisions, watch_alerts | 질의·조건 버전, 검색 스냅샷과 stale 판정, 예/아니오/보류 + 번복(지우지 않음), 트랙렛당 유효 판단 1개 |
| 운영 | tasks, idempotency_keys, audit_logs, system_settings, retention_policy | 202 작업 상태, 멱등 키(24시간), 이용 기록, 한 줄짜리 설정 두 개 |

모델 브랜치 스키마에서 바뀐 점:

- decisions: `confirmed/absent` → `confirmed/rejected/deferred` + `status(active/reversed)`, 번복 정보, 재확인 필요, 의존 판단, 버전
- cases: 사건을 먼저 만들고 기준 대상을 나중에 정하도록 질의 칸을 선택 항목으로, 상태 `open/closed` + 종료 결과, `person_type`에 other
- hazard_zones: kind 값을 API와 맞추고 severity·description 추가
- 모든 수정 대상에 `version`(낙관적 잠금)

## 공통 규칙(3단계)

| 규칙 | 위치 | 내용 |
|---|---|---|
| 인증 | `app/auth.py` | 쿠키 `refind_session`(HttpOnly, SameSite=Lax, 서버에 해시만 저장). 60분 안 쓰면 401 `SESSION_EXPIRED`, 최대 12시간 |
| CSRF·Origin | `app/auth.py` | GET 외 요청은 `X-CSRF-Token` + 허용 Origin(`ALLOWED_ORIGINS`), 틀리면 403 `CSRF_INVALID` |
| 첫 로그인 | `app/auth.py` | `must_change_password`면 `/auth/me·password·logout`만, 나머지 403 `PASSWORD_CHANGE_REQUIRED` |
| 권한 | `app/auth.py` | `require_user`, `require_admin`, `load_case`(맡지 않은 사건은 404), `ensure_case_open`(409 `CASE_CLOSED`) |
| 버전 | `app/common.py` | `check_version` → 409 `VERSION_CONFLICT` + `context.current_version` |
| 목록 | `app/common.py` | `keyset_page`: 정렬 키 + ID keyset, 서명된 불투명 cursor(필터가 바뀌면 거절), limit 기본 30·최대 100 |
| 멱등 키 | `app/common.py` | `Idempotency.begin/complete`: 같은 사용자·작업·키·본문이면 저장한 응답 재전송, 본문이 다르면 409 `IDEMPOTENCY_KEY_REUSED`, 24시간 보관 |
| 이용 기록 | `app/common.py` | `record_audit`(같은 트랜잭션), `record_audit_detached`(로그인 실패 등 롤백돼도 남길 것) |
| 로그인 제한 | `app/common.py` | 같은 IP·아이디 15분 10회 실패 → 429 `RATE_LIMITED` + `Retry-After` |
| 응답 모양 | `app/schemas_gen.py` | `openapi/openapi.json`(docs 브랜치 복사본)에서 생성. `tools/gen_schemas.sh`로 다시 만든다 |

## 구현한 API (70/70)

| 묶음 | API | 파일 |
|---|---|---|
| 공통 | 로그인·로그아웃·내 정보·비밀번호 변경, 작업 상태 | `routers/auth.py`, `routers/tasks.py` |
| 계정 | 목록·생성(임시 비밀번호)·역할 변경·비활성화·비밀번호 초기화, 담당자 검색, 이용 기록 | `routers/users.py` |
| 지도 관리 | 카메라·보조지점 CRUD, 도보 구간 목록·보정·다시 계산 접수, 위험 지역 CRUD, `/map` | `routers/map_admin.py` |
| 설정 | 시스템 설정 조회(사용자 포함)·수정, 보관 기간, 삭제 예정 목록(실제 삭제 없음) | `routers/settings.py` |
| 사건 | 목록·등록·상세·수정·종료, 공동 담당 추가·제거, 검색 조건, 미처리 알림 집계(R2) | `routers/cases.py`, `case_view.py` |
| 대상 지정 | 기준 사진 업로드(→ CPU 워커 특징 추출)·화면용 사진, 트랙렛 선택(벡터 복사) | `routers/query.py`, `query_worker.py` |
| 영상 | 녹화 영상 업로드·목록·집계(R7)·상세·재처리, 사건 영상 업로드·목록, 트랙렛 목록·장면, 썸네일, 재생(Range) | `routers/videos.py`, `video_view.py` |

| 검색·판단·동선 | 후보 검색·검색 상태·후보 목록, 판단·결정 기록·번복, 확정 동선, 장면 상세 | `routers/search.py` |
| 범위 | 현재 위치 3단계 범위·위험 겹침·우선 구역 | `routers/area.py` |
| 감시 | 감시 상태·시작·중지, 출현 알림 목록·상세·스냅샷·응답 | `routers/watch.py` |

## 알고리즘(5단계)

| | 내용 | 파일 |
|---|---|---|
| A 도보 그래프 | 노드 쌍마다 경로 제공자로 거리·시간·경로선 계산(우회율 1.8 초과 = 우회 의심, 관리자 보정은 덮어쓰지 않음). 검색·범위는 유효 거리(거리 × 보정 계수)로 Dijkstra | `walkgraph.py`, `walk_route.py`, `walk_worker.py` |
| B 시공간 필터 | 기준점(확정 장면 또는 최초 목격)에서 카메라까지 최단 유효 거리 ÷ 유형별 최대 보행 속도 = 최소 이동 시간. 가용 시간 ≥ 최소 이동 시간이면 시간상 가능 | `search_algo.py` |
| C R5 포함 규칙 | 시간상 불가능한 후보는 모자란 시간이 60초 이하(카메라 시계 오차 여유)이거나, `out_of_filter_threshold`가 있고 두 기준을 모두 넘을 때만(TIME_REVIEW_REQUIRED), 경로 정보 없음은 포함(MANUAL_REVIEW_REQUIRED) | `search_algo.py` |
| D 경로 일관성 | 기준 장면 이탈 노드·후보 진입 노드가 최단 경로 위에 있는지. 어긋나면 순위만 낮춤 | `search_algo.py` |
| E 확인 루프 | 판단은 사건 잠금 안에서 검색 낡음·중복·버전 검사. 판단마다 기준 판단(depends_on) 기록 → '예' 번복 시 후속 장면 재확인 필요, 예·아니오 번복은 검색 무효화, 보류 번복은 무효화 안 함 | `routers/search.py` |
| F 동선 | 유효 확정 장면을 관찰 시각 순으로, 사이는 도보 최단 경로선(추정)·평소 속도 소요 시간 | `routers/search.py` |
| G 현재 위치 범위 | 경과 시간 × 평소 속도를 단계 비율로 나눠 길을 따라 경로선을 잘라 버퍼·합집합(동심원 아님). 이탈 방향 밖·나타나지 않은 카메라 너머는 1.5배 벌점. 위험 지역 겹침·우선 구역 | `area_algo.py`, `routers/area.py` |
| H 실시간 감시 | 카메라별 스레드가 초당 4장 추적, 트랙마다 Re-ID 벡터를 사건 기준과 비교, 높음/중간 알림(트랙당 한 번), 시간상 도달 가능 여부를 근거로 저장. 심박은 Redis | `watch_worker.py` |

도보 경로 제공자(`WALK_ROUTE_PROVIDER`): 카카오는 공개 도보 길찾기 REST API가 없어서 `tmap`(SK open API 보행자 경로, `TMAP_APP_KEY`)을 기본으로 두었다. 키가 없으면 `straight`(직선 × 1.3 추정, `error_code=STRAIGHT_LINE_ESTIMATE`)로 시연하고 관리자가 구간을 보정한다. 팀 확정이 필요하다(openapi D07).

## 영상 분석 흐름(GPU 워커)

`refind.video.analyze.v1(task_id, video_id)` → `app/analysis.py`

1. converting: ffmpeg로 브라우저용 H.264 재생본(`videos/<id>/playback.mp4`, 원본과 시간 대응)
2. analyzing: YOLO26n + ByteTrack 전체 프레임 추적, ID별 초마다 품질 최고 썸네일, 저장한 JPEG를 Intel Re-ID로 인코딩(모델 브랜치와 같은 방식). 2초마다 진행률(`floor(99×처리/전체)`)을 DB에 쓴다
3. saving: 트랙렛(궤적 `[offset_s, x, y, w, h]`, 화면 가장자리 → `edge_node_map`으로 진입·이탈 노드)과 평균 벡터 저장 → done 100
4. 재처리로 작업이 바뀌면 옛 작업의 쓰기는 무시한다(`video.task_id` 비교)

사진 질의(`left.query.embed`, CPU 워커): 사람 영역(bbox)을 주면 그 부분, 아니면 YOLO 검출이 정확히 한 명이어야 한다(0명 `NO_PERSON_DETECTED`, 여러 명 `MULTIPLE_PERSONS`). Front는 bbox를 보내지 않으므로 사진은 한 사람만 나온 것을 쓴다.

설정 초기값: 보행 속도 4개·범위 비율 3개는 응답 모양상 항상 있어야 해서 Front 시나리오 임시값으로 시작하고, 유사도 기준 등 숫자는 null이다(`seed-demo-settings`로 시연값).

## 개발(로컬)

```bash
# DB 없는 테스트(아무 Python 3.12+)
py -3.13 -m venv .venv && .venv/Scripts/python -m pip install -r backend/requirements.txt -r backend/requirements-dev.txt
# 실제 PostgreSQL 테스트: pgserver(내장 PostgreSQL + pgvector)가 3.11 휠만 있어 3.11 가상환경을 쓴다
py -3.11 -m venv .venv311 && .venv311/Scripts/python -m pip install -r backend/requirements.txt -r backend/requirements-dev.txt
cd backend && ../.venv311/Scripts/python -m pytest
```

### 로컬에서 Front를 실제 서버 모드로 붙여 보기

```bash
cd backend && ../.venv311/Scripts/python tools/dev_local.py --reset   # http://127.0.0.1:8000/api/docs
# Front 폴더: .env.realapi.local에 VITE_USE_MOCK=false, API_PROXY_TARGET=http://127.0.0.1:8000
npx vite --mode realapi                                              # http://localhost:5173
```

- 내장 PostgreSQL + fakeredis로 API만 띄운다(워커 없음 → 영상 분석·사진 질의·감시는 접수까지만). 도보 경로는 직선 추정.
- 시연 데이터는 Front 가짜 서버와 같은 도림캠퍼스 카메라 12대·도보 구간 20개·저수지, 계정 admin/user1/user2(비밀번호 test1234, user2는 첫 로그인 변경), 분석이 끝난 것처럼 만든 영상·트랙렛, 사건 하나.
- 로컬 전용 값이다. 서버 배포에는 `scripts/left.sh`를 쓴다.

- pgserver에는 PostGIS가 없어서 테스트 DB는 geography 칸을 bytea로 바꿔 만든다(`tools/pg_stub.py`). 좌표 계산 테스트는 서버 DB로 돌린다: `TEST_DATABASE_URL=postgresql+psycopg://... pytest`
- pgserver가 없으면 DB 테스트(`@pytest.mark.db`)는 건너뛴다.
