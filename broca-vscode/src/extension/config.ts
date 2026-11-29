import * as vscode from 'vscode'

export class ConfigManager {
  get(key: string): string {
    return vscode.workspace.getConfiguration('broca').get<string>(key) || ''
  }

  set(key: string, value: string): Thenable<void> {
    return vscode.workspace.getConfiguration('broca').update(key, value, vscode.ConfigurationTarget.Global)
  }

  /**
   * Persisted theme preference (Task 3.5a first-frame injection / C14).
   * Default `vscode-follow`; legacy `broca_display_mode` is read as a fallback
   * so an upgraded profile keeps its previous light/dark choice.
   *
   * This is the **single durable copy** of the theme: the webview's `setState`
   * snapshot is per-panel and dies with the panel (no `WebviewPanelSerializer`),
   * so writing here is what makes the choice survive Reload Window / restart.
   */
  get theme(): string {
    // `broca.theme` is declared with a default (`vscode-follow`), so plain `get()`
    // cannot distinguish "never set" from "explicitly vscode-follow" — it would shadow
    // an upgraded profile's legacy `broca.displayMode`. Only the *explicit* values from
    // `inspect()` count; the declared default is the last resort.
    const config = vscode.workspace.getConfiguration('broca')
    const inspected = config.inspect<string>('theme')
    const explicit = inspected
      ? (inspected.globalValue ?? inspected.workspaceValue ?? inspected.workspaceFolderValue)
      : this.get('theme')
    const preferred = typeof explicit === 'string' && explicit ? explicit : ''
    const legacy = this.get('displayMode')
    const declaredDefault = typeof inspected?.defaultValue === 'string' ? inspected.defaultValue : ''
    return preferred || legacy || declaredDefault || 'vscode-follow'
  }

  /**
   * Persist the theme preference (`broca.theme`).
   *
   * Answers the webview `setTheme` channel. An empty value is ignored instead of
   * blanking the setting, so a malformed message can never lose the user's choice.
   * Returns the theme actually stored (`theme` getter normalisation included).
   */
  async setTheme(theme: unknown): Promise<string> {
    const value = typeof theme === 'string' ? theme.trim() : ''
    if (!value) return this.theme
    await this.set('theme', value)
    return this.theme
  }

  get serverUrl(): string {
    return this.get('serverUrl') || 'http://localhost:9001'
  }

  get wsUrl(): string {
    return this.get('wsUrl') || 'http://localhost:6666'
  }

  getAll(): Record<string, string> {
    return {
      serverUrl: this.serverUrl,
      wsUrl: this.wsUrl,
    }
  }

  async setAll(config: Record<string, string>): Promise<void> {
    const promises = Object.entries(config).map(([key, value]) => this.set(key, value))
    await Promise.all(promises)
  }
}
