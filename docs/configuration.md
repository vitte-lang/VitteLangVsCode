# Configuration

The extension setting schemas and defaults are declared in `package.json` under `contributes.configuration.properties`. That manifest is the exhaustive machine-readable reference; this page explains the settings that affect toolchain selection, project behavior, language-server resource use and privacy.

## Compiler and project selection

Compiler discovery uses this order: `vitte.compiler.path`, `vitte.toolchain.root` (a prefix containing `bin/`), project-local tool locations, configured environment roots, then `PATH`. Use **Vitte: Detect Toolchain** to inspect what was found and **Vitte: Select Compiler** to set a folder-specific executable.

| Setting | Scope | Purpose |
| --- | --- | --- |
| `vitte.compiler.path` | Resource | Explicit compiler executable. Relative paths resolve from the workspace folder. |
| `vitte.toolchain.root` | Resource | Installation prefix containing `bin/vitte`. |
| `vitte.project.root` | Resource | Project-root override for one workspace folder. Without it, the nearest `vitte.toml` is used. |
| `vitte.modulePaths` | Resource | Additional module roots for source-derived import completion and navigation. CLI tasks forward them through `VITTE_MODULE_PATH`. |
| `vitte.build.args` | Resource | Extra arguments for supported CLI check, build and run commands. Make-based compiler-repository tasks reject CLI-only arguments. |
| `vitte.build.env` | Resource | Environment overrides for CLI tasks and the experimental native adapter. Supports `${workspaceFolder}` and `${env:NAME}` substitution. |
| `vitte.build.target` | Resource | Target forwarded unchanged as `--target`; backend support varies. |
| `vitte.lsp.path` | Resource | Optional external stdio language-server executable. Empty selects the bundled TypeScript server. |
| `vitte.lsp.args` | Resource | Arguments passed to the configured external language server. |

Legacy settings such as `vitte.build.path`, `vitte.toolchainPath`, `vitte.runtime.path` and `vitte.serverPath` remain for compatibility; prefer the current settings above.

Example:

```json
{
  "vitte.compiler.path": "/opt/vitte/bin/vitte",
  "vitte.project.root": "${workspaceFolder}",
  "vitte.modulePaths": ["package", "vendor/vitte"],
  "vitte.syntax.liveDiagnostics": true
}
```

The project manifest recognized by the current CLI is `vitte.toml`. A JSON file in `.vscode/` configures VS Code and is not a Vitte project manifest.

## Language server and diagnostics

- `vitte.server.offline` prevents language-server startup; `vitte.server.offlinePermanent` prevents automatic retries. **Vitte: Restart Language Server** applies server and toolchain changes.
- `vitte.requestTimeoutMs`, `vitte.requestTimeouts.*` and `vitte.requestMaxConcurrent` bound editor requests. Increase a request timeout only when the corresponding operation is valid but consistently exceeds its current budget.
- `vitte.indexerMaxRssMB` bounds source indexing and `vitte.indexerCacheEnabled` controls the local index cache.
- `vitte.features.*` controls language-server providers. Source-derived behavior remains bounded by the capability matrix even when enabled.
- `vitte.syntax.liveDiagnostics`, `vitte.syntax.liveDiagnosticsDelayMs`, `vitte.syntax.liveDiagnosticsOnSaveOnly`, `vitte.syntax.firstErrorMode` and `vitte.syntax.maxLiveFileLines` control compiler-backed live checks.
- `vitte.diagnostics.helpSource` chooses automatic, compiler-only or local-only explanation text. Compiler help uses the detected CLI's `--explain` support.
- `vitte.trace.server` controls LSP traces. `verbose` may include document text; disable it before sharing logs.

## Completion and suggestions

`vitte.completion.*` and `vitte.suggestions.*` control ranking, budgets and display. Local inline suggestions are experimental and disabled by default because they are not resolved by the compiler. Cloud requests are disabled by default. Remote use requires the AI pipeline, backend and cloud opt-in settings to be enabled with `localOnly` disabled. In strict privacy mode, the backend hostname must match `backendAllowlist`. When enabled, heuristic redaction covers both the cursor prefix and retrieval context, but it cannot identify every secret format; review the endpoint and its data handling before sending source.

## Debugging, telemetry and UI

- `vitte.debug.program` selects an external DAP adapter. `vitte.debug.nativeBackend` opts into an experimental platform-limited path and defaults to `false`.
- `vitte.telemetry.enabled` defaults to `false`; when enabled, sampled local JSONL data is stored under `.vitte/telemetry`.
- `vitte.lang` selects English or French for the localized status and summary surfaces.
- `vitte.experimental.commands` defaults to `false` and exposes experimental profiler, enterprise and migration commands when enabled.
- `vitte.notifications.showStartupCommands` defaults to `false`; the extension does not display a startup command picker by default.

For command behavior, see [commands](commands.md). For privacy settings and report handling, see [SECURITY.md](../SECURITY.md) and [PRIVACY.md](../PRIVACY.md).
