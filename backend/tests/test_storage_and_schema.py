"""DB 스키마 정합성, 미디어 안전 삭제, YOLO 가중치 무결성 검증 단위 테스트."""
import hashlib
import logging
from types import SimpleNamespace

import pytest


def test_remove_quietly_refuses_media_root(tmp_path, monkeypatch, caplog):
    from app import config, media

    monkeypatch.setenv("MEDIA_ROOT", str(tmp_path))
    config.get_settings.cache_clear()
    sentinel = tmp_path / "keep.txt"
    sentinel.write_text("ok", encoding="utf-8")

    with caplog.at_level(logging.WARNING, logger="app.media"):
        media.remove_quietly(".")
        media.remove_quietly("videos/..")

    assert sentinel.is_file()
    assert any("MEDIA_ROOT" in rec.message for rec in caplog.records)
    config.get_settings.cache_clear()


def test_remove_quietly_logs_deletion_failure(tmp_path, monkeypatch, caplog):
    from app import config, media

    monkeypatch.setenv("MEDIA_ROOT", str(tmp_path))
    config.get_settings.cache_clear()
    target = tmp_path / "sub" / "a.jpg"
    target.parent.mkdir(parents=True)
    target.write_bytes(b"img")

    def boom(*_args, **_kwargs):
        raise PermissionError("simulated permission denied")

    monkeypatch.setattr(media.shutil, "rmtree", boom)
    with caplog.at_level(logging.WARNING, logger="app.media"):
        media.remove_quietly("sub")

    assert target.is_file()
    assert any("remove_quietly failed" in rec.message for rec in caplog.records)
    config.get_settings.cache_clear()


def test_verify_yolo_weights_checks_missing_lfs_and_hash(tmp_path):
    from app.analysis import AnalysisError, verify_yolo_weights

    # 1) 파일 없음
    with pytest.raises(AnalysisError) as e1:
        verify_yolo_weights(tmp_path / "missing.pt")
    assert e1.value.code == "MODEL_LOAD_FAILED"

    # 2) Git LFS 포인터 파일(<1KB)
    lfs = tmp_path / "lfs.pt"
    lfs.write_text("version https://git-lfs.github.com/spec/v1\noid sha256:abc\nsize 5544453\n", encoding="utf-8")
    with pytest.raises(AnalysisError) as e2:
        verify_yolo_weights(lfs)
    assert e2.value.code == "MODEL_LOAD_FAILED"
    assert "LFS" in e2.value.message

    # 3) 해시 불일치
    payload = b"x" * 2048
    weight = tmp_path / "yolo.pt"
    weight.write_bytes(payload)
    with pytest.raises(AnalysisError) as e3:
        verify_yolo_weights(weight, expected_sha256="0" * 64)
    assert e3.value.code == "MODEL_LOAD_FAILED"

    # 4) 정상 해시 통과
    expected = hashlib.sha256(payload).hexdigest()
    path, actual = verify_yolo_weights(weight, expected_sha256=expected)
    assert path == weight
    assert actual == expected


def test_scene_thumbnail_url_handles_purged_alert():
    from app.tracking_common import scene_thumbnail_url

    purged = SimpleNamespace(source_type="alert", case_id=7, alert_id=None, tracklet_id=None)
    assert scene_thumbnail_url(purged) == ""
    active = SimpleNamespace(source_type="alert", case_id=7, alert_id=42, tracklet_id=None)
    assert scene_thumbnail_url(active) == "/api/cases/7/alerts/42/snapshot"


def test_alembic_include_object_filters_postgis_tables():
    import importlib.util
    from pathlib import Path

    env_path = Path(__file__).resolve().parents[1] / "alembic" / "env.py"
    source = env_path.read_text(encoding="utf-8")
    assert "POSTGIS_TABLES" in source
    assert "spatial_ref_sys" in source
    assert "include_object=include_object" in source


def test_migration_glob_includes_0008_and_0010_plus(tmp_path):
    # conftest.py / dev_local.py에서 쓰는 [0-9][0-9][0-9][0-9]_*.sql 패턴 검증
    for name in ("0001_initial.sql", "0002_a.sql", "0008_b.sql", "0010_c.sql", "0012_d.sql"):
        (tmp_path / name).write_text("--", encoding="utf-8")
    later = sorted(p.name for p in tmp_path.glob("[0-9][0-9][0-9][0-9]_*.sql") if p.name != "0001_initial.sql")
    assert later == ["0002_a.sql", "0008_b.sql", "0010_c.sql", "0012_d.sql"]
