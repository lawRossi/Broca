/**
 * Task 1.2 — contribution registry (the revocable extension surface).
 *
 * One registry holds every contribution of every activated extension:
 * `roots` (global mounts), `slots` (named positions), `screens` (whole pages),
 * `chatActions` (chat message actions) and `disposers` (per-extension cleanup).
 *
 * Three properties matter and are tested:
 * 1. **Reactivity** — reads go through a `shallowRef` snapshot that is replaced on
 *    every mutation, so a `computed`/render that called {@link ExtensionRegistry.roots}
 *    or {@link ExtensionRegistry.contributionsFor} re-evaluates. Getters hand out the
 *    snapshot's arrays, so an unchanged registry keeps a stable identity (no needless
 *    re-render) while a change produces a new one.
 * 2. **Replacement in place** — re-registering the same `(extensionId, id)` replaces
 *    the component without moving the entry (an extension re-activating must not
 *    reshuffle the layout).
 * 3. **Isolated release** — {@link ExtensionRegistry.removeExtension} runs disposers
 *    LIFO, isolates their exceptions, then drops every remaining contribution of that
 *    extension, so a throwing disposer can never leave UI behind.
 */
import { shallowRef, type ShallowRef } from 'vue'
import type { Component } from 'vue'
import type { SlotName } from '@broca/ui'
import type { Message } from '@broca/protocol'
import type { ContributionOptions, ExtensionDisposable, ScreenContributionOptions } from './contract'

/** A `root` contribution: mounted by `ExtensionOutlet` without a layout position. */
export interface RootContributionEntry {
  readonly extensionId: string
  readonly id: string
  readonly component: Component
  readonly order: number
}

/** A `slot` contribution: mounted by `ExtensionSlot` at the named position. */
export interface SlotContributionEntry {
  readonly extensionId: string
  readonly id: string
  readonly slot: SlotName
  readonly component: Component
  readonly order: number
}

/** A `screen` contribution: mounted by `ExtensionScreen` for the given screen name. */
export interface ScreenContributionEntry {
  readonly extensionId: string
  readonly id: string
  readonly name: string
  readonly component: Component
}

/** A `chatAction` contribution: takes over a chat message action such as `'search'`. */
export interface ChatActionEntry {
  readonly extensionId: string
  readonly name: string
  readonly handler: (message: Message) => void
}

/** Cleanup callback registered through `ExtensionContext.onDispose` / `contributions.*`. */
export type ExtensionDisposerFn = () => void

/** Immutable view of the registry; a new object is published on every mutation. */
export interface ExtensionRegistrySnapshot {
  readonly roots: readonly RootContributionEntry[]
  readonly slots: ReadonlyMap<SlotName, readonly SlotContributionEntry[]>
  readonly screens: ReadonlyMap<string, ScreenContributionEntry>
  readonly chatActions: ReadonlyMap<string, ChatActionEntry>
  readonly disposers: ReadonlyMap<string, readonly ExtensionDisposerFn[]>
}

export interface ExtensionRegistry {
  /** Reactive snapshot (identity changes on mutation). */
  readonly state: ShallowRef<ExtensionRegistrySnapshot>
  /** Reactive readonly list of `root` contributions, sorted by `order`. */
  roots(): readonly RootContributionEntry[]
  /** Reactive readonly list of contributions for one slot, sorted by `order`. */
  contributionsFor(slot: SlotName): readonly SlotContributionEntry[]
  /** Current `screen` contribution for a screen name (last registration wins). */
  screenFor(name: string): ScreenContributionEntry | undefined
  /** Current handler for a chat action name (last registration wins). */
  chatActionFor(name: string): ((message: Message) => void) | undefined
  addRoot(extensionId: string, component: Component, options?: ContributionOptions): ExtensionDisposable
  addSlot(extensionId: string, slot: SlotName, component: Component, options?: ContributionOptions): ExtensionDisposable
  addScreen(
    extensionId: string,
    name: string,
    component: Component,
    options?: ScreenContributionOptions,
  ): ExtensionDisposable
  addChatAction(extensionId: string, name: string, handler: (message: Message) => void): ExtensionDisposable
  /** Register a cleanup callback for an extension (run LIFO by `removeExtension`). */
  trackDisposer(extensionId: string, disposer: ExtensionDisposerFn): void
  /** Extension ids that currently own at least one contribution or disposer. */
  extensionIds(): readonly string[]
  /** Release everything an extension registered: disposers LIFO, then all contributions. */
  removeExtension(extensionId: string): void
  /** Drop all state (host reload / test teardown). Idempotent. */
  clear(): void
}

