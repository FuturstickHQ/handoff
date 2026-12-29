# Security Policy

Handoff is a peer-to-peer file transfer tool. We take the security of the
project, the people who self-host it, and the people who use it seriously.

## Reporting a vulnerability

**Please do not open a public issue, discussion, or pull request for security
problems.**

Report vulnerabilities privately through one of these channels:

1. **GitHub private vulnerability reporting** — where enabled, open the
   repository's **Security** tab and choose **Report a vulnerability**
   ([GitHub Security Advisories](https://github.com/Futurstick2/fosi-drop/security/advisories/new)).
   This is the preferred channel.
2. If private reporting is not yet enabled for the repository, open a minimal
   public issue that only asks a maintainer to open a private channel. Do not
   include exploit details, affected deployments, or user data.

Please also **do not disclose the vulnerability publicly** — including in
issues, discussions, pull requests, chat, or social media — until a fix has
been released and maintainers have agreed on disclosure timing with you.

Include as much of the following as you can:

- A description of the issue and its impact
- Steps to reproduce, or a proof of concept
- Affected component (web app, signaling server, transfer engine, protocol
  schemas, deployment files, or the `pnpm share` tunnel script) and version or
  commit
- Any suggested mitigation

## What to expect

Handoff is a volunteer-maintained, pre-1.0 project. Reports are handled on a
best-effort basis, and we do not promise specific acknowledgement, fix, or
disclosure timelines. When a report is received through GitHub Security
Advisories, maintainers aim to:

- Acknowledge the report when possible and ask clarifying questions if needed
- Confirm the impact and affected versions
- Prepare and test a fix, keeping the reporter informed of meaningful progress
- Coordinate public disclosure and credit after a fix is available, unless the
  reporter prefers to remain anonymous or circumstances require earlier
  disclosure to protect users

## Sensitive information handling

- Keep exploit details, reproduction steps that expose real systems, and any
  supporting data inside the private advisory thread. Do not move them to
  public channels.
- Do not include real user data, file contents, file names, pairing codes or
  tokens, TURN secrets, `.env` contents, API keys, tunnel authtokens, or
  personal data in reports, logs, issues, pull requests, or screenshots. Redact
  logs and use placeholders or synthetic test data instead.
- If you accidentally publish sensitive information (for example, a pairing
  token, credential, or log containing personal data), delete or rotate the
  exposed secret immediately and notify maintainers through private reporting
  so the content can be removed.
- Maintainers treat reports and reporter identity as confidential. We do not
  publish private contact details, and we will not name a reporter in a public
  advisory without their permission.

## Supported versions

The project is pre-1.0. Security fixes are made on the `main` branch and in the
next tagged release; older pre-1.0 tags are not separately maintained.

## Scope

In scope:

- Pairing vulnerabilities (bypassing host approval, taking over a session,
  guessing or replaying pairing credentials)
- Signaling server issues (origin/CORS bypass, rate-limit bypass, memory
  exhaustion, leaking pairing tokens or credentials in logs or API responses)
- Transfer protocol issues (path traversal, file name injection, manifest
  spoofing, integrity check bypass, chunk indexing or resume logic flaws,
  denial of service with crafted frames)
- Browser-side issues (XSS, CSP/host-header issues in the bundled Caddy
  config or the single-process share mode, unsafe file handling)
- Supply-chain and configuration defaults that materially weaken security

Out of scope:

- The fact that a TURN server (when enabled) can see the IP addresses of the
  peers and that traffic passes through it; this is inherent to relaying and
  is documented.
- The fact that a tunnel provider used with `pnpm share` (Cloudflare Quick
  Tunnel or ngrok) terminates TLS for the web app and signaling and can observe
  connection metadata; file bytes still travel peer-to-peer over encrypted
  WebRTC and are not sent through the tunnel.
- Receiving a file from a peer who was legitimately approved and then opening
  it. Handoff verifies integrity, not that content is safe to execute.
- Vulnerabilities in browsers, operating systems, tunnel providers, or other
  third-party infrastructure outside this repository that have no
  Handoff-specific exploit.
- Denial of service that requires overwhelming a server with traffic beyond
  the documented rate limits.
- Missing hardening headers on deployments that do not use the bundled Caddy
  configuration or the built-in single-process web server, unless the project's
  own defaults are the cause.

## Security model (summary)

- Signaling is only used to introduce peers and exchange WebRTC session
  descriptions and ICE candidates. File bytes never travel through the
  signaling server or Socket.IO.
- In `pnpm share` mode, the tunnel carries only the web app and signaling;
  file bytes still go directly between peers over encrypted WebRTC.
- Pairing credentials (QR tokens and 6-character codes) are short-lived and
  stored only as hashes on the signaling server. The QR token is placed in the
  URL fragment (`#/join?t=...`), which browsers do not send to servers.
- A session host must explicitly approve every joiner before signaling relays
  anything between the two peers. The receiver must explicitly accept the file
  offer before any file bytes are sent.
- DataChannel traffic is encrypted end to end at the transport layer by WebRTC
  (DTLS-SRTP). Direct connections avoid third parties entirely; with TURN
  enabled, the relay forwards encrypted packets and can observe peer IP
  addresses and traffic metadata, but not file contents.
- Transfer integrity: the sender hashes every file with SHA-256 before sending
  a manifest; the receiver hashes each reconstructed file and reports
  verification or failure per file. Verified chunks are persisted in IndexedDB
  so interrupted transfers can be resumed where browser and page state allow.
- The signaling server validates every payload with Zod schemas, enforces
  strict `Origin` allowlists, applies HTTP and socket event rate limits,
  caps message sizes, and never logs pairing tokens, credentials, or file data.

See [`docs/security.md`](../docs/security.md) for the full threat model and
[`docs/self-hosting.md`](../docs/self-hosting.md) for deployment hardening.

## Deployment responsibilities

Self-hosters are responsible for:

- Serving the web app over HTTPS (required for WebRTC in most browsers) and
  keeping `WEB_ORIGIN` / `PUBLIC_URL` exact
- Generating and protecting TURN secrets, and firewalling TURN ports
- Patching the operating system, Node.js base images (rebuild regularly), and
  reverse proxy
- Deciding whether to enable TURN and understanding its privacy implications
- Keeping tunnel credentials (for example, an ngrok authtoken) private when
  using `pnpm share`

## Known limitations we do not treat as vulnerabilities

- The in-memory signaling store is single-instance; there is no built-in
  horizontal scaling or persistence.
- A sender cannot resume after a full page reload because the browser does not
  provide reusable file handles to web pages.
- Files are reconstructed in browser storage (memory/IndexedDB) before being
  written to disk; very large transfers are bounded by browser quota.

Thank you for helping keep Handoff and its users safe.
