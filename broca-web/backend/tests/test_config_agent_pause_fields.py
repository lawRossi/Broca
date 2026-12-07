r"""`execution` 分组新增「Agent 暂停 / 后台通知」三字段的接口契约 + 白名单漂移守卫。

背景（真实事故，见 `reports/agent-pause-wake-race-acceptance.md`）：

- Phase 1–3 给 `ExecutionConfig` 新增了 ``agent_pause_enabled`` /
  ``agent_pause_min_timeout`` / ``bash_background_auto_notify``，但**没有**同步
  `app/api/config.py::KNOWN_EXECUTION_CONFIG_FIELDS`，也没有同步设置页字段；
- 于是 `PUT /api/config/general` 把真实的 `configs.json` 判成「未知字段」400 ——
  Web 设置页的「保存」从那次安装起就一直是失败的。

三条判据：

1. 三个新字段能通过校验并被写回（含布尔类型）；
2. `ExecutionConfig` 里的**每一个**字段都在白名单里（漂移守卫：这条能提前抓住
   下次「加配置项忘了改白名单」）；
3. 已废弃的 ``assign_task_timeout`` / ``communicate_timeout`` 被容忍并丢弃
   （老部署的 `configs.json` 残留它们，不能被判成未知字段）。
"""

from __future__ import annotations

import dataclasses
import json
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api import config as config_api
from app.api import deprecated_execution_keys
from broca.configs import ExecutionConfig

PAUSE_FIELDS = {
    "agent_pause_enabled": True,
    "agent_pause_min_timeout": 60,
    "bash_background_auto_notify": True,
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


def test_known_execution_fields_cover_every_execution_config_field():
    """★ 漂移守卫：`ExecutionConfig` 的每个字段都必须在接口白名单里。

    这条用例是本次真实事故的直接回归 —— 新增 ``agent_pause_enabled`` 等三个字段时
    忘了同步白名单，导致生产环境设置页保存 400。
    """
    dataclass_fields = {field.name for field in dataclasses.fields(ExecutionConfig)}
    known = set(config_api.KNOWN_EXECUTION_CONFIG_FIELDS)

    assert PAUSE_FIELDS.keys() <= known
    assert known == dataclass_fields, (
        "configs.py::ExecutionConfig 与 KNOWN_EXECUTION_CONFIG_FIELDS 不同步："
        f"缺失 {sorted(dataclass_fields - known)}，多余 {sorted(known - dataclass_fields)}"
    )


def test_put_accepts_pause_and_notify_fields(client, config_path):
    """三个新字段 PUT 后 200，并按原类型写回（布尔保持布尔，数字保持数字）。"""
    _write(config_path, {"log_level": "INFO", "execution": {}})

    resp = client.put(
        "/api/config/general",
        json={"config": {"log_level": "INFO", "execution": dict(PAUSE_FIELDS)}},
    )

    assert resp.status_code == 200, resp.text
    stored = json.loads(config_path.read_text(encoding="utf-8"))
    execution = stored["execution"]
    # 只丢已废弃键，新字段原样保留
    assert execution == PAUSE_FIELDS
    assert isinstance(execution["agent_pause_enabled"], bool)
    assert isinstance(execution["bash_background_auto_notify"], bool)
    assert execution["agent_pause_min_timeout"] == 60


def test_put_rejects_non_bool_for_switch_fields(client, config_path):
    """布尔开关只认真正的 bool：数字 1 / 字符串 "true" 都必须 400。

    否则 ``input-number`` 误写进来的 ``0`` 会让「关掉的通知」在运行时被当成开启
    （``bool(0)`` 为假但 ``"false"`` 为真，两者语义完全相反）。
    """
    _write(config_path, {"log_level": "INFO", "execution": {}})

    for bad in (1, "true", None):
        resp = client.put(
            "/api/config/general",
            json={
                "config": {
                    "log_level": "INFO",
                    "execution": {"bash_background_auto_notify": bad},
                }
            },
        )
        assert resp.status_code == 400, f"{bad!r} 应被拒绝"
        assert "boolean" in resp.json()["detail"]


def test_put_drops_deprecated_execution_keys_instead_of_400(client, config_path):
    """老部署残留的 ``assign_task_timeout`` / ``communicate_timeout``：200 且被丢弃。

    真实事故现场：`~/.broca/configs/configs.json` 同时残留这两个键，导致设置页
    「保存」直接 400（不是数据丢失，而是根本存不进去）。
    """
    _write(
        config_path,
        {
            "log_level": "INFO",
            "execution": {
                "tool_call_timeout": 120,
                "assign_task_timeout": 1800,
                "communicate_timeout": 1800,
                **PAUSE_FIELDS,
            },
        },
    )

    resp = client.put(
        "/api/config/general",
        json={
            "config": {
                "log_level": "INFO",
                "execution": {
                    "tool_call_timeout": 120,
                    "assign_task_timeout": 1800,
                    "communicate_timeout": 1800,
                    **PAUSE_FIELDS,
                },
            }
        },
    )

    assert resp.status_code == 200, resp.text
    execution = json.loads(config_path.read_text(encoding="utf-8"))["execution"]
    assert "assign_task_timeout" not in execution
    assert "communicate_timeout" not in execution
    assert execution["tool_call_timeout"] == 120
    assert execution["agent_pause_min_timeout"] == 60


def test_deprecated_execution_keys_are_not_in_known_fields():
    """废弃键**不在**写回白名单里 —— 只被「认识并丢弃」，不是继续往文件里写。"""
    for key in deprecated_execution_keys.DEPRECATED_EXECUTION_CONFIG_KEYS:
        assert key not in config_api.KNOWN_EXECUTION_CONFIG_FIELDS
    assert set(deprecated_execution_keys.DEPRECATED_EXECUTION_CONFIG_KEYS) == {
        "assign_task_timeout",
        "communicate_timeout",
    }
