# Web 元素级计算样式报告（自动生成，Phase 5 Minor#2）

不是只读 token，而是读具体元素的 `getComputedStyle`，证明共享组件真的消费了 token。
期望值由 `packages/ui/src/tokens/tokens.css` / `themes/dark.css` 换算（hex→rgb、rem→px）得到。

| 状态 | 元素 | 属性 | 实际 | 期望 |
|---|---|---|---|---|
| messages | `.harness-input-row .ui-button` | backgroundColor | `rgb(255, 255, 255)` | `rgb(255,255,255)` |
| messages | `.harness-input-row .ui-button` | color | `rgb(48, 49, 51)` | `rgb(48,49,51)` |
| messages | `.harness-input-row .ui-button` | borderTopColor | `rgb(228, 231, 237)` | `rgb(228,231,237)` |
| messages | `.harness-input-row .ui-button` | borderRadius | `4px` | `4px` |
| messages | `.harness-input-row .ui-button` | minHeight | `32px` | `32px` |
| messages | `.harness-input-row .ui-input__control` | backgroundColor | `rgb(255, 255, 255)` | `rgb(255,255,255)` |
| messages | `.harness-input-row .ui-input__control` | borderTopColor | `rgb(228, 231, 237)` | `rgb(228,231,237)` |
| messages | `.harness-input-row .ui-input__control` | borderRadius | `4px` | `4px` |
| messages | `.harness-input-row .ui-input__control` | minHeight | `32px` | `32px` |
| dark | `.harness-input-row .ui-button` | backgroundColor | `rgb(30, 41, 59)` | `rgb(30,41,59)` |
| dark | `.harness-input-row .ui-button` | color | `rgb(226, 232, 240)` | `rgb(226,232,240)` |
| dark | `.harness-input-row .ui-button` | borderTopColor | `rgb(71, 85, 105)` | `rgb(71,85,105)` |
| dark | `.harness-input-row .ui-button` | borderRadius | `4px` | `4px` |
| dark | `.harness-input-row .ui-button` | minHeight | `32px` | `32px` |
| dark | `.harness-input-row .ui-input__control` | backgroundColor | `rgb(30, 41, 59)` | `rgb(30,41,59)` |
| dark | `.harness-input-row .ui-input__control` | borderTopColor | `rgb(71, 85, 105)` | `rgb(71,85,105)` |
| dark | `.harness-input-row .ui-input__control` | borderRadius | `4px` | `4px` |
| dark | `.harness-input-row .ui-input__control` | minHeight | `32px` | `32px` |

真实页面的 `.broca-chat-workspace` / `.ui-button--primary` 由 `smoke.spec.ts` 的元素级断言覆盖。
