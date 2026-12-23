# Protocol

FOSI Drop uses two protocols:

1. **Signaling protocol** — Socket.IO events between browser and signaling
   server, plus three HTTP endpoints. Carries session setup and WebRTC
   SDP/ICE only.
2. **Transfer protocol** — DataChannel messages between the two peers: JSON
   control messages and binary chunk frames.

All schemas, limits, and constants live in `packages/protocol/src/`. The
current protocol version is `PROTOCOL_VERSION = 1`.

## Conventions

- All JSON messages are validated against strict Zod schemas. Unknown keys are
  rejected (`strict()`). Invalid payloads are dropped or answered with
  `INVALID_PAYLOAD`.
- IDs (`sessionId`, `peerId`, `transferId`, `fileId`) are UUIDs unless noted.
- `transferId` and `fileId` are UUIDs matching `UUID_PATTERN`; hashes are
  lowercase hex SHA-256 (`^[a-f0-9]{64}$`).
- Text messages on the DataChannel are transfer control; binary messages are
  chunk frames. Anything else is ignored.
- Limits (`packages/protocol/src/constants.ts`):

| Limit                    | Value                                                   |
| ------------------------ | ------------------------------------------------------- |
| Peers per session        | 2                                                       |
| Display name             | 1–40 chars, no control characters                       |
| Files per transfer       | 500                                                     |
| File size                | 0 – 4 TiB                                               |
| Total transfer size      | ≤ 8 TiB                                                 |
| File name / relative path| 255 / 1024 chars                                        |
| MIME length              | 128 chars                                               |
| SDP / candidate length   | 24,000 / 4,096 chars                                    |
| Relayed signal JSON      | 20,000 bytes                                            |
| Transfer control message | 128 KiB                                                 |
| Chunk size               | 16–256 KiB (sender uses 64 KiB)                         |
| Send window              | 12 chunks in flight, 1 MiB bufferedAmount high-water    |
| ACK batching             | 8 chunks or 40 ms                                       |
| Resume ranges per file   | 20,000                                                  |

## Pairing credentials

- **QR / link token:** random URL-safe secret (20–200 chars), placed in the URL
  fragment: `${webOrigin}/#/join?t=<token>`. Fragments are not sent to servers.
- **Manual code:** 6 characters from `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`
  (no `0/O/1/I`). User input is normalized by `normalizePairingCode` (strips
  separators/spaces, uppercases) and displayed as `ABC-DEF` by
  `formatPairingCode`. The link form for manual codes is `/#/join?c=ABC-DEF`.
- Credentials are valid until the unpaired session expires (`expiresAt` in
  the session snapshot). While a joiner is `pending` or the session is
  `paired`, further joins fail with `SESSION_FULL`. If the host declines, the
  session returns to `waiting` and the same credentials remain usable until
  `expiresAt` (online guessing is constrained by rate limits and the 30-bit
  code space).

## Signaling protocol

### Ack envelope and errors

Every client → server event takes a payload and an acknowledgement callback:

```ts
type Ack<T> = { ok: true; data: T } | { ok: false; error: { code: SessionErrorCode; message: string } };
```

| Error code           | Meaning                                                         |
| -------------------- | --------------------------------------------------------------- |
| `INVALID_PAYLOAD`    | Payload failed Zod validation or was malformed                  |
| `RATE_LIMITED`       | Per-socket or per-IP event / create / join limit exceeded       |
| `SESSION_NOT_FOUND`  | Unknown session id, or credential did not match any session     |
| `SESSION_EXPIRED`    | Session TTL elapsed                                            |
| `SESSION_FULL`       | Session already has pending joiner or two peers                 |
| `DUPLICATE_JOIN`     | Peer is already in the session                                  |
| `INVALID_CREDENTIAL` | Pairing token/code expired or already used                      |
| `NOT_AUTHORIZED`     | Socket does not belong to the claimed session                   |
| `NOT_PAIRED`         | Action requires an approved (paired) session                    |
| `INVALID_STATE`      | Decision/action not allowed in the current session state        |
| `PEER_NOT_FOUND`     | No other peer in the session                                    |
| `PEER_OFFLINE`       | Other peer's signaling socket is disconnected                   |
| `SIGNAL_TOO_LARGE`   | Relayed signal JSON exceeds 20,000 bytes                        |
| `CONNECTION_LIMIT`   | Too many concurrent sockets from the client IP                  |
| `SERVER_BUSY`        | `MAX_SESSIONS` reached                                          |
| `INTERNAL_ERROR`     | Unexpected server error (details only in server logs)           |

### Client → server events

