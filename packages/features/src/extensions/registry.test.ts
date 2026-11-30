import { describe, expect, it, vi } from 'vitest'
import { effect, defineComponent, h } from 'vue'
import { createExtensionRegistry } from './registry'

const A = defineComponent({ name: 'A', setup: () => () => h('span', 'a') })
const B = defineComponent({ name: 'B', setup: () => () => h('span', 'b') })
const C = defineComponent({ name: 'C', setup: () => () => h('span', 'c') })
const D = defineComponent({ name: 'D', setup: () => () => h('span', 'd') })

const searchHandler = () => {}
const filesHandler = () => {}

function names(entries: readonly { readonly id: string }[]): string[] {
  return entries.map((entry) => entry.id)
}

describe('root contributions', () => {
  it('keeps insertion order for equal order and sorts ascending by order', () => {
    const registry = createExtensionRegistry()
    registry.addRoot('alpha', A, { id: 'first' })
    registry.addRoot('alpha', B, { id: 'second', order: 2 })
    registry.addRoot('beta', C, { id: 'third', order: 1 })

    expect(names(registry.roots())).toEqual(['first', 'third', 'second'])
  })

  it('defaults the contribution id to the extension id', () => {
    const registry = createExtensionRegistry()
    registry.addRoot('alpha', A)
    expect(names(registry.roots())).toEqual(['alpha'])
    expect(registry.roots()[0]?.extensionId).toBe('alpha')
  })

  it('replaces the same (extensionId, id) in place without moving it', () => {
    const registry = createExtensionRegistry()
    registry.addRoot('alpha', A, { id: 'probe', order: 0 })
    registry.addRoot('alpha', B, { id: 'other', order: 1 })
    // Re-registration with a different order must not reshuffle the mounted tree.
    registry.addRoot('alpha', C, { id: 'probe', order: 5 })

    expect(registry.roots()).toHaveLength(2)
    expect(names(registry.roots())).toEqual(['probe', 'other'])
    expect(registry.roots()[0]?.component).toBe(C)
    expect(registry.roots()[0]?.order).toBe(0)
  })

  it('removes only its own contribution and is idempotent', () => {
    const registry = createExtensionRegistry()
    const handle = registry.addRoot('alpha', A, { id: 'probe' })
    registry.addRoot('beta', B, { id: 'other' })

    handle.dispose()
    handle.dispose()
    expect(names(registry.roots())).toEqual(['other'])
  })
})

describe('slot contributions', () => {
  it('groups contributions per slot and never mixes slots', () => {
    const registry = createExtensionRegistry()
    registry.addSlot('alpha', 'header-actions', A)
    registry.addSlot('beta', 'dialogs', B, { id: 'slow', order: 1 })
    registry.addSlot('beta', 'dialogs', C, { id: 'fast', order: 0 })

    expect(registry.contributionsFor('header-actions').map((entry) => entry.slot)).toEqual(['header-actions'])
    expect(names(registry.contributionsFor('dialogs'))).toEqual(['fast', 'slow'])
    expect(registry.contributionsFor('dialogs').map((entry) => entry.component)).toEqual([C, B])
    expect(registry.contributionsFor('left')).toEqual([])
  })

  it('collapses two unnamed contributions of one extension into the default id', () => {
    // `id` defaults to the extension id, so several components in the same slot need
    // an explicit `id` — otherwise the later one replaces the earlier one in place.
    const registry = createExtensionRegistry()
    registry.addSlot('alpha', 'dialogs', A)
    registry.addSlot('alpha', 'dialogs', B)
    expect(registry.contributionsFor('dialogs').map((entry) => entry.component)).toEqual([B])
  })

  it('replaces in place and drops the slot once its last contribution is disposed', () => {
    const registry = createExtensionRegistry()
    const handle = registry.addSlot('alpha', 'header-actions', A, { id: 'probe' })
    registry.addSlot('alpha', 'header-actions', B, { id: 'probe' })
    expect(registry.contributionsFor('header-actions').map((entry) => entry.component)).toEqual([B])

    handle.dispose()
    expect(registry.contributionsFor('header-actions')).toEqual([])
    // The empty slot is dropped so an untouched slot keeps a stable empty identity.
    expect(registry.state.value.slots.has('header-actions')).toBe(false)
  })

  it('notifies reactive readers on every mutation', () => {
    const registry = createExtensionRegistry()
    let runs = 0
    const stop = effect(() => {
      runs += 1
      registry.contributionsFor('header-actions')
    })
    expect(runs).toBe(1)
    const handle = registry.addSlot('alpha', 'header-actions', A)
    expect(runs).toBe(2)
    handle.dispose()
    expect(runs).toBe(3)
    stop()
  })

  it('keeps a stable empty identity when nothing changes', () => {
    const registry = createExtensionRegistry()
    const first = registry.contributionsFor('dialogs')
    registry.addSlot('alpha', 'header-actions', A)
    // Unrelated mutations must not hand out a fresh array for untouched slots.
    expect(registry.contributionsFor('dialogs')).toBe(first)
  })
})

