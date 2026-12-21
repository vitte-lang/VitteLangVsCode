<p align="center">
  <img src="assets/logo.png" alt="Vitte logo" width="112">
</p>

<h1 align="center">Vitte Language Support for Visual Studio Code</h1>

<p align="center">
  Syntax support, a bundled language server, and compiler-backed project commands for Vitte.
</p>

<p align="center">
  <a href="https://marketplace.visualstudio.com/items?itemName=VitteStudio.vitte-studio"><img src="https://img.shields.io/visual-studio-marketplace/v/VitteStudio.vitte-studio?label=Marketplace&logo=visualstudiocode&color=007ACC" alt="Visual Studio Marketplace version"></a>
  <img src="https://img.shields.io/badge/VS%20Code-1.105%2B-007ACC?logo=visualstudiocode" alt="VS Code 1.105 or later">
  <img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT license">
</p>

Install from the [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=VitteStudio.vitte-studio). For tested scope and known limits, open **Vitte: Show Capabilities** or read the [capability matrix](server/src/capability-matrix.json).

## Supported source syntax

The extension recognizes `.vit` and `.vitl` files. It follows the current compiler grammar: `#` line comments, `#import <module>` imports, indentation-delimited blocks, `proc`, `extern proc`, `struct`, `const`, and `mut`. Braces do not open blocks, and `//` is not a Vitte comment.

```vit
#import <core>

# A Vitte comment
struct Point
    x: f64
    y: f64

proc main()
    const name: String = "Vitte"
    mut counter: i32 = 0
    while counter < 10
        printn("Counter: ")
        println(counter)
        counter += 1
```

The TextMate grammar, language configuration, completion facts, and keyword help are generated or checked against the compiler grammar and keyword files. Reserved words that are not active syntax are not highlighted or offered as implemented constructs.

## Features

- TextMate highlighting for current comments, strings, types, declarations, operators, and number literals.
- Bundled TypeScript language server with source-derived completion, signature help, hover, document/workspace symbols, navigation, references, rename, semantic tokens, inlay hints, CodeLens, folding, selection ranges, document links, and conservative code actions.
- Compiler diagnostics from the selected Vitte CLI using structured JSON. Unsaved buffers are checked from temporary sibling files; UTF-8 byte or CLI line/column spans are mapped to VS Code document offsets.
- Full-document formatting through the compiler-owned `vitte-fmt` tool. Formatting does not run while typing.
- Commands and tasks for checking, building, running, and cleaning Vitte source. Compiler-repository test tasks are separate from standalone project workflows.
- Workspace Trust checks before compiler execution, project generation, debugging, or other workspace processes.

Language-server results remain source-derived where the extension does not consume compiler semantic data. Member completion now uses the compiler's batch `vittec --editor-json` snapshot to recover checked member shapes and inferred local aggregate types when the current source can be checked. The API does not offer cursor queries or incremental updates; invalid or incomplete source falls back to the bounded source index, and other editor features remain source-derived unless documented otherwise. The [capability matrix](server/src/capability-matrix.json) records the current scope and tests.

## Install and configure a compiler

Install a Vitte toolchain separately. The extension does not bundle the compiler. It discovers `vitte`, `vittec`, and companion tools from the selected toolchain, project-local `.bin` or `build/bin` directories, configured environment roots, and `PATH`. Set `vitte.compiler.path` to select the CLI explicitly or `vitte.toolchain.root` to select an installation root containing `bin/`.

The current compiler evidence version is `1.0_12.2026`. Compiler-backed workflows report when the detected compiler differs from the version covered by the extension's current evidence. A compiler checkout can be opened beside the extension checkout; a workspace-local `.bin` directory is also searched.

The compiler project manifest is `vitte.toml`. The extension walks upward from the active source file and uses the nearest manifest; `vitte.project.root` can override the root for a workspace folder. The CLI manifest uses TOML sections, for example:

