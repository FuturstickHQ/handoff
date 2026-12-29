## Summary

<!-- What does this pull request change, and why? Keep it short and concrete. -->

## Related issue

<!-- e.g. Closes #123, Relates to #456. Write "None" if there is no related issue. -->

## Changes made

<!-- Bullet list of the concrete changes and the reasoning behind them. -->

-

### Components touched

- [ ] `apps/web`
- [ ] `apps/signaling`
- [ ] `packages/protocol`
- [ ] `packages/transfer-engine`
- [ ] `packages/shared`
- [ ] Deployment (`infra/`, Docker, Compose, `scripts/share.mjs`)
- [ ] Docs / repository configuration

## Testing performed

<!-- List the commands you ran and their results, plus any manual browser/device checks. -->

- [ ] `pnpm lint`
- [ ] `pnpm typecheck`
- [ ] `pnpm test`
- [ ] `pnpm test:e2e` (required when web, engine, protocol, or signaling changed)
- [ ] Docker build / Compose run (if deployment files changed — or note that Docker was unavailable)
- Manual checks:

## Screenshots

<!-- For UI changes: before/after screenshots in light and dark themes, if useful. Remove real user data, file names, pairing tokens, and secrets. Write "Not applicable" for non-UI changes. -->

## Documentation checklist

- [ ] Documentation (`README.md`, `docs/`, `.env.example`, in-app copy) is updated when behavior, configuration, or limitations change — or the change needs no documentation update.
- [ ] Protocol, API, environment variable, and deployment changes are documented in the relevant reference.
- [ ] Limitations and browser caveats are described honestly; no fake progress, speed, ETA, or completion states were added.
- [ ] Screenshots and examples contain no real user data, pairing tokens, or secrets.

## Security checklist

- [ ] I read [CONTRIBUTING.md](https://github.com/Futurstick2/fosi-drop/blob/main/.github/CONTRIBUTING.md) and the change respects the project principles.
- [ ] File bytes still never pass through the signaling server, and no pairing tokens, file names, file contents, or secrets are logged.
- [ ] Incoming data is validated with the schemas in `packages/protocol`, and rate/length limits are respected.
- [ ] No new third-party runtime dependency was added without justification (or none was added).
- [ ] Security implications were considered and are described below (or "none").

## Notes for reviewers

<!-- Trade-offs, follow-ups, open questions, or details of security implications. -->
