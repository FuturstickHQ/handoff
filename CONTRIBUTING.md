# Contributing to FOSI Drop

Thanks for your interest in FOSI Drop! Contributions of code, documentation,
design, bug reports, and testing are welcome.

By participating you agree to follow our [Code of Conduct](CODE_OF_CONDUCT.md).
For security issues, follow [SECURITY.md](SECURITY.md) instead of opening a
public issue.

## Project principles

Keep these non-negotiables in mind for every change:

1. **No mandatory accounts, no mandatory cloud uploads.** File bytes must
   travel directly between peers over WebRTC DataChannels (or through an
   operator-configured TURN relay), never through the signaling server.
2. **Never fake progress, speed, ETA, or completion.** If a value cannot be
   measured honestly, show nothing or an explicit unknown state.
3. **Explicit consent.** Joiners are approved by the host; receivers accept
   every transfer before bytes are sent.
4. **Privacy by default.** Do not log file contents, file names, pairing
   tokens, or credentials. Pairing secrets are hashed server-side and carried
   in URL fragments client-side.
5. **Honest documentation.** Describe browser limitations and what resume can
   and cannot do instead of overpromising.

## Prerequisites

- Node.js **>= 22.12** (developed on Node 26)
- pnpm **9.15.4** (`corepack enable` picks it up from `packageManager`)
- For end-to-end tests: Playwright Chromium
  (`pnpm --filter @fosi-drop/web exec playwright install chromium`)
- Optional: Docker + Docker Compose for deployment testing

## Getting started

```bash
git clone <repository-url> fosi-drop
cd fosi-drop
pnpm install
pnpm --filter @fosi-drop/web exec playwright install chromium   # optional, for E2E
pnpm dev
```

`pnpm dev` builds the workspace packages, then starts the signaling server on
`http://127.0.0.1:8787` and the web app on `http://localhost:5173`. The Vite
dev server proxies `/api`, `/healthz`, `/readyz`, and `/socket.io` to the
signaling server, so open `http://localhost:5173` in two browser windows (or
two devices on the same network) and pair them.

To test between two real devices on your LAN, run
`pnpm --filter @fosi-drop/web dev -- --host 0.0.0.0`, open the printed network
URL on both devices, and note that camera-based QR scanning and some browser
APIs require HTTPS (plain HTTP works on `localhost`).

### Environment variables

Configuration is read from the process environment (and from the root `.env`
file by the signaling dev/start scripts via Node's `--env-file-if-exists`,
supported since Node 22.9). Copy `.env.example` to `.env` to get started. Every
variable is documented in [`.env.example`](.env.example) and
[`docs/self-hosting.md`](docs/self-hosting.md).

## Repository layout

```
apps/
  web/                 React + TypeScript + Vite + Tailwind web client
  signaling/           Express + Socket.IO signaling server
packages/
  protocol/            Zod schemas, limits, pairing helpers, chunk framing
  shared/              Formatting, sanitization, device detection helpers
  transfer-engine/     Reusable WebRTC-agnostic sender/receiver engine
infra/
  reverse-proxy/       Caddy configuration (TLS, CSP, proxying)
  coturn/              TURN relay configuration example
docs/                  Architecture, protocol, security, hosting, browsers
```

Dependency direction: `protocol` and `shared` are leaves; `transfer-engine`
depends on both; `signaling` depends on `protocol` and `shared`; `web` depends
on all three. Never make `packages/*` depend on `apps/*`.

## Common commands

| Command                               | What it does                                               |
| ------------------------------------- | ---------------------------------------------------------- |
| `pnpm dev`                            | Build packages, run signaling + web dev servers            |
| `pnpm build`                          | Build packages, signaling bundle, and production web app   |
| `pnpm typecheck`                      | Build packages and run `tsc --noEmit` in every workspace   |
| `pnpm lint`                           | Run ESLint across the repository                           |
| `pnpm test`                           | Build packages and run all Vitest suites                   |
| `pnpm test:e2e`                       | Build packages + signaling, then run Playwright E2E        |
| `pnpm --filter @fosi-drop/web test`   | Run only the web unit tests                                |
| `pnpm audit`                          | Check dependencies for high/critical advisories            |
| `pnpm format`                         | Run Prettier over the repository                           |

