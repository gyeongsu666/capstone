"""프로세스 내 공용 Redis 연결 풀 클라이언트.

요청마다 `redis.Redis.from_url(...)`을 새로 만들면 매번 연결 풀과 TCP 소켓이 생성되므로,
`redis_url`·타임아웃 조합별로 단일 클라이언트를 캐시해 재사용한다.
"""
from __future__ import annotations

from functools import lru_cache

import redis

from app.config import get_settings


@lru_cache(maxsize=8)
def _client_for(url: str, timeout_s: float) -> redis.Redis:
    return redis.Redis.from_url(
        url,
        socket_connect_timeout=timeout_s,
        socket_timeout=timeout_s,
        health_check_interval=30,
    )


def get_redis(timeout_s: float = 1.0) -> redis.Redis:
    return _client_for(get_settings().redis_url, timeout_s)