| Event              | Payload                                                                                         | Ack data                                                                                                  |
| ------------------ | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `session:create`   | `{ displayName, intent: "send" \| "receive", device?: { browser?, os?, deviceType? } }`          | `{ session, peerId, peerToken, pairing: { token, code, expiresAt } }`                                     |
| `session:join`     | `{ credential: { kind: "token", value } \| { kind: "code", value }, displayName, device? }`     | `{ session, peerId, peerToken }`                                                                          |
| `session:resume`   | `{ sessionId, peerId, peerToken }`                                                              | `{ session, peerId, peerToken }`                                                                          |
| `session:decision` | `{ sessionId, peerId, decision: "approve" \| "reject" }` (host only; `peerId` is the host's id)  | `{ session }`                                                                                             |
| `session:leave`    | `{ sessionId }`                                                                                 | `{ left: true }`                                                                                          |
| `signal:relay`     | `{ sessionId, signal: SignalMessage }`                                                          | `{ relayed: true }`                                                                                       |

`SignalMessage` is one of:

```ts
| { type: "offer";     sdp: string; generation: number }
| { type: "answer";    sdp: string; generation: number }
| { type: "candidate"; candidate: { candidate, sdpMid?, sdpMLineIndex?, usernameFragment? }; generation: number }
```

`generation` is a positive integer that increments with every new
`RTCPeerConnection`. `signal:relay` is only accepted once the session is
`paired` and the other peer's socket is connected.

On `session:join`, the server places the joiner in a pending state (the
credential is not rotated). If the host is connected it receives
`session:peer-joined`. On approval, both peers receive `session:paired`
(session status becomes `paired`); the joiner does not receive signaling from
the host before that point. On rejection the joiner receives
`session:rejected` and is detached from the session, while the host's session
returns to `waiting` and keeps its existing credentials until `expiresAt`.

Resuming with valid `sessionId`/`peerId`/`peerToken` re-attaches the peer to
its socket. If another live socket still holds that peer, the old socket
receives `session:expired` (`reason: "ended"`) and is disconnected. The server
also emits `session:peer-reconnected` to the other peer.

### Server → client events

| Event                        | Data                                                        | When                                                               |
| ---------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------ |
| `session:peer-joined`        | `{ session }`                                               | A joiner entered `pending`, sent to the host                       |
| `session:peer-left`          | `{ session, peerId }`                                       | Pending joiner left / disconnected for good; host stays in room    |
| `session:peer-offline`       | `{ peerId }`                                                | A paired peer's signaling socket dropped (grace period starts)     |
| `session:peer-reconnected`   | `{ session, peerId }`                                       | An offline peer resumed signaling                                  |
| `session:paired`             | `{ session }`                                               | Host approved; sent to both peers                                  |
| `session:rejected`           | `{ session, peerId }`                                       | Host declined the joiner                                           |
| `session:expired`            | `{ sessionId, reason: "expired" \| "ended" }`               | TTL elapsed or the other peer ended the session                    |
| `signal:relayed`             | `{ fromPeerId, signal }`                                    | The other peer relayed an SDP/ICE message                          |

### Session snapshot

```ts
interface SessionSnapshot {
  id: string;
  intent: "send" | "receive";
  status: "waiting" | "pending" | "paired";
  createdAt: number;      // epoch ms
  expiresAt: number;      // epoch ms: pairing expiry while unpaired, session expiry while paired
  pairedAt: number | null;
  hostPeerId: string;
  selfPeerId: string;     // filled per viewer, never exposes the other peer's secrets
  peers: Array<{
    id: string;
    displayName: string;
    device: { browser?: string; os?: string; deviceType?: "mobile" | "tablet" | "desktop" | "unknown" };
    role: "sender" | "receiver";
    connected: boolean;
    confirmed: boolean;
    isHost: boolean;
  }>;
}
```

Snapshots never contain pairing tokens, codes, or `peerToken`s.

### HTTP endpoints

- `GET /healthz` → `{ status: "ok", service: "fosi-drop-signaling", version, uptimeSeconds }`
- `GET /readyz` → `{ status: "ready" }` or `503 { status: "shutting_down" | "unavailable" }`
- `GET /api/config` → client configuration:

```json
{
  "protocolVersion": 1,
  "iceServers": [{ "urls": ["stun:stun.l.google.com:19302"] }],
  "turnEnabled": false,
  "turnTtlSeconds": null,
  "sessionTtlSeconds": 300,
  "limits": {
    "maxFilesPerTransfer": 500,
    "maxFileSize": 4398046511104,
    "maxTotalBytes": 8796093022208,
    "maxSessionPeers": 2
  }
}
```

When TURN is configured with `TURN_SECRET`, `iceServers` includes a TURN entry
whose `username` and `credential` are derived per request with HMAC-SHA1 and
expire after `turnTtlSeconds`. `/api/*` enforces the Origin allowlist and a
180 requests/minute rate limit, and responses are `Cache-Control: no-store`.

## Transfer protocol

The host creates one reliable, ordered DataChannel labeled `fosi-drop`. If it
drops, the host creates a new `RTCPeerConnection` generation (new channel) and
the engine continues over it — see [architecture.md](architecture.md#resume-and-reconnect).

### Chunk frame (binary)

```
offset  size        field
0       1           frame type = 0x01
1       2           header length N (uint16, big-endian)
3       N           UTF-8 JSON header: { "t": transferId, "f": fileId, "i": chunkIndex }
3+N     rest        chunk payload bytes
```

- `i` is zero-based; chunks `0..count-2` have length `chunkSize`, the last one
  has `size % chunkSize` (or `chunkSize` if evenly divisible).
- The decoder rejects unknown frame types, header length outside 2–4096,
  invalid JSON, non-UUID ids, and out-of-range indexes.
- A zero-length file has zero chunks; it is verified as an empty SHA-256 hash.

### Transfer lifecycle

```
Sender                                                Receiver
  │ start(files): SHA-256 each file                       │
  │ ─────────────── manifest ───────────────────────────► │ validate, show offer (no bytes yet)
  │                                                       │ user clicks Accept
  │ ◄────────────── manifest-accept { received } ──────── │ received = ranges already stored
  │ chunk frames (≤ 12 in flight) ──────────────────────► │ validate → store → batch ACK
  │ ◄────────────── chunk-ack { fileId, indexes } ─────── │
  │        ...                                            │ all chunks present → SHA-256 check
  │ ◄────────────── file-verified { fileId } ──────────── │ (or file-failed → file-reset / retry-file)
  │ ◄────────────── transfer-complete { failedFileIds } ─ │ after last file verified / failed
```

`manifest-accept.received` lists the chunks the receiver already has, so the
sender skips them. A new transfer has empty ranges; a resumed transfer sends
the ranges rebuilt from IndexedDB. The sender only requests ranges that are
neither in `received` nor already acknowledged.

### Transfer control messages

All control messages include `transferId` unless noted, are `type`-tagged, and
are capped at 128 KiB.

**Sender → receiver**

| `type`            | Extra fields                                                                                               | Purpose                                                               |
| ----------------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `manifest`        | `protocolVersion: 1`, `files[]`, `totalBytes`, `chunkSize`                                                  | Offer. `files[]`: `{ fileId, name, relativePath?, size, mime, lastModified, sha256 }` |
| `file-reset`      | `fileId`                                                                                                    | Discard stored chunks for a file and retransmit from zero             |
| `transfer-pause`  | —                                                                                                           | Pause sending (also sent as a symmetric control message)              |
| `transfer-resume` | —                                                                                                           | Resume after pause                                                    |
| `transfer-cancel` | `reason?: "user" \| "sender-left" \| "receiver-left" \| "session-ended" \| "error"`                         | End the transfer                                                      |
| `session-reset`   | *no other fields*                                                                                           | Sender has no transfer state (fresh page); drop interrupted state     |

**Receiver → sender**

| `type`            | Extra fields                                                         | Purpose                                                                 |
| ----------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `manifest-accept` | `received: [{ fileId, ranges: [{ start, end }] }]`                   | Explicit acceptance; `ranges` are inclusive and list chunks already held |
| `manifest-reject` | `reason?: string`                                                    | Declined offer or busy                                                |
| `chunk-ack`       | `fileId`, `indexes: number[]` (1–256)                                | Chunks durably written to the receiver store                          |
| `file-verified`   | `fileId`                                                             | SHA-256 matched                                                       |
| `file-failed`     | `fileId`, `reason: "integrity" \| "storage" \| "invalid" \| "unknown"`, `message?` | File failed verification/storage                            |
| `retry-file`      | `fileId`                                                             | Ask the sender to resend a failed/reset file                          |
| `transfer-pause` / `transfer-resume` / `transfer-cancel` | as above | Symmetric transfer controls                                           |
| `transfer-complete` | `failedFileIds: string[]`                                          | All files finished (verified or failed); empty array means full success |
| `transfer-error`  | `code: "storage" \| "protocol" \| "unknown"`, `message?`             | Receiver-side error that affects the transfer                         |

### Timing and reliability rules

- **Window:** at most 12 unacknowledged chunks or 1 MiB in
  `DataChannel.bufferedAmount` (low-water 256 KiB). ACKs release the window.
- **ACK batching:** the receiver acknowledges after 8 chunks or every 40 ms so
  the sender gets prompt credit while overhead stays low.
- **Retransmission:** chunks unacknowledged after a timeout are resent while
  the channel is open; on reconnect the sender resends the manifest and waits
  for a fresh `manifest-accept` with current ranges before continuing.
- **Integrity:** every chunk is length-checked on arrival; per-file SHA-256 is
  computed over the reassembled stored chunks, never from unverified network
  buffers. On mismatch the receiver resets that file (`file-reset` or
  `file-failed` + `retry-file`), bounded by retry limits before marking it
  failed.
- **Zero-trust parsing:** malformed frames, unknown `transferId`s, or indexes
  outside the file's chunk count are ignored or answered with
  `transfer-error`; they never mutate stored state.
- **Explicit acceptance:** the sender never sends a chunk frame until it has
  received `manifest-accept` for the current `transferId`.

## Compatibility and versioning

- `PROTOCOL_VERSION` is exchanged in manifests (`protocolVersion: 1`) and
  exposed by `/api/config`. A manifest with another version fails validation.
- Changing field names/semantics of any message is a breaking change: bump
  `PROTOCOL_VERSION` and update both the engine and the web client together.
  There is no negotiation for older protocol versions in the 0.x series.
- Adding optional fields is only safe if older peers would still validate the
  message; since schemas are strict, treat any wire change as a version bump.
