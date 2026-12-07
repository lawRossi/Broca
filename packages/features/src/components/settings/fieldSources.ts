/**
 * Task R2.3 / Phase 4.3: stable hand-maintained source of the settings field union.
 *
 * Before Phase 4.1/4.2, `gen-settings-field-map.mjs` extracted these rows from the
 * two apps' own settings panels. Those panels were deleted when both apps mounted
 * the shared panels in `packages/features`, so this file preserves the extracted
 * fact (including the per-platform `web`/`vscode` presence booleans, which are the
 * I13 alignment evidence) as the single input to the generator. Do not edit the
 * generated `generatedFieldMap.ts` / `settings-field-map.csv` by hand — edit here.
 */
export interface SettingsFieldSource {
  readonly panel: 'client' | 'general' | 'llm' | 'toolPermission' | 'mcp'
  readonly wire: string
  readonly web: boolean
  readonly vscode: boolean
}

export const SETTINGS_FIELD_SOURCES: readonly SettingsFieldSource[] = [
  { panel: 'client', wire: 'serverUrl', web: false, vscode: true },
  { panel: 'client', wire: 'wsUrl', web: false, vscode: true },
  { panel: 'general', wire: 'api_server_url', web: true, vscode: false },
  { panel: 'general', wire: 'database_dir', web: true, vscode: false },
  { panel: 'general', wire: 'execution.agent_query_timeout', web: true, vscode: true },
  { panel: 'general', wire: 'execution.agent_pause_enabled', web: true, vscode: true },
  { panel: 'general', wire: 'execution.agent_pause_min_timeout', web: true, vscode: true },
  { panel: 'general', wire: 'execution.bash_background_auto_notify', web: true, vscode: true },
  { panel: 'general', wire: 'execution.dead_loop_window', web: true, vscode: true },
  { panel: 'general', wire: 'execution.llm_first_chunk_timeout', web: true, vscode: true },
  { panel: 'general', wire: 'execution.llm_retry_delay', web: true, vscode: true },
  { panel: 'general', wire: 'execution.llm_timeout', web: true, vscode: true },
  { panel: 'general', wire: 'execution.max_concurrent_runners', web: true, vscode: true },
  { panel: 'general', wire: 'execution.max_parallel_tools', web: true, vscode: true },
  { panel: 'general', wire: 'execution.message_queue_size', web: true, vscode: true },
  { panel: 'general', wire: 'execution.permission_request_timeout', web: true, vscode: true },
  { panel: 'general', wire: 'execution.runner_heartbeat_check_interval', web: true, vscode: true },
  { panel: 'general', wire: 'execution.runner_heartbeat_interval', web: true, vscode: true },
  { panel: 'general', wire: 'execution.runner_heartbeat_timeout', web: true, vscode: true },
  { panel: 'general', wire: 'execution.runner_ipc_queue_size', web: true, vscode: true },
  { panel: 'general', wire: 'execution.runner_log_gc_days', web: true, vscode: true },
  { panel: 'general', wire: 'execution.runner_log_gc_interval', web: true, vscode: true },
  { panel: 'general', wire: 'execution.runner_status_persist_interval', web: true, vscode: true },
  { panel: 'general', wire: 'execution.step_max_errors', web: true, vscode: true },
  { panel: 'general', wire: 'execution.tool_call_timeout', web: true, vscode: true },
  { panel: 'general', wire: 'llm_config_file', web: true, vscode: false },
  { panel: 'general', wire: 'log_file', web: true, vscode: false },
  { panel: 'general', wire: 'log_level', web: true, vscode: false },
  { panel: 'general', wire: 'search.anysearch_api_base_url', web: true, vscode: true },
  { panel: 'general', wire: 'search.anysearch_api_key', web: true, vscode: true },
  { panel: 'general', wire: 'search.api_server_url', web: false, vscode: true },
  { panel: 'general', wire: 'search.database_dir', web: false, vscode: true },
  { panel: 'general', wire: 'search.llm_config_file', web: false, vscode: true },
  { panel: 'general', wire: 'search.log_file', web: false, vscode: true },
  { panel: 'general', wire: 'search.log_level', web: false, vscode: true },
  { panel: 'general', wire: 'search.socket_server_url', web: false, vscode: true },
  { panel: 'general', wire: 'search.tavily_api_key', web: true, vscode: true },
  { panel: 'general', wire: 'socket_server_url', web: true, vscode: false },
  { panel: 'llm', wire: 'audio', web: true, vscode: true },
  { panel: 'llm', wire: 'image', web: true, vscode: true },
  { panel: 'llm', wire: 'text', web: true, vscode: true },
  { panel: 'llm', wire: 'video', web: true, vscode: true },
  { panel: 'toolPermission', wire: '_description', web: true, vscode: true },
  { panel: 'toolPermission', wire: '_permission_values', web: true, vscode: true },
  { panel: 'toolPermission', wire: 'tools', web: true, vscode: true },
  { panel: 'mcp', wire: 'args', web: true, vscode: true },
  { panel: 'mcp', wire: 'command', web: true, vscode: true },
  { panel: 'mcp', wire: 'cwd', web: true, vscode: true },
  { panel: 'mcp', wire: 'env', web: true, vscode: true },
  { panel: 'mcp', wire: 'headers', web: true, vscode: true },
  { panel: 'mcp', wire: 'name', web: true, vscode: true },
  { panel: 'mcp', wire: 'url', web: true, vscode: true },
]
