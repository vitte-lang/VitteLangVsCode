# Contributing

## Source of truth

The Vitte compiler repository defines language syntax, primitive types, import names, manifest behavior, CLI flags and compiler diagnostics. The extension may provide source-derived editor assistance where the compiler has no semantic-query API, but it must describe that assistance as approximate and must not present guesses as compiler facts.

Use the compiler grammar and keyword files from a matching source checkout. Do not add syntax because it appears in another language or in a reserved-word list. Vitte source files use `.vit` or `.vitl`, `#` comments, `#import <...>` imports and indentation-delimited blocks.

## Local setup

Requirements are Node.js 20 or later, npm, and a supported Visual Studio Code test build. From this repository:

```sh
npm ci
npm run build
npm run lint
npm test
```

For compiler synchronization, place the Vitte compiler checkout beside this repository or set `VITTE_SOURCE_ROOT` to its path. `npm run build` regenerates package import names and compiler language facts before compiling the extension and language server. If the compiler binaries are available, the alignment tests check complete snippets and diagnostics with the native compiler and formatter.

## Change checklist

1. Keep the public extension identity and the `vit` language ID stable.
2. Keep settings folder-scoped when they select a compiler or project root. Resolve the active file against the correct workspace folder in multi-root workspaces.
3. Use managed processes with argument arrays and `shell: false`. Gate workspace execution on Workspace Trust and terminate owned processes during deactivation.
4. Add positive and negative tests for language-server behavior. For source edits, verify exact ranges, unchanged comments and strings, ambiguous inputs, and stale buffers.
5. Update the versioned capability matrix when a claim, evidence source or limitation changes. Keep unverified capabilities unavailable or explicitly experimental.
6. Update user documentation and the changelog for user-visible changes. Keep documentation examples compiler-valid when a compiler checkout is available.
7. Preserve existing artifacts and local caches while developing. Do not add credentials, private keys, compiler binaries, user data or generated VSIX files to Git.

## Validation and packaging

The test suite checks generated imports and language vocabulary, the manifest, TypeScript builds, unit and stdio-LSP behavior, compiler alignment when tools are present, and the VS Code extension host. The performance gate runs in the extension-host suite. Native DWARF tests are opt-in and are not part of the default support claim.

Before a release, package a VSIX with `npm run vsix` (output: `dist/vitte-lang-VERSION.vsix`), check its contents with `npm run vsix:verify-artifact`, and run `npm run vsix:smoke`. The smoke test uses a clean temporary profile and checks installation, update, rollback, activation, shutdown and uninstall while preserving workspace data and another extension. Set `VITTE_VSIX_PATH` only when testing an alternate artifact.

GitHub Actions is configured for Linux x64/arm64, macOS x64/arm64, Windows x64/arm64 and a VS Code 1.105.0 minimum-engine job. These platform capabilities remain partial until their jobs pass. Compiler target support is tracked separately.

## Pull requests

Describe the behavior change, tests run, platform tested locally and any remaining limitation. Do not claim a platform, CLI feature or language construct based only on a successful TypeScript build. Do not publish Marketplace releases or overwrite official release tags from a development change.
