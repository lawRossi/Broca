/**
 * C10 field-by-field contract between the two app settings panels and the wire
 * payload saved by the shared panels.
 *
 * Task R2.3: the rows are extracted from the REAL Web/VS Code panel sources by
 * `scripts/frontend/gen-settings-field-map.mjs`; `web`/`vscode` are presence
 * booleans, no longer `web === vscode === wire` by construction. A missing
 * field in either app is visible here and fails the inventory gate.
 */
import { GENERATED_SETTINGS_FIELDS } from './generatedFieldMap.ts'

export interface SettingsFieldMapping {
  readonly panel: 'client' | 'general' | 'llm' | 'toolPermission' | 'mcp'
  readonly wire: string
  readonly web: boolean
  readonly vscode: boolean
  readonly shared: boolean
}

export const SETTINGS_FIELD_MAP: readonly SettingsFieldMapping[] = [
  ...GENERATED_SETTINGS_FIELDS.map((field) => ({
    panel: field.panel,
    wire: field.wire,
    web: field.web,
    vscode: field.vscode,
    shared: field.shared,
  })),
  {
    // Reserved key built by buildLLMWireConfig; excluded from dirty baseline mismatches (C10).
    panel: 'llm',
    wire: '__default__',
    web: true,
    vscode: true,
    shared: true,
  },
]

export function fieldsFor(panel: SettingsFieldMapping['panel']): readonly SettingsFieldMapping[] {
  return SETTINGS_FIELD_MAP.filter((row) => row.panel === panel)
}

export function wireKeys(panel: SettingsFieldMapping['panel']): string[] {
  return fieldsFor(panel).map((row) => row.wire)
}
