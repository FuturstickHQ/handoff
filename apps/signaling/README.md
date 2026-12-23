# @fosi-drop/signaling

Signaling server for FOSI Drop. It pairs two peers, relays WebRTC session
descriptions and ICE candidates, and hands out ICE server configuration. It
never sees file bytes.

## Responsibilities

- Create, join, approve, resume, and leave 1:1 sessions over Socket.IO
- Validate every event payload with the shared Zod schemas
- Enforce the `Origin` allowlist, per-IP connection limits, and socket/HTTP
  rate limits
- Store pairing credentials only as hashes, with short TTLs
- Serve `/healthz`, `/readyz`, and `/api/config` (ICE servers incl. optional
  short-lived TURN credentials, protocol limits, session TTL)

Sessions live in memory only; restarting the server ends active pairing rooms
(peers already connected over WebRTC keep transferring).

## Run locally

```bash
# from the repository root, with workspace packages built
pnpm --filter @fosi-drop/signaling dev      # tsx watch, loads ../../.env if present
pnpm --filter @fosi-drop/signaling build    # tsup → dist/index.js
pnpm --filter @fosi-drop/signaling start    # node dist/index.js
pnpm --filter @fosi-drop/signaling test     # vitest
```

For local development against the Vite dev server, set:

```env
HOST=127.0.0.1
PORT=8787
WEB_ORIGIN=http://localhost:5173
TRUST_PROXY_HOPS=0
```

When running behind the bundled Caddy container, keep `TRUST_PROXY_HOPS=1` so
client IPs are read from `X-Forwarded-For` for rate limiting.

## Configuration

All variables are validated at startup by `src/config.ts`. See the root
[`.env.example`](../../.env.example) and
[`docs/self-hosting.md`](../../docs/self-hosting.md) for the full list, ranges,
and production guidance (including TURN with `TURN_SECRET`).

Invalid configuration fails fast with a message that lists the offending
variable names and never echoes secret values.

## HTTP endpoints

| Path          | Purpose                                                          |
| ------------- | ---------------------------------------------------------------- |
| `/healthz`    | Liveness: `{ status: "ok", service, version, uptimeSeconds }`    |
| `/readyz`     | Readiness: `200 { status: "ready" }` or `503` while shutting down |
| `/api/config` | Public client config; `no-store`, Origin-checked, rate-limited   |

`/api/config` response shape:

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

When `TURN_SECRET` is configured, `iceServers` also includes TURN URLs with
short-lived HMAC credentials derived per request; the secret never leaves the
server.

## Socket events

Client → server: `session:create`, `session:join`, `session:resume`,
`session:decision`, `session:leave`, `signal:relay` (all with acknowledgements).

Server → client: `session:created`, `session:joined`, `session:resumed`,
`session:peer-joined`, `session:peer-left`, `session:peer-offline`,
`session:peer-reconnected`, `session:paired`, `session:rejected`,
`session:expired`, `signal:relayed`.

See [`docs/protocol.md`](../../docs/protocol.md) for payloads and lifecycle.

## Docker

```bash
# from the repository root
docker build -f apps/signaling/Dockerfile -t fosi-drop-signaling .
```

The image runs as the non-root `node` user with a read-only root filesystem in
the bundled compose file and includes a `/healthz` health check.
