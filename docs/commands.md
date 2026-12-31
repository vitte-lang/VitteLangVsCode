# Command reference

Open the Command Palette with `Ctrl/Cmd+Shift+P` and search for `Vitte`. The complete contributed IDs and titles are in `package.json`; this guide describes the supported workflows and the boundaries that affect them.

## Compiler and project

| Command | Behavior |
| --- | --- |
| **Vitte: Project** | Focus the native Vitte Project tree. The Activity Bar view shows language-server/compiler state and lazily browsable source folders. |
| **Vitte: Refresh Project** | Refresh the Project tree after workspace files or toolchain settings change. |
| **Vitte: Select Compiler** | Set the compiler executable for the selected workspace folder. |
| **Vitte: Detect Toolchain** | Report compiler, formatter and language-server candidates for the selected folder. |
| **Vitte: Installation Guide** | Choose the host's installation instructions or select a compiler already installed on the computer. macOS offers Homebrew and MacPorts; Linux shows Homebrew and APT publication status; other hosts open the overview. A missing or unverified compiler warning links here. |
| **Vitte: Detect Project** | Show the nearest recognized `vitte.toml` project root. |
| **Vitte: Select Build Target** | Set or clear the target forwarded to the CLI. The compiler backend may reject unsupported targets. |
| **Vitte: Check** | Check the active source file or selected project using the current CLI workflow. |
| **Vitte: Build** | Build the active source or project. Generated single-file tasks use `build/vscode/` for output. |
| **Vitte: Run** | Build and run the selected source or project entry point after Workspace Trust checks. |
| **Vitte: Clean** | Ask the CLI to clean its recorded build outputs. |
| **Vitte: Test (compiler repository only)** | Run the compiler repository test workflow when the selected checkout exposes the relevant Make target. |
| **Vitte: Test Current File** | Run all discovered `test_*()` procedures in the active `.vit` file, or its file-level `main` case when no test procedures are present. Requires the structured test CLI and Workspace Trust. |
| **Vitte: Run Compiler Repository Tests** | Run repository-level tests when the compiler checkout exposes that workflow. |
| **Vitte: Run Benchmarks** | Run the current `vitte bench compiler` command. This does not create HTML or SVG benchmark reports. |
| **Vitte: New Project** | Create a project using the current `vitte.toml` shape and source syntax. |
| **Vitte: New Module** / **Vitte: New Package** | Scaffold Vitte source and package files from the extension's templates. |
| **Vitte: Generate VS Code Config** | Generate editor workspace settings and tasks; it does not change the Vitte compiler manifest. |
| **Vitte: Doctor** | Inspect toolchain and project state and report actionable failures. |
| **Vitte: Clear Toolchain Cache** | Clear cached compiler discovery so the next request resolves the selected folder again. |

Compiler-backed commands require a trusted workspace. Arguments are passed without shell concatenation. Project selection and compiler settings are isolated by workspace folder.

## Language server and diagnostics

| Command | Behavior |
| --- | --- |
| **Vitte: Restart Language Server** | Restart the selected language-server client. |
| **Vitte: Show Capabilities** | Show tested features, evidence and known limits from the versioned capability matrix. |
| **Vitte: Show Server Log** / **Vitte: Show Server Metrics** | Open the language-server output or current request latencies, cache use and compiler process counts. Verbose traces can contain document content. |
| **Vitte: Refresh Diagnostics** | Open VS Code's built-in Problems panel and refresh Vitte diagnostic navigation. |
| **Vitte: Explain This Diagnostic** | Request compiler help when available and show a local explanation fallback. |
| **Vitte: Export Diagnostics Snapshot** | Write a diagnostic snapshot for review. Inspect paths and source excerpts before sharing. |
| **Vitte: Export Diagnostics Explain Bundle** | Export diagnostic explanation data for local troubleshooting. |
| **Vitte: Go To First Error In File** | Move the cursor to the earliest error diagnostic in the active file. |
| **Vitte: Rename Symbol** | Preview a source-derived rename and refuse edits when the workspace scan or symbol resolution is ambiguous. |
| **Vitte: Format Document** | Delegate full-document formatting to `vitte-fmt` when the selected toolchain provides it. Format-on-type is not enabled. |
| **Vitte: Organize Imports (Unavailable)** / **Vitte: Fix All (Unavailable)** | Explicit unavailable actions. Import rewriting and broad fixes are not offered without a verified compiler contract. |

The bundled TypeScript server provides source-derived completion, signature help, hover, navigation, same-document call hierarchy, references, rename, symbols, semantic tokens, tested inlay hints, folding, selection ranges and document links. These results do not replace compiler type checking.

## Debugging

**Vitte Debug: Run File** and **Vitte Debug: Attach** require an explicitly configured compatible DAP adapter. The bundled native backend is experimental, disabled by default and outside the supported platform claim. Use Build and Run for the verified command workflow.

## Suggestions, telemetry and experimental commands

Suggestion ranking and local profiling commands operate on local extension state. Cloud suggestions require explicit opt-in and are disabled by default; see [configuration](configuration.md) and [security](../SECURITY.md).

Commands for enterprise strict mode, publication gates, canary behavior, migration recipes, external AI pipelines and advanced performance reports are hidden by default. Set `vitte.experimental.commands` to expose the contributed experimental tools. Their presence does not imply compiler or platform support. **Vitte: Toggle Telemetry** controls optional local telemetry; telemetry is disabled by default.
