"""TUI 的纯逻辑层（无 UI 框架依赖）。

本包内的模块**不得** import ``textual``，也不得反向引用 ``stores`` / ``widgets`` /
``screens`` / ``plugins``（依赖方向 ``widgets/screens → stores → api → core``，
由 ``tests/test_architecture.py`` 机械守卫）。
"""
