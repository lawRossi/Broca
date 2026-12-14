"""``only_model_id`` 的边界（两个弹窗共用的「唯一模型自动回填」规则）。

规则来自 Web/VS Code 的 ``loadModels()``：``models.length === 1`` 时直接回填，
用户不用再多点一次那个唯一项。这里只锁纯函数，UI 侧的行为分别由
``tests/test_agent_config_dialog.py``（Agent 配置弹窗）与
``tests/test_tui_smoke.py``（新建会话弹窗）覆盖。
"""

from __future__ import annotations

import pytest

from broca_tui.core.llm_selection import only_model_id


@pytest.mark.parametrize(
    ("models", "expected"),
    [
        ([{"id": "only", "name": "Only"}], "only"),
        ([{"id": " only "}], "only"),  # 去空白
        (["only"], "only"),  # 裸 id（假后端/测试）
        ([], ""),
        (None, ""),
        ([{"name": "缺 id"}], ""),
        ([{"id": "a"}, {"id": "b"}], ""),  # 多模型 → 不猜
        ([{"id": "a"}, {"id": "a"}], ""),  # 重复也算「不止一个选择」
        ([{"id": ""}, {"id": "b"}], "b"),  # 空 id 行被忽略
        ([{"id": 123}, {"id": "b"}], "b"),  # 非字符串 id 被忽略
    ],
)
def test_only_model_id(models, expected) -> None:
    assert only_model_id(models) == expected
