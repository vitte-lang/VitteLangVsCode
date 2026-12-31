# Troubleshooting

## No compiler or toolchain found

Run **Vitte: Detect Toolchain**, then **Vitte: Select Compiler**. Check `vitte.compiler.path` for the active workspace folder. A toolchain root must contain `bin/vitte`; a compiler path must point to the CLI executable, not only `vittec`. Confirm executable permissions and that the CLI can run from a terminal. If a folder setting was updated, use **Vitte: Clear Toolchain Cache** and **Vitte: Restart Language Server**.

The extension does not install or bundle the compiler. It does not silently select a different workspace folder's compiler.

## Project root or manifest is unexpected

The current CLI recognizes `vitte.toml`. Run **Vitte: Detect Project** to see the selected root, or set `vitte.project.root` for the specific workspace folder. A `.vscode/settings.json` file configures VS Code only. Settings remain isolated across multi-root folders.

## Imports do not resolve in completion or navigation

Use the current `#import <module/path>` syntax. Install the package with the Vitte package manager, then ensure its source files are reachable through project-local roots or `vitte.modulePaths`. The VSIX contains no Core, IO, Math or third-party package archives. Compiler diagnostics may resolve an import even when the source-derived editor index cannot find its source directory.

## Diagnostics are missing or differ from another tool

Confirm `vitte.syntax.liveDiagnostics` is enabled, the workspace is trusted, and the selected `vitte` CLI is compatible with the extension's compiler evidence version. Check **Vitte Language** output and the language-server log for an explicit unsupported-version, timeout or executable error. Save-only mode does not check every unsaved edit. The bundled language server's source-derived symbols do not replace the compiler's type checker.

For an unknown symbol, verify its spelling, visibility and explicit import. The extension offers a code edit only when the compiler marks that edit machine-applicable.

## Formatting is unavailable

Formatting delegates to the compiler-owned `vitte-fmt` executable. Use **Vitte: Detect Toolchain** to inspect the formatter path, then configure the matching toolchain root or compiler installation. The extension does not run its own approximate formatter, and it does not format on every keystroke.

## Hover is slow or exceeds its semantic budget

Hover answers known language words and resolvable local declarations immediately, before entering the shared request queue. The timeout covers queue wait as well as compiler work. It asks the compiler for checked types only when source information is insufficient; identical in-flight cursor queries and snapshots are shared and successful results are cached briefly. If checked compiler work times out, the language server cancels its process and returns source-derived hover information when available. Check **Vitte: Show Server Metrics** and **Vitte Language** output if the warning continues; increasing the hover budget does not make the compiler query faster.

## Compiler output is ignored

Optional compiler data with an invalid schema is skipped so it cannot break editor providers. Check **Vitte Language** output for `[compiler semantic]`, `[signature help]`, or `[syntax.live]` messages. Confirm that the selected compiler version matches the documented editor and diagnostics contracts; a malformed diagnostic is omitted, and signature help is disabled for that response.

## Language server is offline or unresponsive

Check `vitte.server.offline` and `vitte.server.offlinePermanent`, then run **Vitte: Restart Language Server**. Ensure `vitte.lsp.path` points to a stdio-compatible server with a compatible reported version. Inspect **Vitte: Show Server Log**. If verbose protocol tracing is enabled, disable it before sharing logs because it can contain source text.

Large source files, workspace scans and concurrent requests are bounded. Workspace symbols, references and rename share the `vitte.workspaceScan.*` settings; the defaults are 4,096 files, 8 MiB per file, 256 MiB total, 10 seconds and 16,384 directories per root. Raise the relevant bound for a larger project. An incomplete or ambiguous rename is refused to protect the workspace.

## Build, run and tests

Build and Run use the current Vitte CLI and project entry. Test Explorer appears only when the selected CLI advertises structured test discovery and execution. **Vitte: Test (compiler repository only)** and **Vitte: Run Compiler Repository Tests** require a compiler source checkout with the corresponding Make target.

The benchmark command invokes `vitte bench compiler`; it does not create HTML/SVG reports. The native DAP backend is experimental, disabled by default and not a supported cross-platform debugger. Use an external compatible adapter or the Build/Run commands.

## VSIX installation or activation

Run `npm run vsix:verify-artifact` against the generated artifact. To test install/update/rollback/activation without touching existing repository VSIX files, package to a unique path and set `VITTE_VSIX_PATH` before running `node scripts/vsix-smoke.mjs`. Review the VS Code extension-host logs if the installed package cannot load its bundled `out/` or `server/out/` files.

## Safe support bundle

Before sharing logs or a diagnostic snapshot, inspect it for local paths, private source, tokens and environment values. Telemetry is local and disabled by default. Cloud suggestions are disabled by default; consult [SECURITY.md](../SECURITY.md) and [PRIVACY.md](../PRIVACY.md) before enabling a backend.