describe('screen and chat action contributions', () => {
  it('screenFor returns the current screen and restores the shadowed one on dispose', () => {
    const registry = createExtensionRegistry()
    const first = registry.addScreen('alpha', 'files', A)
    const second = registry.addScreen('beta', 'files', B)
    expect(registry.screenFor('files')?.component).toBe(B)
    expect(registry.screenFor('files')?.extensionId).toBe('beta')

    second.dispose()
    expect(registry.screenFor('files')?.component).toBe(A)
    first.dispose()
    expect(registry.screenFor('files')).toBeUndefined()
  })

  it('chatActionFor returns the current handler and restores the shadowed one on dispose', () => {
    const registry = createExtensionRegistry()
    const first = registry.addChatAction('alpha', 'search', searchHandler)
    const second = registry.addChatAction('beta', 'search', filesHandler)
    expect(registry.chatActionFor('search')).toBe(filesHandler)
    expect(registry.chatActionFor('unknown')).toBeUndefined()

    second.dispose()
    expect(registry.chatActionFor('search')).toBe(searchHandler)
    first.dispose()
    expect(registry.chatActionFor('search')).toBeUndefined()
  })
})

describe('removeExtension', () => {
  it('runs disposers LIFO', () => {
    const registry = createExtensionRegistry()
    const order: string[] = []
    registry.trackDisposer('alpha', () => order.push('a'))
    registry.trackDisposer('alpha', () => order.push('b'))
    registry.trackDisposer('alpha', () => order.push('c'))

    registry.removeExtension('alpha')
    expect(order).toEqual(['c', 'b', 'a'])
  })

  it('remove_extension_releases_everything_even_if_a_disposer_throws', () => {
    const registry = createExtensionRegistry()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const executed: string[] = []

    registry.trackDisposer('alpha', () => executed.push('first'))
    registry.trackDisposer('alpha', () => {
      throw new Error('boom')
    })
    registry.trackDisposer('alpha', () => executed.push('last'))

    registry.addRoot('alpha', A)
    registry.addSlot('alpha', 'header-actions', B)
    registry.addSlot('alpha', 'dialogs', C)
    registry.addScreen('alpha', 'files', D)
    registry.addChatAction('alpha', 'search', searchHandler)
    registry.addRoot('beta', B, { id: 'kept' })

    registry.removeExtension('alpha')

    // The throwing disposer is isolated: the remaining ones still ran (LIFO) …
    expect(executed).toEqual(['last', 'first'])
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('disposer of "alpha" threw'), expect.any(Error))
    // … and nothing the extension contributed survives.
    expect(registry.roots().map((entry) => entry.extensionId)).toEqual(['beta'])
    expect(registry.contributionsFor('header-actions')).toEqual([])
    expect(registry.contributionsFor('dialogs')).toEqual([])
    expect(registry.screenFor('files')).toBeUndefined()
    expect(registry.chatActionFor('search')).toBeUndefined()
    expect(registry.extensionIds()).toEqual(['beta'])
    // Its disposers are gone too, so a second removal cannot re-run them.
    registry.removeExtension('alpha')
    expect(executed).toEqual(['last', 'first'])
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })

  it('only clears the requested extension', () => {
    const registry = createExtensionRegistry()
    registry.addSlot('alpha', 'header-actions', A, { id: 'alpha-entry' })
    registry.addSlot('beta', 'header-actions', B, { id: 'beta-entry' })
    registry.addScreen('alpha', 'files', C)
    registry.addScreen('beta', 'files', D)
    registry.addChatAction('alpha', 'search', searchHandler)
    registry.addChatAction('beta', 'search', filesHandler)

    registry.removeExtension('alpha')

    expect(names(registry.contributionsFor('header-actions'))).toEqual(['beta-entry'])
    expect(registry.screenFor('files')?.component).toBe(D)
    expect(registry.chatActionFor('search')).toBe(filesHandler)
    expect(registry.extensionIds()).toEqual(['beta'])
  })

  it('is a no-op for an unknown extension', () => {
    const registry = createExtensionRegistry()
    registry.addRoot('alpha', A)
    const before = registry.roots()
    expect(() => registry.removeExtension('nobody')).not.toThrow()
    expect(registry.roots()).toBe(before)
  })

  it('reports every extension that owns a contribution or a disposer', () => {
    const registry = createExtensionRegistry()
    expect(registry.extensionIds()).toEqual([])
    registry.addSlot('alpha', 'dialogs', A)
    registry.addScreen('beta', 'files', B)
    registry.addChatAction('gamma', 'search', searchHandler)
    registry.trackDisposer('delta', () => {})
    registry.addRoot('epsilon', C)

    expect([...registry.extensionIds()].sort()).toEqual(['alpha', 'beta', 'delta', 'epsilon', 'gamma'])
  })
})

describe('clear', () => {
  it('drops every contribution and is idempotent', () => {
    const registry = createExtensionRegistry()
    registry.addRoot('alpha', A)
    registry.addSlot('alpha', 'header-actions', B)
    registry.addScreen('alpha', 'files', C)
    registry.addChatAction('alpha', 'search', searchHandler)
    registry.trackDisposer('alpha', () => {})

    registry.clear()
    registry.clear()

    expect(registry.roots()).toEqual([])
    expect(registry.contributionsFor('header-actions')).toEqual([])
    expect(registry.screenFor('files')).toBeUndefined()
    expect(registry.chatActionFor('search')).toBeUndefined()
    expect(registry.extensionIds()).toEqual([])
  })

  it('keeps the registry usable after a clear', () => {
    const registry = createExtensionRegistry()
    registry.addRoot('alpha', A)
    registry.clear()
    registry.addRoot('beta', B)
    expect(names(registry.roots())).toEqual(['beta'])
  })
})
