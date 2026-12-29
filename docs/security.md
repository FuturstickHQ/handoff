# Security model

Handoff is designed so that a self-hosted signaling server can be operated
by someone you do not fully trust without exposing your files. This document
describes what is protected, what each party can see, and the controls that
enforce those boundaries.

For reporting a vulnerability, see [SECURITY.md](../.github/SECURITY.md).

## Assets

- **File contents and file names** being transferred
- **Pairing credentials** (QR token, 6-character code, per-peer `peerToken`)
- **Session metadata:** display names, coarse browser/OS labels, roles,
  connection timing, IP addresses
- **Availability** of the signaling server and of active transfers

## Trust boundaries

```
       ┌───────────── untrusted network / signaling operator ─────────────┐
       │                                                                  │
 Browser A ══ Socket.IO (TLS) ══► Signaling server ══ Socket.IO (TLS) ══ Browser B
     │                                                                      │
     └══════════ WebRTC DataChannel: DTLS-SRTP, end-to-end ════════════════┘
                     (direct, or via operator-configured TURN)
```

### What the signaling server can see

- Socket.IO connection metadata (IP address, timestamps, user agent if sent by
  the client stack)
- Display names, coarse browser/OS/device type chosen by the client, and roles
- Session creation/join/approval events and SDP/ICE messages
- **Hashes** of pairing credentials and peer tokens (never the raw values)
- When TURN is enabled, it generates credentials and therefore knows the TURN
  shared secret

### What the signaling server cannot see

- File contents, file names, directory structure, file sizes, or hashes
- Transfer manifests, chunk acknowledgements, or any DataChannel traffic
- Raw pairing tokens, pairing codes, or peer tokens
- The QR token in URL fragments: browsers never send `#fragment` values in
  HTTP requests, and the web app is a static SPA with no server-side rendering

If pairing happens over a direct WebRTC connection, the signaling server sees
only SDP/ICE metadata. If TURN is used, the TURN relay sees peer IP addresses
and encrypted traffic volumes; it cannot read file contents.

## Threats and mitigations

### Pairing and session hijacking

| Threat                                                  | Mitigation                                                                                                                                                                                             |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Guessing a 6-character code online                      | 32^6 ≈ 1.07 billion combinations; per-socket and per-IP join limits (`RATE_LIMIT_MAX_JOINS`, default 20/min), global event limits, strict payload validation; unpaired sessions expire (default 5 min) |
| Reusing a leaked QR link from history/proxy logs        | Token lives in the URL fragment, never reaches servers or access logs; short TTL; the host must still approve every joiner                                                                             |
| Someone joins without the host noticing                 | Joining puts the session in `pending`; no signaling is relayed until the host explicitly approves; the host UI shows the joiner's device label and requires a click                                    |
| Attacker takes over a session with a guessed peer token | 256-bit random `peerToken` stored only as a SHA-256 hash; constant-time comparison; the server verifies ownership on every resume/relay                                                                |
| Stale socket stays alive after a resume ("split brain") | A successful resume disconnects the previous socket and clears its session binding                                                                                                                     |
| Server stores raw credentials                           | Token hashes are SHA-256; the low-entropy code is salted per session with SHA-256; comparisons use `timingSafeEqual`; raw credentials are returned once at creation and never persisted or logged      |
| CSRF / cross-origin use of the signaling server         | Strict `Origin` allowlist for Socket.IO (`allowRequest` + CORS) and `/api/*` (403 for non-allowed origins); no cookies or ambient credentials are used                                                 |

### Data-plane security

