"""已废弃的 `execution` 分组配置键 —— 单独一处，方便到期一次性删除。

为什么需要「认识并丢弃」而不是「直接当成未知字段」：

- `assign_task_timeout`：`assign_task` 工具已改名为 `communicate`，其超时改由
  agent 级 `CommunicationPolicy.request_timeout` 持有，`ExecutionConfig` 里**不再有**
  该字段（`broca/configs.py`），但老部署的 `configs.json` 里仍会残留；
- `communicate_timeout`：同上，`communicate` 已改为「无外层超时」，该键也已从
  `ExecutionConfig` 删除，但它在某次安装的 `configs.json` 里残留下来。

如果把它们当未知字段，`PUT /api/config/general` 会直接 400 —— 真实事故：
`~/.broca/configs/configs.json` 同时残留 `assign_task_timeout` / `communicate_timeout`，
Web 设置页「保存」从那次安装起就一直失败（详见
`reports/agent-pause-wake-race-acceptance.md`）。

读写两侧都丢弃（GET 由 `strip_deprecated_general_keys` 之外的本模块负责的还是同一份
文件内容，因此这里在 PUT 入口剥离即可）：清理幂等，不存在「半迁移」状态。

**其它**未知字段仍然照旧 400（`app/api/config.py::_validate_execution_config`）：
这次放行是精确的几个键，不是把白名单机制关掉。
"""

from __future__ import annotations

from typing import Any

from loguru import logger

#: 已废弃的 execution 键（`ExecutionConfig` 已无对应字段，且运行时不再读取）
DEPRECATED_EXECUTION_CONFIG_KEYS: tuple[str, ...] = (
    "assign_task_timeout",
    "communicate_timeout",
)


def strip_deprecated_execution_keys(config: dict[str, Any]) -> dict[str, Any]:
    """返回剥离了 `execution` 组内废弃键的新 dict；有键被丢弃时记一条 info。"""
    execution = config.get("execution")
    if not isinstance(execution, dict):
        return dict(config)
    deprecated = [key for key in execution if key in DEPRECATED_EXECUTION_CONFIG_KEYS]
    if not deprecated:
        return dict(config)
    logger.info(
        "execution 配置里的已废弃字段已忽略: {}（communicate 的超时改由 agent 级 "
        "CommunicationPolicy.request_timeout 决定）",
        ", ".join(sorted(deprecated)),
    )
    stripped = {key: value for key, value in config.items() if key != "execution"}
    stripped["execution"] = {
        key: value
        for key, value in execution.items()
        if key not in DEPRECATED_EXECUTION_CONFIG_KEYS
    }
    return stripped
