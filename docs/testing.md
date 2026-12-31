# Extension tests and capability maintenance

This guide describes the checks required before advertising an editor feature or changing a Vitte extension workflow.

## Run the checks

From this extension directory:

```sh
npm ci
npm run check:imports-sync
npm run check:manifest
npm run test:unit
npm test
npm run vsix
npm run vsix:verify-artifact
npm run vsix:verify-checksum
npm run vsix:smoke
```

`test:unit` builds the extension and runs the portable Node suites, including language-server protocol, compiler diagnostic, project, process-safety and regression-fixture tests. `npm test` also launches a VS Code extension host for activation, commands, language-server integration, refactorings and diagnostics. The host downloads the configured VS Code version unless `VSCODE_EXECUTABLE_PATH` points to an installed editor executable.

Native DWARF runtime scenarios are experimental and are skipped by default. To run the candidate Linux x86_64 / Ubuntu 24.04 scenarios, use `VITTE_RUN_NATIVE_DAP_TESTS=1 npm test` with the audited Vitte compiler, LLDB and Expect installed. `VITTE_RUN_NATIVE_DAP_TESTS_ON_UNSUPPORTED=1` is a diagnostic-only override for exercising the adapter on a non-candidate host; a pass there does not establish platform support. The multi-module source-map and located-runtime-error scenario is part of this opt-in suite. Adapter configuration tests remain part of the normal cross-platform suite.

