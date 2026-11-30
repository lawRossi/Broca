// Envelope contract shared by Web (socket ack) and VS Code (webview channel) transports.

export const ERROR_CODES = [
  'TIMEOUT',
  'CANCELLED',
  'UNKNOWN_OP',
  'HOST_ERROR',
  'TRANSPORT_ERROR',
  'VALIDATION_ERROR',
  'UNAUTHORIZED',
] as const
export type ErrorCode = (typeof ERROR_CODES)[number]

export type EnvelopeKind = 'call' | 'event' | 'signal'

export interface RequestEnvelope {
  readonly id: string
  readonly kind: 'call'
  readonly name: string
  readonly params: unknown
}

export interface SuccessEnvelope {
  readonly id: string
  readonly kind: 'call'
  readonly ok: true
  readonly data: unknown
}

export interface FailureEnvelope {
  readonly id: string
  readonly kind: 'call'
  readonly ok: false
  readonly error: { readonly code: ErrorCode; readonly message: string }
}

export type ResponseEnvelope = SuccessEnvelope | FailureEnvelope

export interface PushEnvelope {
  readonly id: string
  readonly kind: 'event' | 'signal'
  readonly name: string
  readonly payload: unknown
}

export type Envelope = RequestEnvelope | ResponseEnvelope | PushEnvelope

export interface ProtocolErrorShape {
  readonly code: ErrorCode
  readonly message: string
}

export class ProtocolError extends Error {
  readonly code: ErrorCode
  constructor(code: ErrorCode, message: string) {
    super(message)
    this.name = 'ProtocolError'
    this.code = code
  }
}

export function requestEnvelope(id: string, name: string, params: unknown): RequestEnvelope {
  return { id, kind: 'call', name, params }
}

export function successEnvelope(id: string, data: unknown): SuccessEnvelope {
  return { id, kind: 'call', ok: true, data }
}

export function errorEnvelope(id: string, code: ErrorCode, message: string): FailureEnvelope {
  return { id, kind: 'call', ok: false, error: { code, message } }
}

/** Host → webview push (event/signal). Every downlink uses this single wire shape. */
export function pushEnvelope(name: string, payload: unknown, id = nextRequestId('push')): PushEnvelope {
  return { id, kind: 'event', name, payload }
}

export function serializeError(error: unknown): ProtocolErrorShape {
  if (error instanceof ProtocolError) return { code: error.code, message: error.message }
  if (error instanceof Error) return { code: 'HOST_ERROR', message: error.message }
  return { code: 'HOST_ERROR', message: String(error) }
}

let sequence = 0
export function nextRequestId(prefix = 'req'): string {
  sequence += 1
  return `${prefix}-${Date.now().toString(36)}-${sequence.toString(36)}`
}

interface Pending {
  resolve: (value: ResponseEnvelope) => void
  reject: (error: ProtocolError) => void
  timer?: ReturnType<typeof setTimeout>
}

/** request-id pendingMap with timeout, cancellation and error serialization. */
export class EnvelopeDispatcher {
  private readonly pending = new Map<string, Pending>()

  request(
    envelope: RequestEnvelope,
    transport: (request: RequestEnvelope) => Promise<ResponseEnvelope>,
    timeoutMs = 15000,
  ): Promise<ResponseEnvelope> {
    return new Promise<ResponseEnvelope>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(envelope.id)
        reject(new ProtocolError('TIMEOUT', `request ${envelope.name} timed out`))
      }, timeoutMs)
      this.pending.set(envelope.id, {
        resolve: (response) => {
          clearTimeout(timer)
          resolve(response)
        },
        reject: (error) => {
          clearTimeout(timer)
          reject(error)
        },
        timer,
      })
      transport(envelope).then(
        (response) => this.settle(envelope.id, response),
        (error) => {
          const shape = serializeError(error)
          this.reject(envelope.id, new ProtocolError(shape.code, shape.message))
        },
      )
    })
  }

  settle(id: string, response: ResponseEnvelope): boolean {
    const pending = this.pending.get(id)
    if (!pending) return false
    this.pending.delete(id)
    pending.resolve(response)
    return true
  }

  reject(id: string, error: ProtocolError): boolean {
    const pending = this.pending.get(id)
    if (!pending) return false
    this.pending.delete(id)
    pending.reject(error)
    return true
  }

  cancel(id: string): boolean {
    return this.reject(id, new ProtocolError('CANCELLED', `request ${id} cancelled`))
  }

  cancelAll(): void {
    for (const id of [...this.pending.keys()]) this.cancel(id)
  }

  get size(): number {
    return this.pending.size
  }
}
