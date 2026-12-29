# Self-hosting

Handoff is designed to be self-hosted with minimal moving parts:

- **web** — the built static web app served by Caddy, which also terminates
  HTTPS and proxies signaling (`/api/*`, `/socket.io/*`, `/healthz`, `/readyz`)
- **signaling** — the Node.js signaling server (no persistent storage)
- **coturn** (optional profile) — TURN relay for networks where direct
  connections are impossible

There are no databases, no volume mounts for app data, and no accounts.

## No hosting: share from your device

If you just want to send files between two devices without running a server,
run this on one of them:

```bash
pnpm share
```

It builds the app, starts one local process serving both the web client and
signaling (`WEB_DIST_DIR=apps/web/dist`), opens a public HTTPS tunnel with
Cloudflare Quick Tunnel (`cloudflared`) or ngrok, and prints the public URL.
Open that URL on both devices; pair as usual. The tunnel only carries the web
app and signaling — file bytes still flow directly between the devices over
WebRTC. Close the window (or press `Ctrl+C`) when done. See
[the README](../README.md#no-hosting-share-from-this-device) for options.

Tunnel providers only forward traffic; they are not trusted with file contents.
No TURN relay is configured in share mode, so networks that block direct WebRTC
connections need a relay (see [Optional: TURN relay](#optional-turn-relay-with-coturn)).

## Prerequisites

- A server or VM with Docker Engine 24+ and Docker Compose v2
- A domain (for example `drop.example.com`) whose DNS A/AAAA record points to
  the server
- Inbound TCP 80 and 443 (and ideally UDP 443 for HTTP/3) reachable from the
  internet — Caddy needs port 80 for ACME HTTP challenges and port 443 for
  HTTPS
- Outbound HTTPS for ACME certificate issuance (unless you provide your own
  certificates)

For local-only evaluation, jump to [Local HTTPS](#local-https-internal-ca).

## Production deployment with Docker Compose

```bash
git clone <repository-url> fosi-drop
cd fosi-drop
cp .env.example .env
# Edit .env: set DOMAIN, optionally PUBLIC_URL, review limits
docker compose up -d --build
docker compose ps
```

Then open `https://<DOMAIN>` on two devices and pair them.

What happens:

1. `signaling` is built from `apps/signaling/Dockerfile` (pnpm deploy bundle,
   non-root `node` user, read-only root filesystem, `no-new-privileges`, all
   capabilities dropped) and waits on `/readyz` health checks.
2. `web` is built from `apps/web/Dockerfile` (multi-stage: Node build →
   `caddy:2.10-alpine`) and runs Caddy with `infra/reverse-proxy/site.caddy`.
   Caddy automatically obtains and renews a TLS certificate for `DOMAIN`.
3. Caddy adds security headers (CSP, HSTS, `X-Frame-Options`, etc.), serves the
   static app, and proxies signaling paths to `signaling:8787` over the
   internal compose network.
4. Only ports 80/443 are published for `web`; the signaling container is not
   exposed directly.

### Required `.env` values for Compose

| Variable        | Default                        | Notes                                                                                   |
| --------------- | ------------------------------ | --------------------------------------------------------------------------------------- |
| `DOMAIN`        | `drop.example.com`             | Domain Caddy serves and gets a certificate for. Must match DNS.                         |
| `PUBLIC_URL`    | *(empty → `https://$DOMAIN`)*  | Set only if the browser origin differs from `https://<DOMAIN>` (for example a bare IP or port). It becomes the signaling server's `WEB_ORIGIN` and must be an exact origin (scheme + host + port, no path). |
| `VITE_SIGNALING_URL` | *(empty → same origin)*   | Build-time URL when signaling is hosted on a different origin (see below).              |

All signaling variables from [`.env.example`](../.env.example) are passed into
the `signaling` container by `docker-compose.yml`. The important ones:

| Variable                   | Default                     | Range / Notes                                                              |
| -------------------------- | --------------------------- | -------------------------------------------------------------------------- |
| `SESSION_TTL`              | `300`                       | 60–3600 seconds a pairing code/QR stays valid                              |
| `DISCONNECT_GRACE`         | `30`                        | 5–300 seconds before an offline peer loses its slot                        |
| `PAIRED_SESSION_TTL_HOURS` | `12`                        | 1–48 hours a paired session remains resumable                              |
| `MAX_SESSIONS`             | `5000`                      | 10–100000 concurrent sessions before `SERVER_BUSY`                         |
| `MAX_CONNECTIONS_PER_IP`   | `30`                        | 1–1000 concurrent sockets per client IP                                    |
| `TRUST_PROXY_HOPS`         | `1`                         | Keep `1` behind Caddy; use `0` if clients connect directly to signaling    |
| `RATE_LIMIT_WINDOW_MS`     | `60000`                     | 1000–600000 ms rate-limit window                                           |
| `RATE_LIMIT_MAX_EVENTS`    | `240`                       | 10–100000 socket events per window (per socket and per IP)                 |
| `RATE_LIMIT_MAX_JOINS`     | `20`                        | 1–1000 join attempts per window (per socket and per IP)                    |
| `RATE_LIMIT_MAX_CREATES`   | `10`                        | 1–1000 session creates per window (per socket and per IP)                  |
| `STUN_SERVERS`             | two Google STUN servers     | Comma-separated `stun:` URLs; set empty to disable                         |
| `LOG_LEVEL`                | `info`                      | `debug`, `info`, `warn`, `error`, `silent`                                 |
| `MAX_SESSION_PEERS`        | `2`                         | Fixed at 2 (Handoff is strictly 1:1)                                     |
| `HOST` / `PORT`            | `0.0.0.0` / `8787`          | Internal listen address; not published by Compose                          |

`NODE_ENV` is set to `production` by the compose file. Invalid values make
the signaling container exit at startup with a message naming the variable.

### TLS certificate notes

- Caddy stores certificates and ACME account keys in the `caddy_data` and
  `caddy_config` volumes. Keep them across upgrades to avoid re-issuing
  certificates.
- To add an ACME contact address, put `email you@example.com` in the global
  block of `infra/reverse-proxy/Caddyfile` (it is disabled when empty, so it is
  not set through an environment variable by default).
- If you terminate TLS in another proxy or load balancer, remove the `web`
  service's 80/443 bindings or put your proxy in front and forward to Caddy on
  an internal port; keep `PUBLIC_URL` equal to the origin users open.

## Local HTTPS (internal CA)

To try the production containers without public DNS:

```bash
docker compose -f docker-compose.yml -f docker-compose.local.yml up -d --build
```

- `docker-compose.local.yml` switches Caddy to `Caddyfile.internal`, which uses
  `tls internal` and serves `https://localhost`.
- It sets the signaling `WEB_ORIGIN` to `https://localhost`.
- Browsers show a certificate warning until the internal CA is trusted. You
  can export the root certificate from the `caddy_data` volume and add it to
  your trust store, or simply accept the warning for local testing.

For day-to-day development, `pnpm dev` is simpler (plain `http://localhost:5173`
with the Vite proxy).

## Optional: TURN relay with coturn

Direct connections fail when both peers are behind symmetric NAT or restrictive
firewalls. TURN relays encrypted WebRTC packets so those pairs can still
connect. Enabling it means the relay operator (you) can see peer IP addresses
and traffic volumes, but never file contents.

1. Create the coturn config:

   ```bash
   cp infra/coturn/turnserver.conf.example infra/coturn/turnserver.conf
   ```

2. Edit `infra/coturn/turnserver.conf`:
   - Set `static-auth-secret=` to a long random secret (for example
     `openssl rand -hex 32`).
   - Set `realm=` (for example `fosi.drop`).
   - Set `external-ip=` to the server's public IP (required on cloud VMs behind
     1:1 NAT). Format is `public-ip` or `private-ip/public-ip`.
   - Adjust `min-port`/`max-port` if needed; open that UDP range in the host
     firewall.

3. In `.env` set the **same** secret and the TURN URLs that reach this server:

   ```env
   TURN_SECRET=<same value as static-auth-secret>
   TURN_URLS=turn:drop.example.com:3478?transport=udp,turn:drop.example.com:3478?transport=tcp
   ```

   Add `turns:drop.example.com:5349?transport=tcp` once you configure TLS
   certificates in coturn (see below).

4. Start the stack with the `turn` profile:

   ```bash
   docker compose --profile turn up -d
   ```

5. Firewall rules for coturn (the container uses host networking):

   | Port / range        | Protocol  | Purpose                         |
   | ------------------- | --------- | ------------------------------- |
   | 3478                | UDP + TCP | STUN/TURN                       |
   | 5349                | TCP (UDP) | TURN over TLS (if configured)   |
   | 49160–49200         | UDP       | Relay port range                |

   Keep every other port closed.

6. Verify: open `/api/config`, which should now list a TURN entry with a
   `username` like `<expiry>:fosi-drop` and an HMAC `credential`. The UI's
   connection badge shows **Relayed via TURN** only when a relay candidate pair
   is actually selected. Short-lived credentials are derived per request; the
   secret never reaches browsers.

Notes:

- TLS for TURN (`turns:`) is strongly recommended for restrictive corporate
  networks, which often allow only port 443. Mount certificates into the
  container and point `cert=` / `pkey=` at them. A common approach is adding a
  compose override:

  ```yaml
  services:
    coturn:
      volumes:
        - ./infra/coturn/certs:/etc/coturn/certs:ro
  ```

  and setting `cert=/etc/coturn/certs/fullchain.pem` /
  `pkey=/etc/coturn/certs/privkey.pem` in `turnserver.conf`. Using port 443
  for `tls-listening-port` while Caddy also uses TCP 443 is not possible on
  the same host IP — use a second IP or a different port.
- `network_mode: host` works on Linux Docker Engine. On Docker Desktop (macOS,
  Windows) host networking is limited; run coturn natively or on a Linux host
  instead.
- If you must use static credentials instead of `TURN_SECRET`, set
  `TURN_USERNAME` and `TURN_CREDENTIAL`. They are sent to every browser, so
  prefer short-lived HMAC credentials everywhere except throwaway test setups.
- Without TURN configured, pairs that cannot establish a direct path get an
  honest connection failure; nothing is uploaded anywhere as a fallback.

## Without Docker

### 1. Build

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm build
```

Artifacts:

- `apps/web/dist/` — static web app
- `apps/signaling/dist/index.js` — signaling server bundle
- `apps/signaling/node_modules/` — production dependencies (use
  `pnpm --filter @fosi-drop/signaling deploy --prod /opt/fosi-drop-signaling`
  for a self-contained directory, then copy `dist/` into it or build inside it)

### 2. Run the signaling server

```bash
NODE_ENV=production \
HOST=127.0.0.1 PORT=8787 \
WEB_ORIGIN=https://drop.example.com \
TRUST_PROXY_HOPS=1 \
node apps/signaling/dist/index.js
```

Run it under systemd, a process supervisor, or a container. `SIGTERM`/`SIGINT`
trigger a graceful shutdown that stops accepting sockets and closes
connections.

`pnpm --filter @fosi-drop/signaling start` runs
`node --env-file-if-exists=../../.env dist/index.js`, which reads the
repository-root `.env` when present.

To skip the reverse proxy entirely, add `WEB_DIST_DIR=apps/web/dist` (absolute
or relative to the working directory). The signaling server then serves the
built web app on the same origin, with its own Content-Security-Policy, cache
headers, and SPA fallback for extension-less paths. Set `WEB_ORIGIN` to the
exact origin browsers use.

### 3. Serve the web app and proxy signaling

Serve `apps/web/dist` with a static web server or CDN and reverse-proxy:

- `/api/*`, `/socket.io/*` (with WebSocket upgrade), `/healthz`, `/readyz` →
  `http://127.0.0.1:8787`
- everything else → static files from `apps/web/dist`

Copy the security headers from `infra/reverse-proxy/site.caddy` into your
server or CDN configuration. The app uses hash-based routing, so deep links
look like `/#/join?t=...` and do not need rewrite rules.

Example Caddyfile on a host running signaling on `127.0.0.1:8787`:

```caddyfile
drop.example.com {
	root * /var/www/fosi-drop
	encode zstd gzip

	header {
		Strict-Transport-Security "max-age=31536000; includeSubDomains"
		-Server
		X-Content-Type-Options "nosniff"
		X-Frame-Options "DENY"
		Referrer-Policy "strict-origin-when-cross-origin"
		Permissions-Policy "camera=(self), microphone=(), geolocation=(), payment=(), usb=()"
		Content-Security-Policy "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self' ws: wss:; media-src 'self' blob:; worker-src 'self' blob:; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
	}

	@assets path /assets/*
	header @assets Cache-Control "public, max-age=31536000, immutable"
	@shell path / /index.html /theme.js /favicon.svg
	header @shell Cache-Control "no-cache"

	handle /api/* {
		reverse_proxy 127.0.0.1:8787
	}
	handle /socket.io/* {
		reverse_proxy 127.0.0.1:8787
	}
	handle /healthz {
		reverse_proxy 127.0.0.1:8787
	}
	handle /readyz {
		reverse_proxy 127.0.0.1:8787
	}
	handle {
		try_files {path} /index.html
		file_server
	}
}
```

### 4. Separate signaling origin (optional)

To host signaling at another origin (for example `https://signal.example.com`):

1. Build the web app with the URL of the signaling server:

   ```bash
   # apps/web/.env.local (loaded by Vite)
   VITE_SIGNALING_URL=https://signal.example.com
   # or for Docker builds:
   # VITE_SIGNALING_URL=https://signal.example.com docker compose build web
   ```

2. On the signaling host, set `WEB_ORIGIN=https://drop.example.com` (the web
   app origin) and `TRUST_PROXY_HOPS` to the number of proxies in front of it.
3. Reverse-proxy `/api`, `/socket.io`, `/healthz`, `/readyz` on the signaling
   domain to the signaling server; `/api/config` is fetched cross-origin with
   CORS (`credentials: false`).
4. Update the web app's CSP `connect-src` to include
   `https://signal.example.com wss://signal.example.com`.
5. WebRTC's own traffic is unaffected by where signaling is hosted.

## Operations

### Health checks

- `GET /healthz` — liveness (`200` while the process is running)
- `GET /readyz` — readiness (`200 { status: "ready" }`, `503` while shutting
  down)
- `GET /api/config` — sanity check for ICE servers and limits

Compose defines a health check for `signaling`; `web` starts only after it
becomes healthy.

### Logs

```bash
docker compose logs -f signaling
docker compose logs -f web
```

Signaling logs are JSON lines with `time`, `level`, `service`, `message`, and
context fields (`sessionId`, `intent`, `role`, `port`, ...). Pairing tokens,
codes, peer tokens, and TURN secrets are never logged. Caddy access logging is
not enabled; enable it only if you are comfortable with request metadata (URL
fragments with pairing tokens never reach the server).

### Upgrades

```bash
git pull
docker compose up -d --build
```

- Rebuild regularly to pick up Node.js, Caddy, and base-image security patches.
- The signaling store is in memory: restarting drops active pairing rooms.
  Peers already paired keep transferring over their DataChannel, but signaling
  resume/reconnection is unavailable until both reload and pair again.
- Web build assets are content-hashed; Caddy marks `/assets/*` immutable and
  `index.html`, `theme.js`, and `favicon.svg` as `no-cache`, so users pick up
  new versions on reload.

### Backup

Nothing needs backing up. The only stateful volumes are `caddy_data` (TLS
certificates and ACME keys) and `caddy_config`; losing them only means Caddy
obtains new certificates (subject to ACME rate limits).

### Capacity and scaling

- Run **one** signaling replica. There is no shared session store, so multiple
  replicas would not see each other's sessions. WebRTC traffic does not pass
  through this container, so signaling load is tiny (a few small messages per
  session).
- TURN capacity depends on your coturn host's bandwidth; relayed transfers
  use the server's uplink and downlink. Size relay ports and bandwidth limits
  (`total-quota`, `user-quota`) accordingly.
- Browser transfer speed is bounded by the peers' network and disk, not by
  the signaling server.

### Monitoring ideas

- Alert on `/readyz` failures or container restarts.
- Watch signaling logs for error bursts and client rate-limit messages; tune
  `RATE_LIMIT_*` and `MAX_CONNECTIONS_PER_IP` for large shared NATs (offices,
  universities, mobile carriers) where many users share one public IP.
- Track container memory; the session store is bounded by `MAX_SESSIONS` but
  each session holds small peer records.

## Troubleshooting

| Symptom                                                           | Likely cause and fix                                                                                                                                                    |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Invalid environment configuration` on startup                    | A variable is missing or out of range; the error names it. Check `.env` and compose interpolation.                                                                     |
| Web app loads but pairing fails with "Could not reach the signaling server" | `WEB_ORIGIN` / `PUBLIC_URL` does not match the exact browser origin, or Caddy cannot reach `signaling:8787`. Check `docker compose logs signaling web` and `/healthz` via your domain. |
| Caddy fails to get a certificate                                  | DNS does not point to the server, or ports 80/443 are blocked. Check `docker compose logs web`.                                                                          |
| "Not secure" / camera scanner unavailable                         | Camera access and many browser APIs need HTTPS (or `localhost`). Serve the app over HTTPS.                                                                               |
| Connection stays "Checking path"                                  | ICE has not selected a candidate pair yet (slow network) or statistics are incomplete; the UI refuses to guess. If it fails, configure TURN.                             |
| Transfers connect but are slow or stall                           | Direct connections depend on NAT/firewall traversal; enable TURN if both sides are behind restrictive NATs. Very slow uplinks are shown honestly as low speed.            |
| "Connection failed" with TURN enabled                             | TURN URLs/secret mismatch, UDP relay ports blocked, or missing `external-ip` in `turnserver.conf`. Verify credentials appear in `/api/config` and check coturn logs.    |
| Works on LAN, not across networks                                 | No TURN configured, or corporate firewall blocks UDP; configure TURN (preferably with TLS on port 443).                                                                  |
| Download blocked by browser                                       | The browser's automatic-download permission applies to multi-file fallback downloads; use "Save all to folder…" in Chromium-based browsers or allow multiple downloads for the site. |
| `docker compose` cannot parse the file                            | Update to Compose v2 (the file uses `${VAR:-default}` interpolation and `profiles`).                                                                                     |

## Verification checklist for operators

- [ ] `https://<DOMAIN>/healthz` returns `{"status":"ok",...}`
- [ ] `https://<DOMAIN>/api/config` returns ICE servers and limits
- [ ] Response headers include CSP, HSTS, `X-Content-Type-Options`,
      `X-Frame-Options`, `Referrer-Policy`
- [ ] Pairing between two devices on different networks works
- [ ] With TURN enabled, the badge reports "Direct P2P" when possible and
      "Relayed via TURN" when a relay is used
- [ ] A transferred file's SHA-256 matches the source; the UI shows
      "SHA-256 verified"
- [ ] `/readyz` returns `503` during shutdown (graceful stop)
