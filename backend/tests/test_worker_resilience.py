"""후속 안정화(FFmpeg 심박, queued 정체 오판 방지, 실패 작업 덮어쓰기 차단, 삭제 경합 정리, Redis 쓰기 헬스) 단위 테스트."""
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import subprocess
from types import SimpleNamespace
from uuid import uuid4

import pytest


def test_transcode_heartbeats_and_aborts_when_superseded(tmp_path, monkeypatch):
    from app import analysis

    src = tmp_path / "source.mp4"
    src.write_bytes(b"fake")
    dst = tmp_path / "playback.mp4"

    class FakeProc:
        def __init__(self, cmd, **_kwargs):
            self.cmd = cmd
            self.calls = 0
            self.terminated = False
            self._rc = None
            # tmp 파일 생성 흉내
            tmp_path.joinpath("playback.part.mp4").write_bytes(b"partial")

        def wait(self, timeout=None):
            if self.terminated:
                self._rc = -15
                return self._rc
            self.calls += 1
            if self.calls <= 2:
                raise subprocess.TimeoutExpired(self.cmd, timeout or 1)
            self._rc = 0
            return 0

        def poll(self):
            return self._rc

        def terminate(self):
            self.terminated = True

        def kill(self):
            self.terminated = True
            self._rc = -9

    # 1) 정상 완료: 심박이 2회 호출되고 dst가 생성됨
    hb_count = 0

    def hb_ok():
        nonlocal hb_count
        hb_count += 1
        return True

    monkeypatch.setattr(analysis.subprocess, "Popen", FakeProc)
    analysis.transcode(src, dst, on_heartbeat=hb_ok, heartbeat_interval_s=0.01)
    assert hb_count == 2
    assert dst.is_file()

    # 2) 심박이 False(삭제·교체됨)를 돌려주면 즉시 FFmpeg 중단 + .part.mp4 삭제 + TASK_SUPERSEDED
    dst2 = tmp_path / "playback2.mp4"
    with pytest.raises(analysis.AnalysisError) as exc:
        analysis.transcode(src, dst2, on_heartbeat=lambda: False, heartbeat_interval_s=0.01)
    assert exc.value.code == "TASK_SUPERSEDED"
    assert not dst2.exists()
    assert not tmp_path.joinpath("playback2.part.mp4").exists()


def test_is_task_stale_protects_queued_behind_live_running(monkeypatch):
    from app import task_stale

    now = datetime(2026, 12, 8, 12, 0, tzinfo=timezone.utc)
    queued_old = SimpleNamespace(
        id=uuid4(),
        kind="video_analysis",
        status="queued",
        heartbeat_at=None,
        updated_at=now - timedelta(minutes=25),
        created_at=now - timedelta(minutes=25),
    )

    # 같은 큐에 살아 있는 running 작업이 있으면 25분 대기한 queued도 정체로 오판하지 않는다
    monkeypatch.setattr(task_stale, "has_live_running_in_queue", lambda *a, **kw: True)
    assert not task_stale.is_task_stale(None, queued_old, now=now, running_timeout=timedelta(minutes=5))

    # 선행 running 작업이 없으면 25분 방치된 queued는 정체(고립)로 판정한다
    monkeypatch.setattr(task_stale, "has_live_running_in_queue", lambda *a, **kw: False)
    assert task_stale.is_task_stale(None, queued_old, now=now, running_timeout=timedelta(minutes=5))

    # queued_max_age(8시간)를 넘으면 선행 유무와 무관하게 정체로 판정한다
    queued_ancient = SimpleNamespace(
        id=uuid4(),
        kind="video_analysis",
        status="queued",
        heartbeat_at=None,
        updated_at=now - timedelta(hours=9),
        created_at=now - timedelta(hours=9),
    )
    monkeypatch.setattr(task_stale, "has_live_running_in_queue", lambda *a, **kw: True)
    assert task_stale.is_task_stale(None, queued_ancient, now=now, running_timeout=timedelta(minutes=5))

    # running 작업은 heartbeat_at이 5분 이내면 정상, 5분 이상 끊기면 정체
    running_live = SimpleNamespace(
        id=uuid4(),
        kind="video_analysis",
        status="running",
        heartbeat_at=now - timedelta(seconds=30),
        updated_at=now - timedelta(seconds=30),
        created_at=now - timedelta(minutes=40),
    )
    running_dead = SimpleNamespace(
        id=uuid4(),
        kind="video_analysis",
        status="running",
        heartbeat_at=now - timedelta(minutes=6),
        updated_at=now - timedelta(minutes=6),
        created_at=now - timedelta(minutes=40),
    )
    assert not task_stale.is_task_stale(None, running_live, now=now, running_timeout=timedelta(minutes=5))
    assert task_stale.is_task_stale(None, running_dead, now=now, running_timeout=timedelta(minutes=5))


