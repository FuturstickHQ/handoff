# Handoff

**Move files. No limits.**

Handoff is an open-source, browser-first, peer-to-peer file transfer platform
by **FOSI (Futurstick Open Source Initiative)**. Pair two devices with a QR
code or a short code and send files directly over an encrypted WebRTC
connection — no accounts, no mandatory cloud uploads, and no file bytes through
our servers. Pairing and signaling are self-hostable with a small Node.js
server and Caddy.

> **Status:** `0.1.0` — pre-1.0. Core transfer, pairing, integrity, resume, UI,
> tests, and deployment files are implemented and tested; see
> [Limitations](#limitations) and [Browser support](#browser-support) for what
> is intentionally out of scope.

## Why Handoff

- **Direct by default.** File bytes travel over an encrypted WebRTC
  DataChannel (DTLS-SRTP) between the two devices. The signaling server only
  exchanges session descriptions and ICE candidates.
- **No accounts, no cloud uploads.** Open the page, pair, send. There is no
  sign-up, no email, and no file storage server.
- **QR or code pairing.** Scan a QR code (`/#/join?t=...`, token kept in the
  URL fragment) or type a 6-character code. The session host explicitly
  approves every device that joins.
- **Explicit receiver consent.** The receiver sees the file list (names, sizes,
  SHA-256 digests) and must click **Accept & receive** before a single chunk is
  sent.
- **Verified integrity.** Every file is hashed with SHA-256 before sending and
  re-hashed by the receiver after reassembly. Files that fail verification are
  reported as failed — never as complete.
- **Large-file friendly.** 64 KiB chunks, bounded in-flight window and
  `bufferedAmount` watermarks, batched ACKs, IndexedDB-backed resume, and
  streamed saving via the File System Access API where available.
- **Honest UI.** Progress, speed, ETA, connection path, and resume states come
  from real measurements. Unknown values are shown as unknown; speed/ETA are
  hidden while stalled.
- **Self-hostable and private.** Strict Origin allowlists, Zod validation on
  every payload, rate limiting, message-size caps, hashed pairing credentials,
  optional short-lived TURN credentials, and Caddy security headers (CSP, HSTS,
  …).
- **Open source.** Licensed under Apache-2.0.

## How it works

```
 Device A (browser)                                  Device B (browser)
 ┌──────────────────────────────┐                ┌──────────────────────────────┐
 │ React UI + Zustand stores    │                │ React UI + Zustand stores    │
 │ WebRtcLink (RTCPeerConnection)│◄── encrypted ──┤ WebRtcLink (RTCPeerConnection)│
 │ FileSender / FileReceiver    │   DataChannel  │ FileSender / FileReceiver    │
 │ IndexedDB chunk store        │   (DTLS-SRTP)  │ IndexedDB chunk store        │
 └──────────────┬───────────────┘                └───────────────┬──────────────┘
                │ Socket.IO: SDP + ICE only                      │
                └──────────────► Signaling server ◄──────────────┘
                                 Express + Socket.IO, in-memory sessions
                                 optional TURN credentials (/api/config)
```

1. The host picks **Send files** or **Receive files**; the server creates a
   short-lived session with a QR token and a 6-character code.
2. The other device opens the link or enters the code. The host sees its
   display name and device label and clicks **Approve & connect** (or
   **Decline**).
3. The host (always the WebRTC offerer) establishes an encrypted DataChannel.
   The badge shows **Direct P2P** only when the selected ICE candidate pair is
   confirmed non-relay, or **Relayed via TURN** when a relay is in use.
4. The sender selects files or a folder. Each file is SHA-256 hashed, then a
   manifest is offered. The receiver reviews it and accepts.
5. Chunk frames stream peer-to-peer with ACKs; the receiver stores chunks in
   IndexedDB, verifies each file's SHA-256, and lets you save verified files
   individually or all at once.

More detail: [docs/architecture.md](docs/architecture.md) and
[docs/protocol.md](docs/protocol.md).

## Quick start (local development)

Prerequisites: **Node.js ≥ 22.12** and **pnpm 9.15.4** (`corepack enable`).
Playwright Chromium is only needed for the end-to-end tests.

```bash
pnpm install
pnpm dev
```

Open <http://localhost:5173> in two browser windows (or two devices on your
LAN after `pnpm --filter @fosi-drop/web dev -- --host 0.0.0.0`). The signaling
server listens on port `8787` (set `HOST=127.0.0.1` in `.env` to restrict it
to loopback); Vite proxies `/api`, `/healthz`, `/readyz`, and `/socket.io` to
it.

