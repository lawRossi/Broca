/**
 * Path helpers for message-level UI.
 *
 * Why this file exists: `DiffDialog.vue` only ever needed the *base name* of a path, but
 * it used to import it from `../file/filePreview.ts`. The file-preview feature moved into
 * `extensions/file-preview` (Task 3.5), and a shared package importing an extension would
 * invert the dependency direction (`features` → `extensions` is forbidden: extensions
 * build on features, not the other way round). Fifteen lines of string splitting are
 * cheaper than that coupling.
 */

/**
 * Last path segment, tolerant of both separators.
 *
 * `C:\ws\x.ts` → `x.ts`, `/a/b/README.md` → `README.md`, `''` → `''` (an empty path stays
 * empty instead of becoming `undefined`, so callers can fall back to the full path).
 */
export function fileBaseName(path: string): string {
  return path.split(/[\\/]/).pop() || path
}