```toml
schema-version = 1

[package]
name = "hello"
version = "1.0.0"
type = "bin"

[build]
entry = "src/main.vit"
```

Only properties recognized by the current Vitte CLI affect compilation. The CLI does not currently provide standalone build profiles or incremental compilation. Extra module search roots can be configured with `vitte.modulePaths`; compiler tasks pass them using `VITTE_MODULE_PATH`.

## Commands and project tasks

Use the Command Palette (`Ctrl/Cmd+Shift+P`) to run **Vitte: Check**, **Vitte: Build**, **Vitte: Run**, **Vitte: Clean**, **Vitte: Detect Toolchain**, **Vitte: Detect Project**, **Vitte: Show Capabilities**, or **Vitte: Restart Language Server**. **Vitte: Test Current File** is unavailable because the CLI does not expose a per-file test discovery contract. In a compiler source checkout, a repository Make test target can be run as a separate task.

Compiler-backed commands use argument arrays without a shell. They honor the selected workspace folder, compiler path, environment, target, module roots, and build arguments. Build output is placed under `build/vscode/` for extension-generated single-file build tasks.

The package manager remains the compiler's responsibility. The extension does not bundle Core, IO, Math, or other Vitte packages into its VSIX.

## Debugging

The extension does not advertise a supported bundled native debugger. An experimental DAP backend exists behind an explicit setting and remains outside the verified platform scope. It builds source using the current CLI's `vitte build -g1 --output <path> <source>` form and requires a compatible debugger toolchain. Configure an external DAP adapter when needed; otherwise use **Vitte: Build** and **Vitte: Run**.

## Build, test, and package

Requirements: Node.js 20 or later, npm, and Visual Studio Code 1.105 or later for extension-host tests. When the Vitte compiler checkout is available, set `VITTE_SOURCE_ROOT` or place it beside this repository so grammar synchronization and native formatter/compiler tests use that source.

```sh
npm ci
npm run build
npm run lint
npm test
npx @vscode/vsce package
```

`npm run build` generates compiler-derived language facts and package imports, compiles the extension and language server, and copies the server bundle. `npm test` runs synchronization and manifest checks, unit tests, and VS Code extension-host tests. The native CLI checks are skipped with an explicit reason when compiler binaries are not available. Cross-platform support must be established by the corresponding CI job; a local run does not certify other operating systems or architectures.

To install a locally built VSIX:

```sh
code --install-extension vitte-studio-<version>.vsix
```

The Marketplace identity remains `VitteStudio.vitte-studio` so released versions can update existing installations.

## Repository layout

- `src/` — VS Code extension, compiler discovery, build tasks, and UI.
- `server/src/` — TypeScript language server and its versioned capability matrix.
- `scripts/` — generated language/package synchronization, manifest checks, and VSIX validation.
- `syntaxes/`, `snippets/`, `language-configuration.json` — editor language contributions.
- `test/` and `src/test/` — unit, compiler-alignment, and extension-host regression tests.
- `docs/` — setup, testing, and architecture notes.

## Security and privacy

The extension honors VS Code Workspace Trust and does not execute workspace programs automatically. Compiler and adapter processes use `shell: false`. Reports and caches are written under workspace-local Vitte cache directories or the operating system temporary directory. Review [SECURITY.md](SECURITY.md) for reporting instructions and [PRIVACY.md](PRIVACY.md) for telemetry and suggestion settings.

## Contributing

Start with [CONTRIBUTING.md](CONTRIBUTING.md), then use [docs/testing.md](docs/testing.md) for the local validation sequence. The [command reference](docs/commands.md), [configuration guide](docs/configuration.md), [language server notes](docs/language-server.md) and [troubleshooting guide](docs/troubleshooting.md) describe the extension's supported behavior. Keep syntax examples aligned with `syntax/grammar.ebnf`, `syntax/keywords.txt`, the Vitte CLI contract, and tests from the compiler checkout. Do not mark a feature or platform as supported without repeatable evidence in the capability matrix.
