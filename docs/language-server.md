# Language server

## Runtime and compiler boundary

The VSIX bundles the extension client and TypeScript language server, including their JavaScript runtime dependencies. The worker and native DAP adapter are separate bundled entry points. It starts for Vitte source files and recognized project workspaces, subject to Workspace Trust and the offline settings. `vitte.lsp.path` can select an external stdio language server; the extension checks its reported version before using it. The bundled TypeScript server manages a persistent `vittec serve --stdio` session for compiler-backed requests and keeps bounded workspace indexes for the editor features that need source scans.

The Vitte compiler remains authoritative for syntax, types and semantic diagnostics. It provides versioned `--editor-json` snapshots and the one-position `--editor-query` CLI. The persistent stdio server analyzes each opened or changed document revision, retains the checked snapshot in its process, and serves supported standard LSP queries plus `vitte/typeInformation` from that snapshot. Hover and other supported cursor requests do not start a compiler process or rerun semantic analysis per position. A changed document revision still runs one complete semantic pass; parser and type-checker state are not yet reused incrementally across revisions. The extension forwards supported requests through this persistent session. Its one-position CLI query is a capability-detected compatibility fallback, with short result caching and cancellation. The extension's workspace source index and fallback providers remain bounded and report incomplete coverage rather than claiming exhaustive results. `Vitte: Show Server Metrics` reports extension request and index metrics; the native server separately exposes its analysis counters through `vitte/statistics`.

## LLVM migration boundary

The extension continues to select the installed `vitte` or `vittec` CLI. The
local `.bin/vittec-llvm` migration build is experimental, is not selected
automatically by the extension, and is not included in the VSIX. Editor
diagnostics, snapshots and cursor queries use semantic-only compiler options.
They do not request LLVM IR or native object emission, so they do not initialize
the LLVM backend. Build and run still follow the selected production toolchain.
The compiler repository's migration status records which native operations
have passed differential checks and which production dependencies remain.

## Provider scope

| Provider | Current behavior |
| --- | --- |
| Completion and signature help | The persistent compiler server supplies supported local symbols and checked aggregate members from the current snapshot. The extension adds bounded source/import completion where required and uses the CLI cursor-query compatibility path only when the persistent server is unavailable or unsupported. Vitte has no overloaded procedure declarations. Ranking is bounded and may omit candidates when resolution or budgets are uncertain. |
| Hover and symbols | The persistent server supplies checked symbol and field types from the current document snapshot. Source declarations and selected builtin details fill documented cases; workspace symbols use the bounded extension index and are not an exhaustive compiler graph. |
| Definition, references and rename | Persistent compiler requests provide checked locations for supported symbols in the root source and loaded module units. The extension uses its bounded workspace source index for reverse importers that the compiler snapshot does not contain. Field rename requires compiler identity and checked locations, avoiding edits to unrelated same-named fields; incomplete scans or stale snapshots refuse edits. |
| Semantic tokens | Lexically masked source declarations and references. Tokens do not constitute type-checking results. |
| Inlay hints | Tested literal-derived type hints and uniquely resolved parameter labels. Return and import-alias hints remain unavailable. |
| Folding and selection ranges | Indentation-delimited blocks, comments and syntax-derived ranges. |
| Document links | Unambiguous project-local `#import` targets found under configured source roots. External or ambiguous targets are omitted. |
| Code actions | Add-import fixes require one source candidate and a recheck proving the missing symbol resolves to that candidate. Import organization removes only compiler-reported unused, non-ambiguous imports and sorts only contiguous groups whose imported names do not collide. `Fix All` combines these safe import edits, non-overlapping whitespace fixes and unique machine-applicable compiler edits. |
| Test Explorer | Enabled only when `vitte help` advertises both `test --discover` and `test --run`. Vitte `1.0_12.2026_4` returns structured discovery and result JSON. Top-level zero-argument `test_*` procedures in `.vit` files directly inside `test/` or `tests/` directories become individual cases under the file; files without such procedures remain one `proc main()` case. Structured state, duration, output and source location map into VS Code. Assertion locations and coverage are not available. |

