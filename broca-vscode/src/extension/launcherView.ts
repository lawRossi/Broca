/**
 * activity bar 图标对应的视图（`broca.sessionManager`）。
 *
 * 背景：VS Code 的 activity bar 图标**只能 reveal 一个视图容器**，不能绑命令。
 * 产品要求「点图标 = 直接进 chat 页面」，所以这里的视图刻意保持**完全空白**：
 *   - 没有 viewsWelcome 文案（不贡献欢迎页）；
 *   - `getChildren()` 恒返回空数组（不再有会话列表）。
 *
 * 视图每次被「显示」时回调宿主去打开 / 聚焦 chat 面板，宿主随后收起侧边栏
 * （`workbench.action.closeSidebar`），用户看到的效果就只是 chat 页面出现了。
 */
import * as vscode from 'vscode'

/** 视图 id 保持历史值：`package.json` 的 `views` / `activationEvents` 都引用它。 */
export const LAUNCHER_VIEW_ID = 'broca.sessionManager'

/** 恒空的树：视图需要一个 provider 才存在，但不需要任何条目。 */
class EmptySessionTreeProvider implements vscode.TreeDataProvider<vscode.TreeItem> {
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<void>()
  readonly onDidChangeTreeData: vscode.Event<void> = this._onDidChangeTreeData.event

  getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
    return element
  }

  async getChildren(): Promise<vscode.TreeItem[]> {
    return []
  }

  dispose(): void {
    this._onDidChangeTreeData.dispose()
  }
}

export interface LauncherView extends vscode.Disposable {
  readonly view: vscode.TreeView<vscode.TreeItem>
}

/**
 * 注册图标视图，并在视图显示时触发 `onActivate`。
 *
 * 两种触发路径都要接：
 *   1. 用户点击 activity bar 图标（视图从隐藏 → 可见，`onDidChangeVisibility`）；
 *   2. 扩展由 `onView:` 激活 —— 此时视图在 `activate()` 期间已经可见，
 *      visibility 事件不一定会补发，所以创建时先检查一次 `visible`。
 */
export function createLauncherView(onActivate: () => void): LauncherView {
  const provider = new EmptySessionTreeProvider()
  const view = vscode.window.createTreeView(LAUNCHER_VIEW_ID, {
    treeDataProvider: provider,
    showCollapseAll: false,
  })

  const visibility = view.onDidChangeVisibility((event) => {
    if (event.visible) onActivate()
  })

  if (view.visible) onActivate()

  let disposed = false
  return {
    view,
    dispose() {
      // `deactivate()` 与 `context.subscriptions` 都会调一次，重复 dispose 要安全
      if (disposed) return
      disposed = true
      visibility.dispose()
      view.dispose()
      provider.dispose()
    },
  }
}