The VSIX smoke installs the artifact into an isolated profile and extension directory outside the checkout, then checks install, update, rollback, activation, editor-host workflows, shutdown and uninstall. It opens two independent workspace roots whose paths contain spaces and non-ASCII characters, including matching relative source paths and a nested `.vitl` file with Japanese and accented characters. It checks that VS Code keeps each file associated with its intended root and that the installed extension is loaded from the isolated extension directory. The editor-host regression subset loads the installed `vitte-lang.vitte-lang` package while test code comes from `out/test`; it does not load the development extension. CI run [52956588948](https://github.com/vitte-lang/VitteLangVsCode/actions/runs/52956588948) passed for extension revision `dcc41553a6962f628c57546846aab29af9e0cf9e`: the quality/release gate, the VS Code 1.105.0 minimum-engine job, and packaged VSIX tests on Linux x64/arm64, macOS x64/arm64 and Windows x64/arm64. The quality job rebuilt compiler revision `21c8938aeb5987beda964f36464336eff9842c98` (`2.1_01.2026`) and passed the extension release gate. Platform jobs isolate compiler discovery and validate extension packaging, activation and lifecycle; they do not certify compiler targets or native DAP. The matrix records each platform job separately.

`npm run test:perf-gate` records activation and resident memory, measures the first completion, hover and definition request separately, then records 100 warm samples after five warm-ups. It reports average, median (p50), p95 and maximum latency, request failures, server-side p50/p95 and cache/process metrics when the language server exposes them. The automated LSP fixture is a six-line source file. Its default p95 ceilings are 50 ms for completion, 80 ms for hover and 150 ms for definition; macOS Intel uses 80 ms for completion and 100 ms for hover to account for the higher VS Code host overhead measured on that runner, while the server-side hover ceiling remains 25 ms.

`npm run test:workspace-scale` creates separate synthetic workspaces containing 1,000, 10,000, 50,000 and 100,000 empty `.vit` files, then checks the progressive inventory's completeness and elapsed time. On 2026-12-28, local macOS arm64 completed those inventories in 38.23 ms, 248.03 ms, 1,200.16 ms and 2,343.10 ms respectively. This measures metadata indexing only; it does not measure source parsing, cross-file references, rename, multi-root behavior or remote file systems. Keep it separate from `npm test` because it creates and removes 161,000 filesystem entries. Use `vitte.benchExtensionCi` with a representative open document for a local LSP snapshot, and retain generated JSON with environment details when comparing runs.

`npm run vsix` writes `dist/vitte-lang-VERSION.vsix` and a matching `.sha256` sidecar in GNU `sha256sum` format. `npm run vsix:verify-checksum` recomputes the digest and fails if the sidecar is missing, malformed or stale. The release gate runs this check after inspecting the VSIX contents and before the isolated install smoke.

## Accessibility checks

The shipped Activity Bar contains one native Project TreeView; diagnostics use VS Code's built-in Problems panel. The Project view reads directories only when expanded and exposes status through standard tree items. The former diagnostics, package, syntax, Command Center and module-graph providers and their helper-only view code have been removed.

VS Code supplies keyboard and screen-reader behavior for the native tree and Problems panel. Before release, manually check the Project view with keyboard only, enable screen-reader accessibility mode, and switch to a High Contrast theme. Record manual results separately from CI evidence.

## Add a language-server capability

1. Add the provider to `server/src/` and register it in `server/src/server.ts`. Prefer the shared lexer, indexer, project-scope and navigation APIs to editor-specific parsing. Pass request cancellation through long-running work and reject results whose document, configuration or workspace revision has changed.
2. Add positive and negative provider cases to `test/language.test.cjs`. For request/response behavior, exercise the stdio JSON-RPC server. Include incomplete syntax, unsaved documents, imports, nested scopes, multiple roots and Unicode offsets when relevant.
3. Add or extend fixtures under `test/fixtures/editor/`. Keep `test/fixtures/editor/capability-coverage.json` synchronized with every advertised row in `server/src/capability-matrix.json`; the unit suite fails when an advertised feature has no mapped positive and negative test, or a source-mutating feature lacks safe and unsafe fixtures.
4. Record the supported scope, limitations, provider and test evidence in the versioned capability matrix. Bump the matrix version and update the generated/reference capability page when matrix rows or claims change. Keep planned and unavailable features unadvertised.
5. Run the unit, extension-host and packaged-VSIX checks above. Do not use development-host results as evidence that the packaged VSIX works.

For source-changing behavior, test both the returned edits and the exact text they affect. Rename fixtures cover comments, strings, aliases and shadowed bindings; code-action fixtures distinguish a machine-applicable edit from syntax diagnostics that must not receive an invented fix. Add a refusal test for ambiguity or stale buffers whenever the operation cannot prove the edit safe.

## Test Explorer and CLI contract

The Test Explorer provider first checks whether `vitte help` advertises both `test --discover` and `test --run`; it does not send those commands to a toolchain that omits them. Vitte `2.1_01.2026` provides this contract. Discovery returns `vitte.test-discovery` schema version 1 with a completeness flag, stable IDs, source URIs and zero-based locations. Top-level zero-argument `test_*` procedures in `.vit` files directly inside `test/` or `tests/` are individual cases; files without such procedures remain file-level `main` cases. The provider runs discovered IDs with `vitte test --run ID --format json`; `vitte.test-results` returns state, duration, exit code, bounded output and source location for every result. It does not infer runtime assertion locations or collect coverage.

The extension provider lives in `src/testing/testExplorer.ts`; descriptor and source-path validation live in `src/testing/testDiscovery.ts` and have positive and negative regression coverage. Keep the existing compiler-repository `vitte test` task separate from project tests.

## Add a command or setting

### Command

1. Contribute its identifier, title and arguments in `package.json`.
2. Register it in the appropriate extension module and add a command test in `src/test/suite/extension.test.ts`. The contributed-command test verifies every `vitte.*` manifest command was actually registered. Test malformed arguments, unavailable toolchains and user-visible failure output where applicable.
3. If the command starts a process, use the shared managed-process/task helpers, pass arguments as an array with shell execution disabled, honor workspace trust, and test termination and recovery.
4. Document its supported toolchain and project behavior in the README or getting-started guide. Update the capability matrix if it changes what the extension advertises.

### Setting

1. Define the setting in `package.json` with a JSON schema type, default, description, validation constraints and the narrowest correct VS Code scope (`resource`, `window`, or another documented scope).
2. Read it through the scoped `WorkspaceConfiguration` for the active workspace folder. Validate paths and values before use; do not silently fall back to a different compiler or project configuration.
3. Add a manifest/behavior assertion in `test/language.test.cjs`, `test/project.test.cjs` or the extension-host suite. For folder-scoped settings, cover at least two workspace roots and prove values do not leak between them.
4. Document precedence and limitations in the setting description plus the user guide.

## Fixtures and platform evidence

Use small source fixtures with readable names. Keep a valid baseline and an invalid/incomplete baseline, then add focused files for imports, multiple modules, edits, Unicode or other feature-specific cases. Test UTF-8 compiler byte spans against LSP UTF-16 ranges around multibyte characters. Tests that change source must prove unrelated comments, strings and shadowed symbols remain unchanged.

The workflow covers extension packaging and activation on Linux x64/arm64, macOS x64/arm64 and Windows x64/arm64. These configured jobs do not certify a platform until they pass. Compiler, formatter and debugger support are separate capability-matrix claims and must not be inferred from extension activation. Keep platform-specific paths, executable permissions, environment and process-shutdown checks in the platform suites. Use an installed VS Code profile and a VSIX outside the checkout for release packaging evidence.

## Screenshots and short demos

When a user-visible workflow changes, update its screenshot or short demonstration in `docs/media/extension/` in the same change. The README and getting-started walkthrough should point to current assets when they materially help the workflow. Keep captures focused on the installed extension, show its relevant output/status, and remove user paths, source data, credentials and unrelated desktop content. If the UI did not change, no new capture is needed.
