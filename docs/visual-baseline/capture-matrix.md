# 视觉/axe 采集矩阵（Task 2.4，评审后修订）

## Web（自动，已归档）

快照路径模板：`scripts/visual/snapshots/<page>__<state>-<project>-<platform>.png`；三个 project 分别对应 375 / 768 / 1440 宽。来源为离线 harness，属于已确认的显式偏差（用户选择登记偏差而非 Phase 2 补真实页面基线），详见 `ENVIRONMENT.md`；下表 ✅ 仅表示 harness 基线存在且状态间像素不重复。

| 页面 \ 状态 | empty | loading | messages | permission | dark |
|---|---|---|---|---|---|
| chat | ✅ | ✅ | ✅ | ✅ | ✅ |
| config | ✅ | ✅ | ✅ | ✅ | ✅ |
| crew | ✅ | ✅ | ✅ | ✅ | ✅ |
| settings | ✅ | ✅ | ✅ | ✅ | ✅ |
| session-drawer | ✅ | ✅ | ✅ | ✅ | ✅ |

- 状态差异实现：每页显示空态文案/骨架屏/权限横幅，权限弹窗在所有页面渲染；抽屉在窄视口内部额外显示加载指示。`verify:visual:web` 在 Playwright 之后校验 90 张 PNG 的 SHA-256 互不相同（评审 M-1 的回归守卫）。
- 首帧：每个视觉用例在 harness ready 之前断言 `data-broca-theme` / `data-broca-ui` 属性；真实入口首帧注入由 3.5a/3.6 承接（评审 M-4 的部分达成说明）。
- axe：`docs/visual-baseline/axe/web-summary.json`（每页 messages/dark 两态，WCAG 2.0 A/AA，critical/serious 全 0）；只在 desktop project 生成一次报告（评审 M-5）。

## VS Code webview（手工；CI 不跑 Electron）

目标归档路径 `docs/visual-baseline/vscode/<page>__<state>.png`（目录在实采时创建）。当前无头环境仅生成 **webview 样式代理基线**：`scripts/visual/snapshots/<page>-vscode-<project>-<platform>.png`（由 `broca-web/frontend/e2e/visual/vscode-proxy.spec.ts` 生成），使用 `vscode-follow` 主题（`--vscode-*` 变量 + dark fallback）在相同 harness 上截图。

| 页面 \ 状态 | empty | loading | messages | permission | dark | vscode-proxy |
|---|---|---|---|---|---|---|
| chat | ⏳ 手工待采 | ⏳ | ⏳ | ⏳ | ⏳ | ✅ |
| config | ⏳ | ⏳ | ⏳ | ⏳ | ⏳ | ✅ |
| crew | ⏳ | ⏳ | ⏳ | ⏳ | ⏳ | ✅ |
| settings | ⏳ | ⏳ | ⏳ | ⏳ | ⏳ | ✅ |
| session-drawer | ⏳ | ⏳ | ⏳ | ⏳ | ⏳ | ✅ |

⏳ = 需要固定 VS Code 版本/OS/主题的 GUI 环境手工截图；步骤与失效条件见 `ENVIRONMENT.md`。此项在本次无头执行中未冒称完成，Phase 4.4 门禁前必须补齐或由用户明确豁免。

**VS Code axe 手工导出（评审 M-7，独立缺口）**：Web axe 只覆盖 Web harness，不替代 VS Code webview 的 WCAG A/AA 手工扫描。当前未交付、未纳入 CI；与 GUI 截图一样在 Phase 4.4 前补齐或豁免，不得引用 Web `web-summary.json` 声称 VS Code 已达标。
