"""provider → model 的两个纯规则（两端口径一致，故只有一处实现）。

Web / VS Code 共用的 ``CreateSessionDialog.vue`` / ``AgentConfigDialog.vue`` 里各有一句：

```ts
const [only] = models.value
if (models.value.length === 1 && only) form.model = String(only.id)
```

含义：**provider 只有一个模型时直接回填**，用户不用再多点一次下拉选那个唯一项。
TUI 的两个弹窗（``CreateSessionDialog`` / ``AgentConfigDialog``）也必须有这条行为，
否则同一个后端在三个客户端上的手感不一致 —— 网页/插件里选完 provider 模型自动出现，
终端里却要再敲一次选择。

回归背景（VS Code 端曾报过）：点了 provider 后 Model 框还是空的，得自己再选唯一的那个模型。

纯函数、零 UI / 零 I/O，供 ``widgets/`` 与 ``screens/`` 两层共用（arch 门禁只禁 UI 框架
与反向依赖，``core/`` 是最底层）。
"""

from __future__ import annotations

from typing import Any, Iterable, Mapping

__all__ = ["only_model_id"]


def only_model_id(models: Iterable[Any] | None) -> str:
    """模型列表里**唯一**那个模型的 id；为空或不止一个时返回空串。

    Args:
        models: 后端 ``GET /config/llm/models/<provider>`` 的行（``{"id": ..., "name": ...}``），
            也容忍裸 id 字符串（假后端 / 测试用）。

    Returns:
        唯一模型 id（去空白）；不满足「恰好一个」时返回 ``""``。
    """
    ids: list[str] = []
    for entry in models or []:
        if isinstance(entry, Mapping):
            candidate = entry.get("id")
        else:
            candidate = entry
        if not isinstance(candidate, str):
            continue
        cleaned = candidate.strip()
        if cleaned:
            ids.append(cleaned)
    if len(ids) != 1:
        return ""
    return ids[0]
