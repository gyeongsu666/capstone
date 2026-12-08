"""LEFT API (openapi 1.1.0, docs 브랜치 docs/api/openapi.json)."""
from uuid import uuid4

from fastapi import FastAPI
from fastapi.responses import JSONResponse
from sqlalchemy import text

from app.config import get_settings
from app.db import engine
from app.errors import install_error_handlers
from app.routers import area as area_router
from app.routers import auth as auth_router
from app.routers import cases as cases_router
from app.routers import map_admin as map_router
from app.routers import query as query_router
from app.routers import search as search_router
from app.routers import settings as settings_router
from app.routers import tasks as tasks_router
from app.routers import users as users_router
from app.routers import videos as videos_router
from app.routers import watch as watch_router

settings = get_settings()
app = FastAPI(title="LEFT API", version="1.1.0", openapi_url="/api/openapi.json", docs_url="/api/docs", redoc_url=None)
install_error_handlers(app)
for module in (auth_router, tasks_router, users_router, map_router, settings_router, cases_router, query_router, videos_router,
               search_router, area_router, watch_router):
    app.include_router(module.router)


def check_db() -> dict:
    try:
        with engine.connect() as conn:
            rows = conn.execute(text("SELECT extname, extversion FROM pg_extension WHERE extname IN ('postgis','vector')"))
            ext = {name: version for name, version in rows}
        return {"ok": {"postgis", "vector"} <= ext.keys(), "extensions": ext}
    except Exception as e:  # 연결 실패도 상태로 보여 준다
        return {"ok": False, "error": type(e).__name__}


def check_redis() -> dict:
    try:
        from app.redis_client import get_redis

        client = get_redis(timeout_s=2.0)
        if not client.ping():
            return {"ok": False, "connected": False, "writable": False, "queue_accepting": False, "error": "PING_FAILED"}
    except Exception as e:
        return {"ok": False, "connected": False, "writable": False, "queue_accepting": False, "error": type(e).__name__}

    mem_info: dict = {}
    try:
        raw_mem = client.info("memory")
        used = int(raw_mem.get("used_memory") or 0)
        limit = int(raw_mem.get("maxmemory") or 0)
        mem_info = {
            "used_memory_bytes": used,
            "maxmemory_bytes": limit,
            "maxmemory_policy": raw_mem.get("maxmemory_policy"),
        }
        if limit > 0:
            mem_info["memory_usage_ratio"] = round(used / limit, 4)
    except Exception:
        pass

    probe_key = f"health:write_probe:{uuid4().hex}"
    try:
        client.set(probe_key, "1", px=5000)
        client.delete(probe_key)
    except Exception as e:
        return {
            "ok": False,
            "connected": True,
            "writable": False,
            "queue_accepting": False,
            "error": "REDIS_WRITE_BLOCKED",
            "detail": f"{type(e).__name__}: {e}",
            **mem_info,
        }

    return {
        "ok": True,
        "connected": True,
        "writable": True,
        "queue_accepting": True,
        **mem_info,
    }


@app.get("/api/health", tags=["운영"], summary="DB·Redis 연결 상태")
def health():
    checks = {"db": check_db(), "redis": check_redis()}
    ok = all(c["ok"] for c in checks.values())
    return JSONResponse(
        status_code=200 if ok else 503,
        content={"status": "ok" if ok else "degraded", "checks": checks},
        headers={"Cache-Control": "no-store"},
    )
