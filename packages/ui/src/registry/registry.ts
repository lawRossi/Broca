import type { Component } from 'vue'
import { COMPONENT_TOKENS, type ComponentToken } from './tokens.ts'
import { DEFAULT_COMPONENTS } from './defaults.ts'

const warned = new Set<string>()

function isDev(): boolean {
  // Works in browser (Vite injects import.meta.env), Node and VS Code webview.
  const env = (globalThis as { process?: { env?: { NODE_ENV?: string } } }).process?.env
  const mode = env?.NODE_ENV
  return mode === undefined || mode !== 'production'
}

export class ComponentRegistry {
  private readonly overrides = new Map<ComponentToken, Component>()

  register(token: ComponentToken, implementation: Component): void {
    if (!COMPONENT_TOKENS.includes(token)) {
      throw new Error(`[broca/ui] unsupported component token: ${String(token)}`)
    }
    this.overrides.set(token, implementation)
  }

  unregister(token: ComponentToken): void {
    this.overrides.delete(token)
  }

  /** Returns the override or the built-in default; warns once per token in dev. */
  resolve(token: ComponentToken): Component {
    const override = this.overrides.get(token)
    if (override) return override
    if (isDev() && !warned.has(token)) {
      warned.add(token)
      console.warn(`[broca/ui] ${token} has no registered implementation; using default`)
    }
    return DEFAULT_COMPONENTS[token]
  }

  has(token: ComponentToken): boolean {
    return this.overrides.has(token)
  }

  /**
   * Returns the registered override, or `undefined` when nobody registered one.
   *
   * Unlike `resolve`, this never falls back to `DEFAULT_COMPONENTS`: an extension
   * host has to tell "already overridden" from "still the platform default" to
   * snapshot and restore token overrides correctly.
   */
  get(token: ComponentToken): Component | undefined {
    return this.overrides.get(token)
  }
}

export const defaultRegistry = new ComponentRegistry()
