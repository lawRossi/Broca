# Web 主题切换计算样式报告（自动生成）

5 页面 × 5 状态；逐状态读取 `getComputedStyle(document.documentElement)` 的 6 个语义 token，
切换到另一主题后复断言，再切回断言与初始值一致。期望值直接取自 `tokens.css` / `themes/dark.css`。

共 25 组断言，全部一致；明细见 `computed-styles/web-summary.json`。
