/** Task R2.3 helpers: render the extracted field union without duplicating field lists. */
import { GENERATED_SETTINGS_FIELDS } from './generatedFieldMap.ts'
import type { SettingsFieldMapping } from './fieldMap.ts'

export function generatedFieldsFor(panel: SettingsFieldMapping['panel']) {
  return GENERATED_SETTINGS_FIELDS.filter((field) => field.panel === panel)
}

export function fieldTestId(wire: string): string {
  return `field-${wire.replace(/[^A-Za-z0-9]+/g, '-')}`
}

export function readPath(source: unknown, path: string): unknown {
  let current: unknown = source
  for (const part of path.split('.')) {
    if (!current || typeof current !== 'object') return undefined
    current = (current as Record<string, unknown>)[part]
  }
  return current
}

export function writePath(target: Record<string, unknown>, path: string, value: unknown): void {
  const parts = path.split('.')
  let cursor = target
  for (const part of parts.slice(0, -1)) {
    const next = cursor[part]
    if (!next || typeof next !== 'object') cursor[part] = {}
    cursor = cursor[part] as Record<string, unknown>
  }
  cursor[parts[parts.length - 1] ?? ''] = value
}
