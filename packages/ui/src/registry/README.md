# UI 扩展点清单（Task 2.3 初稿）

## 注册令牌（完整且仅含六项）

`DiffViewer` / `AudioInput` / `FilePicker` / `Feedback` / `SessionPanel` / `HostActions`

```ts
registry.register('DiffViewer', implementation)
const component = useComponent('DiffViewer') // 未注册 → 默认实现 + dev 警告
```

令牌联合类型不接受通用 `Ui*` 或业务组件；`ComponentToken` 由 `COMPONENT_TOKENS` 单一来源推导。

## Provide Key（供 Task 3.7 复用的严格子集）

| Key                            | 类型                 | 说明                                                           |
| ------------------------------ | -------------------- | -------------------------------------------------------------- |
| `BrocaThemeKey`                | `ThemeApi`           | `register/apply/list/get` + `attribute === 'data-broca-theme'` |
| `BrocaRegistryKey`             | `ComponentRegistry`  | `register/resolve/has/get/unregister`                          |
| `BrocaCapabilitiesKey`（可选） | `CapabilityProvider` | `has(name)`；由宿主注入，`CapabilityGate` 只读                 |

`createUIPlugin({ themes?, components?, capabilities?, registry? })` 仅提供上述能力；`createBrocaPlugin`（Task 3.7）是它的超集，可追加 stores/屏幕/导航，但不得改写这些 key 的语义。

**Registry 生命周期**：每个 app 在 install 时获得一份独立 `ComponentRegistry`（不复用模块级 `defaultRegistry`），所以 `useComponent` 的未注册回退/dev 警告按 app 各自生效；不要跨 app 共享 registry 实例。唯一的例外是显式注入：`createUIPlugin({ registry })` 会把这个实例原样 provide 给 `BrocaRegistryKey`，供 `createBrocaPlugin` 与扩展运行时共享同一份覆盖表（扩展注册的 token 覆盖因此可被 `unregister` 撤销）。`get(token)` 只返回覆盖项、不回落 `DEFAULT_COMPONENTS`，用来区分「没人覆盖」与「已被覆盖」。`createUIPlugin` install 时会在根元素写 `data-broca-ui`，用于激活 Web 端的基础样式层 `broca-web/frontend/src/styles/web-base.css`（每条规则都以此属性为前置条件，避免影响 Web 里非共享 UI 的存量区域）。注意这份样式是 **Web-only**：VS Code webview 不加载它，两端样式层分开维护，共享组件不得依赖其中的全局 reset。

## Slot 协议

`<SlotHost :name="...">` 转发：`header` / `banner` / `left` / `right` / `dialogs` / `message-actions` / `turn-footer` / `diff-viewer` / `header-actions` / `tool-${string}`。
`SLOT_NAMES` 的顺序是既有契约的一部分：新名字只追加在末尾（`header-actions` 即如此），不插入。未提供的命名 slot 回退到默认 slot。

## 主题

主题切换只写根元素 `data-broca-theme`，不注入 inline style CSS 变量；`unregisterTheme(id)` 撤销主题（幂等）：若该主题正在使用先回退 `light` 再删除，避免根元素残留指向已删除主题；`vscode-follow` 主题映射 `--vscode-*` 变量，可在 webview CSP 下工作。