After changing anything in `packages/*`, run `pnpm build:packages` (or use the
root scripts, which do it for you) before typechecking or testing apps that
consume the built output.

## Making changes

### Protocol and transfer engine

- Every wire message lives in `packages/protocol/src/index.ts` as a strict Zod
  schema and is part of the exported `transferControlSchema` or the Socket.IO
  event schemas. Bump `PROTOCOL_VERSION` for breaking changes.
- Never trust incoming data: validate with the schemas, enforce length limits,
  and treat malformed frames as protocol errors rather than crashes.
- Transfer-engine changes need unit tests in
  `packages/transfer-engine/tests/` covering both happy paths and failure
  paths (drops, reorders, corrupt data, resume, cancel, re-offer).
- The engine is UI- and WebRTC-agnostic: it talks to a `TransferChannel` and a
  `TransferStore`. Keep browser specifics in `apps/web`.

### Signaling server

- Add or change event payloads in `packages/protocol` first, then update
  handlers in `apps/signaling/src/events/` and the backward-compatibility
  tests in `apps/signaling/tests/`.
- Preserve the security invariants: strict Origin checks, Zod validation on
  every event, per-socket/IP rate limits, hashed credentials, `timingSafeEqual`
  comparisons, and no secrets in logs.
- The store is in-memory by design. Do not add disk persistence of sessions.

### Web app

- The UI must not claim capabilities the browser does not have. File System
  Access pickers are optional enhancements; Blob downloads are the fallback.
- Keep accessibility in mind: semantic buttons, labels, focus states, keyboard
  operation, and sufficient contrast in both themes.
- Styling uses the semantic Tailwind tokens in `src/styles.css` (`bg-surface`,
  `text-muted`, `border-line`, `bg-accent`, ...). Avoid raw palette classes so
  light and dark themes keep working.
- State that belongs to the transfer engine stays in the engine; the Zustand
  stores orchestrate UI and session lifecycles.

### Tests

- Add unit tests for new helpers, stores, and schema rules.
- End-to-end behavior is covered by Playwright in `apps/web/e2e/` using real
  WebRTC between two browser contexts. E2E tests must use real files and verify
  downloaded bytes (see existing hash assertions).
- Run `pnpm lint`, `pnpm typecheck`, `pnpm test`, and `pnpm test:e2e` before
  opening a pull request. Fix failures rather than skipping tests.

### Deployment files

- `docker-compose.yml` is the production stack (signaling + Caddy web +
  optional coturn profile); `docker-compose.local.yml` adds a local HTTPS
  override.
- If you can run Docker, validate with `docker compose config` and a local
  build. If you cannot, say so in the pull request so a maintainer can verify.
- Caddyfiles can be checked with `caddy validate --config <file> --adapter caddyfile`
  (prefix shared headers live in `site.caddy`).

## Commit and pull request guidelines

- Use clear, focused commits. [Conventional Commits](https://www.conventionalcommits.org/)
  (`feat:`, `fix:`, `docs:`, `test:`, `chore:`, ...) are appreciated.
- Keep pull requests scoped; describe what changed and why, and list the
  commands you ran and their results.
- Update documentation (`README.md`, `docs/`, `.env.example`) when behavior,
  configuration, or limitations change.
- Add a note to the pull request if a change has security implications.
- Do not include screenshots of real user data, pairing tokens, or secrets.

## License

By contributing, you agree that your contributions are licensed under the
GNU Affero General Public License v3.0 only (AGPL-3.0-only), the same license
as the project. See [LICENSE](LICENSE).
