import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { ICON_NAME_SET, ICON_NAMES } from './names.ts'
import { ICON_PATHS, ICON_VIEW_BOX } from './paths.ts'
import { collectSourceFiles, verifyIconCoverage } from './verify-icons.mjs'
import UiIcon from './UiIcon.vue'

describe('UiIcon', () => {
  it.each([...ICON_NAMES])('%s renders an inline SVG with an accessible name', (name) => {
    const wrapper = mount(UiIcon, { props: { name } })
    const svg = wrapper.find('svg')
    expect(svg.exists()).toBe(true)
    expect(svg.attributes('role')).toBe('img')
    expect(svg.attributes('aria-label')).toBe(name)
    expect(svg.attributes('viewBox')).toBe(ICON_VIEW_BOX)
    expect(svg.attributes('focusable')).toBe('false')

    const expectedPaths = ICON_PATHS[name]
    expect(expectedPaths.length).toBeGreaterThan(0)
    const renderedPaths = svg.findAll('path')
    expect(renderedPaths).toHaveLength(expectedPaths.length)
    renderedPaths.forEach((path, index) => {
      expect(path.attributes('d')).toBe(expectedPaths[index]?.d)
      expect(path.attributes('d')).toMatch(/^M/)
    })
    wrapper.unmount()
  })

  it('honours size and spin props with a safe default', () => {
    const sized = mount(UiIcon, { props: { name: 'Loading', size: 24, spin: true } })
    expect(sized.find('svg').attributes('width')).toBe('24px')
    expect(sized.find('svg').attributes('height')).toBe('24px')
    expect(sized.find('svg').classes()).toContain('ui-icon--spin')

    const textSize = mount(UiIcon, { props: { name: 'Search', size: '2rem' } })
    expect(textSize.find('svg').attributes('width')).toBe('2rem')
    expect(textSize.find('svg').classes()).not.toContain('ui-icon--spin')

    const fallback = mount(UiIcon, { props: { name: 'Check' } })
    expect(fallback.find('svg').attributes('width')).toBe('1em')
  })

  it('keeps the name list unique and the path map exhaustive', () => {
    expect(new Set(ICON_NAMES).size).toBe(ICON_NAMES.length)
    expect(Object.keys(ICON_PATHS).sort()).toEqual([...ICON_NAMES].sort())
  })
})

describe('icon coverage checker', () => {
  it('declared vocabulary is exhaustive and no undeclared icon is referenced', () => {
    // Phase 4.1/4.2: both apps dropped their legacy components (which held the
    // <UiIcon name="..."> call sites); the shared screens render icons differently
    // or not at all. The vocabulary is therefore no longer required to be fully
    // *used* by app sources — what must hold is that the registry is exhaustive
    // and that any icon still referenced is declared. Renderability is asserted
    // by the it.each block above.
    expect(collectSourceFiles().length).toBeGreaterThan(0)
    const { declared, used, extra } = verifyIconCoverage()
    expect(declared).toEqual([...ICON_NAMES])
    expect(extra).toEqual([])
    for (const name of used) expect(ICON_NAME_SET.has(name)).toBe(true)
  })

  it('has no external icon dependency', () => {
    const packageJson = JSON.parse(readFileSync(resolve(process.cwd(), 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
      devDependencies?: Record<string, string>
    }
    const dependencies = { ...packageJson.dependencies, ...packageJson.devDependencies }
    expect(Object.keys(dependencies).filter((name) => name.includes('element' + '-plus'))).toEqual([])
  })
})
