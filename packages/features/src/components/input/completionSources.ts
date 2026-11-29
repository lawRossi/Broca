/**
 * Shared `@`/`#`/`/` chat-input completion sources.
 *
 * Both platform roots (Web `views/Chat.vue`, VS Code `App.vue`) call this so the
 * autocomplete data source is defined ONCE. It only relies on shared pieces —
 * the agent store, the chat store (session id for the command-cache reset) and
 * the protocol-driven `platform.apiClient` — so behaviour is identical on Web
 * and VS Code.
 *
 * The `#` file source intentionally follows the drill-down convention consumed by
 * `ChatInput.choose()`:
 *   - directories are labelled with a trailing `/` (so selecting one keeps the
 *     token active and re-resolves the next level),
 *   - `resolve(query)` receives the raw prefix (e.g. `src/`) and returns that
 *     directory's entries (a trailing `/` query lists the directory itself).
 */
import { watch } from 'vue'
import { useAgentStore } from '../../stores/agent'
import { useChatStore } from '../../stores/chat'
import { usePlatform } from '../../plugin'
import type { CompletionOption, CompletionSource } from './completion.ts'

export interface ChatCompletionSourcesOptions {
  /**
   * Resolve the current session workspace used as the `base` for `#` path
   * completion. Defaults to `''` (backend falls back to its own cwd).
   */
  workspace?: () => string
}

/** Build the shared completion sources. Call once per platform root (setup). */
export function useChatCompletionSources(options: ChatCompletionSourcesOptions = {}): CompletionSource[] {
  const platform = usePlatform()
  const agentStore = useAgentStore()
  const chatStore = useChatStore()
  const getWorkspace = options.workspace ?? (() => '')

  /** `@` agent mention — static list from the agent store. */
  const agentSource: CompletionSource = {
    trigger: '@',
    resolve: (query) => {
      const needle = query.toLowerCase()
      return agentStore.agents
        .filter(
          (a) =>
            !query || (a.name && a.name.toLowerCase().includes(needle)) || a.agent_id.toLowerCase().includes(needle),
        )
        .map((a) => ({ id: a.agent_id, label: a.name ?? a.agent_id, description: a.status }))
    },
  }

  /** `#` workspace-relative file path — async API; empty prefix lists the root. */
  const fileSource: CompletionSource = {
    trigger: '#',
    resolve: async (query) => {
      try {
        const result = (await platform.apiClient.call('completeFiles', {
          base: getWorkspace() || '',
          prefix: query,
        })) as { completions?: Array<{ name: string; path: string; is_dir?: boolean }> }
        return (result.completions ?? []).map((f): CompletionOption => ({
          id: f.path,
          // Trailing `/` marks a directory → enables drill-down in ChatInput.choose().
          label: f.is_dir ? `${f.path}/` : f.path,
          description: f.name,
        }))
      } catch {
        return []
      }
    },
  }

  /** `/` command — fetched once, cached until the session changes. */
  let cachedCommands: CompletionOption[] | null = null
  const commandSource: CompletionSource = {
    trigger: '/',
    resolve: async (query) => {
      if (!cachedCommands) {
        try {
          const result = (await platform.apiClient.call('getCommands', undefined)) as {
            commands?: Array<{ name: string; description?: string; short_description?: string }>
          }
          // Bare label; ChatInput renders the `/` prefix and applies it on insert
          // (a leading slash here would double to `//`). Show the abbreviated
          // `short_description`, falling back to the full `description`.
          cachedCommands = (result.commands ?? []).map((c): CompletionOption => ({
            id: c.name,
            label: c.name,
            description: c.short_description || c.description,
          }))
        } catch {
          cachedCommands = []
        }
      }
      const needle = query.toLowerCase()
      return cachedCommands.filter((c) => !query || c.label.toLowerCase().includes(needle))
    },
  }

  // Reset the command cache when the active session changes.
  watch(
    () => chatStore.sessionId,
    () => {
      cachedCommands = null
    },
  )

  return [agentSource, fileSource, commandSource]
}
