# Security Policy

## Scope

This policy covers the Vitte Language Support extension, its bundled TypeScript language server, editor integrations, and repository packaging scripts. The Vitte compiler, package registry, Visual Studio Code, and third-party language servers have their own security policies; report issues in those components to their maintainers.

## Reporting a vulnerability

Do not post exploitable details, credentials, or proof-of-concept payloads in a public issue. Use the repository's **Security** tab to submit a private vulnerability report. If private reporting is unavailable, contact a maintainer through a verified channel listed by the `vitte-lang/VitteLangVsCode` repository and ask for a private reporting route.

Include the affected extension version, VS Code version and operating system, a concise impact description, reproduction steps, and any relevant sanitized logs. Do not include real project source or secrets unless the maintainers request them through an appropriate private channel.

Maintainers should acknowledge reports, reproduce them on a supported test setup, coordinate a fix and release, and publish a security advisory when disclosure is appropriate. No response-time guarantee is made by this policy.

## Security behavior

- Workspace Trust gates compiler, project and adapter processes. Workspace programs are not run automatically.
- Process launches use argument arrays with shell execution disabled.
- The extension does not bundle the Vitte compiler or install Vitte packages.
- Local telemetry is disabled by default. Local diagnostic and performance reports can include workspace paths; inspect them before sharing.
- Remote suggestion requests are disabled by default. Enabling them requires the AI pipeline, backend, and explicit cloud opt-in, with local-only mode disabled. Strict privacy mode requires an allowlisted backend host, and trusted-workspace checks apply when enabled.
- Secret redaction is best-effort input filtering, not a guarantee that arbitrary source text is safe to send. Review the selected backend and the payload disclosure before opting in.

For privacy and telemetry behavior, see [PRIVACY.md](PRIVACY.md). For supported feature and platform claims, see the [capability matrix](server/src/capability-matrix.json).
