# Architecture

FOSI Drop is a browser-first, peer-to-peer file transfer system. Two devices
pair through a small signaling server and then move file bytes directly over an
encrypted WebRTC DataChannel. There are no accounts, no databases, and no file
uploads to the server.

## Design goals

- **Direct by default.** File bytes travel peer-to-peer over WebRTC. TURN is
  optional and operator-configured; when it is not configured and a direct path
  cannot be found, the transfer fails honestly instead of silently uploading.
- **Explicit consent.** The session host approves every joiner. The receiver
  explicitly accepts every file offer before the sender transmits any bytes.
- **Integrity you can check.** Files are hashed with SHA-256 before sending and
  verified after reassembly. The receiver never reports "complete" for a file
  that fails verification.
- **Honest status.** Progress, speed, ETA, connection path, and resume state
  are derived from real measurements. Unknown values are shown as unknown.
- **Self-hostable.** The whole stack runs as two containers (plus optional
  coturn) behind Caddy with automatic HTTPS.

## Non-goals

- Group or many-to-many transfers (sessions are strictly 1:1)
- Persistent storage, user accounts, or transfer history on the server
- Using the signaling server as a data relay or TURN substitute
- Multi-instance signaling clustering (the session store is in-memory)
- Resumable sending after a sender page reload (browser file handles cannot be
  recovered; see [Resume and reconnect](#resume-and-reconnect))

## System overview

```
        Device A (browser)                               Device B (browser)
 ┌───────────────────────────────┐             ┌───────────────────────────────┐
 │ React UI (routes, panels)     │             │ React UI (routes, panels)     │
 │ sessionStore (Zustand)        │             │ sessionStore (Zustand)        │
 │ WebRtcLink (RTCPeerConnection)│◄─ encrypted ─┤ WebRtcLink (RTCPeerConnection)│
 │ FileSender / FileReceiver     │  DataChannel │ FileSender / FileReceiver     │
 │ IndexedDB chunk store         │  (DTLS-SRTP) │ IndexedDB chunk store         │
 └──────────────┬────────────────┘             └───────────────┬───────────────┘
                │  Socket.IO: SDP + ICE only                   │
                └───────────────► Signaling server ◄───────────┘
                                  Express + Socket.IO
                                  in-memory session store
                                  (+ optional TURN credentials)
```

The signaling server never receives file bytes, file names, or transfer
manifests. It sees session metadata (display name, coarse browser/OS, role) and
WebRTC SDP/ICE messages while pairing and connecting.

## Repository layout

| Path                     | Package                   | Responsibility                                                                                   |
| ------------------------ | ------------------------- | ------------------------------------------------------------------------------------------------ |
| `packages/protocol`      | `@fosi-drop/protocol`     | Zod schemas for signaling, transfer control, chunk framing, limits, pairing helpers, URL parsing |
| `packages/shared`        | `@fosi-drop/shared`       | Formatting (bytes, speed, ETA, countdown), file-name sanitization, coarse device detection       |
| `packages/transfer-engine` | `@fosi-drop/transfer-engine` | Reusable `FileSender` / `FileReceiver` state machines over an abstract `TransferChannel` and `TransferStore` |
| `apps/signaling`         | `@fosi-drop/signaling`    | Express + Socket.IO server, session manager, origin checks, rate limits, `/api/config`           |
| `apps/web`               | `@fosi-drop/web`          | React + TypeScript + Vite + Tailwind client: pairing UI, WebRTC link, transfer UI, persistence  |
| `infra/`                 | —                         | Caddy reverse proxy config and coturn example                                                    |

Dependencies flow one way: `protocol` and `shared` are leaves;
`transfer-engine` depends on them; `signaling` depends on `protocol` and
`shared`; `web` depends on all three.

## Signaling server

- **Transport:** Socket.IO on the same HTTP server as Express. Every client
  event uses an acknowledgement callback that returns either a result or a
  typed error code (`SESSION_NOT_FOUND`, `SESSION_FULL`, `RATE_LIMITED`,
  `SERVER_BUSY`, ...).
- **Session store:** in-memory `SessionManager` with a 2-second sweep. Each
  session holds up to two peers. Credentials are stored only as hashes: the QR
  token as SHA-256, the 6-character code as a salted SHA-256 digest;
  comparisons use `timingSafeEqual`. Raw tokens and codes are returned to the
  creator once and never logged.
- **Session TTLs:** unpaired sessions expire after `SESSION_TTL` (default 300 s,
  shown as a countdown in the UI); paired sessions are kept for
  `PAIRED_SESSION_TTL_HOURS` (default 12 h) so signaling can re-introduce peers
  after a reconnect. A disconnected peer is kept for `DISCONNECT_GRACE`
  (default 30 s) before the other peer is notified.
- **Security controls:** strict `Origin` allowlist for both HTTP `/api/*` and
  Socket.IO, Zod validation of every payload, payload size caps, per-IP
  connection limits, per-socket event rate limits, and separate limits for
  session creation and join attempts (brute-force protection). See
  [security.md](security.md).
- **Endpoints:** `/healthz` (liveness), `/readyz` (readiness), `/api/config`
  (protocol limits, session TTL, ICE servers, short-lived TURN credentials when
  `TURN_SECRET` is set).
- **State:** volatile by design. Restarting the signaling server drops pairing
  rooms; peers already connected through WebRTC continue transferring.

## Pairing flow

1. The host opens **Send files** or **Receive files**. The client emits
   `session:create` with its display name, coarse device info, and intent.
2. The server creates a session and returns the host's `peerId`, a secret
   `peerToken`, the session snapshot, and a one-time pairing credential. The
   client builds:
   - a QR/link URL `${webOrigin}/#/join?t=<token>` (token in the fragment, so
     it never appears in HTTP requests or server logs), and
   - a 6-character human code (`ABCDEFGHJKLMNPQRSTUVWXYZ23456789`) for manual
     entry.
3. The joiner opens the link (`/join?t=...`) or enters the code on
   `/join?c=...`. The client emits `session:join`; the host receives
   `session:peer-joined` and sees the joiner's device info.
4. The host approves or declines with `session:decision`. On approval the
   server marks the session paired and emits `session:paired` with the full
   snapshot (each peer's role, ID, and host flag) to both peers. On decline
   the joiner receives `session:rejected` and the host keeps its room open.
5. Roles fall out of the host's intent: a hosting sender pairs with a receiver,
   and a hosting receiver pairs with a sender.

The server assigns the joiner the opposite role from the host intent, so both
sides always agree on who sends.

## WebRTC connection

The session host is always the WebRTC initiator (offerer); the joiner is the
answerer. This avoids glare when both sides reconnect.

`apps/web/src/lib/webrtc.ts` (`WebRtcLink`) owns the `RTCPeerConnection`:

- **Generations.** Every new offer creates a new generation number. SDP and
  ICE candidate relay messages carry the generation; stale answers/candidates
  are ignored, and candidates that arrive before the remote description are
  buffered per generation.
- **One DataChannel.** The host creates an ordered, reliable DataChannel
  labeled `fosi-drop`; the guest receives it via `ondatachannel`.
- **Reconnection.** When the channel closes or the connection fails, the host
  schedules a fresh offer generation (2 s retry, plus a watchdog). On
  `session:peer-reconnected`, the host immediately re-offers so a reloaded
  guest receives a fresh channel. The host waits for the guest's signaling
  socket to come back before offering.
- **Path detection.** `getStats()` is polled for the selected candidate pair.
  The UI reports **Direct P2P** only when both local and remote candidate types
  are known and neither is `relay`; if either is `relay` it reports **Relayed
  via TURN**; otherwise the path is shown as unknown/checking. The badge never
  guesses.
- **ICE configuration** comes from `/api/config`. Without TURN, only STUN is
  provided; with TURN, the server appends time-limited credentials.

## Transfer engine

`packages/transfer-engine` is UI- and WebRTC-agnostic. It communicates through a
minimal `TransferChannel` (`send`, `bufferedAmount`, `addEventListener`) and
persists receiver state through a `TransferStore` interface (IndexedDB in the
web app, in-memory for tests).

### Sender (`FileSender`)

Phases: `idle → hashing → awaiting-accept → connecting / transferring →
verifying → completed` (plus `paused`, `reconnecting`, `failed`, `canceled`,
`rejected`).

1. `start(files)` validates limits, sanitizes names, assigns file IDs, and
   hashes each file with SHA-256 (streamed, with progress).
2. Builds a manifest (`transferId`, files with size/mime/SHA-256, total bytes,
   chunk size 64 KiB) and sends it as a control message.
3. Waits for `manifest-accept` — **no chunk is sent before explicit
   acceptance**.
4. Streams chunk frames within a bounded window (`SEND_WINDOW_CHUNKS = 12`)
   and `bufferedAmount` watermarks (1 MiB high / 256 KiB low). Each frame is a
   binary header + payload.
5. Retransmits chunks on timeout, honors receiver `file-reset` and
   `retry-file`, pauses/resumes/cancels on control messages, and finishes when
   the receiver reports `file-verified` for every file and `transfer-complete`.

### Receiver (`FileReceiver`)

Phases: `idle → incoming → transferring → verifying → completed` (plus
`reconnecting`, `paused`, `failed`, `canceled`, `rejected`).

1. Validates the manifest against protocol limits.
2. If an accepted transfer with the same `transferId` exists in the store
   (after a reload or reconnect), it is rebuilt and resumed automatically.
   Otherwise the offer waits in `incoming` for an explicit user decision.
   Nothing is written to IndexedDB before acceptance.
3. On `accept()`, creates a stored transfer record and requests the resume
   ranges it does not already hold. Incoming chunks are bounds-checked,
   written to the store, and acknowledged in batches.
4. When all chunks of a file are present, the receiver streams the stored
   chunks through an incremental SHA-256 and compares it with the manifest
   digest. Only a match marks the file `verified`; a mismatch triggers reset
   and retry logic, and ultimately a per-file failure.
5. After the last file is verified the engine emits `completed`. Files stay in
   IndexedDB until the user saves or clears them, leaves the session, or the
   partial-transfer TTL prunes them.

### Chunk frame format

```
byte 0          frame kind = 1 (chunk)
bytes 1..2      uint16 header length (big-endian)
bytes 3..H+2    UTF-8 JSON header: { "t": transferId, "f": fileId, "i": chunkIndex }
bytes H+3..     raw chunk payload (up to 64 KiB)
```

Control messages are JSON text frames validated by `transferControlSchema`.
See [protocol.md](protocol.md) for every message and field.

## Web app

- **Routing (HashRouter):** `/` home, `/pair?intent=send|receive` host room
  with QR/code/approval, `/receive` alias to receiving room, `/join` join by
  token (`?t=`), code (`?c=`) or camera scan, `/session` paired transfer view,
  `/settings`, and a not-found page.
- **State:** `sessionStore` (Zustand) orchestrates signaling, the WebRTC link,
  and the active engine. `settingsStore` persists theme, display name, and
  reduced-motion preference to `localStorage`.
- **Session persistence:** `sessionStorage["fosi-drop-session"]` holds
  `{ sessionId, peerId, peerToken, pairing }` so a page reload can call
  `session:resume` and rejoin the same room. It is scoped to the tab and
  cleared on leave.
- **Engine persistence:** `transferStore.ts` wraps IndexedDB database
  `fosi-drop` (version 1) with two object stores:
  - `transfers` — one record per transfer (`transferId`, manifest, per-file
    status, creation time)
  - `chunks` — keyed by `[transferId, fileId, index]` with indexes `byTransfer`
    and `byFile`
  Partial transfers older than 72 hours are pruned when the store is opened.
- **Saving files:** when the File System Access API is available, the receiver
  streams verified chunks directly to a user-chosen file (`showSaveFilePicker`)
  or folder (`showDirectoryPicker`, "Save all to folder…") without assembling
  the whole file in memory. Otherwise each file is reconstructed as a `Blob`
  and downloaded through an anchor click. No download ever starts
  automatically: every save is triggered by a user action.

See [browser-support.md](browser-support.md) for which environments get which
behavior.

## Resume and reconnect

The system distinguishes three failure situations and never claims more than it
can deliver:

| Scenario                                   | Behavior                                                                                                                                                                                              |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Signaling socket drops during transfer     | Transfer is unaffected (DataChannel is independent). Signaling reconnects with backoff and resumes the session silently.                                                                              |
| DataChannel drops mid-transfer (same page) | Host re-offers with a new generation. Receiver reuses its state and IndexedDB chunks. Sender re-sends the manifest; receiver rebuilds and auto-accepts because the transfer is already stored, and both continue from the missing ranges. |
| Receiver page reloads before accepting     | Fresh receiver engine loads persisted session, resumes signaling, gets a new offer and manifest, and again asks the user to accept. No bytes were requested before.                                    |
| Receiver page reloads mid-transfer         | Fresh receiver engine finds the stored, accepted transfer for the same `transferId`, rebuilds per-file state from IndexedDB, and resumes missing chunks automatically.                               |
| Receiver reloads after completion          | Completed files are not re-displayed in the new page; they remain in IndexedDB until leave/clear/TTL pruning. The user must save files before reloading or reconnecting.                              |
| Sender page reloads                        | **Not resumable.** Browsers do not restore `File` handles after a reload. The reloaded sender sends `session-reset`; the receiver discards the interrupted, unsaved transfer from that session so stale partial data cannot be confused with a new send. |
| Sender presses "New transfer" after done  | A fresh engine replaces the old one on the existing DataChannel and sends `session-reset`; the receiver keeps its completed files and can receive again.                                              |

Sender hashing runs before any manifest is sent; reloading during hashing
behaves like any other sender reload.

## Limits and scaling

Shared limits live in `packages/protocol/src/constants.ts` and are enforced on
both ends where relevant:

- 2 peers per session, 500 files per transfer, 4 TiB per file, 8 TiB total,
  255-character names, 64 KiB default chunks (16–256 KiB accepted)
- 128 KiB max control message, 64 KiB max Socket.IO HTTP buffer, 20 KB max
  relayed signal JSON

The signaling server is a single in-memory process; run one replica per
deployment. Capacity is bounded by `MAX_SESSIONS` (default 5000). This keeps
the trust model simple, since there is no shared session database to secure or
operate.
