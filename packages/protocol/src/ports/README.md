# @broca/protocol ports

Framework-free ports shared by Web and VS Code. Apps provide concrete adapters; stores/components only see these interfaces.

## Interfaces

| Port           | Method                                                             | Semantics                                                                                                                                         |
| -------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ApiClient`    | `call(op, params, options?)`                                       | Typed REST/ack operation from the operation table. `void` responses still resolve with `{ ok: true, data: null }` (`kind: 'call'`).               |
| `Realtime`     | `connect / on / onMessage / emit / subscribe / disconnect`         | Socket subscriptions. `crew:<session_id>` subscriptions are isolated by `crewSubscription(sessionId)`; handlers are reference-counted by adapter. |
| `HostBridge`   | `openFile / viewDiff / selectWorkspace / uploadFile / asr / theme` | Native capabilities; absent capabilities are hidden by `CapabilityGate` in `@broca/features`.                                                     |
| `StoragePort`  | `get / set / remove`                                               | `set(key, value, { legacyKeys })` double-writes C14 keys; legacy keys stay readable for rollback.                                                 |
| `FeedbackPort` | `info / warn / error / confirm`                                    | Host-native feedback; Web maps to toast, VS Code to `window.show*`.                                                                               |

## Binding resolution

| Platform | `call` / operation                                            | `event`            | `signal`                              |
| -------- | ------------------------------------------------------------- | ------------------ | ------------------------------------- |
| web      | `bindings.http ?? bindings.socket`, missing → `UNKNOWN_OP`    | `bindings.socket`  | `bindings.http ?? bindings.socket`    |
| vscode   | `bindings.channel ?? bindings.socket`, missing → `UNKNOWN_OP` | `bindings.channel` | `bindings.channel ?? bindings.socket` |

No runtime guessing: the transport order above is fixed by the contract (the `pick()` helper in `bindings.ts`). Missing bindings throw `BindingError` (`UNKNOWN_OP`). At compile time, `RestDescriptor.bindings.http: true` and `BoundEvent = { socket?: string } | { channel?: string }` force every descriptor/event to declare at least one platform binding.

## Envelope `kind`

- `operations` → `call` (request/response, request id + timeout/cancel)
- `events` → `event` (host→app push, no response)
- `signals` → `signal` (one-way notification, no response)
- Webview socket ack commands also use `call`.

### `via` and `subscription` in push routing

`BoundEvent.via` describes **where the name lives** in an inbound push: `message_type` means the
socket message's `message_type` field carries the event name; the default means the webview
`postMessage({ type })` field carries it. `subscription` is a routing hint, not a transport:
`crewEventSignal` resolves to `target: 'system_message'` on web, and consumers must additionally
check `data.crew_event` and the `crew:<session_id>` subscription before forwarding to the crew panel:

```ts
resolveSignalBinding('web', crewEventSignal)
// -> { kind: 'signal', transport: 'socket', target: 'system_message', name: 'crew_event' }
```

Examples:

```json
{"id":"req-42","kind":"call","name":"getTasks","params":{"page":1}}
{"id":"req-42","kind":"call","ok":true,"data":{"items":[]}}
{"id":"req-42","kind":"call","ok":false,"error":{"code":"TIMEOUT","message":"request timed out"}}
```

## Error codes

`TIMEOUT | CANCELLED | UNKNOWN_OP | HOST_ERROR | TRANSPORT_ERROR | VALIDATION_ERROR | UNAUTHORIZED`.

- Web 401 maps to `UNAUTHORIZED`; only the Web adapter triggers `/auth` navigation.
- VS Code host errors map to `HOST_ERROR` with the original `message` preserved.
- `serializeError()` normalizes unknown throws to `HOST_ERROR`.

## Capability flags

`nativeAudio`, `nativeFilePicker`, `treeView`, `diffEditor`, `clipboard`.
