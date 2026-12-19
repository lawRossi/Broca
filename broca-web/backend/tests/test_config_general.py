r"""`/api/config/general` 的「ASR 已剥离」契约（Phase 3 Task 3.5）。

为什么需要它：`configs.json` 本来就没有 `asr` 分组，所以「文件里没有」这类断言零鉴别力。
真正会坏的是**读写两侧**：

- GET 若原样回读文件，升级过的机器（文件里遗留着 `asr`）仍会在设置页显示 ASR 分组；
- PUT 若把 `asr` 当未知字段，旧前端保存一次就是 400 —— 升级顺序变成有讲究的事。

所以两条判据都对着「请求/响应里出现 asr」：GET 的响应键必须匹配不到 ``^asr(\\.|$)``，
PUT 必须 200 且写回文件里没有 `asr`。第三条判据是反向的：**其它**未知字段仍然 400，
说明这次放行是精确的一个键，不是把白名单机制关掉了。
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api import config as config_api
from app.api import deprecated_general_keys

ASR_PAYLOAD = {
    "model_name": "legacy-model",
    "decoding_method": "greedy_search",
    "noise_gate_rms": 0.01,
}


@pytest.fixture
def config_path(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """把 general 配置重定向到 tmp_path —— 绝不读写真实的 ``~/.broca/configs/configs.json``。"""
    target = tmp_path / "configs.json"
    monkeypatch.setattr(config_api, "GENERAL_CONFIG_PATH", target)
    return target


@pytest.fixture
def client(config_path: Path) -> TestClient:
    app = FastAPI()
    # 与 `app/api/__init__.py` 的装配一致：config_router 挂在 `/config` 下，整体再挂 `/api`。
    app.include_router(config_api.router, prefix="/api/config")
    return TestClient(app)


def _write(path: Path, payload: dict) -> None:
    path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")


def test_get_general_config_hides_legacy_asr_keys(client, config_path):
    """GET 的响应里没有任何 asr 键（文件里遗留的 `asr` 分组也不返回）。"""
    _write(config_path, {"log_level": "INFO", "asr": ASR_PAYLOAD})

    resp = client.get("/api/config/general")

    assert resp.status_code == 200
    data = resp.json()["data"]
    assert data["log_level"] == "INFO"
    assert [key for key in data if key == "asr" or key.startswith("asr.")] == []


def test_asr_key_dropped(client, config_path):
    """PUT 带 ``asr``：200（不是 400），且写回文件里没有该键。"""
    _write(config_path, {"log_level": "INFO"})

    resp = client.put(
        "/api/config/general",
        json={"config": {"log_level": "DEBUG", "asr": ASR_PAYLOAD}},
    )

    assert resp.status_code == 200
    stored = json.loads(config_path.read_text(encoding="utf-8"))
    assert "asr" not in stored
    assert stored["log_level"] == "DEBUG"


def test_put_still_rejects_other_unknown_keys(client, config_path):
    """放行是精确的：其它未知键仍然 400（白名单机制没被关掉）。"""
    _write(config_path, {"log_level": "INFO"})

    resp = client.put(
        "/api/config/general",
        json={"config": {"log_level": "INFO", "asr_typo": ASR_PAYLOAD}},
    )

    assert resp.status_code == 400
    assert "asr_typo" in resp.json()["detail"]


def test_get_general_config_hides_legacy_storage_key(client, config_path):
    """GET 的响应里没有遗留的 ``storage`` 分组（云端存储已移除）。"""
    _write(config_path, {"log_level": "INFO", "storage": {"provider": "s3", "bucket": "b"}})

    resp = client.get("/api/config/general")

    assert resp.status_code == 200
    data = resp.json()["data"]
    assert data["log_level"] == "INFO"
    assert "storage" not in data


def test_storage_key_dropped(client, config_path):
    """PUT 带遗留的 ``storage``：200（不是 400），写回文件里没有该键。

    真实事故回归：移除云端存储配置后，老部署的 `configs.json` 仍残留 `storage`，
    Web 设置页「保存」因为白名单不再收录它而一直 400。
    """
    _write(config_path, {"log_level": "INFO", "storage": {"provider": "s3"}})

    resp = client.put(
        "/api/config/general",
        json={"config": {"log_level": "DEBUG", "storage": {"provider": "s3"}}},
    )

    assert resp.status_code == 200
    stored = json.loads(config_path.read_text(encoding="utf-8"))
    assert "storage" not in stored
    assert stored["log_level"] == "DEBUG"


def test_deprecated_asr_key_is_absent_from_known_fields():
    """白名单里不再有 ``asr`` / ``storage``；它们只在「已废弃」清单里出现一次。"""
    assert "asr" not in config_api.KNOWN_GENERAL_CONFIG_FIELDS
    assert "storage" not in config_api.KNOWN_GENERAL_CONFIG_FIELDS
    assert deprecated_general_keys.DEPRECATED_GENERAL_CONFIG_KEYS == ("asr", "storage")
    assert not hasattr(config_api, "_validate_asr_config")
    assert not hasattr(config_api, "KNOWN_ASR_CONFIG_FIELDS")