def test_failed_video_task_is_skipped_and_never_overwritten(monkeypatch):
    from app import analysis

    tid = uuid4()
    video_row = SimpleNamespace(id=10, task_id=tid, status="failed", stage="failed")
    task_row = SimpleNamespace(id=tid, status="failed", stage="failed")

    class FakeDB:
        def __init__(self):
            self.calls = 0

        def scalar(self, _stmt):
            self.calls += 1
            return video_row if self.calls == 1 else task_row

    @contextmanager
    def fake_scope():
        yield FakeDB()

    monkeypatch.setattr(analysis, "session_scope", fake_scope)
    res = analysis.run_video_analysis(str(tid), 10)
    assert res == {"skipped": True}
    assert video_row.status == "failed"
    assert task_row.status == "failed"


def test_deleted_video_files_cleaned_even_on_non_superseded_error(tmp_path, monkeypatch):
    from app import analysis, config

    monkeypatch.setenv("MEDIA_ROOT", str(tmp_path))
    config.get_settings.cache_clear()
    vid = 77
    tid = uuid4()
    src = tmp_path / f"videos/{vid}/source.mp4"
    src.parent.mkdir(parents=True)
    src.write_bytes(b"src")
    (tmp_path / f"tracklets/{vid}").mkdir(parents=True)
    (tmp_path / f"tracklets/{vid}/00001.jpg").write_bytes(b"thumb")

    state = {"deleted": False}
    video_obj = SimpleNamespace(
        id=vid,
        task_id=tid,
        status="queued",
        stage="queued",
        file_path=f"videos/{vid}/source.mp4",
        analysis_metadata={},
        heartbeat_at=None,
        updated_at=None,
    )
    task_obj = SimpleNamespace(id=tid, status="queued", stage="queued", heartbeat_at=None, updated_at=None)

    class FakeDB:
        def __init__(self):
            self.scalar_idx = 0

        def scalar(self, _stmt):
            self.scalar_idx += 1
            return video_obj if self.scalar_idx == 1 else task_obj

        def get(self, model, _pk):
            if model.__name__ == "Video":
                return None if state["deleted"] else video_obj
            return task_obj

        def expunge(self, _obj):
            pass

        def execute(self, _stmt):
            return SimpleNamespace(rowcount=1)

    @contextmanager
    def fake_scope():
        yield FakeDB()

    def fake_transcode(_src, dst, **_kw):
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_bytes(b"playback")
        # 변환 직후 영상이 삭제된 경합 상황 흉내
        state["deleted"] = True

    monkeypatch.setattr(analysis, "session_scope", fake_scope)
    monkeypatch.setattr(analysis, "transcode", fake_transcode)
    res = analysis.run_video_analysis(str(tid), vid)
    assert res == {"failed": "TASK_SUPERSEDED"}
    assert not (tmp_path / f"videos/{vid}").exists()
    assert not (tmp_path / f"tracklets/{vid}").exists()
    config.get_settings.cache_clear()


def test_check_redis_distinguishes_ping_ok_from_oom_write_blocked(monkeypatch):
    import app.main
    import app.redis_client

    class OomRedis:
        def ping(self):
            return True

        def info(self, _section=None):
            return {"used_memory": 1_048_576, "maxmemory": 1_048_576, "maxmemory_policy": "noeviction"}

        def set(self, *_args, **_kwargs):
            raise RuntimeError("OOM command not allowed when used memory > 'maxmemory'.")

        def delete(self, *_args, **_kwargs):
            return 0

    monkeypatch.setattr(app.redis_client, "get_redis", lambda timeout_s=2.0: OomRedis())
    res = app.main.check_redis()
    assert res["ok"] is False
    assert res["connected"] is True
    assert res["writable"] is False
    assert res["queue_accepting"] is False
    assert res["error"] == "REDIS_WRITE_BLOCKED"
    assert res["used_memory_bytes"] == 1_048_576
    assert res["maxmemory_bytes"] == 1_048_576
