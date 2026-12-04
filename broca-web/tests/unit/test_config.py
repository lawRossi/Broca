"""Unit tests for app.core.config module.

Tests Settings model and property calculations.
"""

from __future__ import annotations

import os

import pytest

# Import after conftest patches
from app.core.config import Settings


class TestSettings:
    """Test the Settings model."""

    def test_default_values(self):
        """Default values should be set correctly.

        `port` / `socketio_port` 是**可派生**字段：`.env` 没显式设置时会从 configs.json
        的 `api_server_url` / `socket_server_url` 里取端口
        （`Settings._derive_ports_from_configs_json`）。本文件的 conftest 把
        `broca.configs.get_configs` 换成了假配置（api=19001 / socket=16666），所以
        `Settings()` 必然被派生成那两个端口 —— 这里断言的是**代码里的硬编码默认值**，
        派生优先级由 `test_ports_derived_from_configs_json` 覆盖。
        """
        s = Settings()
        assert s.database_type == "sqlite"
        assert s.host == "0.0.0.0"
        assert Settings.model_fields["port"].default == 9001
        assert Settings.model_fields["socketio_port"].default == 6666
        assert s.jwt_algorithm == "HS256"
        assert s.jwt_expire_minutes == 2880

    def test_ports_derived_from_configs_json(self, monkeypatch):
        """`.env` 未显式给端口时，端口从 configs.json 的 URL 派生。"""
        from types import SimpleNamespace

        monkeypatch.setattr(
            "broca.configs.get_configs",
            lambda *a, **k: SimpleNamespace(
                api_server_url="http://localhost:8123",
                socket_server_url="http://localhost:8124",
            ),
        )
        s = Settings()
        assert s.port == 8123
        assert s.socketio_port == 8124

    def test_sqlite_async_url(self):
        """async_database_url for sqlite should use aiosqlite."""
        s = Settings(database_type="sqlite", sqlite_database_path="sqlite:///./dev.db")
        assert s.async_database_url == "sqlite+aiosqlite:///./dev.db"
        assert s.sync_database_url == "sqlite:///./dev.db"

    def test_sqlite_async_url_absolute_path(self):
        """async_database_url should handle absolute paths."""
        s = Settings(database_type="sqlite", sqlite_database_path="sqlite:////data/broca.db")
        assert s.async_database_url == "sqlite+aiosqlite:////data/broca.db"
        assert s.sync_database_url == "sqlite:////data/broca.db"

    def test_postgresql_url(self):
        """async_database_url for postgresql should return raw URL."""
        s = Settings(
            database_type="postgresql",
            database_url="postgresql+asyncpg://user:pass@localhost:5432/broca",
            database_url_sync="postgresql://user:pass@localhost:5432/broca",
        )
        assert s.async_database_url == "postgresql+asyncpg://user:pass@localhost:5432/broca"
        assert s.sync_database_url == "postgresql://user:pass@localhost:5432/broca"

    def test_jwt_secret_default(self):
        """JWT secret should be configurable via env var."""
        s = Settings()
        # Default value when JWT_SECRET env is not set
        # But our conftest sets it to test-secret-key-for-testing-only
        assert len(s.jwt_secret) > 0

    def test_port_from_int(self):
        """Port should be parsed from int."""
        s = Settings(port=3000)
        assert s.port == 3000

    @pytest.mark.parametrize(
        ("database_type", "expected_async"),
        [
            ("sqlite", "sqlite+aiosqlite:///./test.db"),
            ("postgresql", "postgresql+asyncpg://host/db"),
        ],
    )
    def test_database_types(self, database_type, expected_async):
        """Different database types should produce correct URLs."""
        s = Settings(
            database_type=database_type,
            sqlite_database_path="sqlite:///./test.db",
            database_url="postgresql+asyncpg://host/db",
        )
        assert s.async_database_url == expected_async

    def test_env_file_config(self):
        """Settings should have env_file configured."""
        assert Settings.model_config.get("env_file") is not None
        env_files = Settings.model_config["env_file"]
        assert ".env.local" in env_files
        assert ".env.production" in env_files
        assert ".env.development" in env_files
