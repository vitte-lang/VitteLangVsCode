# Getting started with Vitte in VS Code

## Install and select the compiler

Install the Vitte Language Support extension from the Visual Studio Code Marketplace or install a VSIX built from this repository. Install the Vitte compiler separately; the extension does not bundle the compiler or the Core, IO, and Math packages.

The extension discovers `vitte` on `PATH` and in common installation locations. Use **Vitte: Select Compiler** to set `vitte.compiler.path` when the compiler is installed somewhere else. Use **Vitte: Detect Toolchain** to inspect the compiler, formatter, and language server paths found for the active workspace folder. Compiler checks, builds, runs, and formatting require a trusted workspace.

## Source files and syntax

Vitte source files use `.vit` or `.vitl`. The current C frontend uses four-space indentation to delimit blocks, `#` line comments, and `#import <module>` directives. For example:

```vitte
proc main()
    const name: String = "Vitte"
    mut counter: i32 = 0

    while counter < 3
        printn("Hello, ")
        println(name)
        counter += 1
```

The extension derives keywords, reserved words, primitive types, operators, and import names from the adjacent Vitte source checkout during development. The compiler remains authoritative for syntax and semantic diagnostics. Source-derived editor features may not have the same resolution as compiler diagnostics.

## Project manifest

The CLI recognizes `vitte.toml` at the project root. A minimal executable project uses:

```toml
schema-version = 1

[package]
name = "hello"
version = "1.0.0"
type = "bin"

[build]
entry = "src/main.vit"
```

Use **Vitte: New Project** or **Vitte: Initialize Project** to create a manifest and source file. The extension discovers the nearest `vitte.toml` for the active file; the `vitte.project.root` setting can select a folder explicitly. Workspace folder settings are kept separate in multi-root workspaces.

## Common commands

From the Command Palette, use:

- **Vitte: Check** to check the selected Vitte file or project.
- **Vitte: Build** to compile the active file or project.
- **Vitte: Run** to build and run the selected source or project entry point.
- **Vitte: Clean** to remove build outputs recorded by the CLI.
- **Vitte: Format Document** to run the compiler's formatter.
- **Vitte: Show Compiler Version**, **Vitte: Show Compiler Information**, and **Vitte: Emit Intermediate Representation** to inspect the selected toolchain.
- **Vitte: Restart Language Server** to restart editor services.

Compiler output is written to the **Vitte Language** output channel and compiler diagnostics are shown in the Problems panel. Process arguments are passed as an argument array without a shell. The extension does not run workspace programs automatically.

The CLI's `test` command runs source-checkout test suites and does not provide per-file Test Explorer discovery. The extension therefore does not claim standalone Test Explorer support. Repository Make test targets are exposed as ordinary tasks when they exist.

The CLI's benchmark command is `vitte bench compiler`; it benchmarks the compiler and can emit JSON when the CLI's `--json FILE` option is used. It does not create an HTML or SVG report.

## Packages and imports

Use `#import <core>`, `#import <io>`, or `#import <math>` only after installing the corresponding packages with the Vitte package manager. The VSIX does not contain package archives. Package completion and navigation use source modules found under the project and configured `vitte.modulePaths` roots; an installed package that is not present in those roots may not have source-derived editor symbols.

## Formatting and debugging

Document formatting delegates to `vitte-fmt` when available. Formatting after Enter and range formatting apply only formatter edits fully contained in the requested lines; if formatting elsewhere in the document would also change, those requests are left unchanged. The extension does not advertise a supported bundled native debugger. Use **Vitte: Build** and **Vitte: Run**, or configure a separate DAP adapter in the normal VS Code launch configuration.

## Support and evidence

Use **Vitte: Show Capabilities** for the current feature matrix. It records tested scope, evidence, and limitations; editor support and compiler target support are separate claims. The extension host and compiler must be tested on each operating system and architecture before that platform is described as verified.
