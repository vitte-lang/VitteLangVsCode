# Language server

## Runtime and compiler boundary

The VSIX bundles the TypeScript language server and its production dependencies. It starts for Vitte source files and recognized project workspaces, subject to Workspace Trust and the offline settings. `vitte.lsp.path` can select an external stdio language server; the extension checks its reported version before using it. The native C `vitte-lsp` is an alternative compiler-backed diagnostics server, not a replacement for every bundled editor provider.

The Vitte compiler remains authoritative for syntax, types and semantic diagnostics. It exposes a batch `vittec --editor-json` snapshot of checked scopes, symbols, signatures, member shapes, visibility and locations. The language server consumes this snapshot for member completion when the current source can be checked, including inferred local aggregate types. The interface does not provide cursor queries, reference results or incremental updates, so invalid or incomplete documents fall back to source-derived completion. Other editor providers still use indexed source declarations and explicit imports unless noted below.

## Provider scope

| Provider | Current behavior |
| --- | --- |
| Completion and signature help | Current declarations, local scope, primitive types, direct named struct fields, top-level `const` and `mut` declarations, and unambiguous source modules/imports. Ranking is bounded and may omit candidates when resolution or budgets are uncertain. |
| Hover and symbols | Source signatures, documented declarations, selected builtins, document outline and bounded workspace symbols. |
| Definition, references and rename | Local source and explicit import relationships. Workspace rename refuses incomplete or ambiguous scans and validates source snapshots before returning edits. |
| Semantic tokens | Lexically masked source declarations and references. Tokens do not constitute type-checking results. |
| Inlay hints | Tested literal-derived type hints and uniquely resolved parameter labels. Return and import-alias hints remain unavailable. |
| Folding and selection ranges | Indentation-delimited blocks, comments and syntax-derived ranges. |
| Document links | Unambiguous project-local `#import` targets found under configured source roots. External or ambiguous targets are omitted. |
| Code actions | Diagnostic explanations and compiler-marked machine-applicable edits. The server does not invent import fixes or broad syntax rewrites. |

Open **Vitte: Show Capabilities** for the versioned evidence, capability statuses and explicit limitations. The matrix is `server/src/capability-matrix.json`.

## Diagnostics

When a compatible CLI is found, the extension asks the compiler to check the active source snapshot and maps structured diagnostic severity, code, message, range, related locations and safe fixes into VS Code. Unsaved buffers are written to temporary sibling snapshots so relative imports retain their source context; the original file is not replaced. UTF-8 byte offsets from the compiler are converted to VS Code UTF-16 ranges.

Checks are debounced and bounded. Obsolete requests are rejected when the document, configuration or workspace has changed. Large files, missing compilers, unsupported versions and timeouts produce explicit unavailable states instead of a second heuristic parser pretending to be the compiler. `vitte.syntax.liveDiagnosticsOnSaveOnly` can defer checks until save.

Diagnostic help uses the selected `vitte` CLI when configured. Local help is advisory. Only compiler-provided edits marked machine-applicable are offered as automatic fixes.

## Project and import resolution

Project scope is selected per workspace folder. The nearest `vitte.toml` is the project marker; `vitte.project.root` overrides it. Module roots come from the project, `vitte.modulePaths` and the selected workspace. The server reads unsaved open documents before disk snapshots and limits file count, size, memory and elapsed time. An incomplete workspace scan does not produce a partial rename result.

Vitte imports use `#import <path>`. Imported module declarations are source-derived. File moves update matching `#import` paths only when the project-root mapping and resolved target are unique; comment text is ignored. The server does not treat `use`, `module`, `space` or import aliases from another language generation as active Vitte constructs.

Member completion supports direct named struct receiver types and compiler-inferred local aggregate types when the current source passes a semantic check. It does not infer fields through pointers, arrays or slices, and it does not apply generic substitutions to field types. If the current document has unrelated errors or is otherwise incomplete, the compiler snapshot is unavailable and completion falls back to the source index.

## Resource and lifecycle behavior

Server settings expose request timeouts, a maximum concurrent-request budget, an RSS limit and index-cache control. Index caches are checked against file metadata and source content before reuse. Cancellation and shutdown paths release child processes and timers. Use **Vitte: Restart Language Server** after changing the external server or compiler selection.

## Unavailable capabilities

The extension does not claim per-file Test Explorer discovery, compiler-grade workspace inference, automatic import organization, general fix-all edits, return-type inference hints or a supported bundled debugger. Some experimental commands remain available only when `vitte.experimental.commands` is enabled. Platform claims in the matrix remain partial until their corresponding CI jobs pass.