| Threat                                                   | Mitigation                                                                                                                                                                                                                      |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Eavesdropping on file bytes                              | WebRTC DataChannels are encrypted with DTLS-SRTP using ephemeral keys; the signaling server only relays SDP/ICE and cannot decrypt traffic                                                                                      |
| Silent corruption in transit or storage                  | Every file is SHA-256 hashed before transfer and re-hashed from stored chunks by the receiver; mismatches mark the file failed instead of complete                                                                              |
| Malicious peer sends malformed frames or oversized data  | Binary frames and JSON control messages are schema-validated and length-checked; chunk indexes and lengths are bounds-checked; unknown transfer IDs are rejected; control messages are capped at 128 KiB                        |
| Path traversal or dangerous file names                   | Names are sanitized with `sanitizeFileName` (strips separators, control characters, Windows reserved names, trailing dots/spaces, overlong names); relative paths drop `.`/`..` segments; no file is ever written automatically |
| Auto-execution of downloads                              | No download or file write occurs without an explicit user click; received files are never opened or executed by the app                                                                                                         |
| Hostile peer floods the sender with ACK/control messages | Message rates are bounded by the engine's state machine (acks only for valid indexes, retries limited, one active transfer per session)                                                                                         |
| Resource exhaustion on the browser (storage/memory)      | Chunks are streamed from/to IndexedDB; FSA writes stream chunk-by-chunk; size limits and quota errors surface as honest failures; partial transfers prune after 72 h                                                            |
| Cross-site scripting in the client                       | React escaping by default; no `dangerouslySetInnerHTML`; CSP delivered by the bundled Caddy config (`script-src 'self'`, `object-src 'none'`, `frame-ancestors 'none'`); received file names rendered as text                   |
| Clickjacking / MIME sniffing / referrer leakage          | `X-Frame-Options: DENY`, `frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `referrer` meta `no-referrer`                                                         |

### Denial of service and abuse of the signaling server

| Threat                                      | Mitigation                                                                                                                                                                        |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Connection flood from one IP                | `MAX_CONNECTIONS_PER_IP` enforced in the Socket.IO handshake middleware (default 30)                                                                                              |
| Event flood                                 | Token-bucket limiter per socket and per IP for all events, plus stricter limits for session creates and joins                                                                     |
| Session table exhaustion                    | `MAX_SESSIONS` cap (default 5000) returns `SERVER_BUSY`; expired sessions are swept every 2 seconds                                                                               |
| Oversized Socket.IO packets                 | `maxHttpBufferSize: 64 KiB`; relayed SDP/ICE additionally capped (20,000-byte JSON, 24,000-char SDP, 4,096-char candidate) and validated with Zod; Express JSON body limit 16 KiB |
| Slowloris-style idle sockets                | Socket.IO `pingInterval: 25 s`, `pingTimeout: 20 s`; per-IP accounting released on disconnect                                                                                     |
| Memory growth from orphaned peers           | Disconnect grace timers, unpaired TTL, paired session TTL, and periodic sweep                                                                                                     |
| Error-message information leaks             | Handlers return typed error codes/messages; unexpected errors log internally and return `INTERNAL_ERROR`                                                                          |
| Proxy header spoofing affecting rate limits | `TRUST_PROXY_HOPS` defaults to 1 (one reverse proxy); set it to 0 when clients connect directly to the signaling port                                                             |

## Server-side logging

- Logs are structured JSON lines with level controlled by `LOG_LEVEL`.
- Pairing tokens, pairing codes, peer tokens, TURN secrets, and TURN
  credentials are never logged. Session creation/join logs include only the
  session ID, role, and intent.
- The session ID is a random token but is treated as an identifier, not a
  secret: possessing it is not enough to join, resume, or relay (a credential
  or `peerToken` is also required).
- HTTP access logs are not written by the signaling server. The bundled Caddy
  config does not enable an access log, and URL fragments never reach it.

## Client-side hardening

- **CSP (bundled Caddy):** `default-src 'self'; script-src 'self';
style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self';
connect-src 'self' ws: wss:; media-src 'self' blob:; worker-src 'self' blob:;
manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self';
frame-ancestors 'none'`. `style-src` needs `'unsafe-inline'` for React inline
  style attributes; scripts remain same-origin only.
- **Other headers:** HSTS (public Caddyfile), `X-Content-Type-Options`,
  `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy` (camera allowed
  for QR scanning, everything else denied), `Cross-Origin-Opener-Policy`,
  `Cross-Origin-Resource-Policy`.
- **No third-party runtime resources:** fonts are bundled, no analytics, no
  external scripts, and STUN servers are configurable by the operator.
- **Settings storage:** `localStorage` stores only theme, display name, and
  reduced-motion preference. `sessionStorage` stores the active session's
  resume credentials for the tab and clears them on leave.
- **IndexedDB:** received chunks and transfer records live in the origin's
  `fosi-drop` database; the browser's same-origin policy protects them from
  other sites. Shared devices can access them through the same profile — use
  private windows or clear site data on shared machines.

## TURN security

- Prefer `TURN_SECRET` (coturn `use-auth-secret` / REST API) over static
  credentials. Handoff derives a per-request username `<expiry>:fosi-drop`
  and credential `base64(HMAC-SHA1(secret, username))` with a lifetime of
  `TURN_TTL` seconds (default 3600, minimum 60).
- The shared secret stays on the signaling server and coturn; browsers only
  receive short-lived credentials.
- If `TURN_USERNAME`/`TURN_CREDENTIAL` are set instead, long-lived credentials
  are sent to every browser that loads the app — use them only in trusted
  environments, and the server logs a warning at startup.
- coturn hardening in the example config: `no-multicast-peers`, `no-cli`, TLS
  1.0/1.1 disabled, `stale-nonce=600`, `total-quota=100`, explicit relay port
  range. Firewall everything except the listening ports and relay range.

## Residual risks and limitations

- **Approved peer is trusted with the files you send.** Only approve devices
  you recognize. The joiner's display name and device label are
  self-reported.
- **Integrity, not safety.** SHA-256 proves the file arrived intact from the
  sender; it does not make the content safe to open.
- **TURN sees metadata.** The relay operator can observe peer IPs, timing, and
  volume of relayed transfers.
- **Signaling metadata is visible to the operator** as listed above.
- **Shared browser profile.** Anyone with access to the same browser profile
  can read IndexedDB data left behind by completed or interrupted transfers.
- **No built-in multi-instance signaling.** Run a single replica; there is no
  cross-instance session sharing or persistence.
- **Zero-rating / quota:** very large transfers depend on browser storage
  quota and available disk space, and fail honestly when the quota is reached.

## Self-hoster checklist

- [ ] Serve the web app over HTTPS (WebRTC and camera access require a secure
      context outside `localhost`)
- [ ] Set `DOMAIN` and, if different, `PUBLIC_URL`; keep `WEB_ORIGIN` equal to
      the exact browser origin
- [ ] Keep `TRUST_PROXY_HOPS=1` behind Caddy, `0` if directly exposed
- [ ] Generate a long random `TURN_SECRET`; keep `infra/coturn/turnserver.conf`
      out of version control
- [ ] Firewall coturn: only 3478 (UDP/TCP), 5349 if TLS, and the configured
      relay UDP range
- [ ] Keep containers read-only where possible (`docker-compose.yml` does) and
      rebuild regularly to pick up base-image patches
- [ ] Review the Caddy CSP if you embed additional scripts or connect to a
      separate-origin signaling server (update `connect-src`)
- [ ] Back up nothing from the signaling server: it holds no persistent state
- [ ] Monitor logs for abuse but do not enable access logs that could capture
      query strings; pairing tokens stay in fragments by design
