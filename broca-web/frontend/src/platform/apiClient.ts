/**
 * Task 3.4 — protocol-table-driven Web apiClient.
 *
 * `call(op, params, options)` resolves the REST path from the single protocol
 * table (`restOperations`), interpolates `${...}` placeholders, applies Bearer
 * auth / unwrap / silent / 401→UNAUTHORIZED via the shared `http` instance.
 * No endpoint literals live in `src/{api,platform}` after this module.
 */
import { restOperations, ProtocolError, type RestOpName } from '@broca/protocol'
import http from './http'

export type CallParams = Record<string, unknown> | object | FormData

export interface CallOptions {
  readonly silent?: boolean
  readonly timeout?: number
  readonly params?: Record<string, unknown>
  readonly headers?: Record<string, string>
}

/** camelCase path placeholder → snake_case param alias (app-level request shapes). */
function paramAliases(name: string): string[] {
  const snake = name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)
  return snake === name ? [name] : [name, snake]
}

function readParam(params: Record<string, unknown>, name: string): unknown {
  for (const key of paramAliases(name)) {
    if (params[key] !== undefined) return params[key]
  }
  return undefined
}

/** Interpolate `${name}` placeholders in a protocol path from the params object. */
export function interpolatePath(path: string, params: Record<string, unknown>): string {
  return path.replace(/\$\{([^}]+)\}/g, (_match, key: string) => {
    // support simple `encodeURIComponent(filename)` expressions used in the table
    const encoded = /^encodeURIComponent\(([^)]+)\)$/.exec(key)
    const name = encoded?.[1] ?? key
    const value = readParam(params, name)
    const text = value === undefined || value === null ? '' : String(value)
    return encoded !== null ? encodeURIComponent(text) : text
  })
}

/** Placeholder names + aliases in a path (for separating path vs query params). */
function pathKeys(path: string): Set<string> {
  const keys = new Set<string>()
  for (const match of path.matchAll(/\$\{([^}]+)\}/g)) {
    const raw = match[1] ?? ''
    const encoded = /^encodeURIComponent\(([^)]+)\)$/.exec(raw)
    for (const alias of paramAliases(encoded?.[1] ?? raw)) keys.add(alias)
  }
  return keys
}

export const apiClient = {
  async call<N extends RestOpName>(op: N, params: CallParams = {}, options: CallOptions = {}): Promise<unknown> {
    const descriptor = restOperations[op]
    if (!descriptor) throw new ProtocolError('UNKNOWN_OP', `unknown REST op: ${op}`)
    const values = params as Record<string, unknown>
    const url = interpolatePath(descriptor.path, values)
    const keys = pathKeys(descriptor.path)
    const query: Record<string, unknown> = { ...(options.params ?? {}) }
    for (const [key, value] of Object.entries(values)) {
      if (!keys.has(key)) query[key] = value
    }
    const isForm = typeof FormData !== 'undefined' && params instanceof FormData
    const body = isForm ? params : Object.fromEntries(Object.entries(values).filter(([key]) => !keys.has(key)))
    const config: Record<string, unknown> = { ...options }
    delete config.params
    if (options.silent) config.silent = true
    if (options.timeout !== undefined) config.timeout = options.timeout

    switch (descriptor.method) {
      case 'GET':
        return await http.get(url, { ...config, params: query })
      case 'POST':
        return await http.post(url, body, config)
      case 'PUT':
        return await http.put(url, body, config)
      case 'DELETE':
        return await http.delete(url, { ...config, data: body })
    }
  },
}

export default apiClient
