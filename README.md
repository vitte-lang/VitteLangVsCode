<p align="center">
  <img src="assets/logo.png" alt="Vitte Language logo" width="112">
</p>

<h1 align="center">Vitte Language Support for Visual Studio Code</h1>

<p align="center">
  Official language support for Vitte, featuring advanced IntelliSense, semantic highlighting, compiler integration, diagnostics, formatting and documentation.
</p>

<p align="center">
  <a href="https://github.com/vitte-lang/VitteLangVsCode/actions/workflows/ci.yml"><img src="https://github.com/vitte-lang/VitteLangVsCode/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI workflow status"></a>
  <a href="https://vitte-lang.org">Official website</a>
  <img src="https://img.shields.io/badge/VS%20Code-1.105%2B-007ACC?logo=visualstudiocode" alt="Requires Visual Studio Code 1.105 or later">
  <img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT license">
</p>

Vitte Language Support recognizes Vitte source files, runs a bundled TypeScript language server, and delegates compiler checks and project tasks to a separately installed Vitte toolchain. The extension does not include the compiler or any Vitte package archives.

**Manifest identifier:** <code>vitte-lang.vitte-lang</code> · **Website:** [vitte-lang.org](https://vitte-lang.org) · **Source:** [vitte-lang/VitteLangVsCode](https://github.com/vitte-lang/VitteLangVsCode) · **License:** MIT.

> Marketplace migration: `VitteStudio.vitte-studio` is the existing published item. The target identity `vitte-lang.vitte-lang` is a distinct item; current users will not receive its updates automatically. The new listing must be claimed and published separately, while the existing listing remains available through an explicit migration release. No publication is performed by this repository workflow.

## Contents

- [Package snapshot](#package-snapshot)
- [What the extension provides](#what-the-extension-provides)
- [Capability and limitation matrix](#capability-and-limitation-matrix)
- [Requirements and platform scope](#requirements-and-platform-scope)
- [Install and configure Vitte](#install-and-configure-vitte)
- [Quick start](#quick-start)
- [Vitte language support](#vitte-language-support)
- [IntelliSense and semantic behavior](#intellisense-and-semantic-behavior)
- [Project, compiler, and package workflows](#project-compiler-and-package-workflows)
- [Architecture](#architecture)
- [Commands](#commands)
- [Settings](#settings)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Performance evidence](#performance-evidence)
- [Security, privacy, and accessibility](#security-privacy-and-accessibility)
- [Troubleshooting](#troubleshooting)
- [Develop, test, and package](#develop-test-and-package)
- [Roadmap](#roadmap)
- [Official resources](#official-resources)
- [License](#license)

## Package snapshot

<!-- prettier-ignore-start -->

<!-- BEGIN GENERATED:manifest -->
- **Extension:** vitte-lang.vitte-lang 2.3.11
- **License:** MIT
- **VS Code engine:** ^1.105.0
- **Language ID and files:** `vit: .vit, .vitl`
- **Capability evidence:** matrix 1.0.34, last updated 2026-12-31; compiler evidence 2.1_01.2026 (3d3f196).
- **Runtime JavaScript:** bundled by esbuild; 0 external production dependencies.
<!-- END GENERATED:manifest -->

<!-- prettier-ignore-end -->

The extension contributes the <code>vit</code> language ID for <code>.vit</code> and <code>.vitl</code> files. Visual Studio Code supplies the editor UI and extension host. The extension uses the installed Vitte command-line tool for compiler-backed operations.

## What the extension provides

- **Language editing:** TextMate syntax coloring, language configuration, snippets, document and workspace symbols, completion, signature help, hover, navigation, same-document call hierarchy, references, rename, semantic tokens, inlay hints, folding, selection ranges, and document links within the tested scope in the capability matrix.
- **Compiler feedback:** structured diagnostics from the selected Vitte CLI, including diagnostics for an unsaved source snapshot when the CLI supports the required contract.
- **Formatting:** document formatting through the compiler-owned formatter. Range formatting and formatting after Enter apply only changes contained within the requested lines; other formatter changes are suppressed.
- **Project workflows:** compiler and project detection, Check, Build, Run, Clean, project scaffolding, task generation, target selection, and package-source discovery through configured module roots.
- **Project sidebar:** one native Project tree for server/compiler status, project configuration and lazily browsed source/package folders. Diagnostics stay in VS Code's built-in Problems panel; build and run commands stay in the Command Palette, status menu and editor actions.
- **Test integration:** an experimental Test Explorer provider that activates only when the selected CLI advertises the structured discovery and execution contract. Top-level zero-argument `test_*()` procedures appear as separate cases under their source file; files without eligible procedures use a file-level `main` case.
- **Debug integration:** launch configuration for an external DAP adapter and an explicitly opt-in native backend. The bundled native debugger is experimental and is not advertised as a supported cross-platform feature.
- **Workspace safety:** Workspace Trust gates workspace processes. Process arguments are passed without shell concatenation.

The extension separates compiler facts from editor assistance. Compiler diagnostics come from the Vitte CLI; completion and other language-server results can use source-derived indexes when compiler semantic data is unavailable. See the matrix below for each capability’s status and limits.

### Vitte Studio in action

Watch a short tour recorded in a real VS Code instance. It covers extension setup, Vitte syntax support, contextual completion and hover, compiler diagnostics, definition navigation, rename, formatting, build and run, and the integrated documentation commands. The tour stays within the capability limits documented in the matrix above.

[![Vitte Studio in action — Vitte Language Support for VS Code](docs/media/extension/vitte-studio-demo-thumbnail.png)](docs/media/extension/vitte-studio-demo.mp4)

[Watch the 3-minute Vitte Studio demo](docs/media/extension/vitte-studio-demo.mp4) · [English subtitles (WebVTT)](docs/media/extension/subtitles/vitte-studio-demo.en.vtt) · [English subtitles (SRT)](docs/media/extension/subtitles/vitte-studio-demo.en.srt)

The video is captured at 1920 × 1080 and 30 fps. The extension is installed from the local VSIX in an isolated VS Code profile; no Marketplace publication is implied. See [the capture and regeneration notes](docs/media/extension/README.md) for the verified feature scope, dependencies and commands.

## Capability and limitation matrix

The table is generated from <code>server/src/capability-matrix.json</code>. “Advertised” means the extension exposes the feature for the bounded scope written in the description; it does not mean full compiler-semantic or cross-platform parity.

<!-- prettier-ignore-start -->

<!-- BEGIN GENERATED:capabilities -->
| Capability | Status | Advertised | Verified behavior and limitation |
| --- | --- | --- | --- |
| Status, project actions and accessible editor UI | partial | No | The Activity Bar exposes one native Project TreeView with language-server/compiler status and lazy source-folder browsing. Diagnostics use VS Code's built-in Problems panel; build and run actions remain in the Command Palette and editor/status menus. **Limit:** English and French cover the status item, project/compiler/target pickers and Project tree labels. Other legacy strings, command titles and compiler/server messages may remain untranslated. Automated webview checks cover labels, live announcements, visible keyboard focus and forced-colors styling; manual keyboard-only, screen-reader and host high-contrast checks are still required, so the broader UX capability is not advertised as complete. **Follow-up:** CAP-UX-001 |
| Project detection, toolchains and build tasks | partial | Yes | Detects the nearest CLI-supported vitte.toml, runs Check/Build/Run on the active source through the selected CLI, applies folder-scoped compiler arguments, environment, target and module paths, and generates extension-owned task templates. Compiler-repository Make tasks are separate; repository Test tasks are offered only when Make exposes a test target. **Limit:** The CLI and Test Explorer expose zero-argument `test_*` procedures as separate cases when the selected CLI provides the structured test contract; files without them remain file-level cases. The LSP does not infer generated-source mappings from manifests. Native DAP remains opt-in and is not advertised as a supported platform feature. **Follow-up:** CAP-PROJECT-001 |
| Test discovery and execution in the native Test Explorer | partial | Yes | When the selected CLI advertises the versioned test contract, discovers top-level zero-argument `test_*` procedures in executable .vit files directly inside test/ and tests/ directories. Each procedure appears as a separate case under its source file; files without eligible procedures remain one file-level `main` case. The provider accepts stable IDs, source locations, structured state, duration, exit code and bounded output. **Limit:** The compiler evidence release 2.1_01.2026 provides structured procedure and file-level discovery with `test --discover` / `test --run`. Runtime assertion locations, coverage, fixture isolation and parameterized cases are not provided. Requires a trusted workspace and a CLI that explicitly lists both structured-test options in `vitte help`; the repository shell driver is not a native Windows entry point. The provider regression has been run locally on macOS arm64 and is enabled on Linux; its executable fixture is skipped on Windows, and Windows-specific provider behavior remains unverified. **Follow-up:** CAP-EXT-003 |
| Syntax highlighting | implemented | Yes | Highlights Vitte declarations, literals, operators, types, comments and strings. **Limit:** Lexical and lightweight syntactic scopes; this is not compiler-resolved type information. |
| Snippets | implemented | Yes | Current indentation-based Vitte declarations, statements and imports; packaged expansions are checked with the native compiler when its toolchain is available. |
| Bracket pairs, comments and indentation | implemented | Yes | Configures # line comments, (), [] and double-quoted strings. Four-space indentation is applied after proc, struct, if, elif, else, while and for headers; blocks are indentation-delimited. **Limit:** The editor configuration follows indentation patterns and is not an AST-aware editor service. Braces, block comments, single-quoted strings and triple-quoted strings are not Vitte syntax. |
| On-type formatting | partial | Yes | After Enter, formats the previous and current source lines when the formatter's complete-document result can be represented as an edit contained within those lines. **Limit:** The formatter still parses the full document. Any formatting difference outside the affected lines suppresses the edit; syntax errors, an unavailable formatter, an untrusted workspace, or cancellation also produce no edit. |
| Completion | partial | Yes | Contextual completion uses bounded source indexes for declarations and imports, checked snapshots for inferred aggregate types, and compiler cursor queries for checked call/member/index receiver types when the selected compiler advertises `--editor-query`. Generic aggregate fields use concrete checked types when available. **Limit:** The compiler evidence release 2.1_01.2026 provides `--editor-query`; the server probes help before using it. Each uncached cursor query performs a full semantic pass and does not reuse compiler state. Invalid or incomplete documents fall back to source-derived results. Vitte has no overloaded procedure declarations or generic procedure instantiation. Missing module roots are shown as non-inserting status items. **Follow-up:** CAP-LSP-002 |
| Signature help | partial | Yes | Shows positional parameter names and types for procedure declarations and imported procedures while editing incomplete call expressions. **Limit:** Signatures come from source declarations; Vitte currently has no overloaded procedure declarations, named procedure arguments or generic procedure instantiation. **Follow-up:** CAP-LSP-002 |
| Hover | partial | Yes | Hover checks known words and source/import declarations first, then reuses a checked compiler document snapshot across cursor positions for resolvable local bindings and members. When a snapshot cannot resolve the current symbol, `--editor-query` can supply checked identifier, field, callable and enclosing expression types. Identical concurrent queries share work, and recent cursor results are cached. **Limit:** The compiler evidence release 2.1_01.2026 provides snapshots and cursor queries. A cache miss still runs a full semantic pass: one snapshot is reused for matching document contents, while each uncached cursor query is position-specific. Invalid or incomplete documents continue to use source-derived information. Vitte does not currently define overloaded procedures. |
| Diagnostics | partial | Yes | Runs structured `vitte --diagnostic-format=json --color=never check <file>` against the current saved or unsaved document. Preserves compiler code, severity, phase, category, help, labels, related locations and safe-fix applicability; UTF-8 byte spans are mapped to VS Code UTF-16 offsets. Editor lint is limited to non-semantic advisories. **Limit:** Accuracy is bounded by the active compiler frontend and CLI diagnostic contract. Unsaved content is checked from a temporary sibling source file so project roots and relative imports resolve; projects that infer module identity from the source filename should declare the module path explicitly. If structured JSON is missing, the extension clears diagnostics and logs an actionable CLI compatibility message instead of guessing spans from terminal text. **Follow-up:** CAP-LSP-003 |
| Document symbols | implemented | Yes | Provides a nested outline for source-indexed structs, procedures, fields and local bindings; VS Code uses this tree for outline and breadcrumbs. **Limit:** The hierarchy is reconstructed from indentation and declarations, not compiler AST scope identities. |
| Workspace symbols | partial | Yes | Searches declarations in open documents and a bounded scan of Vitte source files under workspace, configured project and module roots; groups nested results by their container. **Limit:** This is a source index, not a compiler symbol table. The default scan budget is 4,096 files, 256 MiB total, 8 MiB per file and ten seconds; each bound is configurable within a documented safety range. Larger scans can still be refused. |
| Go to definition | partial | Yes | Resolves compiler-bound identifiers to their declaration locations when the current source passes semantic checking, including explicit imported symbols. **Limit:** Unresolved or incomplete source still uses the bounded source index. Generated declarations without a source location cannot be navigated. |
| Go to declaration | partial | Yes | Navigates to the compiler-resolved declaration location for checked identifiers and fields, including symbols in loaded module units. **Limit:** Unresolved or incomplete source and generated declarations without source locations use the bounded source index or return no location. |
| Go to type definition | partial | Yes | Resolves annotated parameter, binding, field and alias types to local or explicitly imported declarations. **Limit:** Only explicit types and simple source-inferred types are available; generic substitutions and compiler-inferred expression types return an explicit unavailable message. |
| Go to implementation | partial | Yes | Finds a source procedure implementation only when the source index contains a supported declaration relationship. **Limit:** Vitte's current grammar has no trait or implementation-block declarations, and the compiler has no editor query for generated or monomorphized implementations. Results can therefore be empty for ordinary declarations. |
| Find references | partial | Yes | Uses compiler-resolved stable symbol or field identity and checked reference locations for bindings, callables and fields in the root source's loaded module units. The workspace source scan is used when checked references are unavailable; it does not extend an existing compiler result to every reverse importer. **Limit:** The compiler query does not return a complete workspace-wide reference graph. Type syntax references and occurrences in modules not loaded by the current root continue through the bounded source scan. |
| Rename symbol | partial | Yes | Uses compiler field identity and checked references for field rename, refusing the operation when those locations are unavailable. Other tested local declarations, scoped references and explicit import references use the source index. References combine compiler locations with a complete configured workspace source scan; public-symbol rename uses the same scan. VS Code file moves update matching #import paths only when a unique project-root mapping is proven. **Limit:** The compiler query does not expose a complete reverse-import workspace graph, so global results depend on the configured source scan. Its default budget is 4,096 files, 256 MiB total, 8 MiB per file and ten seconds; each bound is configurable within a documented safety range. Incomplete or changed scans, collisions, unresolved tokens and ambiguous file mappings are refused. The extension previews affected files and rechecks unsaved buffers before applying. **Follow-up:** CAP-LSP-001 |
| Code actions | partial | Yes | Offers compiler-verified add-import fixes only for one source candidate whose declaration resolves at the diagnostic position. Organizes imports using compiler-reported usage and name collisions, and combines safe import cleanup, whitespace edits and unique machine-applicable fixes in source.fixAll.vitte. **Limit:** Invalid or incomplete source and older compilers without import-use metadata receive no import refactoring. Sorting skips groups with colliding imported names; Fix All drops overlapping or alternative edits. No general qualification rewrite is offered. |
| Organize and remove unused imports | partial | No | Removes imports marked unused and non-ambiguous by a completed compiler check, and sorts contiguous import groups only when the compiler reports no imported-name collision. **Limit:** The compiler evidence release 2.1_01.2026 provides import-use metadata. Invalid source, compilers without metadata, ambiguous bindings, and import lines with attached syntax the server cannot preserve are left unchanged. This does not discover imports unused by reverse-importing files outside the checked root. **Follow-up:** CAP-LSP-003 |
| Refactorings | partial | Yes | Rename is the only implemented refactoring. The extension previews edits across affected files before applying a rename. **Limit:** No additional construct-specific refactorings are advertised until symbol identity and edit safety can be proven. **Follow-up:** CAP-LSP-003 |
| Formatting | partial | Yes | Formats complete .vit and .vitl documents; range and on-type requests apply only a formatter diff fully contained in their requested source lines. The document provider is enabled for format-on-save. **Limit:** The compiler formatter accepts only complete documents. Range and on-type requests run that formatter on the whole document and suppress the edit if any changed line falls outside the requested scope. If the formatter is absent, the workspace is untrusted, or the document does not parse, no edit is returned. |
| Semantic tokens | partial | Yes | Highlights lexical comments and strings, declarations and resolved local references, struct types and fields, modifiers, keywords, literals and symbolic operators; supports semantic token deltas. TextMate remains the lexical fallback. **Limit:** Checked declarations and references use the compiler's occurrence graph; comments, strings, keywords and unresolved or incomplete-source spans use the lexical scanner. Semantic token wire data does not carry compiler IDs, and compiler token deltas are not provided. |
| Inlay hints | partial | Yes | Shows compiler-inferred types for checked variable, constant and global initializers whose declaration omits an explicit type, and parameter names at calls with one proven local or imported signature. Older compilers retain the literal-only type fallback. Verbosity controls are provided per hint class. **Limit:** Type hints require a complete checked snapshot and currently cover simple `name = expression` declarations. Ambiguous signatures are omitted. Return-type and import-alias hints remain unavailable and their settings default off. **Follow-up:** CAP-LSP-001 |
| Code lenses | partial | Yes | Adds Find references lenses to checked compiler function and type declarations when a schema v2 semantic snapshot is available. Older compilers and unavailable snapshots use the source index compatibility path. **Limit:** The lens position is compiler-resolved, but its command opens the separately bounded references provider and is not an exhaustive workspace graph. Run-test lenses are not present; discovered procedure cases are available in Test Explorer. **Follow-up:** CAP-LSP-001 |
| Folding ranges | partial | Yes | Folds nested indentation blocks and multiline or adjacent `#` comment lines while ignoring comment markers inside strings. **Limit:** Folding follows leading indentation and lexical comments, not compiler syntax nodes; malformed indentation can produce approximate ranges. |
| Selection ranges | partial | Yes | Expands selections from identifiers and comments or strings through indexed declaration bodies, lines and the document. **Limit:** The hierarchy uses source-index declarations, not a compiler AST; unsupported syntax falls back to lexical and line ranges. |
| Document links | partial | Yes | Links `#import <module>` paths to one unambiguous source file inside workspace, configured project or module roots. **Limit:** Unresolved, ambiguous and external package targets are omitted rather than linked to a guessed file. |
| Call hierarchy | partial | Yes | Prepares checked function declarations and reports incoming and outgoing calls by compiler-resolved function identity across the root compilation's loaded module units. Older compilers or unavailable checked snapshots use the local source index fallback. **Limit:** Only calls represented in a complete checked snapshot are shown; the root compilation does not index every reverse importer in the workspace. Overloads and generated calls are not supported by the current language/compiler model. |
| Type hierarchy | unavailable | No | The current Vitte syntax defines structures and aliases but no supertype, subtype or implementation relation for a type hierarchy to display. **Limit:** The dormant prototype recognizes obsolete type declarations and is not exposed as an editor capability. A valid hierarchy requires a language-level type relation or compiler-provided equivalent. |
| Inline suggestions | partial | No | Local n-gram, template and optional backend suggestions are experimental and are not language-server semantic results. **Limit:** Disabled by default. Prefer the language-server completion provider for language symbols. |
| Native debugging | partial | No | An explicitly enabled experimental LLDB/DAP backend compiles source with -g1 and a versioned .vitte-map.json, or launches an existing executable whose DWARF names Vitte sources. The map resolves imported-module breakpoints; opt-in runtime records become standard source-located DAP output events. The adapter also implements line and conditional breakpoints, stepping, continue, pause, termination, stack frames, DWARF locals and expression watches. **Limit:** Requires Vitte 1.0_12.2026_4, LLDB and Expect on a candidate Linux host; it is disabled by default and not advertised as supported on any platform until that platform's DAP scenarios pass in CI. Local macOS execution is diagnostic evidence only. **Follow-up:** CAP-DBG-001 |
| Request freshness and resource bounds | partial | No | Rejects stale document, workspace and configuration results; cancels bounded scans, compiler diagnostics and Test Explorer runs when newer input arrives; publishes refreshed test trees only after a complete current discovery; limits queued requests, indexed buffers, scan size and live diagnostic output. **Limit:** Local macOS tests cover cancellation and stale responses across document, watched-file, configuration/toolchain-setting and workspace-folder changes, and exercise escaped Unicode paths, symlink loops/escapes and host filesystem case behavior. The Test Explorer provider now has extension-host regressions for superseded discoveries and workspace-root removal. A real compiler executable replacement during an in-flight semantic query and Windows CI remain unverified; this behavior is not advertised as complete. **Follow-up:** CAP-LSP-004 |
<!-- END GENERATED:capabilities -->

<!-- prettier-ignore-end -->

Status meanings:

- **Implemented:** automated evidence covers the stated behavior.
- **Partial:** the behavior is available for a bounded subset; the limitation is part of the feature contract.
- **Unavailable:** the evidence compiler or packaged provider does not supply the behavior.
- **Planned:** not advertised as available.

## Requirements and platform scope

- Visual Studio Code **1.105.0 or later**, following the version range declared in <code>package.json</code>.
- A separately installed Vitte CLI (<code>vitte</code>) for compiler checks, build/run tasks, compiler formatting, package operations, and optional CLI-backed Test Explorer.
- LLVM 23.1.8 or newer and a host C toolchain for native compiler operations. Their availability and target support are properties of the Vitte toolchain, not of this JavaScript extension.
- A trusted workspace for commands that execute the compiler, project programs, or a DAP adapter.

Extension-host validation is different from compiler or debugger support. The capability matrix records the baseline revision and CI evidence for each platform; those past results do not certify uncommitted changes in this checkout. Remote SSH, WSL, and Dev Containers are not independently validated by the extension platform matrix.

<!-- prettier-ignore-start -->

<!-- BEGIN GENERATED:platforms -->
| Product | Platform | Status | Recorded scope | Evidence |
| --- | --- | --- | --- | --- |
| VS Code extension runtime | VS Code 1.105 and later | partial | The manifest declares ^1.105.0. VS Code 1.105.0 packaged activation passed on 2026-12-31 for extension revision dcc41553a6962f628c57546846aab29af9e0cf9e (CI run 52956588948). | test/language.test.cjs: manifest contract; scripts/check-extension-manifest.mjs: engine and packaged-entry checks; https://github.com/vitte-lang/VitteLangVsCode/actions/runs/52956588948: VS Code 1.105.0 minimum-engine packaged activation passed |
| Extension and language server | Linux x86_64 / Ubuntu 24.04 | partial | The packaged VSIX, tests, activation and lifecycle checks passed on Ubuntu 24.04 x64 on 2026-12-31 for extension revision dcc41553a6962f628c57546846aab29af9e0cf9e (CI run 52956588948). This does not certify the separate native DAP backend. | https://github.com/vitte-lang/VitteLangVsCode/actions/runs/52956588948: linux-x64 packaged VSIX, activation and lifecycle passed; test/process-safety.test.cjs; scripts/vsix-smoke.mjs |
| Extension and language server | macOS arm64 | partial | The packaged VSIX, tests, activation and lifecycle checks passed on macOS arm64 on 2026-12-31 for extension revision dcc41553a6962f628c57546846aab29af9e0cf9e (CI run 52956588948). Native DAP remains unavailable on this platform. | https://github.com/vitte-lang/VitteLangVsCode/actions/runs/52956588948: macos-arm64 packaged VSIX, activation and lifecycle passed; test/process-safety.test.cjs; scripts/vsix-smoke.mjs |
| Extension and language server | Windows x86_64 | partial | The packaged VSIX, tests, activation and lifecycle checks passed on Windows x64 on 2026-12-31 for extension revision dcc41553a6962f628c57546846aab29af9e0cf9e (CI run 52956588948). This does not certify the Vitte compiler or native DAP. | https://github.com/vitte-lang/VitteLangVsCode/actions/runs/52956588948: windows-x64 packaged VSIX, activation and lifecycle passed; test/process-safety.test.cjs; scripts/vsix-smoke.mjs |
| Extension and language server | Linux arm64 / Ubuntu 24.04 | partial | The packaged VSIX, tests, activation and lifecycle checks passed on Ubuntu 24.04 arm64 on 2026-12-31 for extension revision dcc41553a6962f628c57546846aab29af9e0cf9e (CI run 52956588948). Compiler and native debugger support are separate claims. | https://github.com/vitte-lang/VitteLangVsCode/actions/runs/52956588948: linux-arm64 packaged VSIX, activation and lifecycle passed; test/process-safety.test.cjs; scripts/vsix-smoke.mjs |
| Extension and language server | macOS x86_64 | partial | The packaged VSIX, tests, activation and lifecycle checks passed on macOS x86_64 on 2026-12-31 for extension revision dcc41553a6962f628c57546846aab29af9e0cf9e (CI run 52956588948). Native debugger support is not claimed on this platform. | https://github.com/vitte-lang/VitteLangVsCode/actions/runs/52956588948: macos-x64 packaged VSIX, activation and lifecycle passed; test/process-safety.test.cjs; scripts/vsix-smoke.mjs |
| Extension and language server | Windows arm64 | partial | The packaged VSIX, tests, activation and lifecycle checks passed on Windows arm64 on 2026-12-31 for extension revision dcc41553a6962f628c57546846aab29af9e0cf9e (CI run 52956588948). Compiler and native debugger support are separate claims. | https://github.com/vitte-lang/VitteLangVsCode/actions/runs/52956588948: windows-arm64 packaged VSIX, activation and lifecycle passed; test/process-safety.test.cjs; scripts/vsix-smoke.mjs |
| Compiler host | Linux x86_64 / Ubuntu 24.04 / GCC or cc | partial | This extension checkout does not certify compiler release builds. Consult the current compiler repository CI and release records before relying on this host target. | docs/testing.md: compiler support is separate from extension-host activation and requires compiler-repository CI evidence |
| Compiler host | macOS arm64 / macOS 15 / Apple Clang | partial | This extension checkout does not certify compiler release builds. Consult the current compiler repository CI and release records before relying on this host target. | docs/testing.md: compiler support is separate from extension-host activation and requires compiler-repository CI evidence |
| Compiler host | Windows x86_64 / Windows 2025 / MSYS2 UCRT64 MinGW-w64 | partial | This extension checkout does not certify compiler release builds. Consult the current compiler repository CI and release records before relying on this host target. | docs/testing.md: compiler support is separate from extension-host activation and requires compiler-repository CI evidence |
| Compiler target | Other OSes, architectures and cross targets | partial | Experimental smoke jobs are not a support promise. Verify the compiler's current cross-toolchain behavior in its own repository before relying on a target. | docs/testing.md: experimental cross-target jobs are not a support promise |
<!-- END GENERATED:platforms -->

<!-- prettier-ignore-end -->

## Install and configure Vitte

### Install the extension

Install a locally built or otherwise verified VSIX:

```sh
code --install-extension ./dist/vitte-lang-2.3.10.vsix
```

The packaged extension includes bundled client and TypeScript language-server code, the worker and native adapter entry points, third-party notices, grammar, snippets, and editor resources. It does not include <code>vitte</code>, <code>vittec</code>, LLVM, a C compiler, or the Core, IO, Math, or other Vitte packages.

To install a downloaded VSIX from the editor, open the Command Palette, run **Extensions: Install from VSIX...**, and select the package.

### Install the compiler separately

Check the [official Vitte installation guide](https://vitte-lang.org/installation/) for the currently published platform artifacts and use the [Vitte release page](https://github.com/vitte-lang/vitte/releases) to inspect release files and checksums. You can also build the compiler from its source repository. The extension’s compiler integration expects the unified <code>vitte</code> CLI. <code>vittec</code> may be present in a toolchain, but selecting a compiler executable that does not implement the CLI commands needed by the extension will leave those workflows unavailable.

The extension searches supported project-local toolchain locations, configured toolchain roots, and <code>PATH</code>. To choose an exact CLI executable, set <code>vitte.compiler.path</code>. To select an installation prefix containing <code>bin/vitte</code>, set <code>vitte.toolchain.root</code>. Then run **Vitte: Detect Toolchain**. Use **Vitte: Select Compiler** to set the active compiler through a picker.

For the current compiler identity, diagnostics, and capability evidence, run **Vitte: Show Capabilities** or inspect <code>server/src/capability-matrix.json</code>. A matching version string is not proof of compiler backend support.

### Run the extension from source

```sh
git clone https://github.com/vitte-lang/VitteLangVsCode.git
cd VitteLangVsCode
npm ci
npm run build
```

Launch an Extension Development Host from the built checkout with the VS Code CLI:

```sh
code --extensionDevelopmentPath /absolute/path/to/VitteLangVsCode
```

The extension source build does not install the compiler; configure a separate Vitte CLI in the development host when testing compiler-backed workflows.

### Project configuration

The CLI recognizes <code>vitte.toml</code>. A minimal executable project uses the following manifest shape:

```toml
schema-version = 1

[package]
name = "hello"
version = "1.0.0"
type = "bin"

[build]
entry = "src/main.vit"
```

The extension resolves the nearest compiler-supported project manifest for the active file. <code>vitte.project.root</code> can override the root for a workspace folder. In a multi-root workspace, project and compiler settings are resolved against the folder containing the active file.

## Quick start

Create <code>hello.vit</code>:

```vitte
proc main()
    println("Hello, Vitte!")
```

The example intentionally uses the compiler’s built-in output procedure and needs no package import. It was checked with Vitte compiler 1.0_12.2026_3 using:

```sh
vittec --check hello.vit
```

To build and run with the unified CLI:

```sh
vitte run hello.vit
```

In VS Code, open the containing folder, open <code>hello.vit</code>, and use **Vitte: Check**, **Vitte: Build**, or **Vitte: Run** from the Command Palette. If the compiler is not found, configure <code>vitte.compiler.path</code> or <code>vitte.toolchain.root</code> and restart the language server.

Imports such as <code>#import &lt;core&gt;</code>, <code>#import &lt;io&gt;</code>, or <code>#import &lt;math&gt;</code> require the corresponding package sources to be installed and reachable. They are not required for this first program, and the extension does not bundle them.

## Vitte language support

The extension recognizes <code>.vit</code> program files and <code>.vitl</code> library/module files under the <code>vit</code> language ID. The compiler remains the authority for grammar and semantic validity. Consult the [Vitte language reference](https://vitte-lang.org/language/reference/) and the compiler repository’s <code>syntax/grammar.ebnf</code> for the current grammar.

The current compiler grammar includes these forms:

- <code>#</code> line comments and <code>#import &lt;path&gt;</code> import declarations.
- Indentation-delimited blocks. Four spaces are the project convention. A colon does not open a block.
- <code>proc name(parameters) -&gt; ReturnType</code> procedures and <code>extern proc</code> declarations.
- <code>const</code> immutable bindings and <code>mut</code> mutable bindings.
- <code>struct</code> declarations, including the supported single type-parameter form.
- Primitive, named, pointer, nullable-pointer, and array type forms accepted by the active compiler.
- <code>if</code> / <code>elif</code> / <code>else</code>, <code>while</code>, and integer-range <code>for name in start..end</code> control flow.
- <code>return</code>, <code>break</code>, <code>continue</code>, assignment operators, expressions, and the built-in <code>printn</code> / <code>println</code> output procedures.

The grammar does not use C-style braces to delimit blocks, <code>//</code> comments, block comments, single-quoted strings, or triple-quoted strings. Syntax highlighting can still assign lexical scopes to malformed text; highlighting does not establish that the compiler accepts it.

```vitte
struct Point
    x: i32
    y: i32

proc sum_range(limit: i32) -> i32
    mut total: i32 = 0
    for value in 0..limit
        total += value
    return total

proc main()
    const result: i32 = sum_range(5)
    println(result)
```

## IntelliSense and semantic behavior

The packaged TypeScript language server runs in the VS Code extension host and provides the tested editor providers listed in the matrix. Its operation is bounded by document size, request budgets, workspace index limits, module roots, compiler contracts, and source completeness.

- **Completion:** routes supported requests through the persistent native compiler server, which keeps one checked semantic snapshot for each open document revision. The compiler evidence recorded in matrix 1.0.31 is 2.1_01.2026. A changed document still requires a full semantic pass; the extension's one-position <code>--editor-query</code> path is a capability-detected compatibility fallback.
- **Signature help:** presents source declaration signatures for supported procedure calls. The language does not currently have overloaded procedure declarations or generic procedure instantiation.
- **Hover and navigation:** supported cursor requests use the checked snapshot retained by the persistent compiler server and do not rerun analysis for each position. The snapshot covers the root source and loaded module units, not an exhaustive closed-workspace reference graph; bounded extension indexing fills only its documented workspace subset.
- **References and rename:** results are limited by loaded module units and the bounded workspace scan. Incomplete scans, stale snapshots, collisions, unresolved tokens, or ambiguous file mappings can cause edits to be refused.
- **Diagnostics:** delegate to the selected CLI and map structured source spans into VS Code. Unsaved source is checked through a temporary sibling snapshot so relative imports can retain context. If structured diagnostics are unavailable, the extension reports an explicit compatibility problem instead of guessing positions from terminal text.
- **Formatting:** uses the compiler-owned formatter for complete-document requests. Range and on-type requests apply only a diff fully inside the requested lines; the compiler still parses and formats the complete document.
- **Incomplete source:** malformed or partially typed text may use the bounded source index. Results from that fallback are approximate and must not be treated as compiler-resolved facts.
- **Caching and cancellation:** LSP request and index work is bounded and invalidated by document, configuration, and workspace changes. The compiler retains semantic snapshots across cursor requests for a document revision, but still performs a full semantic pass after each document edit; parser and type-checker state are not incrementally reused across revisions.

The server can use an optional external stdio-compatible <code>vitte-lsp</code> through <code>vitte.lsp.path</code>. The native C server has a narrower compiler-backed scope and does not replace every provider in the bundled TypeScript server.

## Project, compiler, and package workflows

**Check, Build, Run, Clean, and compiler-repository Test** invoke workflows supported by the selected Vitte CLI or compiler checkout. Workspace commands require trust and use an argument array rather than a shell command string. Build and Run can depend on LLVM, the host C compiler, linker, system libraries, and target-specific toolchain support.

The extension can generate a project or module scaffold and VS Code task/settings files. The project manifest is still <code>vitte.toml</code>; generated VS Code configuration does not replace or rewrite compiler project metadata.

Vitte package installation, update, and removal are performed by the Vitte CLI. Package source completion and navigation depend on the files being present under project roots or configured <code>vitte.modulePaths</code>. A package archive’s existence in a registry does not guarantee that its sources are indexed by the editor. The VSIX contains no package archives.

### Test Explorer

Test Explorer discovery is conditional. The provider asks the selected CLI for help and activates only when both <code>test --discover</code> and <code>test --run</code> are advertised. Compiler evidence release 2.1_01.2026 provides this contract. Top-level zero-argument <code>test_*()</code> procedures in <code>.vit</code> files directly inside <code>test/</code> or <code>tests/</code> appear as individual cases beneath their source file; files without eligible procedures remain a file-level <code>main</code> case. Assertion locations, coverage, fixtures and parameterized cases are not provided. The compiler repository’s own test workflow remains a separate task.

### Debugging

The extension can launch an external DAP adapter or attach to a DAP server using a VS Code launch configuration. The bundled native adapter uses LLDB and DWARF and requires explicit opt-in on a narrow candidate environment. Set `debugInfo` to `"full"` in a native launch configuration to request `-g` and scalar parameter/local metadata from a compiler that supports it; the default `"lines"` requests `-g1`. Native debugging is not a generally supported cross-platform capability. Use **Vitte: Build** and **Vitte: Run** for ordinary verified compiler workflows.

## Architecture

```mermaid
flowchart LR
    UI[Visual Studio Code editor] <--> EXT[Extension Host<br/>TypeScript extension]
    EXT <-->|JSON-RPC over stdio| LSP[Bundled TypeScript language server]
    EXT -->|CLI processes| CLI[Vitte unified CLI]
    EXT -->|optional stdio LSP| NLSP[External vitte-lsp<br/>narrower provider scope]
    EXT -->|optional DAP| DAP[External adapter or experimental native adapter]
    CLI --> FRONT[Native Vitte frontend]
    FRONT --> LLVM[LLVM backend]
    LLVM --> C[Host C compiler, linker, and system libraries]
    CLI --> PKG[Package manager and configured registry]
    CLI --> FMT[Compiler-owned formatter]
    C --> BIN[Program executable]
```

Text equivalent:

```text
Visual Studio Code
  -> TypeScript extension host
     -> bundled TypeScript language server (JSON-RPC/stdio)
     -> selected Vitte CLI (diagnostics, tasks, package workflow, formatter)
        -> Vitte frontend -> LLVM -> host C compiler and linker -> program
     -> optional external stdio language server (provider scope may be narrower)
     -> optional DAP adapter (external or experimental native backend)
```

The extension bundle does not contain the compiler, LLVM toolchain, host C toolchain, or Vitte package sources. The compiler frontend and backend are external processes selected from the user’s toolchain.

## Commands

Use the Command Palette and search for <code>Vitte</code>. The complete contributed list below is generated from <code>package.json</code>; action availability includes manifest context clauses and current capability limits. The table includes user-facing and diagnostic commands, as well as experimental contributions.

<!-- prettier-ignore-start -->

<!-- BEGIN GENERATED:commands -->
| Command ID | Command Palette title | Description | Availability |
| --- | --- | --- | --- |
| `vitte.showStatusMenu` | Vitte: Status and Project Health | Open the status and project-health menu for the selected workspace folder. | Command Palette; action-specific context may be required. |
| `vitte.projectActions` | Vitte: Project Actions | Open the project action picker for the active Vitte project. | Command Palette; action-specific context may be required. |
| `vitte.selectTarget` | Vitte: Select Build Target | Choose or clear the target forwarded to compiler-backed build tasks. | Command Palette; action-specific context may be required. |
| `vitte.showServerLog` | Vitte: Show Server Log | Open the Vitte Language Server output channel. | Command Palette; action-specific context may be required. |
| `vitte.showServerMetrics` | Vitte: Show Server Metrics | Display request, latency, and resource metrics reported by the language server. | Command Palette; action-specific context may be required. |
| `vitte.showCapabilities` | Vitte: Show Capabilities | Display the versioned feature, compiler, and platform evidence matrix. | Command Palette; action-specific context may be required. |
| `vitte.showCommandMenu` | Vitte: Show Command Menu | Open the curated Vitte command picker. | Command Palette; action-specific context may be required. |
| `vitte.suggestions.loadNextPage` | Vitte: Suggestions Load Next Page | Ask the language server for the next page of completion candidates in the focused editor. | a focused editor |
| `vitte.inline.nextSuggestion` | Vitte: Inline Next Suggestion | Cycle the experimental inline suggestion for the active Vitte source position. | Command Palette; action-specific context may be required. Inline suggestions are opt-in and may be heuristic; they are not compiler-checked. |
| `vitte.inline.nextEdit` | Vitte: Inline Next Edit | Request another experimental inline edit for the active Vitte document. | Command Palette; action-specific context may be required. Inline suggestions are opt-in and may be heuristic; they are not compiler-checked. |
| `vitte.inline.toggle` | Vitte: Inline Toggle | Enable or disable the experimental, potentially heuristic inline suggestion path. | Command Palette; action-specific context may be required. Inline suggestions are opt-in and may be heuristic; they are not compiler-checked. |
| `vitte.suggestions.refreshContext` | Vitte: Suggestions Refresh Context | Refresh local suggestion context for open Vitte documents. | Command Palette; action-specific context may be required. |
| `vitte.suggestions.cloudOptIn` | Vitte: Suggestions Cloud Opt-In | Enable the optional remote suggestion path after explicit user action. | Command Palette; action-specific context may be required. Explicitly enables the optional remote suggestion path; review privacy settings first. |
| `vitte.suggestions.cloudOptOut` | Vitte: Suggestions Cloud Opt-Out (Local-Only) | Disable remote suggestions and force local-only mode. | Command Palette; action-specific context may be required. |
| `editor.action.inlineSuggest.trigger` | Vitte: Trigger Inline Suggestion | Ask VS Code to show an available Vitte inline suggestion. | Command Palette; action-specific context may be required. Inline suggestions are opt-in and may be heuristic; they are not compiler-checked. |
| `vitte.suggestions.resetLearning` | Vitte: Suggestions Reset Learning | Clear locally stored suggestion-learning and ranking state. | an open workspace && `vitte.experimental.commands = true` |
| `vitte.suggestions.exportDiagnostics` | Vitte: Suggestions Export Diagnostics | Export a local JSON snapshot of suggestion settings and diagnostics. | an open workspace && `vitte.experimental.commands = true` |
| `vitte.suggestions.openProfiler` | Vitte: Suggestions Open Profiler | Open the local suggestion request timeline profiler. | an open workspace && `vitte.experimental.commands = true` |
| `vitte.suggestions.showLocalEngineStats` | Vitte: Suggestions Show Local Engine Stats | Show request and cache counters from the optional local suggestion engine. | Command Palette; action-specific context may be required. |
| `vitte.suggestions.profileResources` | Vitte: Suggestions Profile Resources | Show local suggestion pipeline timing and process-memory counters. | Command Palette; action-specific context may be required. |
| `vitte.restartServer` | Vitte: Restart Language Server | Restart the selected language-server process and reinitialize editor services. | Command Palette; action-specific context may be required. |
| `vitte.runAction` | Vitte: Run Action | Open the Vitte action picker and run the selected command. | Command Palette; action-specific context may be required. |
| `vitte.runActionWithArgs` | Vitte: Run Action (Args) | Run a Vitte action with the supplied command arguments. | Command Palette; action-specific context may be required. |
| `vitte.debug.runFile` | Vitte Debug: Run File | Launch the active Vitte file through a configured or experimental DAP adapter. | Command Palette; action-specific context may be required. Requires a configured external DAP adapter or explicit experimental native-backend opt-in; native DAP is not a supported cross-platform claim. |
| `vitte.debug.attachServer` | Vitte Debug: Attach | Attach the Vitte debug configuration to a DAP server. | Command Palette; action-specific context may be required. Requires a configured external DAP adapter or explicit experimental native-backend opt-in; native DAP is not a supported cross-platform claim. |
| `vitte.formatDocument` | Vitte: Format Document | Format the complete active Vitte document through the compiler-owned formatter. | Command Palette; action-specific context may be required. |
| `vitte.organizeImports` | Vitte: Organize Imports | Request compiler-backed unused-import removal and safe import sorting when metadata is available. | Command Palette; action-specific context may be required. Requires a successful compiler snapshot; only compiler-reported unused imports and unambiguous groups are eligible, with no reverse-import workspace scan. |
| `vitte.fixAll` | Vitte: Fix All Safe Diagnostics | Apply compatible, non-overlapping safe fixes returned by registered code-action providers. | Command Palette; action-specific context may be required. Combines safe non-overlapping edits from registered providers; it is not a general compiler Fix All. |
| `vitte.renameSymbol` | Vitte: Rename Symbol | Preview and apply a source rename when the provider can validate the affected references. | Command Palette; action-specific context may be required. |
| `vitte.diagnostics.refresh` | Vitte: Refresh Diagnostics | Open VS Code's built-in Problems panel and refresh Vitte diagnostic navigation. | an open workspace |
| `vitte.diagnostics.refreshHelpCache` | Vitte: Refresh Diagnostic Help Cache | Clear cached diagnostic explanations and request them again when needed. | an open workspace |
| `vitte.diagnostics.exportSnapshot` | Vitte: Export Diagnostics Snapshot | Export a local JSON snapshot of workspace diagnostics and their summaries. | an open workspace |
| `vitte.diagnostics.exportExplainBundle` | Vitte: Export Diagnostics Explain Bundle | Export diagnostic explanation data for local troubleshooting. | an open workspace |
| `vitte.diagnostics.open` | Vitte: Open Diagnostic | Open the source location associated with a selected diagnostic. | Command Palette; action-specific context may be required. |
| `vitte.diagnostics.explain` | Vitte: Explain This Diagnostic | Explain the selected diagnostic using compiler help when available and local help otherwise. | Command Palette; action-specific context may be required. |
| `vitte.diagnostics.copyExplainCommand` | Vitte: Copy Explain Command | Copy the CLI command for explaining a selected diagnostic code. | Command Palette; action-specific context may be required. |
| `vitte.diagnostics.openDoc` | Vitte: Open Diagnostics Doc | Open the documentation target associated with a diagnostic. | Command Palette; action-specific context may be required. |
| `vitte.diagnostics.goToFirstErrorInFile` | Vitte: Go To First Error In File | Move the active editor to its first error diagnostic. | a focused editor |
| `vitte.openPlayground` | Vitte: Open Playground | Open the extension’s local Vitte playground webview. | an open workspace |
| `vitte.debugActivationStatus` | Vitte: Debug Activation Status | Show extension and language-server activation details for troubleshooting. | Command Palette; action-specific context may be required. |
| `vitte.detectToolchain` | Vitte: Detect Toolchain | Discover compiler, formatter, and language-server executables for the active workspace folder. | an open workspace |
| `vitte.detectProject` | Vitte: Detect Project | Report the selected project root and nearest recognized Vitte manifest. | Command Palette; action-specific context may be required. |
| `vitte.bench` | Vitte: Run Benchmarks | Run the Vitte compiler benchmark command supported by the selected CLI. | an open workspace |
| `vitte.check` | Vitte: Check | Check the active Vitte source or selected project with the configured compiler CLI. | Command Palette; action-specific context may be required. |
| `vitte.build` | Vitte: Build | Build the active Vitte source or selected project with the configured compiler CLI. | an open workspace |
| `vitte.clean` | Vitte: Clean | Ask the Vitte CLI to remove build outputs recorded by the current project. | an open workspace |
| `vitte.run` | Vitte: Run | Build and run the selected Vitte source or project entry point. | an open workspace |
| `vitte.test` | Vitte: Test (compiler repository only) | Run compiler-repository tests when the selected compiler checkout exposes a supported Make test target. | an open workspace Compiler checkout only; requires an available repository Make test target. |
| `vitte.testCurrent` | Vitte: Test Current File | Request Test Explorer execution for the current source file when the selected CLI exposes structured test discovery. | an open workspace Requires a trusted workspace and a CLI that advertises both `test --discover` and `test --run`; zero-argument test_* procedures appear as separate cases, with file-level main cases as fallback. |
| `vitte.switchProfile` | Vitte: Switch Build Profile | Select a build profile for compiler-repository Make tasks. | an open workspace |
| `vitte.toggleIncremental` | Vitte: Toggle Incremental Build | Toggle the incremental-build option used by workflows that support it. | an open workspace |
| `vitte.refreshTests` | Vitte: Refresh Tests | Refresh conditional Test Explorer discovery for the selected workspace. | an open workspace Requires a trusted workspace and a CLI that advertises both `test --discover` and `test --run`; zero-argument test_* procedures appear as separate cases, with file-level main cases as fallback. |
| `vitte.runTests` | Vitte: Run All Tests in Test Explorer | Run discovered Test Explorer items when the selected CLI exposes structured test execution. | an open workspace Requires a trusted workspace and a CLI that advertises both `test --discover` and `test --run`; zero-argument test_* procedures appear as separate cases, with file-level main cases as fallback. |
| `vitte.quickActions` | Vitte: Quick | Open the configurable Quick Actions picker. | an open workspace |
| `vitte.quickActions.exportStats` | Vitte: Quick Export | Export local Quick Actions usage and configuration statistics. | an open workspace |
| `vitte.telemetry.toggle` | Vitte: Toggle Telemetry | Enable or disable optional local telemetry. | an open workspace |
| `vitte.metrics.reset` | Vitte: Reset Metrics | Reset extension-local metrics counters. | Command Palette; action-specific context may be required. |
| `vitte.pingServer` | Vitte: Ping Server | Send a health request to the active language server. | Command Palette; action-specific context may be required. |
| `vitte.offline.copyReport` | Vitte: Copy Offline Report | Copy the sanitized offline status report to the clipboard. | Command Palette; action-specific context may be required. |
| `vitte.offline.explain` | Vitte: Explain Offline | Explain why language-server services are offline and show recovery actions. | Command Palette; action-specific context may be required. |
| `vitte.goOffline` | Vitte: Go Offline | Stop language-server startup and switch the extension to offline mode. | Command Palette; action-specific context may be required. |
| `vitte.projectAssistant` | Vitte: Project Assistant | Open the project assistant for compiler and workspace setup actions. | an open workspace |
| `vitte.newProject` | Vitte: New Project | Scaffold a Vitte project with a compiler-supported manifest and starter source. | an open workspace |
| `vitte.newModule` | Vitte: New Module | Create a Vitte module scaffold in the selected workspace. | an open workspace |
| `vitte.newPackage` | Vitte: New Package | Create a Vitte package scaffold in the selected workspace. | an open workspace |
| `vitte.generateWorkspaceConfig` | Vitte: Generate VS Code Config | Generate VS Code workspace settings and tasks without replacing the Vitte project manifest. | an open workspace |
| `vitte.doctor` | Vitte: Doctor | Inspect local toolchain and project setup and report actionable checks. | an open workspace |
| `vitte.benchExtensionCi` | Vitte: Bench Extension CI | Measure extension-host completion, hover, definition, activation, and memory for a local fixture or open document. | an open workspace && `vitte.experimental.commands = true` |
| `vitte.doctor.runTool` | Vitte: Doctor Run Tool | Run a selected configured Vitte diagnostic tool. | Command Palette; action-specific context may be required. |
| `vitte.exportPerfSession` | Vitte: Export Perf Session | Export a local extension performance report for inspection. | an open workspace && `vitte.experimental.commands = true` |
| `vitte.observability.export` | Vitte: Export Observability Session | Export local extension lifecycle, diagnostics, and language-server observability data. | an open workspace && `vitte.experimental.commands = true` |
| `vitte.enterprise.strict.apply` | Vitte: Apply Enterprise Strict Mode | Apply the optional enterprise strict-mode settings to the current workspace. | an open workspace && `vitte.experimental.commands = true` |
| `vitte.enterprise.publishGate` | Vitte: Check Enterprise Publish Gate | Run the local enterprise publication policy checks. | an open workspace && `vitte.experimental.commands = true` |
| `vitte.perf.baseline.update` | Vitte: Perf Baseline Update | Update the configured local extension performance baseline. | an open workspace && `vitte.experimental.commands = true` |
| `vitte.perf.baseline.check` | Vitte: Perf Baseline Check | Compare local extension performance data with the configured baseline. | an open workspace && `vitte.experimental.commands = true` |
| `vitte.exportSarif` | Vitte: Export SARIF | Export available workspace diagnostics in SARIF format. | an open workspace && `vitte.experimental.commands = true` |
| `vitte.exportWorkspaceState` | Vitte: Export Workspace State | Export a workspace-state report for local review; inspect paths and settings before sharing. | an open workspace && `vitte.experimental.commands = true` |
| `vitte.doctor.plugin` | Vitte: Doctor Plugin | Run a selected plugin-style security, license, or freshness check; these checks are not a substitute for dedicated audits. | an open workspace && `vitte.experimental.commands = true` |
| `vitte.refactor.recipe` | Vitte: Refactor Recipe | Write a dry-run estimate for a selected refactoring recipe; this command does not apply the refactor. | an open workspace && `vitte.experimental.commands = true` |
| `vitte.teamProfile.apply` | Vitte: Apply Team Profile | Apply one of the extension’s workspace configuration profiles. | an open workspace && `vitte.experimental.commands = true` |
| `vitte.migration.assistant` | Vitte: Migration Assistant | Run the migration workflow that generates workspace configuration and applies selected setup profiles. | an open workspace && `vitte.experimental.commands = true` |
| `vitte.canary.toggle` | Vitte: Toggle Canary Channel | Toggle the extension’s local stable/canary behavior setting; this does not install a different release. | an open workspace && `vitte.experimental.commands = true` |
| `vitte.crashForensics.bundle` | Vitte: Crash Forensics Bundle | Create a local diagnostic bundle for crash investigation; review it for source and path data before sharing. | an open workspace && `vitte.experimental.commands = true` |
| `vitte.selectRuntime` | Vitte: Select Compiler | Select the Vitte compiler executable for the active workspace folder. | Command Palette; action-specific context may be required. |
| `vitte.clearRuntimeCache` | Vitte: Clear Toolchain Cache | Clear cached Vitte toolchain discovery results. | Command Palette; action-specific context may be required. |
| `vitte.openInstallationGuide` | Vitte: Installation Guide | Choose the installation guide for this host or select an already installed Vitte compiler. | Command Palette; action-specific context may be required. |
| `vitte.searchOnlineDocs` | Vitte: Search Online Docs | Search and open the official online Vitte installation guides. | Command Palette; action-specific context may be required. |
| `vitte.searchOfflineDocs` | Vitte: Search Offline Docs | Search the versioned installation guides bundled with the extension for offline use. | Command Palette; action-specific context may be required. |
| `vitte.project.refresh` | Vitte: Refresh Project | Refresh the native Project tree after workspace files or toolchain settings change. | the Vitte Project view |
| `vitte.project.open` | Vitte: Project | Open the native Vitte Project tree with server/compiler status and lazy source browsing. | an open workspace |
<!-- END GENERATED:commands -->

<!-- prettier-ignore-end -->

## Settings

Every contributed <code>vitte.\*</code> configuration property is listed below from the extension manifest. Array and object types include a compact schema summary where the manifest provides one. Workspace/resource scopes are shown because compiler and project settings are folder-specific in multi-root workspaces.

Example settings for a non-standard CLI location and an additional source-module root:

```json
{
  "vitte.compiler.path": "/opt/vitte/bin/vitte",
  "vitte.modulePaths": ["./modules"]
}
```

<!-- prettier-ignore-start -->

<!-- BEGIN GENERATED:settings -->
| Setting | Type and constraints | Default | Description and scope |
| --- | --- | --- | --- |
| `vitte.trace.server` | string (values "off", "messages", "verbose") | `"off"` | Trace Vitte LSP messages in the dedicated Vitte Language Server Output channel. Verbose mode can include editor document content. Scope: resource. |
| `vitte.serverPath` | string | `""` | Legacy custom Node.js language-server module (.js/.cjs/.mjs), higher precedence than vitte.lsp.path. It must report serverInfo.version compatible with this extension. Scope: resource. |
| `vitte.server.offline` | boolean | `false` | Do not start the language server (offline mode). The bundled server and extension can still be used without network access after installation. Scope: resource. |
| `vitte.server.offlinePermanent` | boolean | `false` | Force offline mode permanently (no auto-retry). Scope: resource. |
| `vitte.server.offlineMuteBanner` | boolean | `false` | Mute the offline banner notification. Scope: resource. |
| `vitte.server.autoRetry` | boolean | `true` | Automatically retry starting the server when offline. Scope: resource. |
| `vitte.server.autoRetryBaseMs` | number (10000..300000) | `60000` | Base delay (ms) before retrying server start when offline. Scope: resource. |
| `vitte.server.autoRetryMaxMs` | number (60000..900000) | `300000` | Max delay (ms) for retry backoff when offline. Scope: resource. |
| `vitte.requestTimeoutMs` | number (100..5000) | `800` | Timeout (ms) for LSP requests (completion, hover, etc.). Scope: resource. |
| `vitte.requestMaxConcurrent` | number (1..32) | `4` | Max concurrent LSP requests before backpressure. Scope: resource. |
| `vitte.requestTimeouts.completion` | number (50..5000) | `400` | Timeout (ms) for completion. Scope: resource. |
| `vitte.requestTimeouts.signatureHelp` | number (50..5000) | `400` | Timeout (ms) for signature help. Scope: resource. |
| `vitte.requestTimeouts.hover` | number (50..5000) | `300` | Timeout (ms) for hover. Scope: resource. |
| `vitte.requestTimeouts.definition` | number (50..5000) | `600` | Timeout (ms) for definition. Scope: resource. |
| `vitte.requestTimeouts.references` | number (50..60000) | `10000` | Timeout (ms) for references. Scope: resource. |
| `vitte.requestTimeouts.rename` | number (50..60000) | `15000` | Timeout (ms) for rename. Scope: resource. |
| `vitte.workspaceScan.maxFiles` | number (64..100000) | `100000` | Maximum source files kept in the progressive workspace inventory. Source loading still obeys per-file, total-byte and elapsed-time limits. Scope: resource. |
| `vitte.workspaceScan.maxFileSizeMB` | number (1..256) | `8` | Maximum size in MiB for one Vitte source file in a workspace scan. Scope: resource. |
| `vitte.workspaceScan.maxTotalSizeMB` | number (16..8192) | `256` | Maximum total source size in MiB for one workspace scan. Scope: resource. |
| `vitte.workspaceScan.maxDurationMs` | number (500..60000) | `10000` | Maximum elapsed time in milliseconds for workspace indexing and rename scans. Scope: resource. |
| `vitte.workspaceScan.maxDirectories` | number (256..250000) | `250000` | Maximum directories kept in the progressive workspace inventory; indexing continues in background batches and reports when this cap makes results partial. Scope: resource. |
| `vitte.requestTimeouts.documentSymbols` | number (50..5000) | `600` | Timeout (ms) for document symbols. Scope: resource. |
| `vitte.requestTimeouts.workspaceSymbols` | number (50..5000) | `2500` | Timeout (ms) for workspace symbols. Scope: resource. |
| `vitte.requestTimeouts.semanticTokens` | number (50..5000) | `800` | Timeout (ms) for semantic tokens. Scope: resource. |
| `vitte.indexerMaxRssMB` | number (256..8192) | `1024` | Max RSS memory (MB) before skipping index updates. Scope: resource. |
| `vitte.indexerCacheEnabled` | boolean | `true` | Persist index cache to speed up restarts. Scope: resource. |
| `vitte.traceSampleRate` | number (0..1) | `0.01` | Sampling rate for verbose trace metrics. Scope: resource. |
| `vitte.enterprise.strict` | boolean | `false` | Enable global enterprise strict mode and quality gates. Scope: resource. |
| `vitte.channel` | string (values "stable", "canary") | `"stable"` | Release channel for extension behavior. Scope: resource. |
| `vitte.reliability.maxRestartAttempts` | number (1..20) | `3` | Maximum automatic restart attempts in reliability guard. Scope: resource. |
| `vitte.reliability.cooldownMs` | number (10000..1800000) | `120000` | Cooldown window for restart attempts. Scope: resource. |
| `vitte.reliability.baseRetryMs` | number (1000..600000) | `30000` | Base retry delay for reliability guard. Scope: resource. |
| `vitte.reliability.maxRetryMs` | number (5000..3600000) | `300000` | Maximum retry delay for reliability guard. Scope: resource. |
| `vitte.semanticBudget.completionP95Ms` | number (10..10000) | `900` | Semantic diagnostics budget for completion p95. Scope: resource. |
| `vitte.semanticBudget.hoverP95Ms` | number (10..10000) | `600` | Semantic diagnostics budget for hover p95. Scope: resource. |
| `vitte.semanticBudget.renameP95Ms` | number (10..20000) | `1200` | Semantic diagnostics budget for rename p95. Scope: resource. |
| `vitte.semanticBudget.referencesP95Ms` | number (10..20000) | `1200` | Semantic diagnostics budget for references p95. Scope: resource. |
| `vitte.policy.path` | string | `"vitte.policy.json"` | Path to policy-as-code file used by enterprise checks. Scope: resource. |
| `vitte.features.completion` | boolean | `true` | Enable completion provider. Scope: resource. |
| `vitte.completion.enabledInComments` | boolean | `false` | Enable completion suggestions when cursor is in a comment. Scope: resource. |
| `vitte.completion.enabledInStrings` | boolean | `false` | Enable completion suggestions when cursor is in a string literal. Scope: resource. |
| `vitte.completion.includeSnippets` | boolean | `true` | Include snippet completions in completion results. Scope: resource. |
| `vitte.completion.workspaceSymbols` | boolean | `true` | Include multi-file workspace symbols in completion results. Scope: resource. |
| `vitte.completion.maxItems` | number (16..1000) | `200` | Maximum number of completion items returned per request. Scope: resource. |
| `vitte.suggestions.adaptiveRanking` | boolean | `true` | Enable adaptive completion ranking based on prefix/context/usage. Scope: resource. |
| `vitte.suggestions.dynamicBudget` | boolean | `true` | Enable dynamic top-N completion budget according to latency/load. Scope: resource. |
| `vitte.suggestions.showExplainLabels` | boolean | `true` | Append short why-labels to completion details. Scope: resource. |
| `vitte.suggestions.showMatchHighlights` | boolean | `true` | Append compact match hints (prefix/contains/fuzzy positions) to completion details. Scope: resource. |
| `vitte.suggestions.rankingVariant` | string (values "default", "prefix_heavy", "scope_heavy") | `"default"` | Primary ranking variant profile. Scope: resource. |
| `vitte.suggestions.shadowRankingEnabled` | boolean | `false` | Run a shadow ranking profile in background for A/B comparison metrics (no UX impact). Scope: resource. |
| `vitte.suggestions.shadowRankingVariant` | string (values "default", "prefix_heavy", "scope_heavy") | `"scope_heavy"` | Variant used by shadow ranking A/B metrics. Scope: resource. |
| `vitte.suggestions.churnPenaltyEnabled` | boolean | `true` | Penalize suggestions that move too much between consecutive refreshes for the same request. Scope: resource. |
| `vitte.suggestions.churnPenaltyWeight` | number (0..4) | `1` | Weight applied to churn penalty during ranking. Scope: resource. |
| `vitte.suggestions.typeBudgetEnabled` | boolean | `true` | Apply per-kind budget for completion list (function/variable/snippet). Scope: resource. |
| `vitte.suggestions.functionBudgetRatio` | number (0..1) | `0.45` | Target ratio of function/method suggestions in final completion list. Scope: resource. |
| `vitte.suggestions.variableBudgetRatio` | number (0..1) | `0.35` | Target ratio of variable/field/property suggestions in final completion list. Scope: resource. |
| `vitte.suggestions.snippetBudgetRatio` | number (0..1) | `0.15` | Target ratio of snippet suggestions in final completion list. Scope: resource. |
| `vitte.suggestions.topN` | number (5..200) | `50` | Target number of completion suggestions when system is healthy. Scope: resource. |
| `vitte.suggestions.minN` | number (5..200) | `20` | Minimum completion suggestion budget under degraded latency/load. Scope: resource. |
| `vitte.suggestions.maxN` | number (5..300) | `80` | Maximum completion suggestion cap. Scope: resource. |
| `vitte.suggestions.slowMs` | number (20..5000) | `180` | Latency threshold (ms) considered slow for dynamic suggestion budgeting. Scope: resource. |
| `vitte.suggestions.rankingDeadlineMs` | number (3..120) | `25` | CPU deadline (ms) for completion ranking pass; beyond this the ranker falls back to neutral ordering. Scope: resource. |
| `vitte.suggestions.streaming` | boolean | `true` | Enable time-bounded language-server completion; only language-server results are displayed. Scope: resource. |
| `vitte.suggestions.streamingFirstPaintMs` | number (10..2000) | `75` | Wait budget (ms) before reporting an LSP timeout; local or cached candidates are not substituted. Scope: resource. |
| `vitte.suggestions.streamingAutoRefresh` | boolean | `true` | Auto refresh suggest widget when background LSP completion arrives. Scope: resource. |
| `vitte.suggestions.autoRefreshDebounceMinMs` | number (40..500) | `80` | Minimum debounce (ms) before triggering auto-refresh of suggest widget. Scope: resource. |
| `vitte.suggestions.autoRefreshDebounceMaxMs` | number (40..1000) | `260` | Maximum adaptive debounce (ms) based on typing speed before auto-refresh. Scope: resource. |
| `vitte.suggestions.lspHardTimeoutMs` | number (50..1000) | `120` | Hard timeout (ms) for a language-server completion response before an explicit timeout warning is shown. Scope: resource. |
| `vitte.suggestions.lintGuard` | boolean | `true` | When the current line has diagnostics errors, filter risky completion entries (snippet/multiline/non-prefix). Scope: resource. |
| `vitte.suggestions.diagnosticContextFilterEnabled` | boolean | `true` | Filter suggestions using diagnostic message context on the current line. Scope: resource. |
| `vitte.suggestions.diagnosticContextMinTokenLen` | number (2..12) | `4` | Minimum token length extracted from diagnostics for context-based suggestion filtering. Scope: resource. |
| `vitte.suggestions.securityGuardEnabled` | boolean | `true` | Enable security guard filtering for risky completion patterns. Scope: resource. |
| `vitte.suggestions.securityBlockedPatterns` | array<string> | `["eval\\s*\\(","exec\\s*\\(","rm\\s+-rf","curl\\s+.+\\\|\\s*sh","password\\s*="]` | Regex patterns (case-insensitive) blocked by the completion security guard. Scope: resource. |
| `vitte.suggestions.workspaceWhitelistPatterns` | array<string> | `[]` | If non-empty, only suggestions matching at least one regex pattern (case-insensitive) are kept. Scope: resource. |
| `vitte.suggestions.workspaceBlacklistPatterns` | array<string> | `[]` | Suggestions matching any of these regex patterns (case-insensitive) are removed. Scope: resource. |
| `vitte.suggestions.intentMode` | string (values "auto", "code", "test", "refactor", "docs", "terminal") | `"auto"` | Suggestion intent mode used to reweight completion ranking. Scope: resource. |
| `vitte.suggestions.stickyTopEnabled` | boolean | `true` | Boost recently accepted suggestions for the current document near the top of the list. Scope: resource. |
| `vitte.suggestions.stickyTopCount` | number (1..32) | `8` | Number of recently accepted labels (per document) considered for sticky-top boosting. Scope: resource. |
| `vitte.suggestions.pagination` | boolean | `true` | Enable paged completion budgeting with progressive load on repeated invoke. Scope: resource. |
| `vitte.suggestions.pageSize` | number (5..200) | `20` | Number of completion items returned per page. Scope: resource. |
| `vitte.suggestions.maxPages` | number (1..10) | `5` | Maximum page escalation for the same completion request key. Scope: resource. |
| `vitte.suggestions.pageResetMs` | number (500..30000) | `5000` | Reset paging state when repeated invoke happens after this delay (ms). Scope: resource. |
| `vitte.suggestions.ghostTextTop1Stable` | boolean | `false` | Experimental: enable inline suggestions from heuristic templates and optional local/AI engines. Disabled by default; candidates are not compiler-checked. Scope: resource. |
| `vitte.suggestions.ghostTextStableThreshold` | number (1..8) | `2` | Number of consecutive stable top-1 observations before ghost text is shown. Scope: resource. |
| `vitte.suggestions.ghostTextMaxAgeMs` | number (200..10000) | `2500` | Maximum age (ms) of a stable top-1 candidate kept for ghost text preview. Scope: resource. |
| `vitte.suggestions.inlineCacheTtlMs` | number (50..1000) | `150` | Inline completion cache TTL (ms). Target hot-path latency under 150ms. Scope: resource. |
| `vitte.suggestions.localEngine.enabled` | boolean | `false` | Experimental: enable local n-gram/pattern inline suggestions. Disabled by default because candidates are not compiler-resolved. Scope: resource. |
| `vitte.suggestions.localEngine.maxFiles` | number (50..50000) | `6000` | Maximum number of workspace source files indexed by the local inline engine. Scope: resource. |
| `vitte.suggestions.localEngine.maxFileSizeKB` | number (16..8192) | `256` | Per-file size cap (KB) for local inline indexing. Scope: resource. |
| `vitte.suggestions.localEngine.reindexDebounceMs` | number (25..3000) | `120` | Debounce delay (ms) for incremental local index updates while typing. Scope: resource. |
| `vitte.suggestions.localEngine.inlineTopK` | number (1..24) | `8` | Maximum number of local engine inline candidates evaluated per cursor request. Scope: resource. |
| `vitte.suggestions.localEngine.persistIndex` | boolean | `true` | Persist local inline index to disk and reload it on startup. Scope: resource. |
| `vitte.suggestions.localEngine.expectedValueHints` | boolean | `true` | Enable expected-value inline hints (bool/string/number/enum-like) from local context. Scope: resource. |
| `vitte.suggestions.localEngine.errorRecoveryHints` | boolean | `true` | Enable recovery inline hints for incomplete code (missing ), ], }). Scope: resource. |
| `vitte.suggestions.localEngine.multilineEnabled` | boolean | `true` | Enable multi-line inline generation from local beam search + learned block patterns. Scope: resource. |
| `vitte.suggestions.localEngine.beamWidth` | number (2..16) | `6` | Beam width for local token generation (higher = richer but slower). Scope: resource. |
| `vitte.suggestions.localEngine.maxGeneratedTokens` | number (4..64) | `24` | Maximum generated tokens for local multi-line continuations. Scope: resource. |
| `vitte.suggestions.localEngine.apiChainHints` | boolean | `true` | Enable learned API chain continuations (e.g., .map().filter().collect()) from repo usage. Scope: resource. |
| `vitte.suggestions.localEngine.adaptiveLearning` | boolean | `true` | Enable persistent local reranking from accepted inline suggestions by context. Scope: resource. |
| `vitte.suggestions.localEngine.contextClassifierEnabled` | boolean | `true` | Enable local context classifier (declaration/call/member/guard/return/test) for strategy-specific ranking. Scope: resource. |
| `vitte.suggestions.localEngine.fastCacheEnabled` | boolean | `true` | Enable ultra-fast local LRU cache for hot inline contexts. Scope: resource. |
| `vitte.suggestions.localEngine.fastCacheSize` | number (32..4096) | `512` | LRU entry count for local inline hot-context cache. Scope: resource. |
| `vitte.suggestions.localEngine.fastCacheTtlMs` | number (20..5000) | `400` | TTL in milliseconds for local inline hot-context cache entries. Scope: resource. |
| `vitte.suggestions.aiPipeline.enabled` | boolean | `false` | Enable advanced inline AI pipeline (RAG context + reranking + anti-hallucination) with local fallback. Scope: resource. |
| `vitte.suggestions.aiPipeline.backendEnabled` | boolean | `false` | Enable dedicated LLM backend calls for inline suggestions. Scope: resource. |
| `vitte.suggestions.aiPipeline.backendUrl` | string | `""` | Dedicated LLM endpoint URL for inline completion candidates. Scope: resource. |
| `vitte.suggestions.aiPipeline.backendTimeoutMs` | number (100..10000) | `800` | Timeout budget (ms) for dedicated LLM backend inline calls. Scope: resource. |
| `vitte.suggestions.aiPipeline.ragTopK` | number (1..24) | `6` | Top-k local repository chunks selected for prompt context (RAG). Scope: resource. |
| `vitte.suggestions.aiPipeline.maxCandidates` | number (1..16) | `6` | Maximum inline candidates kept after dedupe + scoring. Scope: resource. |
| `vitte.suggestions.aiPipeline.antiHallucination` | boolean | `true` | Apply anti-hallucination filtering (prefer known repository symbols). Scope: resource. |
| `vitte.suggestions.aiPipeline.allowUnknownSymbols` | boolean | `false` | Allow candidates containing unknown identifiers when anti-hallucination is enabled. Scope: resource. |
| `vitte.suggestions.aiPipeline.styleMode` | string (values "project", "user") | `"project"` | Style adaptation basis for AI pipeline ranking. Scope: resource. |
| `vitte.suggestions.aiPipeline.userMode` | string (values "aggressive", "balanced", "conservative") | `"balanced"` | Per-user suggestion behavior profile. Scope: resource. |
| `vitte.suggestions.aiPipeline.privacyStrict` | boolean | `true` | Strict privacy mode: backend usage requires explicit allowlist match. Scope: resource. |
| `vitte.suggestions.aiPipeline.backendAllowlist` | array<string> | `[]` | Allowed backend hostnames/domains when privacyStrict is enabled. Scope: resource. |
| `vitte.suggestions.aiPipeline.redactSecrets` | boolean | `true` | Redact likely secrets/tokens before sending context to backend. Scope: resource. |
| `vitte.suggestions.aiPipeline.trustedWorkspaceOnly` | boolean | `true` | Allow backend inline requests only in trusted VS Code workspaces. Scope: resource. |
| `vitte.suggestions.aiPipeline.cloudOptIn` | boolean | `false` | Explicit consent to send code context to cloud backend. Scope: application. |
| `vitte.suggestions.aiPipeline.localOnly` | boolean | `true` | Force local-only suggestions (disables remote backend calls). Scope: resource. |
| `vitte.suggestions.aiPipeline.dataRetentionDays` | number (0..3650) | `0` | Declared data retention policy sent to backend (days). 0 = no retention requested. Scope: resource. |
| `vitte.suggestions.aiPipeline.allowExternalTraining` | boolean | `false` | Declare whether backend may use prompts/snippets for external model training. Scope: application. |
| `vitte.suggestions.aiPipeline.useWorkerIndexing` | boolean | `true` | Use dedicated worker thread for AI pipeline chunk parsing/indexing. Scope: resource. |
| `vitte.suggestions.aiPipeline.promptCacheEnabled` | boolean | `true` | Enable prompt/RAG chunk cache for repeated nearby contexts. Scope: resource. |
| `vitte.suggestions.aiPipeline.promptCacheTtlMs` | number (20..5000) | `400` | Prompt cache TTL (ms) for AI pipeline context retrieval. Scope: resource. |
| `vitte.suggestions.aiPipeline.promptCacheSize` | number (16..4096) | `512` | Prompt cache size for AI pipeline hot contexts. Scope: resource. |
| `vitte.suggestions.granularity` | string (values "classic_only", "inline_only", "hybrid") | `"hybrid"` | Suggestions mode granularity: classic completions only, inline only, or hybrid. Scope: resource. |
| `vitte.features.hover` | boolean | `true` | Enable hover provider. Scope: resource. |
| `vitte.features.signatureHelp` | boolean | `true` | Enable procedure signature help while entering arguments. Scope: resource. |
| `vitte.features.definition` | boolean | `true` | Enable local and explicit-import source navigation to definitions. Scope: resource. |
| `vitte.features.declaration` | boolean | `true` | Enable source declaration navigation for local and explicitly imported symbols. Scope: resource. |
| `vitte.features.typeDefinition` | boolean | `true` | Enable source-based type definition navigation for annotated and simply inferred types. Scope: resource. |
| `vitte.features.implementation` | boolean | `true` | Enable navigation to source trait implementations. Scope: resource. |
| `vitte.features.references` | boolean | `true` | Enable references provider. Scope: resource. |
| `vitte.features.rename` | boolean | `true` | Enable rename provider. Scope: resource. |
| `vitte.features.documentSymbols` | boolean | `true` | Enable document symbols. Scope: resource. |
| `vitte.features.workspaceSymbols` | boolean | `true` | Search declarations in open documents and a bounded scan of Vitte files under workspace, project and configured module roots. Scope: resource. |
| `vitte.features.semanticTokens` | boolean | `true` | Enable semantic tokens. Scope: resource. |
| `vitte.features.lint` | boolean | `true` | Enable lint diagnostics. Scope: resource. |
| `vitte.features.inlayHints` | boolean | `true` | Show tested source-derived inlay hints for simple literal types and uniquely resolved call parameters. This feature does not query compiler inference. Scope: resource. |
| `vitte.requestTimeouts.inlayHints` | number (50..5000) | `600` | Timeout (ms) for inlay hints. Scope: resource. |
| `vitte.inlayHints.parameterHints` | boolean | `true` | Show parameter inlay hints. Scope: resource. |
| `vitte.inlayHints.typeHints` | boolean | `true` | Show inferred type inlay hints. Scope: resource. |
| `vitte.inlayHints.returnHints` | boolean | `false` | Reserved; return hints are unavailable until the compiler exposes reliable inferred return types. Scope: resource. |
| `vitte.inlayHints.aliasHints` | boolean | `false` | Reserved; import alias hints are unavailable until project module aliases can be resolved without guessing. Scope: resource. |
| `vitte.diagnosticsBudget.maxLatencyMs` | number (50..10000) | `900` | Workspace diagnostics latency budget (ms). Scope: resource. |
| `vitte.diagnosticsBudget.maxMemoryMb` | number (128..8192) | `1024` | Workspace diagnostics memory budget (MB). Scope: resource. |
| `vitte.diagnosticsBudget.dynamicThrottleFactor` | number (1..8) | `1.5` | Dynamic throttle multiplier when budget is exceeded. Scope: resource. |
| `vitte.diagnostics.helpSource` | string (values "auto", "vitte", "local") | `"auto"` | Source for diagnostic help text: auto prefers vitte --explain with local fallback, vitte uses only vitte --explain, local uses built-in help. Scope: resource. |
| `vitte.diagnostics.explainTimeoutMs` | number (100..5000) | `450` | Timeout in milliseconds for external diagnostic help resolution via vitte --explain. Scope: resource. |
| `vitte.syntax.liveDiagnostics` | boolean | `true` | Run structured diagnostics from the selected Vitte CLI against the current saved or unsaved source buffer. Scope: resource. |
| `vitte.syntax.liveDiagnosticsDelayMs` | number (60..2000) | `120` | Base debounce delay for live syntax diagnostics (adaptive: can rise to 300ms during fast typing). Scope: resource. |
| `vitte.syntax.liveDiagnosticsOnSaveOnly` | boolean | `false` | Only refresh compiler diagnostics after save instead of checking the current unsaved source snapshot while typing. Scope: resource. |
| `vitte.syntax.firstErrorMode` | string (values "line", "file") | `"line"` | Limit parser error noise by keeping either the first error per line or only the first error per file. Scope: resource. |
| `vitte.syntax.maxDiagnosticsPerFile` | number (1..2000) | `200` | Maximum number of live syntax diagnostics to keep per file. Scope: resource. |
| `vitte.syntax.maxLiveFileLines` | number (100..200000) | `5000` | Disable live syntax diagnostics for files larger than this number of lines. Scope: resource. |
| `vitte.debug.program` | string | `""` | Optional path to an external Vitte-compatible DAP adapter executable. The bundled native backend requires vitte.debug.nativeBackend=true on its Linux x86_64 / Ubuntu 24.04 platform candidate. Scope: resource. |
| `vitte.debug.nativeBackend` | boolean | `false` | Explicitly opt into an experimental, platform-limited native DAP workflow. This path is not a supported debugging claim; use Vitte: Build and Vitte: Run for verified workflows. Scope: resource. |
| `vitte.debug.adapterArgs` | array<string> | `[]` | Arguments passed to the configured DAP adapter executable. Scope: resource. |
| `vitte.debug.adapterTransport` | string (values "stdio", "tcp") | `"stdio"` | Default launch transport for the DAP adapter. Attach configurations always use TCP. Scope: resource. |
| `vitte.toolchain.root` | string | `""` | Explicit Vitte toolchain prefix containing bin/vitte. Precedence follows vitte.compiler.path and precedes project-local, environment and PATH discovery. Scope: resource. |
| `vitte.toolchainPath` | string | `""` | (Legacy) Deprecated fallback for the toolchain root. Scope: resource. |
| `vitte.runtime.path` | string | `""` | Legacy alias for the DAP adapter executable path (alternative to debug.program). Scope: resource. |
| `vitte.lsp.path` | string | `""` | Optional external Vitte language-server executable. Set this to vitte-lsp to use the native C server for compiler diagnostics; it must support stdio LSP. Empty uses the packaged TypeScript server. Scope: resource. |
| `vitte.compiler.path` | string | `""` | Explicit Vitte compiler executable. Relative paths resolve from the workspace. Precedence: this setting, vitte.toolchain.root, project-local bins, user/environment installs and PATH. The extension does not bundle the compiler. Scope: resource. |
| `vitte.experimental.commands` | boolean | `false` | Show experimental AI, profiler, enterprise, and migration commands in the command palette. Scope: resource. |
| `vitte.build.path` | string | `""` | Legacy compiler executable override used when vitte.compiler.path is empty. Scope: resource. |
| `vitte.build.profile` | string (values "default", "debug", "release", "size", "sanitize", "freestanding") | `"default"` | Compiler profile. In the Vitte compiler checkout, Build and Test use Make with the corresponding build mode. Scope: resource. |
| `vitte.build.incremental` | boolean | `false` | Enable incremental build when supported. Scope: resource. |
| `vitte.lint.maxLineLength` | number (40..400) | `120` | Maximum line length before emitting a lint hint. Scope: resource. |
| `vitte.lint.allowTabs` | boolean | `false` | Allow tab characters in source files. Scope: resource. |
| `vitte.lint.allowTrailingWhitespace` | boolean | `false` | Allow trailing whitespace at end of line. Scope: resource. |
| `vitte.telemetry.enabled` | boolean | `false` | Enable local telemetry (JSONL stored under .vitte/telemetry). Scope: application. |
| `vitte.telemetry.sampleRate` | number (0..1) | `0.1` | Sampling rate in the [0,1] range. Scope: application. |
| `vitte.quickActions.sequences` | array<object{id?:string, label:string, description?:string, detail?:string, steps:array<object> (1..∞ items)}> | `[]` | Define custom sequences for the “Vitte: Quick” command. Each entry triggers multiple VS Code commands sequentially. Scope: resource. |
| `vitte.quickActions.defaults` | object{*:object{label?:string, description?:string, detail?:string, command?:string, args?:array<any>, actions?:array<object>}} | `{}` | Override built-in Quick Actions (build, run, bench, diagnostics, etc.). Each property key matches an action id (e.g., "build", "bench"). Scope: resource. |
| `vitte.lang` | string (values "en", "fr") | `"en"` | Language for the status item, status/project/compiler/target pickers, Project tree and diagnostic summaries. Other command titles, project messages and compiler/server text may remain in English. Scope: window. |
| `vitte.notifications.showStartupCommands` | boolean | `false` | Show the optional command picker after the language server starts. The default is quiet; commands remain available from the Command Palette and Vitte status menu. Scope: window. |
| `vitte.commandShortcuts` | array<object{label:string, command:string, icon?:string, tooltip?:string, statusBar?:boolean, startup?:boolean}> | `[]` | Customize command buttons shown in the status bar. Startup suggestions are opt-in through vitte.notifications.showStartupCommands. Scope: resource. |
| `vitte.lsp.args` | array<string> | `["--stdio"]` | Arguments passed to vitte.lsp.path. Used only when an external language server executable is selected. Scope: resource. |
| `vitte.project.root` | string | `""` | Optional project root override for this workspace folder's compiler discovery, CLI commands and module resolution. Relative paths resolve from this folder. If empty, Vitte detects the nearest CLI project manifest (vitte.toml) for the active file, then falls back to this workspace folder. Scope: resource. |
| `vitte.modulePaths` | array<string> | `[]` | Additional Vitte module search roots for completion, signature help, imports and CLI tasks. Relative paths start at the detected project root; CLI tasks forward them through VITTE_MODULE_PATH. Scope: resource. |
| `vitte.build.args` | array<string> | `[]` | Extra compiler arguments for CLI check/build/run tasks. Compiler repository Make tasks report an error if CLI-only arguments are configured. Scope: resource. |
| `vitte.build.env` | object{*:string} | `{}` | Environment overrides shared by Vitte CLI tasks and native debug launches; supports ${workspaceFolder} and ${env:NAME} substitutions. Scope: resource. |
| `vitte.build.target` | string | `""` | Optional target triple or platform forwarded unchanged to the CLI as --target. Use Vitte: Select Build Target to set or clear it. The active C17 backend may reject unsupported cross-target requests. Scope: resource. |
<!-- END GENERATED:settings -->

<!-- prettier-ignore-end -->

## Keyboard shortcuts

No extension-specific default key chord is registered unless listed below. Users can bind commands through **Preferences: Open Keyboard Shortcuts** and search for the extension command ID.

<!-- prettier-ignore-start -->

<!-- BEGIN GENERATED:keybindings -->
No extension-contributed default keybindings are declared. Commands are available through the Command Palette, and normal VS Code shortcuts remain in effect.
<!-- END GENERATED:keybindings -->

<!-- prettier-ignore-end -->

## Performance evidence

The automated performance gate runs five warm-up requests, then measures 100 completion, hover, and definition requests against a controlled six-line document. It records activation time, extension-host resident memory, p50, p95, maximum and average request latency, request failures, and server-side p95 when available. It enforces 50 ms p95 ceilings for completion and hover and 150 ms for definition in the test environment. The latest checked-in local snapshot is generated below from <code>docs/performance-baseline.json</code>.

<!-- prettier-ignore-start -->

<!-- BEGIN GENERATED:performance -->
**Recorded:** 2026-12-22 on macOS arm64 · **VS Code:** 1.151.1 · **Compiler:** 1.0_12.2026_3 · **Fixture:** 6 lines / 101 characters · **Requests:** 5 warm-ups and 100 samples per operation.

| Operation | End-to-end p50 | End-to-end p95 | Language-server p95 |
| --- | ---: | ---: | ---: |
| completion | 0.98 ms | 2.73 ms | 0.6220420598983765 ms |
| hover | 29.87 ms | 31.39 ms | 0.8828750848770142 ms |
| definition | 0.49 ms | 1.07 ms | 0.651542067527771 ms |

- Extension-host activation: 2025 ms
- Extension-host resident memory: 218.94 MB
- Scope: One local macOS arm64 run on a six-line fixture. It is not a large-workspace or cross-platform benchmark.
<!-- END GENERATED:performance -->

<!-- prettier-ignore-end -->

See <code>docs/testing.md</code> for the gate and measurement procedure. This snapshot does not claim large-workspace or cross-platform performance.

## Security, privacy, and accessibility

- **Trust and process execution:** compiler, project, and adapter processes require a trusted VS Code workspace. Arguments are passed separately without shell execution. Workspace programs are not run automatically during activation.
- **Telemetry:** local telemetry is disabled by default and is stored under the workspace’s <code>.vitte/telemetry</code> directory when enabled. Diagnostic and performance exports can include local paths; inspect reports before sharing.
- **Remote suggestions:** cloud suggestions are disabled by default. Remote calls require explicit opt-in and configuration; local-only mode and strict privacy controls are available. Secret redaction is best-effort and does not make arbitrary source text safe to transmit. Read [PRIVACY.md](PRIVACY.md) before enabling a backend.
- **Logs:** verbose language-server tracing can include document content. Review and sanitize logs before sharing.
- **Webview accessibility:** automated checks cover named controls, keyboard-operable elements, visible focus, and forced-colors styles. Manual screen-reader and host high-contrast checks remain outstanding in the capability matrix.
- **Security reporting:** see [SECURITY.md](SECURITY.md).

## Troubleshooting

| Problem                                    | First checks                                                                                                                                                                                                           |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Compiler not found                         | Run **Vitte: Detect Toolchain**. Check <code>vitte.compiler.path</code>, then <code>vitte.toolchain.root</code>; the extension expects the CLI command driver.                                                         |
| Language server does not start             | Inspect **Vitte Language Server** output, check <code>vitte.server.offline</code>, <code>vitte.lsp.path</code>, executable permissions, and server version compatibility; then run **Vitte: Restart Language Server**. |
| Diagnostics do not update                  | Confirm workspace trust and <code>vitte.syntax.liveDiagnostics</code>. Check the selected CLI’s structured diagnostic support and whether save-only mode is enabled.                                                   |
| Import completion or navigation is missing | Use <code>#import &lt;path&gt;</code> and ensure source files are under the project or configured <code>vitte.modulePaths</code>; the VSIX does not install package archives.                                          |
| Formatting is unavailable                  | The selected toolchain must provide the compiler-owned formatter. The extension does not use a heuristic fallback.                                                                                                     |
| Build or Run fails                         | Inspect **Vitte Build** output, compiler arguments, project root, module paths, target, LLVM, host C compiler, and linker availability.                                                                                 |
| Test Explorer is empty                     | The selected CLI must advertise both structured test options; source-checkout test tasks are separate.                                                                                                                 |
| Debug launch fails                         | Verify the external adapter path/transport or native-backend opt-in and host requirements. The bundled backend is not claimed as cross-platform support.                                                               |
| Behavior differs across workspace folders  | Check <code>vitte.project.root</code>, <code>vitte.compiler.path</code>, and <code>vitte.modulePaths</code> for the folder containing the active file.                                                                 |
| Registry installation is needed            | No live Marketplace or Open VSX listing was verified for the manifest identifier. Use a locally built VSIX until a registry release can be confirmed.                                                                  |

For deeper setup information, see [docs/getting-started.md](docs/getting-started.md), [docs/language-server.md](docs/language-server.md), [docs/troubleshooting.md](docs/troubleshooting.md), and [docs/testing.md](docs/testing.md).

## Develop, test, and package

### Prerequisites

- Node.js 20 or later and npm.
- Visual Studio Code 1.105.0 or later for extension-host tests.
- A matching Vitte source checkout for compiler synchronization and native integration tests. Set <code>VITTE_SOURCE_ROOT</code> to that checkout.
- LLVM 23.1.8 or newer and a host C toolchain for compiler tests that build programs.

### Build and validate

```sh
npm ci
npm run generate:readme
npm run check:readme-sync
npm run build
npm run lint
npm test
npm run test:perf-gate
```

<code>npm run build</code> generates compiler-derived import and language facts, then compiles the extension and language server. <code>npm test</code> checks README synchronization, generated compiler facts, the manifest, unit/LSP tests, and the VS Code extension host. Tests that require unavailable compiler tools report the skip reason.

### Validation and recorded CI evidence

The following gate list is generated from the package scripts and capability-matrix evidence. The generated platform table above records dated CI links and the scope tested for each platform.

<!-- prettier-ignore-start -->

<!-- BEGIN GENERATED:validation -->
**Evidence snapshot:** capability matrix 1.0.34, updated 2026-12-31; CI run references and platform results are recorded in the generated platform table above. The matrix describes its recorded baseline and is not evidence that current local changes have passed the full platform matrix.

| Gate | Scope |
| --- | --- |
| `npm run check:readme-sync` | Checks every generated README block against the extension manifest and capability matrix. |
| `npm run lint` | Runs the configured ESLint rules over the extension and language server. |
| `npm run test` | Runs synchronization and manifest checks, unit/LSP tests, and the VS Code extension-host suite. |
| `npm run test:perf-gate` | Measures extension-host activation/memory and completion, hover, and definition latency on the controlled fixture. |
| `npm run vsix:verify-artifact` | Inspects the generated VSIX manifest and required package contents. |
| `npm run vsix:verify-checksum` | Recomputes the packaged VSIX SHA-256 and checks its sidecar. |
| `npm run vsix:smoke` | Installs and activates the packaged VSIX in an isolated profile and checks its lifecycle. |
<!-- END GENERATED:validation -->

<!-- prettier-ignore-end -->

### Package and verify a VSIX

```sh
npm run vsix
npm run vsix:verify-artifact
npm run vsix:verify-checksum
npm run vsix:smoke
```

<code>npm run vsix</code> creates <code>dist/vitte-lang-VERSION.vsix</code> and a SHA-256 sidecar. Artifact verification checks packaged resources and metadata; the smoke test installs the VSIX into an isolated profile and checks activation and lifecycle behavior. Do not publish a VSIX or claim release readiness from a local TypeScript build alone.

### Generated documentation

The generated blocks in this README are synchronized from <code>package.json</code> and <code>server/src/capability-matrix.json</code> by <code>scripts/sync-readme.mjs</code>. CI and <code>npm test</code> run <code>npm run check:readme-sync</code>; update the generated tables with <code>npm run generate:readme</code>. The check fails if a command, setting, shortcut, capability, platform record, dependency, matrix version, or extension version drifts from its source.

### Runtime dependencies

<!-- prettier-ignore-start -->

<!-- BEGIN GENERATED:dependencies -->
| Package | Manifest range |
| --- | --- |
| Bundled runtime JavaScript | Built by esbuild; no production `node_modules` entries are shipped. |
<!-- END GENERATED:dependencies -->

<!-- prettier-ignore-end -->

## Roadmap

The roadmap below is generated from the capability matrix. Planned entries are follow-up work, not implemented product promises.

<!-- prettier-ignore-start -->

<!-- BEGIN GENERATED:roadmap -->
| Tracking ID | Follow-up | Status | Scope |
| --- | --- | --- | --- |
| `CAP-UX-001` | Complete localization and accessibility coverage | planned | Automated checks now cover the supported en/fr selector and the playground's accessible labels, live announcements, visible keyboard focus and forced-colors rules. The broader scope remains unadvertised until remaining command titles, settings and legacy prompts are localized and manual keyboard-only, screen-reader, host high-contrast and reduced-motion checks are recorded. |
| `CAP-EXT-002` | Implement or remove placeholder enterprise report plugins | planned | Do not map dead-code, documentation coverage or API-breakage reports to generic compiler checks. Add real tested providers or keep these plugin actions explicitly unavailable. |
| `CAP-EXT-001` | Verify the minimum VS Code engine and offline VSIX contents | planned | Run the extension integration suite on VS Code 1.105, and retain release evidence that the bundled client, server, worker, native adapter, grammar, snippets and icon install and work from a local VSIX without a repository checkout. |
| `CAP-LSP-001` | Use compiler symbol/type APIs for semantic editor features | planned | Extend the new compiler cursor-query API with complete workspace symbol/reference identities for semantic tokens, code lenses, inlay hints, generated targets and hierarchy queries; add parity evidence before broadening their advertised scope. |
| `CAP-LSP-002` | Add persistent incremental semantic state | planned | The persistent stdio server already retains one checked semantic snapshot per open document revision and serves supported cursor requests without another analysis pass. A document open or edit still runs a full semantic pass, and the CLI compatibility cursor query is also full-pass per uncached position. Reuse parser/type-checker/HIR state across revisions and broaden compiler-owned reference identities. Vitte currently has no overloaded procedure declarations; do not model source-derived overload candidates as compiler resolutions. |
| `CAP-CLI-001` | Add first-class test cases and runtime assertion locations | planned | Add runtime assertion source locations, coverage, fixture isolation and parameterized cases after the language/runtime exposes stable metadata for those features. Individual zero-argument test_* procedure cases are now supported by the CLI contract. |
| `CAP-EXT-003` | Add Test Explorer regression and VSIX evidence | planned | The extension-host regression now exercises the real TestController with grouped procedures, file-level cases, selected/all runs, canceled stale discovery, removed workspace roots, malformed JSON and recovery; local macOS VSIX smoke includes this provider scenario. Verify the installed VSIX provider on Linux CI and add a Windows-compatible executable fixture before treating this follow-up as complete. |
| `CAP-PROJECT-001` | Expose canonical package and generated-source mappings to editor tooling | planned | Add a compiler/CLI project query for source roots, package roots and generated Vitte files; until then, LSP navigation accepts explicit vitte.modulePaths only and does not infer package or generated-source mappings from manifests. |
| `CAP-PLATFORM-001` | Close compiler platform and cross-target gates | planned | Resolve and rerun Linux x86_64, macOS arm64 and Windows x86_64 release gates; publish no wider platform claim until toolchain jobs pass. |
| `CAP-SUGGEST-001` | Move inline suggestions behind verified language-server results | planned | Keep local n-gram/template and AI suggestion engines opt-in and experimental until outputs are validated against compiler/LSP semantics and stale candidates are rejected. |
| `CAP-DBG-001` | Gate the current native debugger build in CI | planned | Run the checked-in extension and DAP regression scenarios against exact compiler and extension revisions in CI, then close platform-specific regressions before advertising the bundled native debugger by default. |
| `CAP-DBG-002` | Add canonical Vitte source maps and runtime debug events | planned | The compiler now writes versioned source IDs, paths, procedure symbols and emitted line/column locations to .vitte-map.json. The native VS Code DAP adapter maps imported source breakpoints and emits structured source-located runtime failures when VITTE_DEBUG_EVENTS=1. Verify artifact identity, generated-code mappings, and runtime event delivery on each platform before advertising native DAP support. |
| `CAP-LSP-003` | Extend import refactorings with workspace-wide dependency proofs | planned | Current import actions use a complete compiler snapshot for the active file and require unique source candidates for add-import. Extend compiler-backed dependency and symbol identities before removing imports based on reverse consumers or offering cross-module qualification/refactoring edits. |
| `CAP-LSP-004` | Complete request lifecycle and cross-platform workspace regressions | partial | Local regressions cover canceled and stale stdio LSP hovers across document, watched-file, configuration/toolchain-setting and workspace-folder changes, plus Unicode/escaped paths, symlink boundaries/loops and filesystem-probed case behavior. Test Explorer races now cover stale discovery and workspace-root removal on the local macOS host. Run the same provider and path/cancellation suite on Windows CI; a real compiler replacement/restart during an in-flight semantic request is not yet asserted end to end. |
<!-- END GENERATED:roadmap -->

<!-- prettier-ignore-end -->

## Official resources

- [Vitte Language website](https://vitte-lang.org/)
- [Vitte getting started guide](https://vitte-lang.org/getting-started/)
- [Vitte language reference](https://vitte-lang.org/language/reference/)
- [Vitte courses](https://vitte-lang.org/courses/)
- [Vitte package catalogue](https://vitte-lang.org/packages/)
- [Vitte installation guide](https://vitte-lang.org/installation/)
- [Vitte downloads](https://vitte-lang.org/downloads/)
- [Vitte compiler releases](https://github.com/vitte-lang/vitte/releases)
- [Vitte compiler grammar](https://github.com/vitte-lang/vitte/blob/main/syntax/grammar.ebnf)
- [Vitte compiler repository](https://github.com/vitte-lang/vitte)
- [Vitte Language Support source repository](https://github.com/vitte-lang/VitteLangVsCode)
- [Vitte Language Support releases](https://github.com/vitte-lang/VitteLangVsCode/releases)
- [Issue tracker](https://github.com/vitte-lang/VitteLangVsCode/issues)
- [Releases](https://github.com/vitte-lang/VitteLangVsCode/releases)
- [Changelog](CHANGELOG.md)
- [Security policy](SECURITY.md)
- [Privacy policy](PRIVACY.md)
- [MIT license](LICENSE)

## License

This extension is distributed under the MIT license. See [LICENSE](LICENSE).