Open **Vitte: Show Capabilities** for the versioned evidence, capability statuses and explicit limitations. The matrix is `server/src/capability-matrix.json`.

## Diagnostics

When the persistent compiler server is available, the extension synchronizes the active unsaved document and uses its versioned diagnostics. A compatible CLI check remains the fallback when the persistent service is unavailable. Structured diagnostic severity, code, message, range, related locations and safe fixes are mapped into VS Code. UTF-8 byte offsets from the compiler are converted to VS Code UTF-16 ranges.

Checks are debounced and bounded. Obsolete requests are rejected when the document, configuration or workspace has changed. Large files, missing compilers, unsupported versions and timeouts produce explicit unavailable states instead of a second heuristic parser pretending to be the compiler. `vitte.syntax.liveDiagnosticsOnSaveOnly` can defer checks until save.

Diagnostic help uses the selected `vitte` CLI when configured. Local help is advisory. Only compiler-provided edits marked machine-applicable are offered as automatic fixes.

## Project and import resolution

Workspace source discovery now uses a shared progressive file inventory. The server walks directories in background batches, retains source paths and metadata across requests, follows only in-root symlinks, detects cycles by real path, and updates entries from file create/change/delete and rename notifications. References, rename and workspace symbols reuse that inventory instead of repeating a directory walk. The inventory is held in memory for the language-server session; it is not restored from disk after a restart. Source loading remains bounded by 8 MiB per file, 256 MiB total and 10 seconds per request. The inventory defaults to 100,000 source files and 250,000 directories. If an inventory or source-loading budget is reached, operations that require full coverage explain that the result is incomplete and refuse partial reference or rename results.

Project scope is selected per workspace folder. The nearest `vitte.toml` is the project marker; `vitte.project.root` overrides it. Module roots come from the project, `vitte.modulePaths` and the selected workspace. The server reads unsaved open documents before indexed disk snapshots. `vitte.workspaceScan.*` controls inventory and source-loading limits. An incomplete workspace index does not produce partial references or rename edits.

The native server can also be started directly as `vittec serve --stdio`. It forwards to the adjacent or PATH-discovered `vitte-lsp` process, which speaks JSON-RPC 2.0 over Content-Length frames and logs only to stderr. Its versioned initialization advertises the implemented native LSP providers; the process does not load LLVM. The provider surface remains narrower than the bundled TypeScript language server, especially for workspace-wide relationships and incomplete source. The compiler still performs a full semantic pass after each changed document revision, and does not yet preserve parser/type-checker state incrementally across edits.

Vitte imports use `#import <path>`. Imported module declarations are source-derived. File moves update matching `#import` paths only when the project-root mapping and resolved target are unique; comment text is ignored. The server does not treat `use`, `module`, `space` or import aliases from another language generation as active Vitte constructs.

Member completion uses compiler-inferred aggregate receiver types from the persistent document snapshot where supported, including pointer referents and indexed aggregate elements. The compatibility cursor-query path can provide checked call and member-chain result types when the persistent service is not available. Generic aggregate fields use checked concrete field types where available. Vitte does not currently declare overloaded procedures or instantiate generic procedure bodies. Incomplete source may use bounded source-derived completion and is not reported as compiler-resolved.

## Resource and lifecycle behavior

Server settings expose request timeouts, a maximum concurrent-request budget, an RSS limit and index-cache control. Index caches are checked against file metadata and source content before reuse. Cancellation and shutdown paths release compiler query processes and timers; stale document or configuration versions are discarded. Use **Vitte: Restart Language Server** after changing the external server or compiler selection.

## Unavailable capabilities

Test Explorer requires the structured CLI schema and workspace trust; it discovers individual zero-argument `test_*` procedures, then uses a file-level `main` case when no eligible procedure exists. It does not infer assertion locations or coverage. Unsafe import edits are withheld for invalid source, ambiguous import groups, incomplete module searches or compiler versions without import-use metadata. Some experimental commands remain available only when `vitte.experimental.commands` is enabled. The last green extension test run is recorded per platform in the matrix; Windows and Linux platform evidence remains separate from this macOS run.
