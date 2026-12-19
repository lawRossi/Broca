"""已废弃的 general 配置键（`configs.json` 顶层）—— 单独一处，方便到期一次性删除。

为什么需要「认识但丢弃」而不是「直接当成未知字段」：

- 语音识别（ASR）参数已迁到 `extensions/voice-input` 的扩展配置文件
  （`<configs.json 同目录>/extensions/voice-input/configs.json`，Phase 3 Task 3.5）；
- `storage`：云端存储（S3）配置已整体移除（configs.py 不再有该字段，`/api/config/general`
  的白名单也不再收录）。但老部署的 `configs.json` 里仍残留 `storage` 分组；
- 但**旧版前端**保存设置时请求里仍然带着这些键。如果后端把它当未知字段，
  升级顺序就变成有讲究的事（先后端后前端 → 用户保存一次设置就是 400）；
- 所以读写两侧都丢弃它们：GET 不返回（升级过的机器上文件里可能还残留），
  PUT 静默丢弃并记一条 info —— 清理是幂等的，不会有「半迁移」状态。

**其它**未知字段仍然照旧 400（`app/api/config.py::_validate_general_config`）：这次放行
是精确的几个键，不是把白名单机制关掉。

单独成文件的原因（还有一条）：`app/api/config.py` 要保持「不再有任何 asr / storage
分支/字面量」，让「ASR / 云端存储已彻底剥离」这条判据可以被 grep 直接验证。
"""

from __future__ import annotations

from typing import Any

from loguru import logger

#: 已废弃的 general 键：
#: - ``asr``：语音识别参数（现由扩展配置文件持有）
#: - ``storage``：云端存储（S3）配置（已整体移除）
DEPRECATED_GENERAL_CONFIG_KEYS: tuple[str, ...] = ("asr", "storage")

#: 每个废弃键被丢弃时的提示（缺省给通用提示）
_DEPRECATED_KEY_HINTS: dict[str, str] = {
    "asr": "语音识别参数请改 <configs.json 同目录>/extensions/voice-input/configs.json",
    "storage": "云端存储（S3）配置已移除，改回本地落盘",
}


def strip_deprecated_general_keys(config: dict[str, Any]) -> dict[str, Any]:
    """返回去掉废弃键的浅拷贝；有键被丢弃时记一条 info（不抛异常）。"""
    deprecated = [key for key in config if key in DEPRECATED_GENERAL_CONFIG_KEYS]
    if not deprecated:
        return dict(config)
    for key in deprecated:
        logger.info(
            "general 配置里的已废弃字段已忽略: {}（{}）",
            key,
            _DEPRECATED_KEY_HINTS.get(key, "该配置项已废弃"),
        )
    return {key: value for key, value in config.items() if key not in DEPRECATED_GENERAL_CONFIG_KEYS}
