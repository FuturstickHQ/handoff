# Support

Thanks for using Handoff — an open source project by FOSI (Futurstick Open
Source Initiative). This page explains where to get help and what to expect.

## Where to ask

### Questions and troubleshooting: GitHub Discussions

Use [GitHub Discussions](https://github.com/Futurstick2/fosi-drop/discussions)
for usage questions, setup and self-hosting help, browser compatibility
questions, and ideas you want to discuss before opening a feature request.
Search existing threads first, and mark the answer that resolves your question
so others can find it.

### Verified bugs: GitHub Issues

If you have confirmed a bug in Handoff, the documentation, the CI workflow, or
the deployment files, open an issue with the **Bug report** form:

<https://github.com/Futurstick2/fosi-drop/issues/new/choose>

Search [existing issues](https://github.com/Futurstick2/fosi-drop/issues) first
and include the Handoff version (or commit), how you run Handoff, operating
system and browser versions, reproduction steps, expected versus actual
behavior, and redacted logs or screenshots. Remove pairing codes, pairing
tokens, file names, secrets, and personal data before posting.

### Feature requests: issue templates

Submit ideas through the **Feature request** form on the
[new issue page](https://github.com/Futurstick2/fosi-drop/issues/new/choose).
Describe the problem or use case, your proposed solution, alternatives, and the
feature category. Please check the [project principles](CONTRIBUTING.md#project-principles)
first — features that require accounts, cloud uploads, or dishonest transfer
metrics are out of scope.

### Security vulnerabilities: private reporting

**Do not open a public issue or discussion for security problems.** Report
suspected vulnerabilities privately through
[GitHub Security Advisories](https://github.com/Futurstick2/fosi-drop/security/advisories/new)
(the repository's **Security** tab → **Report a vulnerability**) and follow
[SECURITY.md](SECURITY.md). If private reporting is not enabled, open a minimal
public issue asking a maintainer for a private channel without including any
details.

## Before asking

- Read the [README](../README.md) and the [documentation](../docs/), especially
  [self-hosting](../docs/self-hosting.md) (including troubleshooting),
  [browser support](../docs/browser-support.md), and
  [security](../docs/security.md).
- Search existing issues and discussions to avoid duplicates.
- Try the latest `main` branch or release if you can, and note which version
  you tested.
- Have ready: the Handoff version or commit, how you run it (`pnpm dev`,
  `pnpm share`, Docker Compose, or a custom deployment), browser and OS
  versions, clear reproduction steps, and redacted logs or screenshots.

## What is not supported here

- Security reports or exploit details in public channels.
- General debugging of forks or third-party deployments beyond pointing to the
  documentation. Maintainers focus on this repository's code and configuration.
- Guaranteed response times or fixes. Support is provided by volunteers on a
  best-effort basis.

## Contributing

Contributions are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for
development setup, branch and commit conventions, and review expectations, and
[CODE_OF_CONDUCT.md](../CODE_OF_CONDUCT.md) for community expectations.
