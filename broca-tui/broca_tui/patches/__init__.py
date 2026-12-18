"""对第三方（Textual / Rich）私有实现的最小补丁集合。

为什么单独一层：有些上游缺陷会直接毁掉成品观感（例如 toast 中文缺字，见
:mod:`broca_tui.patches.textual_cjk`），在修复发布前只能用 monkeypatch 顶住。
集中放在这里，是为了让「临时补丁」有明确的边界：

* 每份补丁只有**一个入口** ``apply() -> bool``：幂等、失败降级（打不上就记日志
  跳过，绝不能让 TUI 起不来）；
* 每份补丁都绑定**一条回归用例**（``tests/test_textual_cjk_compositor.py`` /
  ``tests/test_textual_cjk_wrap.py``），用例里既断言「打补丁后正确」，也断言
  「不打补丁时确实会坏」——上游一旦修好，后者会先红，提醒我们删掉补丁而不是让
  补丁悄悄过期；
* 依赖方向照旧：本包只依赖第三方库，不 import ``broca_tui`` 的其它层。

新增补丁请照 ``textual_cjk.py`` 的模板：``apply()`` + 保存原始实现
（供回归用例做「无补丁即失败」的对照）。
"""

from __future__ import annotations

__all__: list[str] = []
