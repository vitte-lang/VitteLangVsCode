# Language server

## Runtime and compiler boundary

The VSIX bundles the extension client and TypeScript language server, including their JavaScript runtime dependencies. The worker and native DAP adapter are separate bundled entry points. It starts for Vitte source files and recognized project workspaces, subject to Workspace Trust and the offline settings. `vitte.lsp.path` can select an external stdio language server; the extension checks its reported version before using it. The native C `vitte-lsp` is an alternative compiler-backed diagnostics server, not a replacement for every bundled editor provider.

The Vitte compiler remains authoritative for syntax, types and semantic diagnostics. The compiler evidence release `1.0_12.2026_4` provides `--editor-json` snapshots, `--editor-query` cursor queries, and import-use metadata. The server probes compiler help before using optional compiler features; cursor queries return resolved identifiers or fields, checked references, and enclosing call/member/index types. The server uses these results for hover, declaration and definition navigation, member completion across checked expression chains, references, and field rename. A query is canceled when VS Code cancels the LSP request; repeated queries at the same source and position use a short cache. The compiler still performs a full semantic pass for every uncached request, so parser and type-checker state are not incrementally reused. Invalid or incomplete documents fall back to the existing bounded source-derived behavior. Field rename is refused when checked compiler identity and references are unavailable.

## Provider scope

| Provider | Current behavior |
| --- | --- |
| Completion and signature help | Current declarations, local scope, primitive types, compiler-resolved aggregate fields, and checked call/member/index receiver chains, plus top-level `const` and `mut` declarations and unambiguous source modules/imports. Cursor queries supply expression result types when supported; the checked snapshot and source index remain compatibility fallbacks. Vitte has no overloaded procedure declarations. Ranking is bounded and may omit candidates when resolution or budgets are uncertain. |
| Hover and symbols | Cursor queries supply checked field and symbol types, callable signatures, and enclosing call result types when supported; source signatures and declarations remain the fallback. Includes documented declarations, selected builtins, document outline and bounded workspace symbols. |
| Definition, references and rename | Cursor queries supply compiler-resolved identifier and field definitions and references in the root source's loaded module units. References now merge those locations with the source-index workspace scan so checked compiler results do not hide reverse importers. Field rename still requires compiler identity and checked locations, avoiding edits to unrelated same-named fields. The compiler does not enumerate every reverse importer, so global results depend on the complete workspace scan and validate source snapshots before edits. |
| Semantic tokens | Lexically masked source declarations and references. Tokens do not constitute type-checking results. |
| Inlay hints | Tested literal-derived type hints and uniquely resolved parameter labels. Return and import-alias hints remain unavailable. |
| Folding and selection ranges | Indentation-delimited blocks, comments and syntax-derived ranges. |
| Document links | Unambiguous project-local `#import` targets found under configured source roots. External or ambiguous targets are omitted. |
| Code actions | Add-import fixes require one source candidate and a recheck proving the missing symbol resolves to that candidate. Import organization removes only compiler-reported unused, non-ambiguous imports and sorts only contiguous groups whose imported names do not collide. `Fix All` combines these safe import edits, non-overlapping whitespace fixes and unique machine-applicable compiler edits. |
| Test Explorer | Enabled only when `vitte help` advertises both `test --discover` and `test --run`. Vitte `1.0_12.2026_4` returns structured discovery and result JSON. Top-level zero-argument `test_*` procedures in `.vit` files directly inside `test/` or `tests/` directories become individual cases under the file; files without such procedures remain one `proc main()` case. Structured state, duration, output and source location map into VS Code. Assertion locations and coverage are not available. |

Open **Vitte: Show Capabilities** for the versioned evidence, capability statuses and explicit limitations. The matrix is `server/src/capability-matrix.json`.

## Diagnostics

When a compatible CLI is found, the extension asks the compiler to check the active source snapshot and maps structured diagnostic severity, code, message, range, related locations and safe fixes into VS Code. Unsaved buffers are written to temporary sibling snapshots so relative imports retain their source context; the original file is not replaced. UTF-8 byte offsets from the compiler are converted to VS Code UTF-16 ranges.

Checks are debounced and bounded. Obsolete requests are rejected when the document, configuration or workspace has changed. Large files, missing compilers, unsupported versions and timeouts produce explicit unavailable states instead of a second heuristic parser pretending to be the compiler. `vitte.syntax.liveDiagnosticsOnSaveOnly` can defer checks until save.

Diagnostic help uses the selected `vitte` CLI when configured. Local help is advisory. Only compiler-provided edits marked machine-applicable are offered as automatic fixes.

## Project and import resolution

Project scope is selected per workspace folder. The nearest `vitte.toml` is the project marker; `vitte.project.root` overrides it. Module roots come from the project, `vitte.modulePaths` and the selected workspace. The server reads unsaved open documents before disk snapshots. `vitte.workspaceScan.*` controls the scan budget: defaults are 4,096 files, 8 MiB per file, 256 MiB total, 10 seconds and 16,384 directories per root. Each limit can be raised within the setting's documented maximum. An incomplete workspace scan does not produce partial references or rename edits.

Vitte imports use `#import <path>`. Imported module declarations are source-derived. File moves update matching `#import` paths only when the project-root mapping and resolved target are unique; comment text is ignored. The server does not treat `use`, `module`, `space` or import aliases from another language generation as active Vitte constructs.

Member completion supports compiler-inferred aggregate types from checked snapshots, plus pointer referents, aggregate elements after indexing, and aggregate results from checked calls and member chains through cursor-query expression types. Generic aggregate fields use checked concrete field types where available. Vitte does not currently declare overloaded procedures or instantiate generic procedure bodies. If the current document has unrelated errors or is otherwise incomplete, the compiler query is unavailable and completion falls back to the source index.

## Resource and lifecycle behavior

Server settings expose request timeouts, a maximum concurrent-request budget, an RSS limit and index-cache control. Index caches are checked against file metadata and source content before reuse. Cancellation and shutdown paths release compiler query processes and timers; stale document or configuration versions are discarded. Use **Vitte: Restart Language Server** after changing the external server or compiler selection.

## Unavailable capabilities

Test Explorer requires the structured CLI schema and workspace trust; it discovers individual zero-argument `test_*` procedures, then uses a file-level `main` case when no eligible procedure exists. It does not infer assertion locations or coverage. Unsafe import edits are withheld for invalid source, ambiguous import groups, incomplete module searches or compiler versions without import-use metadata. Some experimental commands remain available only when `vitte.experimental.commands` is enabled. The last green extension test run is recorded per platform in the matrix; Windows and Linux platform evidence remains separate from this macOS run.