const EMPTY_ENTRIES: readonly SlotContributionEntry[] = Object.freeze([])
const EMPTY_ROOTS: readonly RootContributionEntry[] = Object.freeze([])

function emptySnapshot(): ExtensionRegistrySnapshot {
  return {
    roots: EMPTY_ROOTS,
    slots: new Map(),
    screens: new Map(),
    chatActions: new Map(),
    disposers: new Map(),
  }
}

/**
 * Stable ascending sort by `order` (Array#sort is stable, so ties keep insertion order).
 *
 * Always returns a **copy**: publishing a snapshot has to change array identity, or a
 * `computed` holding an in-place-mutated array would compare equal and skip the render.
 */
function sortByOrder<T extends { readonly order: number }>(entries: readonly T[]): readonly T[] {
  return [...entries].sort((a, b) => a.order - b.order)
}

/**
 * Create an independent registry. The host creates exactly one and publishes it
 * through `BrocaExtensionsKey`, so contributions and their revocations are visible
 * to every screen/slot of the app.
 */
export function createExtensionRegistry(): ExtensionRegistry {
  const state = shallowRef<ExtensionRegistrySnapshot>(emptySnapshot())

  // Authoritative mutable state; `publish()` derives the immutable snapshot from it.
  const roots: RootContributionEntry[] = []
  const slots = new Map<SlotName, SlotContributionEntry[]>()
  const screens = new Map<string, ScreenContributionEntry>()
  const chatActions = new Map<string, ChatActionEntry>()
  const disposers = new Map<string, ExtensionDisposerFn[]>()

  function publish(): void {
    state.value = {
      roots: sortByOrder(roots),
      slots: new Map([...slots].map(([slot, entries]) => [slot, sortByOrder(entries)])),
      screens: new Map(screens),
      chatActions: new Map(chatActions),
      disposers: new Map([...disposers].map(([extensionId, fns]) => [extensionId, [...fns]])),
    }
  }

  function handle(dispose: () => void): ExtensionDisposable {
    let disposed = false
    return {
      dispose() {
        if (disposed) return
        disposed = true
        dispose()
      },
    }
  }

  function addRoot(extensionId: string, component: Component, options: ContributionOptions = {}): ExtensionDisposable {
    const id = options.id ?? extensionId
    const order = options.order ?? 0
    const existing = roots.findIndex((entry) => entry.extensionId === extensionId && entry.id === id)
    const entry: RootContributionEntry = { extensionId, id, component, order }
    if (existing >= 0) {
      // Replace in place: keep the previous order so re-activation cannot reorder the DOM.
      const previous = roots[existing] as RootContributionEntry
      roots[existing] = { ...entry, order: previous.order }
    } else {
      roots.push(entry)
    }
    publish()
    return handle(() => {
      const index = roots.findIndex((item) => item.extensionId === extensionId && item.id === id)
      if (index < 0) return
      roots.splice(index, 1)
      publish()
    })
  }

  function addSlot(
    extensionId: string,
    slot: SlotName,
    component: Component,
    options: ContributionOptions = {},
  ): ExtensionDisposable {
    const id = options.id ?? extensionId
    const order = options.order ?? 0
    const entries = slots.get(slot) ?? []
    const existing = entries.findIndex((entry) => entry.extensionId === extensionId && entry.id === id)
    const entry: SlotContributionEntry = { extensionId, id, slot, component, order }
    if (existing >= 0) {
      const previous = entries[existing] as SlotContributionEntry
      entries[existing] = { ...entry, order: previous.order }
    } else {
      entries.push(entry)
    }
    slots.set(slot, entries)
    publish()
    return handle(() => {
      const list = slots.get(slot)
      if (!list) return
      const index = list.findIndex((item) => item.extensionId === extensionId && item.id === id)
      if (index < 0) return
      list.splice(index, 1)
      if (list.length === 0) slots.delete(slot)
      publish()
    })
  }

  function addScreen(
    extensionId: string,
    name: string,
    component: Component,
    options: ScreenContributionOptions = {},
  ): ExtensionDisposable {
    const entry: ScreenContributionEntry = { extensionId, id: options.id ?? extensionId, name, component }
    const previous = screens.get(name)
    screens.set(name, entry)
    publish()
    return handle(() => {
      // Restore the shadowed contribution instead of leaving the screen empty.
      if (screens.get(name) !== entry) return
      if (previous) screens.set(name, previous)
      else screens.delete(name)
      publish()
    })
  }

  function addChatAction(extensionId: string, name: string, handler: (message: Message) => void): ExtensionDisposable {
    const entry: ChatActionEntry = { extensionId, name, handler }
    const previous = chatActions.get(name)
    chatActions.set(name, entry)
    publish()
    return handle(() => {
      if (chatActions.get(name) !== entry) return
      if (previous) chatActions.set(name, previous)
      else chatActions.delete(name)
      publish()
    })
  }

  function trackDisposer(extensionId: string, disposer: ExtensionDisposerFn): void {
    const fns = disposers.get(extensionId) ?? []
    fns.push(disposer)
    disposers.set(extensionId, fns)
    publish()
  }

  function removeExtension(extensionId: string): void {
    // ① disposers, LIFO, each isolated so one throw cannot block the rest of the release.
    const fns = disposers.get(extensionId) ?? []
    disposers.delete(extensionId)
    for (let index = fns.length - 1; index >= 0; index -= 1) {
      const dispose = fns[index] as ExtensionDisposerFn
      try {
        dispose()
      } catch (error) {
        // Isolated on purpose: a broken disposer must not block the rest of the release.
        console.warn(`[broca/extensions] disposer of "${extensionId}" threw`, error)
      }
    }
    // ② slot contributions, ③ root contributions, ④ chat actions, ⑤ screens.
    let changed = false
    for (const [slot, entries] of [...slots]) {
      const kept = entries.filter((entry) => entry.extensionId !== extensionId)
      if (kept.length === entries.length) continue
      changed = true
      if (kept.length === 0) slots.delete(slot)
      else slots.set(slot, kept)
    }
    for (let index = roots.length - 1; index >= 0; index -= 1) {
      if ((roots[index] as RootContributionEntry).extensionId === extensionId) {
        roots.splice(index, 1)
        changed = true
      }
    }
    for (const [name, entry] of [...chatActions]) {
      if (entry.extensionId !== extensionId) continue
      chatActions.delete(name)
      changed = true
    }
    for (const [name, entry] of [...screens]) {
      if (entry.extensionId !== extensionId) continue
      screens.delete(name)
      changed = true
    }
    if (changed || fns.length > 0) publish()
  }

  function clear(): void {
    roots.length = 0
    slots.clear()
    screens.clear()
    chatActions.clear()
    disposers.clear()
    state.value = emptySnapshot()
  }

  function extensionIds(): readonly string[] {
    const snapshot = state.value
    const ids = new Set<string>()
    for (const entry of snapshot.roots) ids.add(entry.extensionId)
    for (const entries of snapshot.slots.values()) for (const entry of entries) ids.add(entry.extensionId)
    for (const entry of snapshot.screens.values()) ids.add(entry.extensionId)
    for (const entry of snapshot.chatActions.values()) ids.add(entry.extensionId)
    for (const extensionId of snapshot.disposers.keys()) ids.add(extensionId)
    return [...ids]
  }

  return {
    state,
    roots: () => state.value.roots,
    contributionsFor: (slot) => state.value.slots.get(slot) ?? EMPTY_ENTRIES,
    screenFor: (name) => state.value.screens.get(name),
    chatActionFor: (name) => state.value.chatActions.get(name)?.handler,
    addRoot,
    addSlot,
    addScreen,
    addChatAction,
    trackDisposer,
    extensionIds,
    removeExtension,
    clear,
  }
}
