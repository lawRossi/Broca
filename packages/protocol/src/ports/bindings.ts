// Binding resolution: no runtime guessing, only the declared platform order.
import type { RestDescriptor } from '../operations/rest.ts'
import type { EventDefinition, BoundEvent } from '../operations/events.ts'
import type { EnvelopeKind, ErrorCode } from './envelope.ts'

export type Platform = 'web' | 'vscode'
export type TransportKind = 'http' | 'socket' | 'channel'

export interface OperationBindings {
  readonly http?: string
  readonly socket?: string
  readonly channel?: string
}

export interface ResolvedBinding {
  readonly kind: EnvelopeKind
  readonly transport: TransportKind
  readonly target: string
  readonly name: string
}

export class BindingError extends Error {
  readonly code: ErrorCode = 'UNKNOWN_OP'
  constructor(name: string, platform: Platform) {
    super(`operation ${name} has no binding for platform ${platform}`)
    this.name = 'BindingError'
  }
}

function pick(
  platform: Platform,
  bindings: OperationBindings,
): { transport: TransportKind; target: string } | undefined {
  return pickFromOrder(BINDING_ORDER[platform], bindings)
}

/** The declared order is the contract (see ports/README.md): never infer a transport at runtime. */
const BINDING_ORDER: Readonly<Record<Platform, readonly TransportKind[]>> = {
  web: ['http', 'socket'],
  vscode: ['channel', 'socket'],
}

function pickFromOrder(
  order: readonly TransportKind[],
  bindings: OperationBindings,
): { transport: TransportKind; target: string } | undefined {
  for (const transport of order) {
    const target = bindings[transport]
    if (target !== undefined) return { transport, target }
  }
  return undefined
}

export function resolveOperationBinding(
  platform: Platform,
  name: string,
  bindings: OperationBindings,
): ResolvedBinding {
  const picked = pick(platform, bindings)
  if (!picked) throw new BindingError(name, platform)
  return { kind: 'call', ...picked, name }
}

export function restBindings(descriptor: RestDescriptor): OperationBindings {
  return {
    http: descriptor.path,
    channel: descriptor.bindings.channel,
    socket: (descriptor.bindings as unknown as OperationBindings).socket,
  }
}

export function resolveRestBinding(platform: Platform, name: string, descriptor: RestDescriptor): ResolvedBinding {
  return resolveOperationBinding(platform, name, restBindings(descriptor))
}

export function eventBindings(definition: EventDefinition<unknown>): OperationBindings {
  const bound: BoundEvent = definition.bindings
  return { socket: bound.socket, channel: bound.channel }
}

export function resolveEventBinding(platform: Platform, definition: EventDefinition<unknown>): ResolvedBinding {
  const transport = platform === 'web' ? 'socket' : 'channel'
  const target = eventBindings(definition)[transport]
  if (target === undefined) throw new BindingError(definition.name, platform)
  return { kind: 'event', transport, target, name: definition.name }
}

export function resolveSignalBinding(platform: Platform, definition: EventDefinition<unknown>): ResolvedBinding {
  // Same contract as `call`: web uses http ?? socket, vscode uses channel ?? socket.
  // A channel-only signal must never be resolved for the web platform.
  const picked = pick(platform, definition.bindings)
  if (!picked) throw new BindingError(definition.name, platform)
  return { kind: 'signal', ...picked, name: definition.name }
}