Configuration is read from the environment. Copy `.env.example` to `.env` to
customize anything; the signaling dev/start scripts load the repository-root
`.env` automatically when present (`--env-file-if-exists`).

### No hosting? Share from this device

Two devices on different networks can use Handoff without deploying anything:
one device runs Handoff and a temporary public tunnel, and the other device
opens the link.

```bash
pnpm share
```

`pnpm share` builds the app, serves the web client and signaling on one local
port, opens a public HTTPS tunnel, and prints a link such as
`https://<random>.trycloudflare.com`. It supports:

- **Cloudflare Quick Tunnel** (`cloudflared`) — free, no account required.
- **ngrok** — uses your ngrok account's authtoken. The free tier may show a
  one-time "Visit Site" notice before the page loads.

`auto` (the default) prefers `cloudflared` and falls back to `ngrok`. Use
`--tunnel cloudflared|ngrok` to pick one, `--port <port>` to change the local
port (the next free port is used if it is busy), and `--skip-build` to reuse an
existing build. Installation hints are printed if the provider is missing, or
see `pnpm share --help`.

Open the **public link** on both devices — the pairing QR code and join link
use that address, so the host should use it too instead of `localhost`. Keep
the window open while transferring; `Ctrl+C` stops sharing. Only signaling and
the web app pass through the tunnel: file bytes still travel directly between
the two devices over the encrypted WebRTC DataChannel. No TURN relay is
configured in share mode, so networks with strict NAT/firewalls that block
direct WebRTC connections need a relay (see
[docs/self-hosting.md](docs/self-hosting.md#optional-turn-relay-with-coturn)).

### Try it in 60 seconds

1. Window A: click **Send files** → a QR code and a code like `K7M-2QX`
   appear.
2. Window B: click **Receive files**, type the code (or open the link
   `http://localhost:5173/#/join?t=...`), click **Connect**.
3. Window A: review the device label and click **Approve & connect**.
4. Window A: drop files or pick them with the file picker.
5. Window B: review the offer and click **Accept & receive**.
6. When files show **SHA-256 verified**, click **Download** or **Download
   all (N)** (or **Save all to folder…** in Chromium desktop).

## Features

### Pairing and sessions

- 1:1 sessions with host-chosen intent (`send` → host sends, `receive` → host
  receives)
- QR code generation, copyable link, manual 6-character code (unambiguous
  alphabet, no `0/O/1/I`), and in-browser camera QR scanning
- Host approval/decline with the joiner's display name and coarse device label
- Session countdown, explicit leave, expired/ended states with clear notices
- Tab-scoped session persistence (`sessionStorage`) so reloading a page can
  resume signaling and rejoin the same session

### Transfer

- Multi-file selection, folder selection, drag-and-drop including dropped
  folders (relative paths displayed)
- SHA-256 per-file hashing (streamed for large files) and manifest with sizes,
  MIME types, last-modified timestamps, and digests
- Binary chunk frames (64 KiB default) over ordered reliable DataChannel; max
  500 files, 4 TiB per file, 8 TiB per transfer
- Bounded window (12 chunks) plus `bufferedAmount` backpressure, batched ACKs,
  chunk timeouts/retransmission, per-file reset and retry
- Pause, resume, cancel; per-file verification status; verified files can be
  saved while others finish
- Receiver persistence in IndexedDB (`fosi-drop`), 72-hour partial-transfer
  pruning
- Resume after DataChannel drops without reload, after receiver reload
  mid-transfer, and re-accept after receiver reload before acceptance
- "New transfer" after completion without re-pairing

### Saving

- **File System Access API** (Chromium desktop): stream each verified file
  into a file chosen via `showSaveFilePicker`, or all files into a folder via
  `showDirectoryPicker` (deduplicated names, no full-file memory buffer)
- **Fallback:** Blob downloads triggered only by a user click, with per-file
  and staggered download-all flows and sanitized, unique file names

### UI

- Dark-first design with light and system themes, pre-paint theme bootstrap to
  avoid flashing, Space Grotesk + Inter variable fonts bundled locally
- Responsive layout for desktop and mobile, accessible labels/focus states,
  reduced-motion support
- Honest transfer metrics: speed shown only with recent samples; ETA shown
  only when speed is meaningful and the transfer is not stalled
- Connection badge: **Direct P2P**, **Relayed via TURN**, connecting, or
  unknown path; signaling vs. P2P status shown separately
- Settings: theme, display name, reduced motion; wake lock requested during
  active transfers where supported
- Clear states for declined, expired, offline, reconnecting, failed, canceled,
  and unsupported-camera situations

### Platform and security

- Zod-validated Socket.IO events and HTTP API; strict `Origin` allowlist for
  both
- Rate limits per socket and per IP, separate caps for creates/joins, payload
  size limits, concurrent-IP limits, in-memory session cap (`SERVER_BUSY`)
- Pairing credentials stored server-side only as hashes (SHA-256 for tokens,
  salted SHA-256 for manual codes), constant-time comparison, never logged
- Raw pairing token lives in the URL fragment (`#/join?t=...`), which browsers
  never send to servers
- Optional TURN with short-lived HMAC credentials derived from `TURN_SECRET`
- Structured JSON logging that never includes file names, file contents,
  pairing tokens, or secrets
- Graceful shutdown, `/healthz` and `/readyz`, hardened Docker images and
  Compose stack, Caddy TLS + CSP + security headers

## Self-hosting

The production stack is two containers (plus an optional coturn profile):

```bash
cp .env.example .env        # set DOMAIN (and PUBLIC_URL if the origin differs)
docker compose up -d --build
```

Then open `https://<DOMAIN>`. Caddy obtains and renews HTTPS certificates
automatically, serves the static app, and proxies `/api`, `/socket.io`,
`/healthz`, and `/readyz` to the signaling container on the internal network.
TURN is off by default; enable the `turn` profile after configuring
`infra/coturn/turnserver.conf` and `TURN_SECRET` — see
[docs/self-hosting.md](docs/self-hosting.md) for the full guide, including a
no-Docker setup and separate-origin signaling.

> The deployment files ship in this repository and CI builds both images. In
> the development environment for this release, Docker was unavailable: the
> Caddyfiles were validated with `caddy validate`, the Compose YAML was parsed,
> and the production signaling bundle created by `pnpm deploy` was
> smoke-tested directly, but the images and Compose stack were not run. CI (or
> any Docker host) should be used to verify them before production; see
> [docs/self-hosting.md](docs/self-hosting.md) for a verification checklist.

## Environment variables

Every variable, its default, and its valid range is documented in
[`.env.example`](.env.example) and
[docs/self-hosting.md](docs/self-hosting.md#required-env-values-for-compose).
Summary:

| Area             | Variables                                                                                                                   |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Signaling server | `NODE_ENV`, `HOST`, `PORT`, `WEB_ORIGIN`, `WEB_DIST_DIR`, `TRUST_PROXY_HOPS`, `LOG_LEVEL`                                   |
| Sessions/limits  | `SESSION_TTL`, `DISCONNECT_GRACE`, `PAIRED_SESSION_TTL_HOURS`, `MAX_SESSIONS`, `MAX_SESSION_PEERS` (2)                      |
| Rate limits      | `RATE_LIMIT_WINDOW_MS`, `RATE_LIMIT_MAX_EVENTS`, `RATE_LIMIT_MAX_JOINS`, `RATE_LIMIT_MAX_CREATES`, `MAX_CONNECTIONS_PER_IP` |
| ICE / TURN       | `STUN_SERVERS`, `TURN_URLS`, `TURN_SECRET`, `TURN_TTL`, `TURN_USERNAME`, `TURN_CREDENTIAL`                                  |
| Web build        | `VITE_SIGNALING_URL` (build-time), `VITE_DEV_SIGNALING_TARGET` (dev proxy target)                                           |
| Docker Compose   | `DOMAIN`, `PUBLIC_URL`, `LOCAL_DOMAIN`                                                                                      |

Invalid signaling configuration fails fast at startup without echoing secret
values.

## Repository structure

```
apps/
  web/                 React 19 + TypeScript + Vite + Tailwind CSS 4 web client
  signaling/           Express 5 + Socket.IO signaling server
packages/
  protocol/            Zod schemas, limits, pairing helpers, chunk framing
  shared/              Formatting, sanitization, device info helpers
  transfer-engine/     Reusable FileSender / FileReceiver engine
infra/
  reverse-proxy/       Caddyfile, Caddyfile.internal, shared site.caddy
  coturn/              turnserver.conf.example
scripts/
  share.mjs            one-command local hosting + public tunnel (`pnpm share`)
docs/                  architecture, protocol, security, self-hosting, browser support
.github/               CI workflow, issue and pull request templates
docker-compose.yml     production stack (signaling + web/Caddy + optional coturn)
docker-compose.local.yml  local HTTPS override with Caddy's internal CA
```

## Scripts

| Command                                 | Description                                                                               |
| --------------------------------------- | ----------------------------------------------------------------------------------------- |
| `pnpm dev`                              | Build packages; run signaling (`tsx watch`) and Vite dev server                           |
| `pnpm share`                            | Build, serve locally, and share over a public Cloudflare/ngrok tunnel (no hosting needed) |
| `pnpm build`                            | Build packages, signaling bundle, and production web app                                  |
| `pnpm build:packages`                   | Build `packages/*` only                                                                   |
| `pnpm typecheck`                        | Build packages and typecheck every workspace                                              |
| `pnpm lint`                             | ESLint across the repository                                                              |
| `pnpm test`                             | Build packages and run all Vitest suites                                                  |
| `pnpm test:e2e`                         | Build packages + signaling and run Playwright E2E                                         |
| `pnpm --filter @fosi-drop/web test:e2e` | Run Playwright E2E (signaling must be built first)                                        |
| `pnpm audit`                            | Audit dependencies (high/critical)                                                        |
| `pnpm format`                           | Prettier write                                                                            |

## Testing

- **Unit and integration tests — 86 total, all passing:**
  - `packages/protocol`: 10 tests (schemas, pairing helpers, framing)
  - `packages/shared`: 5 tests (formatting, sanitization, device info)
  - `packages/transfer-engine`: 13 tests (transfer flow, integrity failure,
    drop/retry, pause/resume/cancel, resume, re-offer, session reset, stale
    partial data)
  - `apps/signaling`: 20 tests (session lifecycle, Origin checks, rate limits,
    resume/reconnect, TURN credentials, health endpoints, single-process static
    web serving with its own CSP)
  - `apps/web`: 38 tests (client config, transfer store, settings store, file
    helpers, save helpers, QR parsing, session store logic)
- **End-to-end tests — 5 scenarios, all passing (Playwright + Chromium):** real
  WebRTC between two browser contexts, real files, real IndexedDB, fallback
  downloads whose bytes are compared by SHA-256:
  1. Manual-code pairing + multi-file transfer (text + 2.5 MB binary),
     explicit acceptance (zero chunks stored before accepting), direct
     connection badge, verified downloads match hashes
  2. Unknown pairing code rejected without leaving the join screen
  3. Host declines a connection request; joiner is informed
  4. QR/token link auto-join with the host as receiver (roles reversed)
  5. Receiver refresh while an offer is pending → session recovers and the
     re-offered manifest requires explicit acceptance → transfer completes
     with matching hashes

  E2E runs against `vite` dev with the built signaling server and no STUN
  servers (`STUN_SERVERS=""`) on loopback so tests are deterministic.

- **Not automated here:** Docker builds/Compose runtime, TURN relay paths,
  picker-based saves, Firefox/Safari/mobile devices. See
  [docs/browser-support.md](docs/browser-support.md).

## Security and privacy

- Signaling carries only session metadata and WebRTC SDP/ICE. Files never pass
  through the signaling server.
- Pairing tokens live in URL fragments; the server stores only hashes of
  pairing tokens, manual codes, and peer tokens.
- The host approves joiners and the receiver accepts the manifest before any
  file bytes are sent.
- DataChannel traffic is DTLS-SRTP encrypted. With TURN, the relay forwards
  encrypted packets and can see peer IP addresses and metadata, not contents.
- The bundled Caddy config sends CSP, HSTS, `X-Frame-Options: DENY`,
  `X-Content-Type-Options: nosniff`, `Referrer-Policy`, and a restrictive
  `Permissions-Policy`.
- Full threat model and self-hoster checklist: [docs/security.md](docs/security.md).
  Report vulnerabilities privately per [SECURITY.md](.github/SECURITY.md).

## Browser support

Handoff targets current Chromium-based browsers, Firefox, and Safari
(desktop and mobile) with WebRTC DataChannel and IndexedDB. Saving uses
streaming File System Access pickers when present (Chromium desktop) and
honest Blob-download fallbacks elsewhere. Camera QR scanning, Wake Lock, and
clipboard features require HTTPS (`localhost` is exempt) and feature detection.
See [docs/browser-support.md](docs/browser-support.md) for the feature matrix,
storage quotas, and mobile caveats.

## Limitations

We would rather state these plainly than overpromise:

- **Sender reload is not resumable.** Browsers do not provide reusable local
  file handles after a page reload; the sender must re-select files, and the
  reloaded page resets the receiver's interrupted, unsaved transfer from that
  session.
- **Receiver reload after completion** does not re-display completed files;
  save them before reloading. Reloading mid-transfer resumes from IndexedDB
  chunks; reloading before acceptance shows the offer again.
- **Sessions are 1:1** and the signaling store is in memory, single-instance,
  and non-persistent. Restarting signaling drops pairing rooms (active
  DataChannel transfers continue).
- **TURN is opt-in.** Without it, symmetric NAT or UDP-blocked networks cannot
  connect; there is no hidden upload fallback.
- **Folder structure is not recreated** when saving; files keep sanitized base
  names with unique suffixes.
- **Multi-file fallback downloads** depend on browser permissions and may be
  blocked or opened as tabs; per-file download always works.
- **Very large files** in fallback mode must fit in browser memory as a Blob;
  use Chromium desktop streaming saves or a device with sufficient memory.
- **No Docker runtime verification in this workspace** (Docker was not
  installed); Caddyfiles were validated with `caddy validate`, Compose YAML
  parsed, and the local production signaling bundle was smoke-tested.

## Documentation

- [Architecture](docs/architecture.md) — components, connection lifecycle,
  engine, persistence, resume matrix
- [Protocol](docs/protocol.md) — signaling events, HTTP API, transfer control
  messages, chunk framing, versioning
- [Security model](docs/security.md) — trust boundaries, threats and
  mitigations, TURN, checklist
- [Self-hosting](docs/self-hosting.md) — Docker Compose, local HTTPS, TURN,
  no-Docker setup, operations, troubleshooting
- [Browser support](docs/browser-support.md) — feature matrix, saving modes,
  storage, mobile caveats
- [Contributing](.github/CONTRIBUTING.md) · [Code of Conduct](CODE_OF_CONDUCT.md) ·
  [Security policy](.github/SECURITY.md) · [Support](.github/SUPPORT.md)

## Contributing

Contributions are welcome! Read [CONTRIBUTING.md](.github/CONTRIBUTING.md) for
the project principles, development workflow, testing expectations, and coding
conventions. For questions and support, see
[SUPPORT.md](.github/SUPPORT.md). By participating you agree to the
[Code of Conduct](CODE_OF_CONDUCT.md).

## License

Handoff is open source software licensed under the
**Apache License, Version 2.0 (Apache-2.0)**. See [LICENSE](LICENSE). You may
use, modify, and distribute Handoff, including in commercial or closed-source
products and as a hosted service, subject to the license terms — preserve
copyright and license notices and state significant changes.

---

Built with care by **FOSI — Futurstick Open Source Initiative**.
Move files. No limits.
