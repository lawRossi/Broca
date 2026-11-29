export declare const ICON_NAMES_PATH: string
export declare const WORKSPACE_ROOT: string
export declare const APP_SOURCE_DIRS: readonly string[]
export declare function readIconNames(sourcePath?: string): string[]
export declare function collectSourceFiles(root?: string): string[]
export declare function collectUsedIconNames(root?: string): string[]
export declare function compareIconNames(
  used: Iterable<string>,
  declared: Iterable<string>,
): { missing: string[]; extra: string[] }
export declare function verifyIconCoverage(root?: string): {
  declared: string[]
  used: string[]
  missing: string[]
  extra: string[]
}
