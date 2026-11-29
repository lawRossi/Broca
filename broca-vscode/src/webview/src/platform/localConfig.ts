/**
 * Local IDE settings bridge (VS Code only).
 *
 * `broca.serverUrl` / `broca.wsUrl` live in the extension host's `broca` configuration
 * section (workspace/user settings), NOT in the server-side `configs.json` that the
 * other settings tabs write. The host answers the `saveConfig` channel by writing
 * `vscode.workspace.getConfiguration('broca').update(...)`.
 */
import { getMessenger } from './messenger'
import type { Messenger } from './messenger'

export interface LocalConnectionConfig {
  readonly serverUrl: string
  readonly wsUrl: string
}

export async function saveConnectionConfig(
  config: LocalConnectionConfig,
  messenger: Messenger = getMessenger(),
): Promise<void> {
  const response = await messenger.call('saveConfig', { ...config })
  if (!response.ok) throw new Error(response.error.message)
}
