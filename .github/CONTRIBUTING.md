# Contributing to Handoff

Thanks for your interest in Handoff — an open source project by FOSI (Futurstick
Open Source Initiative)! Contributions of code, documentation, design, bug
reports, and testing are welcome.

By participating you agree to follow our
[Code of Conduct](../CODE_OF_CONDUCT.md). For security issues, follow
[SECURITY.md](SECURITY.md) instead of opening a public issue. For usage
questions and support, see [SUPPORT.md](SUPPORT.md).

## Ways to contribute

### Report a bug

- Search existing [issues](https://github.com/Futurstick2/fosi-drop/issues) and
  [discussions](https://github.com/Futurstick2/fosi-drop/discussions) first.
- Open a [Bug report](https://github.com/Futurstick2/fosi-drop/issues/new/choose)
  using the issue form. Include the Handoff version (or commit), how you run
  Handoff, operating system and browser versions for both devices when
  relevant, reproduction steps, and expected versus actual behavior.
- Remove pairing codes, pairing tokens, file names, secrets, and personal data
  from logs and screenshots before posting.
- **Do not report security vulnerabilities in public issues or discussions.**
  Follow [SECURITY.md](SECURITY.md) instead.

### Propose a feature

- Open a
  [Feature request](https://github.com/Futurstick2/fosi-drop/issues/new/choose)
  using the issue form. For larger or early ideas, start a thread in
  [GitHub Discussions](https://github.com/Futurstick2/fosi-drop/discussions)
  first.
- Describe the problem or use case, the proposed solution, the alternatives you
  considered, and how the idea fits the project principles below. Features that
  require accounts, cloud uploads, or fake transfer metrics are out of scope.
- Feature requests are tracked publicly, but opening one does not guarantee that
  it will be implemented.

### Improve code or documentation

- Fork the repository and open a pull request against `main`; see the
  [fork and pull request workflow](#fork-and-pull-request-workflow).
- Documentation fixes, accessibility improvements, browser testing, and clear
  bug reproductions are valuable contributions.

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
git clone https://github.com/Futurstick2/fosi-drop.git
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

To try Handoff between two devices on different networks without hosting
anything, run `pnpm share` on one device and open the printed public link on
both. See [README.md](../README.md#no-hosting-share-from-this-device) for
tunnel prerequisites and options.

### Environment variables

Configuration is read from the process environment (and from the root `.env`
file by the signaling dev/start scripts via Node's `--env-file-if-exists`,
supported since Node 22.9). Copy [`.env.example`](../.env.example) to `.env` to
get started. Every variable is documented in [`.env.example`](../.env.example)
and [`docs/self-hosting.md`](../docs/self-hosting.md).

## Repository layout

```
apps/
  web/                 React + TypeScript + Vite + Tailwind web client
  signaling/           Express + Socket.IO signaling server
packages/
  protocol/            Zod schemas, limits, pairing helpers, chunk framing
  shared/              Formatting, sanitization, device detection helpers
  transfer-engine/     Reusable WebRTC-agnostic sender/receiver engine
scripts/
  share.mjs            one-command local hosting + public tunnel (pnpm share)
infra/
  reverse-proxy/       Caddy configuration (TLS, CSP, proxying)
  coturn/              TURN relay configuration example
docs/                  Architecture, protocol, security, hosting, browsers
```

Dependency direction: `protocol` and `shared` are leaves; `transfer-engine`
depends on both; `signaling` depends on `protocol` and `shared`; `web` depends
on all three. Never make `packages/*` depend on `apps/*`.

## Common commands

| Command                             | What it does                                             |
| ----------------------------------- | -------------------------------------------------------- |
| `pnpm dev`                          | Build packages, run signaling + web dev servers          |
| `pnpm share`                        | Build, serve locally, and share over a public tunnel     |
| `pnpm build`                        | Build packages, signaling bundle, and production web app |
| `pnpm typecheck`                    | Build packages and run `tsc --noEmit` in every workspace |
| `pnpm lint`                         | Run ESLint across the repository                         |
| `pnpm test`                         | Build packages and run all Vitest suites                 |
| `pnpm test:e2e`                     | Build packages + signaling, then run Playwright E2E      |
| `pnpm --filter @fosi-drop/web test` | Run only the web unit tests                              |
| `pnpm audit`                        | Check dependencies for high/critical advisories          |
| `pnpm format`                       | Run Prettier over the repository                         |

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
- `scripts/share.mjs` orchestrates `pnpm share` (single-process server plus a
  Cloudflare Quick Tunnel or ngrok). Keep it dependency-free, and document any
  new server environment variables in `.env.example`, `README.md`, and
  `docs/self-hosting.md`.
- If you can run Docker, validate with `docker compose config` and a local
  build. If you cannot, say so in the pull request so a maintainer can verify.
- Caddyfiles can be checked with `caddy validate --config <file> --adapter caddyfile`
  (prefix shared headers live in `site.caddy`).

## Fork and pull request workflow

1. **Fork** the repository on GitHub, then clone your fork:

   ```bash
   git clone https://github.com/<your-username>/fosi-drop.git
   cd fosi-drop
   git remote add upstream https://github.com/Futurstick2/fosi-drop.git
   ```

2. **Create a branch** from the latest upstream `main` (see
   [branch naming conventions](#branch-naming-conventions)):

   ```bash
   git fetch upstream
   git switch -c fix/pairing-code-reconnect upstream/main
   ```

3. **Make a focused change.** Keep unrelated refactors, formatting churn, and
   dependency upgrades out of the same pull request. If you change anything in
   `packages/*`, rebuild the packages with `pnpm build:packages` (or use a root
   script).

4. **Run the checks** locally before opening the pull request:
   `pnpm lint`, `pnpm typecheck`, `pnpm test`, and — for changes to the web app,
   transfer engine, protocol, or signaling server — `pnpm test:e2e`. Validate
   Docker and Compose files if you touched deployment files, and report it
   honestly if Docker is unavailable.

5. **Commit** using the [commit message conventions](#commit-message-conventions),
   push the branch to your fork, and open a pull request against `main`. The
   [pull request template](PULL_REQUEST_TEMPLATE.md) lists the information
   reviewers need. Link related issues (for example, `Closes #123`).

6. **Respond to review.** Push follow-up commits to the same branch, re-run the
   checks, and reply to or resolve each thread once it is addressed. Keep the
   pull request description and test notes up to date. Draft pull requests are
   welcome for early feedback.

7. **Merge.** A maintainer merges once the required CI checks pass and review
   concerns are resolved. Maintainers may ask to split a large pull request or
   may decline changes that conflict with the project principles.

## Branch naming conventions

Create branches from `main` and target `main` with your pull request. Use the
format `<type>/<short-kebab-case-summary>`, where `<type>` matches the kind of
change:

| Type       | Use for                                        | Example                      |
| ---------- | ---------------------------------------------- | ---------------------------- |
| `feat`     | New user-visible behavior                      | `feat/transfer-pause-button` |
| `fix`      | Bug fixes                                      | `fix/pairing-code-reconnect` |
| `docs`     | Documentation only                             | `docs/share-tunnel-guide`    |
| `test`     | Test additions or fixes                        | `test/resume-corrupt-chunk`  |
| `refactor` | Internal changes without behavior changes      | `refactor/manifest-schema`   |
| `chore`    | Maintenance, tooling, repository configuration | `chore/update-ci-actions`    |
| `ci`       | GitHub Actions and automation                  | `ci/cache-pnpm-store`        |
| `deps`     | Dependency updates                             | `deps/bump-vite`             |

Keep branch names lowercase, descriptive, and free of personal names. If an
issue exists, include its number (for example, `fix/123-join-timeout`).

## Commit message conventions

Use [Conventional Commits](https://www.conventionalcommits.org/):

```text
<type>(<optional scope>): <short summary>

<optional body explaining what and why>

<optional footer, e.g. Closes #123>
```

- **Types:** `feat`, `fix`, `docs`, `test`, `refactor`, `perf`, `chore`, `ci`,
  `build`, `deps`, `revert`.
- **Scopes** are optional; useful examples are `web`, `signaling`, `protocol`,
  `shared`, `transfer-engine`, `share`, `docker`, and `docs`.
- Write the summary in the imperative mood, lowercase, without a trailing
  period, and keep it under about 72 characters: `fix: reject unknown pairing
codes without leaving the join screen`.
- Use the body to explain **why** the change is needed and anything reviewers
  should know; wrap it at about 72 characters.
- Mark breaking changes with `!` after the type or scope and a
  `BREAKING CHANGE:` footer describing the impact.
- Reference issues in the footer (`Closes #123`, `Refs #456`).
- Keep one logical change per commit. Dependabot uses the prefixes `chore(deps)`,
  `chore(ci)`, and `chore(docker)`.

## Code review expectations

- **Every change is reviewed** through a pull request. At least one maintainer
  approval and passing required CI checks are expected before merging.
- **Reviewers check** correctness, the project principles, security invariants
  (validation, Origin checks, rate limits, no secrets in logs), test coverage,
  documentation, accessibility, and browser support. For UI changes, reviewers
  may check both light and dark themes and narrow viewports.
- **Prefix feedback** with `blocking:` for issues that must be resolved before
  merge and `nit:` for optional suggestions. Unresolved security concerns block
  merge.
- **Authors** should self-review the diff first, keep pull requests small and
  focused, explain trade-offs, update the description after feedback, and
  resolve conversations only after addressing them. Call out security-relevant
  or breaking changes explicitly.
- **Reviews are best-effort** from volunteer maintainers; there is no guaranteed
  response or merge timeline. If a pull request goes stale, a polite ping on
  the thread is appropriate.

## Documentation requirements

Update documentation in the same pull request whenever behavior, configuration,
or limitations change:

- **User-facing behavior and limitations:** `README.md`, in-app copy, and
  `docs/browser-support.md` where relevant.
- **Protocol, wire messages, or HTTP/socket APIs:** `docs/protocol.md` and
  `docs/architecture.md`.
- **Security model, trust boundaries, or reporting scope:** `docs/security.md`
  and [SECURITY.md](SECURITY.md).
- **Deployment, environment variables, or hosting:** `docs/self-hosting.md`,
  `.env.example`, and the environment table in `README.md`.
- **Contributor workflow or commands:** [CONTRIBUTING.md](CONTRIBUTING.md) and
  [SUPPORT.md](SUPPORT.md).

Documentation must be honest and reproducible: state limitations and exact
commands, do not claim testing that was not performed, and do not include real
user data, pairing tokens, or secrets in examples or screenshots. Check that
relative links resolve from the file you edited.

## License

By contributing, you agree that your contributions are licensed under the
GNU Affero General Public License v3.0 only (AGPL-3.0-only), the same license
as the project. See [LICENSE](../LICENSE).
