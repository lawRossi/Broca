/** Task R2.3: the field map must be extracted from real panels, not self-evident. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SETTINGS_FIELD_MAP, fieldsFor } from './fieldMap.ts'
import { GENERATED_SETTINGS_FIELDS } from './generatedFieldMap.ts'

function repoRoot(): string {
  const cwd = process.cwd()
  if (cwd.endsWith('packages/features')) return resolve(cwd, '../..')
  return cwd
}

describe('Task R2.3 extracted settings field map', () => {
  it('keeps extracted presence information (not web=vscode=wire)', () => {
    expect(GENERATED_SETTINGS_FIELDS.length).toBeGreaterThan(40)
    expect(GENERATED_SETTINGS_FIELDS.some((row) => row.web && !row.vscode)).toBe(true)
    expect(GENERATED_SETTINGS_FIELDS.some((row) => !row.web && row.vscode)).toBe(true)
    expect(SETTINGS_FIELD_MAP.length).toBe(GENERATED_SETTINGS_FIELDS.length + 1)
    expect(fieldsFor('llm').some((row) => row.wire === '__default__')).toBe(true)
  })

  it('CSV artifact matches the generated TS rows and marks every field shared', () => {
    const csv = readFileSync(resolve(repoRoot(), 'docs/inventory/settings-field-map.csv'), 'utf8')
    const lines = csv.trim().split('\n')
    expect(lines[0]).toBe('panel,wire,web,vscode,shared')
    expect(lines).toHaveLength(GENERATED_SETTINGS_FIELDS.length + 1)
    for (const row of lines.slice(1)) {
      const columns = row.split(',')
      expect(columns[4], `${columns[1]} must be rendered by the shared panel`).toBe('yes')
    }
  })
})
