## Summary

<!-- What changed and why? Link related issues: Closes #... -->

## Component(s)

- [ ] `apps/web`
- [ ] `apps/signaling`
- [ ] `packages/protocol`
- [ ] `packages/transfer-engine`
- [ ] `packages/shared`
- [ ] Deployment (`infra/`, Docker, Compose)
- [ ] Docs / release files

## How was this tested?

<!-- List commands you ran and their results, and any manual browser/device checks. -->

- [ ] `pnpm lint`
- [ ] `pnpm typecheck`
- [ ] `pnpm test`
- [ ] `pnpm test:e2e` (if web/engine/protocol/signaling changed)
- [ ] Docker build / Compose run (if deployment files changed — or note that Docker was unavailable)

## Checklist

- [ ] I read [CONTRIBUTING.md](../CONTRIBUTING.md) and the change respects the project principles.
- [ ] File bytes still never pass through the signaling server; no new fake progress/speed/ETA/completion states.
- [ ] Schemas/limits were updated in `packages/protocol` and covered by tests for any protocol change.
- [ ] No pairing tokens, credentials, file contents, or secrets are logged.
- [ ] Docs and `.env.example` were updated when behavior, configuration, or limitations changed.
- [ ] Security implications considered (describe below if any).

## Notes for reviewers

<!-- Screenshots (no real user data or pairing tokens), trade-offs, follow-ups. -->
