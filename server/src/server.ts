// server.ts — Vitte/Vit hardened LSP server
// Goals:
// - Tested capabilities: completion, hover, symbols, def/refs, rename, diagnostics, semantic tokens
// - Dynamic config management + watchers + graceful shutdown
// - Lint with debounce, size guards, cancellation
// - Controlled logging, lightweight metrics, pervasive try/catch

import {
  CancellationTokenSource,
  createConnection,
  ProposedFeatures,
  TextDocumentSyncKind,
  TextDocuments,
  DiagnosticSeverity,
  TextEdit,
  Position,
  Range,
  DidChangeConfigurationNotification,
  FileChangeType,
  CodeLens,
  Range as LspRange,
} from "vscode-languageserver/node";
import type {
  Connection,
  InitializeParams,
  InitializeResult,
  CompletionParams,
  CompletionItem,
  HoverParams,
  Hover,
  DocumentSymbolParams,
  DocumentSymbol,
  SemanticTokens,
  SemanticTokensParams,
  SemanticTokensDeltaParams,
  SemanticTokensDelta,
  SemanticTokensEdit,
  SemanticTokensLegend,
  CodeLensParams,
  FoldingRangeParams,
  SelectionRangeParams,
  DocumentLink,
  DocumentLinkParams,
  FoldingRange,
  SelectionRange,
  WorkspaceSymbolParams,
  WorkspaceSymbol,
  DefinitionParams,
  DeclarationParams,
  TypeDefinitionParams,
  ImplementationParams,
  ReferenceParams,
  RenameParams,
  RenameFilesParams,
  PrepareRenameParams,
  WorkspaceEdit,
  CodeActionParams,
  CodeAction,
  Diagnostic,
  CallHierarchyPrepareParams,
  CallHierarchyIncomingCallsParams,
  CallHierarchyOutgoingCallsParams,
  CallHierarchyItem,
  CallHierarchyIncomingCall,
  CallHierarchyOutgoingCall,
  TypeHierarchyPrepareParams,
  TypeHierarchySupertypesParams,
  TypeHierarchySubtypesParams,
  TypeHierarchyItem,
  InlayHint,
  InlayHintParams,
  SignatureHelp,
  SignatureHelpParams,
  CancellationToken,
  RemoteWorkspace,
  Location,
} from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";

/* Modules internes */
import { provideCompletions, resolveCompletion, triggerCharacters, configureCompletions } from "./completion.js";
import { findUniqueModulePathFileMove, formatVitteImportPath, readModuleExports, resolveModuleFiles, vitteImportPathReferences, type CompletionEnvironment } from "./moduleResolver.js";
import {
  documentSymbols,
  definitionAtPositionWithImports,
  declarationAtPositionWithImports,
  typeDefinitionAtPositionWithImports,
  implementationAtPositionWithImports,
  referencesAtPositionWithWorkspace,
  resolveRenameTarget,
  renameReferencesForTarget,
  validateRenameName,
  validateRenameLocations,
  type RenameTarget,
  workspaceSymbols,
  prepareCallHierarchy,
  callHierarchyIncoming,
  callHierarchyOutgoing,
  prepareCompilerCallHierarchy,
  compilerCallHierarchyIncoming,
  compilerCallHierarchyOutgoing,
  compilerCallHierarchyRootUri,
  prepareTypeHierarchy,
  typeHierarchySupertypes,
  typeHierarchySubtypes,
} from "./navigation.js";
import { sourceIndex } from "./sourceSymbols.js";
import { getSemanticTokensLegend, buildSemanticTokens, provideHoverFallback, provideHoverImmediate, provideHoverWithImports } from "./semantic.js";
import { provideInlayHints, type InlayHintPrefs } from "./inlay.js";
import { provideFoldingRanges, provideSelectionRanges } from "./documentFeatures.js";
import { provideDocumentLinks } from "./documentLinks.js";
import { normalizeSignatureHelp, provideSignatureHelpWithImports, setSignatureHelpTrace } from "./signatureHelp.js";
import { getIntelliSenseCapabilities, isCapabilityAdvertised, LANGUAGE_SERVER_VERSION } from "./intellisenseCapabilities.js";
import {
  closePersistentCompilerDocument,
  getCompilerSemanticCacheMetrics,
  notifyPersistentCompilerWorkspace,
  readCompilerSemanticQuery,
  readCompilerSemanticSnapshot,
  requestCompilerSemanticSnapshot,
  requestPersistentCompiler,
  resetCompilerSemanticCacheMetrics,
  setPersistentCompilerDiagnosticsHandler,
  setCompilerSemanticTrace,
  setPersistentCompilerTrace,
  stopPersistentCompilerSessions,
  synchronizePersistentCompilerDocument,
  type CompilerSemanticImport,
  type CompilerSemanticQuery,
} from "./compilerSemantic.js";
import { lintToPublishable } from "./lint.js";
import { registerCommands } from "./commands.js";
import { indexDocument as indexWorkspaceDocument, removeDocument as removeWorkspaceDocument, clearIndex, exportIndexSnapshot, loadIndexSnapshot, getIndex, type IndexSnapshot } from "./indexer.js";
import { WeightedLruCache } from "./weightedLruCache.js";
import { StablePriorityQueue } from "./stablePriorityQueue.js";
import { WorkspaceFileIndex } from "./workspaceFileIndex.js";
import * as fs from "node:fs/promises";
import { createHash } from "node:crypto";
import * as path from "node:path";
import * as os from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolveProjectPath, resolveVitteProjectScope } from "./projectScope";

const createSemanticTokens: (doc: TextDocument) => SemanticTokens = buildSemanticTokens;

interface MetricAggregate {
  count: number;
  totalMs: number;
  maxMs: number;
  lastMs: number;
  lastAt: number;
  lastUri: string;
  lastCount?: number;
  errorCount: number;
  lastError?: string;
  samples: number[];
}

const metricStore = new Map<string, MetricAggregate>();

/* --------------------------- Connection + documents ----------------------- */
const connection: Connection = createConnection(ProposedFeatures.all);
setCompilerSemanticTrace((message) => connection.console.warn(message));
setPersistentCompilerTrace((message) => connection.console.warn(message));
setSignatureHelpTrace((message) => connection.console.warn(message));
const documents = new TextDocuments<TextDocument>(TextDocument);

async function compilerQueryLocations(
  query: CompilerSemanticQuery,
  environment: CompletionEnvironment,
  includeDeclaration: boolean,
  declarationOnly = false,
): Promise<Location[]> {
  const locations: Location[] = [];
  const baseDirectory = environment.projectRoot ?? process.cwd();
  for (const reference of query.references) {
    if (declarationOnly && !reference.declaration) continue;
    if (reference.declaration && !includeDeclaration) continue;
    if (!reference.path || reference.line < 0 || reference.character < 0 || reference.length <= 0) continue;
    const file = path.isAbsolute(reference.path) ? reference.path : path.resolve(baseDirectory, reference.path);
    const uri = pathToFileURL(file).toString();
    let text = documents.get(uri)?.getText();
    if (text === undefined) {
      try {
        text = await fs.readFile(file, "utf8");
      } catch {
        continue;
      }
    }
    const lineText = text.split(/\r\n|\n|\r/)[reference.line] ?? "";
    const character = lspCharacterFromCompilerColumn(lineText, reference.character);
    locations.push({
      uri,
      range: Range.create(
        { line: reference.line, character },
        { line: reference.line, character: character + reference.length },
      ),
    });
  }
  return locations;
}

function locationsFromPersistentCompiler(value: unknown): Location[] | undefined {
  if (value === null) return [];
  const candidates = Array.isArray(value) ? value : [value];
  const locations: Location[] = [];
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return undefined;
    const record = candidate as Record<string, unknown>;
    if (typeof record.uri === "string" && record.range && typeof record.range === "object") {
      locations.push({ uri: record.uri, range: record.range as Range });
      continue;
    }
    if (typeof record.targetUri === "string" && record.targetSelectionRange
      && typeof record.targetSelectionRange === "object") {
      locations.push({ uri: record.targetUri, range: record.targetSelectionRange as Range });
      continue;
    }
    return undefined;
  }
  return locations;
}

function versionedWorkspaceEdit(value: unknown): WorkspaceEdit | null | undefined {
  if (value === null) return null;
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (Array.isArray(record.documentChanges)) {
    return { documentChanges: record.documentChanges as NonNullable<WorkspaceEdit["documentChanges"]> };
  }
  if (!record.changes || typeof record.changes !== "object" || Array.isArray(record.changes)) return undefined;
  const documentChanges: NonNullable<WorkspaceEdit["documentChanges"]> = [];
  for (const [uri, rawEdits] of Object.entries(record.changes as Record<string, unknown>)) {
    if (!Array.isArray(rawEdits)) return undefined;
    const edits: TextEdit[] = [];
    for (const rawEdit of rawEdits) {
      if (!rawEdit || typeof rawEdit !== "object" || Array.isArray(rawEdit)) return undefined;
      const edit = rawEdit as Record<string, unknown>;
      if (!edit.range || typeof edit.range !== "object" || typeof edit.newText !== "string") return undefined;
      edits.push({ range: edit.range as Range, newText: edit.newText });
    }
    documentChanges.push({
      textDocument: { uri, version: documents.get(uri)?.version ?? null },
      edits,
    });
  }
  return { documentChanges };
}

function semanticTokensFromPersistentCompiler(value: unknown): SemanticTokens | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const rawData = (value as Record<string, unknown>).data;
  if (!Array.isArray(rawData) || rawData.length % 5 !== 0
    || !rawData.every((part): part is number => typeof part === "number"
      && Number.isSafeInteger(part) && part >= 0)) return undefined;
  const typeMap = [0, 1, 2, 3, 5, 7, 9, 8, 10];
  const data = [...rawData];
  for (let index = 0; index < data.length; index += 5) {
    const nativeType = data[index + 3] ?? -1;
    const nativeModifiers = data[index + 4] ?? 0;
    const mappedType = typeMap[nativeType];
    if (mappedType === undefined || nativeModifiers > 3) return undefined;
    data[index + 3] = mappedType;
    data[index + 4] = (nativeModifiers & 1) | ((nativeModifiers & 2) << 1);
  }
  return { data };
}

function documentSymbolsFromPersistentCompiler(value: unknown): DocumentSymbol[] | undefined {
  if (value === null) return [];
  if (!Array.isArray(value)) return undefined;
  const symbols: DocumentSymbol[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
    const item = raw as Record<string, unknown>;
    if (typeof item.name !== "string" || !Number.isSafeInteger(item.kind)) return undefined;
    const range = item.range && typeof item.range === "object"
      ? item.range as Range
      : item.location && typeof item.location === "object"
        ? ((item.location as Record<string, unknown>).range as Range | undefined)
        : undefined;
    if (!range) return undefined;
    const selectionRange = item.selectionRange && typeof item.selectionRange === "object"
      ? item.selectionRange as Range
      : range;
    symbols.push({
      name: item.name,
      kind: item.kind as DocumentSymbol["kind"],
      range,
      selectionRange,
      ...(typeof item.detail === "string" ? { detail: item.detail } : {}),
      ...(typeof item.containerName === "string" ? { detail: item.containerName } : {}),
    });
  }
  return symbols;
}

function lspCharacterFromCompilerColumn(line: string, targetColumn: number): number {
  let compilerColumn = 0;
  let utf16Character = 0;
  for (const scalar of line) {
    if (compilerColumn >= targetColumn) break;
    compilerColumn += scalar === "\t" ? 8 - (compilerColumn % 8) : 1;
    utf16Character += scalar.length;
  }
  return utf16Character;
}

function emptySemanticTokens(): SemanticTokens {
  return { data: [] };
}
const semanticTokenHistory = new Map<string, Map<string, number[]>>();
let semanticTokenResultSequence = 0;

function rememberSemanticTokens(uri: string, data: number[]): string {
  const resultId = `vitte-${++semanticTokenResultSequence}`;
  // Large documents still receive correct full semantic tokens, but do not
  // retain oversized snapshots solely to calculate future deltas.
  if (data.length > 50_000) return resultId;
  let history = semanticTokenHistory.get(uri);
  if (!history) {
    history = new Map<string, number[]>();
    semanticTokenHistory.set(uri, history);
  }
  semanticTokenHistory.delete(uri);
  semanticTokenHistory.set(uri, history);
  history.set(resultId, data);
  while (history.size > 2) history.delete(history.keys().next().value!);
  while (semanticTokenHistory.size > 32) semanticTokenHistory.delete(semanticTokenHistory.keys().next().value!);
  return resultId;
}

/* ------------------------------- Configuration --------------------------- */
interface ServerSettings {
  trace: "off" | "messages" | "verbose";
  traceSampleRate: number;
  lintDebounceMs: number;
  maxFileSizeKB: number; // above this limit, skip lint + semantic tokens to preserve perf
  requestTimeoutMs: number;
  requestTimeouts: {
    completion?: number;
    hover?: number;
    definition?: number;
    references?: number;
    rename?: number;
    documentSymbols?: number;
    workspaceSymbols?: number;
    semanticTokens?: number;
    inlayHints?: number;
    signatureHelp?: number;
  };
  requestMaxConcurrent: number;
  indexerMaxRssMB: number;
  indexerCacheEnabled: boolean;
  workspaceScan: {
    maxFiles?: number;
    maxFileSizeMB?: number;
    maxTotalSizeMB?: number;
    maxDurationMs?: number;
    maxDirectories?: number;
  };
  lint: {
    maxLineLength?: number;
    allowTabs?: boolean;
    allowTrailingWhitespace?: boolean;
    enableStyleRules?: boolean;
  };
  inlayHints: {
    parameterHints?: boolean;
    typeHints?: boolean;
    returnHints?: boolean;
    aliasHints?: boolean;
  };
  completion: {
    enabledInComments?: boolean;
    enabledInStrings?: boolean;
    includeSnippets?: boolean;
    workspaceSymbols?: boolean;
    maxItems?: number;
  };
  features: {
    completion: boolean;
    hover: boolean;
    definition: boolean;
    declaration: boolean;
    typeDefinition: boolean;
    implementation: boolean;
    references: boolean;
    rename: boolean;
    documentSymbols: boolean;
    workspaceSymbols: boolean;
    semanticTokens: boolean;
    lint: boolean;
    inlayHints: boolean;
    signatureHelp: boolean;
  };
}

const DEFAULT_SETTINGS: ServerSettings = {
  trace: "off",
  traceSampleRate: 0.01,
  lintDebounceMs: 200,
  maxFileSizeKB: 1024, // 1 MB
  requestTimeoutMs: 1500,
  requestTimeouts: { workspaceSymbols: 2500, references: 10000, rename: 15000 },
  requestMaxConcurrent: 4,
  indexerMaxRssMB: 1024,
  indexerCacheEnabled: true,
  workspaceScan: {
    maxFiles: 100_000,
    maxFileSizeMB: 8,
    maxTotalSizeMB: 256,
    maxDurationMs: 10000,
    maxDirectories: 250_000,
  },
  lint: {},
  inlayHints: {
    parameterHints: true,
    typeHints: true,
    returnHints: false,
    aliasHints: false,
  },
  completion: {
    enabledInComments: false,
    enabledInStrings: false,
    includeSnippets: true,
    workspaceSymbols: false,
    maxItems: 200,
  },
  features: {
    completion: true,
    hover: true,
    definition: true,
    declaration: true,
    typeDefinition: true,
    implementation: true,
    references: true,
    rename: true,
    documentSymbols: true,
    workspaceSymbols: true,
    semanticTokens: true,
    lint: true,
    inlayHints: true,
    signatureHelp: true,
  },
};

let globalSettings: ServerSettings = { ...DEFAULT_SETTINGS };
let hasConfigurationCapability = false;
let clientSupportsWorkspaceFolders = false;
let workspaceRoot: string | undefined;
let workspaceRoots: string[] | undefined;
let clientSupportsDocumentChanges = false;
let serverShuttingDown = false;
let configurationRequestSequence = 0;
let configurationRevision = 0;
let workspaceContentRevision = 0;
let workspaceFolderRequestSequence = 0;
const SCOPED_CONFIGURATION_TIMEOUT_MS = 500;
const SCOPED_CONFIGURATION_RETRY_MS = 2000;
const MAX_SCOPED_CONFIGURATION_CACHE_ENTRIES = 24;
const scopedConfigurationCache = new Map<string, {
  expiresAt: number;
  result: Promise<Record<string, unknown>>;
}>();

connection.onInitialize((params: InitializeParams): InitializeResult => {
  const capabilities = params.capabilities;
  hasConfigurationCapability = !!capabilities.workspace?.configuration;
  clientSupportsWorkspaceFolders = Boolean(capabilities.workspace?.workspaceFolders);
  clientSupportsDocumentChanges = Boolean(capabilities.workspace?.workspaceEdit?.documentChanges);
  const initialRoots = (params.workspaceFolders ?? [])
    .map((folder) => folder.uri.startsWith("file://") ? fileURLToPath(folder.uri) : "")
    .filter((root): root is string => root.length > 0);
  if (initialRoots.length > 0) {
    workspaceRoots = initialRoots;
    workspaceRoot = initialRoots[0];
  } else if (params.rootUri?.startsWith("file://")) {
    workspaceRoot = fileURLToPath(params.rootUri);
    workspaceRoots = [workspaceRoot];
  }

  const legend: SemanticTokensLegend = getSemanticTokensLegend();

  const serverCapabilities: NonNullable<InitializeResult["capabilities"]> = {
    textDocumentSync: TextDocumentSyncKind.Incremental,
  };
  if (capabilities.workspace?.workspaceFolders) {
    serverCapabilities.workspace = {
      workspaceFolders: { changeNotifications: true },
    };
  }
  if (capabilities.workspace?.fileOperations?.willRename) {
    serverCapabilities.workspace = {
      ...serverCapabilities.workspace,
      fileOperations: {
        willRename: {
          filters: [".vit", ".vitl"].map((extension) => ({
            scheme: "file",
            pattern: { glob: `**/*${extension}`, matches: "file" as const },
          })),
        },
      },
    };
  }
  if (isCapabilityAdvertised("completion")) {
    serverCapabilities.completionProvider = { triggerCharacters: triggerCharacters(), resolveProvider: true };
  }
  if (isCapabilityAdvertised("hover")) serverCapabilities.hoverProvider = true;
  if (isCapabilityAdvertised("signature-help")) {
    serverCapabilities.signatureHelpProvider = { triggerCharacters: ["(", ",", "{", ":"], retriggerCharacters: [",", ":"] };
  }
  if (isCapabilityAdvertised("document-symbols")) serverCapabilities.documentSymbolProvider = true;
  if (isCapabilityAdvertised("workspace-symbols")) serverCapabilities.workspaceSymbolProvider = true;
  if (isCapabilityAdvertised("definition")) serverCapabilities.definitionProvider = true;
  if (isCapabilityAdvertised("declaration")) serverCapabilities.declarationProvider = true;
  if (isCapabilityAdvertised("type-definition")) serverCapabilities.typeDefinitionProvider = true;
  if (isCapabilityAdvertised("implementation")) serverCapabilities.implementationProvider = true;
  if (isCapabilityAdvertised("references")) serverCapabilities.referencesProvider = true;
  if (isCapabilityAdvertised("rename")) serverCapabilities.renameProvider = { prepareProvider: true };
  if (isCapabilityAdvertised("code-actions")) {
    serverCapabilities.codeActionProvider = { codeActionKinds: ["quickfix", "source.organizeImports", "source.fixAll.vitte"] };
  }
  if (isCapabilityAdvertised("semantic-tokens")) {
    serverCapabilities.semanticTokensProvider = { legend, full: { delta: true }, range: false };
  }
  if (isCapabilityAdvertised("inlay-hints")) serverCapabilities.inlayHintProvider = true;
  if (isCapabilityAdvertised("code-lens")) serverCapabilities.codeLensProvider = { resolveProvider: false };
  if (isCapabilityAdvertised("folding-ranges")) serverCapabilities.foldingRangeProvider = true;
  if (isCapabilityAdvertised("selection-ranges")) serverCapabilities.selectionRangeProvider = true;
  if (isCapabilityAdvertised("document-links")) serverCapabilities.documentLinkProvider = { resolveProvider: false };
  if (isCapabilityAdvertised("call-hierarchy")) serverCapabilities.callHierarchyProvider = true;
  if (isCapabilityAdvertised("type-hierarchy")) serverCapabilities.typeHierarchyProvider = true;

  const result: InitializeResult = {
    capabilities: serverCapabilities,
    serverInfo: { name: "vitte-language-server", version: LANGUAGE_SERVER_VERSION },
  };

  return result;
});

connection.onInitialized(() => {
  workspaceFileIndex.configure(
    workspaceRoots ?? [],
    globalSettings.workspaceScan.maxFiles ?? 100_000,
    globalSettings.workspaceScan.maxDirectories ?? 250_000,
  );
  if (clientSupportsWorkspaceFolders) {
    connection.workspace.onDidChangeWorkspaceFolders(async (event) => {
      const requestSequence = ++workspaceFolderRequestSequence;
      configurationRevision += 1;
      workspaceContentRevision += 1;
      try {
        const folders = await connection.workspace.getWorkspaceFolders();
        if (!folders || requestSequence !== workspaceFolderRequestSequence) return;
        workspaceRoots = folders.map((folder) => folder.uri.startsWith("file://") ? fileURLToPath(folder.uri) : "").filter(Boolean);
        workspaceRoot = workspaceRoots[0];
        workspaceFileIndex.configure(
          workspaceRoots,
          globalSettings.workspaceScan.maxFiles ?? 100_000,
          globalSettings.workspaceScan.maxDirectories ?? 250_000,
        );
        workspaceSourceCache.clear();
        clearIndex();
        await notifyPersistentCompilerWorkspace(undefined, "workspace/didChangeWorkspaceFolders", { event });
        for (const doc of documents.all()) safeIndexDocument(doc);
        for (const doc of documents.all()) void syncPersistentDocument(doc.uri, "change");
      } catch (error) {
        logErr("workspaceFolders.changed", error);
      }
    });
  }
  registerCommands(connection);
  if (hasConfigurationCapability) {
    void connection.client.register(DidChangeConfigurationNotification.type, undefined);
  }
  // Watch classiques pour compat large versions du client
  connection.onDidChangeWatchedFiles((change) => {
    let invalidateSources = false;
    let invalidateProjectState = false;
    for (const ev of change.changes) {
      let filePath = "";
      try { if (ev.uri.startsWith("file://")) filePath = fileURLToPath(ev.uri); } catch { /* malformed URI */ }
      const name = path.basename(filePath).toLocaleLowerCase();
      if (/\.(?:vit|vitl)$/i.test(filePath)) {
        invalidateSources = true;
        invalidateWorkspaceSourceCacheForUri(ev.uri);
        void workspaceFileIndex.apply(ev.uri, ev.type === FileChangeType.Deleted ? "deleted" : ev.type === FileChangeType.Created ? "created" : "changed");
        if (ev.type === FileChangeType.Deleted) {
          removeWorkspaceDocument(ev.uri);
          compilerDiagnosticsCache.delete(ev.uri);
          void connection.sendDiagnostics({ uri: ev.uri, diagnostics: [] });
        }
      }
      if (name === "vitte.toml") {
        invalidateProjectState = true;
      }
    }
    void notifyPersistentCompilerWorkspace(undefined, "workspace/didChangeWatchedFiles", change);
    if (invalidateSources) workspaceContentRevision += 1;
    if (invalidateProjectState) {
      configurationRevision += 1;
      workspaceContentRevision += 1;
      workspaceSourceCache.clear();
      lintResultCache.clear();
      compilerDiagnosticsCache.clear();
      clearIndex();
      for (const doc of documents.all()) {
        void connection.sendDiagnostics({ uri: doc.uri, diagnostics: [] });
        safeIndexDocument(doc);
        scheduleLint(doc);
        void syncPersistentDocument(doc.uri, "change");
      }
    }
  });
  connection.onNotification("workspace/didRenameFiles", (params: unknown) => {
    if (!params || typeof params !== "object" || !Array.isArray((params as { files?: unknown }).files)) return;
    void notifyPersistentCompilerWorkspace(undefined, "workspace/didRenameFiles", params);
    for (const value of (params as { files: unknown[] }).files) {
      if (!value || typeof value !== "object") continue;
      const file = value as { oldUri?: unknown; newUri?: unknown };
      if (typeof file.oldUri !== "string" || typeof file.newUri !== "string") continue;
      void workspaceFileIndex.rename(file.oldUri, file.newUri);
      invalidateWorkspaceSourceCacheForUri(file.oldUri);
      invalidateWorkspaceSourceCacheForUri(file.newUri);
      removeWorkspaceDocument(file.oldUri);
      workspaceContentRevision += 1;
    }
  });
  void loadIndexCache();
});

connection.onRequest("vitte/metrics", () => {
  const snapshot = Array.from(metricStore.entries()).map(([name, data]) => ({
    name,
    count: data.count,
    averageMs: data.count > 0 ? data.totalMs / data.count : 0,
    maxMs: data.maxMs,
    lastMs: data.lastMs,
    lastAt: data.lastAt,
    lastUri: data.lastUri,
    lastCount: data.lastCount ?? null,
    p50Ms: percentile(data.samples, 50),
    p95Ms: percentile(data.samples, 95),
    p99Ms: percentile(data.samples, 99),
    errorCount: data.errorCount,
    lastError: data.lastError ?? null,
  }));
  snapshot.sort((a, b) => b.averageMs - a.averageMs);
  return snapshot;
});

connection.onRequest("vitte/metrics.reset", () => {
  metricStore.clear();
  workspaceSourceCache.resetStats();
  resetCompilerSemanticCacheMetrics();
  return { ok: true };
});

connection.onRequest("vitte/cacheMetrics", () => {
  const source = workspaceSourceCache.stats;
  const semantic = getCompilerSemanticCacheMetrics();
  return {
    workspaceSource: {
      ...source,
      maxWeight: WORKSPACE_SOURCE_CACHE_MAX_BYTES,
      hitRate: source.hits + source.misses > 0 ? source.hits / (source.hits + source.misses) : 0,
    },
    compilerSemantic: {
      snapshots: { ...semantic.snapshots, maxWeight: semantic.maxSnapshotWeight },
      queries: { ...semantic.queries, maxWeight: semantic.maxQueryWeight },
      processStarts: semantic.processStarts,
      persistent: semantic.persistent,
    },
  };
});

connection.onRequest("vitte/ping", () => {
  return { ok: true, ts: Date.now() };
});

connection.onRequest("vitte/intellisenseCapabilities", () => {
  return getIntelliSenseCapabilities(globalSettings.features);
});

connection.onRequest("vitte/capabilityMatrix", () => {
  return getIntelliSenseCapabilities(globalSettings.features);
});

interface SymbolGraphNode {
  id: string;
  name: string;
  kind: number;
  uri: string;
  line: number;
  character: number;
  containerName?: string;
}

interface SymbolGraphEdge {
  from: string;
  to: string;
  type: "contains";
}

interface SymbolGraphPayload {
  schemaVersion: 1;
  generatedAt: string;
  stats: {
    documents: number;
    symbols: number;
    edges: number;
  };
  nodes: SymbolGraphNode[];
  edges: SymbolGraphEdge[];
  truncated: boolean;
}

connection.onRequest("vitte/symbolGraph", (params?: unknown): SymbolGraphPayload => {
  const maxNodes = readNumberField(params, "maxNodes", 40000, 5000, 200000);
  const index = getIndex();
  const nodes: SymbolGraphNode[] = [];
  const byUriName = new Map<string, string[]>();
  let truncated = false;
  let documents = 0;

  for (const [uri, symbols] of index.entries()) {
    documents += 1;
    for (const s of symbols) {
      if (nodes.length >= maxNodes) {
        truncated = true;
        break;
      }
      const id = `${uri}#${s.line}:${s.character}:${s.kind}:${s.name}`;
      const node: SymbolGraphNode = {
        id,
        name: s.name,
        kind: s.kind,
        uri,
        line: s.line,
        character: s.character,
      };
      if (s.containerName) node.containerName = s.containerName;
      nodes.push(node);
      const key = `${uri}::${s.name}`;
      const list = byUriName.get(key);
      if (list) list.push(id);
      else byUriName.set(key, [id]);
    }
    if (truncated) break;
  }

  const edges: SymbolGraphEdge[] = [];
  for (const n of nodes) {
    if (!n.containerName) continue;
    const key = `${n.uri}::${n.containerName}`;
    const candidates = byUriName.get(key);
    if (!candidates || candidates.length === 0) continue;
    edges.push({ from: candidates[0], to: n.id, type: "contains" });
  }

  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    stats: {
      documents,
      symbols: nodes.length,
      edges: edges.length,
    },
    nodes,
    edges,
    truncated,
  };
});

connection.onShutdown(async () => {
  serverShuttingDown = true;
  for (const t of lintTimers.values()) clearTimeout(t);
  lintTimers.clear();
  for (const timer of indexTimers.values()) clearTimeout(timer);
  indexTimers.clear();
  lintQueue.length = 0;
  lintQueued.clear();
  lintResultCache.clear();
  semanticTokenHistory.clear();
  workspaceSourceCache.clear();
  await saveIndexCache();
  clearIndex();
  await stopPersistentCompilerSessions();
});

/* ------------------------------- Config updates --------------------------- */
async function applyConfiguration(): Promise<void> {
  const requestSequence = ++configurationRequestSequence;
  const workspace = Reflect.get(connection, "workspace") as RemoteWorkspace | undefined;
  if (hasConfigurationCapability && workspace) {
    try {
      const cfg = await workspace.getConfiguration({ section: "vitte" }) as Partial<ServerSettings> | null | undefined;
      const lintCfg = await workspace.getConfiguration({ section: "vitte.lint" }) as Partial<ServerSettings["lint"]> | null | undefined;
      const completionCfg = await workspace.getConfiguration({ section: "vitte.completion" }) as Partial<ServerSettings["completion"]> | null | undefined;
      const merged: ServerSettings = { ...DEFAULT_SETTINGS, ...(cfg ?? {}) };
      merged.lint = { ...DEFAULT_SETTINGS.lint, ...(lintCfg ?? {}) };
      merged.features = { ...DEFAULT_SETTINGS.features, ...(cfg?.features ?? {}) };
      merged.inlayHints = { ...DEFAULT_SETTINGS.inlayHints, ...(cfg?.inlayHints ?? {}) };
      merged.completion = {
        ...DEFAULT_SETTINGS.completion,
        ...(cfg?.completion ?? {}),
        ...(completionCfg ?? {}),
      };
      merged.workspaceScan = {
        ...DEFAULT_SETTINGS.workspaceScan,
        ...(cfg?.workspaceScan ?? {}),
      };
      merged.lintDebounceMs = clampNumber(merged.lintDebounceMs, 0, 2000, DEFAULT_SETTINGS.lintDebounceMs);
      merged.maxFileSizeKB = clampNumber(merged.maxFileSizeKB, 64, 10000, DEFAULT_SETTINGS.maxFileSizeKB);
      merged.requestTimeoutMs = clampNumber(merged.requestTimeoutMs, 100, 5000, DEFAULT_SETTINGS.requestTimeoutMs);
      merged.traceSampleRate = clampNumber(merged.traceSampleRate, 0, 1, DEFAULT_SETTINGS.traceSampleRate);
      merged.requestMaxConcurrent = clampNumber(merged.requestMaxConcurrent, 1, 32, DEFAULT_SETTINGS.requestMaxConcurrent);
      merged.indexerMaxRssMB = clampNumber(merged.indexerMaxRssMB, 256, 8192, DEFAULT_SETTINGS.indexerMaxRssMB);
      merged.indexerCacheEnabled = cfg?.indexerCacheEnabled ?? DEFAULT_SETTINGS.indexerCacheEnabled;
      merged.workspaceScan.maxFiles = clampNumber(merged.workspaceScan.maxFiles ?? DEFAULT_SETTINGS.workspaceScan.maxFiles!, 64, 100000, DEFAULT_SETTINGS.workspaceScan.maxFiles!);
      merged.workspaceScan.maxFileSizeMB = clampNumber(merged.workspaceScan.maxFileSizeMB ?? DEFAULT_SETTINGS.workspaceScan.maxFileSizeMB!, 1, 256, DEFAULT_SETTINGS.workspaceScan.maxFileSizeMB!);
      merged.workspaceScan.maxTotalSizeMB = clampNumber(merged.workspaceScan.maxTotalSizeMB ?? DEFAULT_SETTINGS.workspaceScan.maxTotalSizeMB!, 16, 8192, DEFAULT_SETTINGS.workspaceScan.maxTotalSizeMB!);
      merged.workspaceScan.maxDurationMs = clampNumber(merged.workspaceScan.maxDurationMs ?? DEFAULT_SETTINGS.workspaceScan.maxDurationMs!, 500, 60000, DEFAULT_SETTINGS.workspaceScan.maxDurationMs!);
      merged.workspaceScan.maxDirectories = clampNumber(merged.workspaceScan.maxDirectories ?? DEFAULT_SETTINGS.workspaceScan.maxDirectories!, 256, 250000, DEFAULT_SETTINGS.workspaceScan.maxDirectories!);
      merged.requestTimeouts = { ...DEFAULT_SETTINGS.requestTimeouts, ...(cfg?.requestTimeouts ?? {}) };
      if (requestSequence !== configurationRequestSequence) return;
      globalSettings = merged;
      configureCompletions(globalSettings.completion);
    } catch {
      if (requestSequence !== configurationRequestSequence) return;
      globalSettings = { ...DEFAULT_SETTINGS };
      configureCompletions(globalSettings.completion);
    }
  } else {
    if (requestSequence !== configurationRequestSequence) return;
    globalSettings = { ...DEFAULT_SETTINGS };
    configureCompletions(globalSettings.completion);
  }
  configurationRevision += 1;
  // Configuration affects diagnostics and feature output even when the source
  // text did not change. Drop derived state before scheduling fresh results.
  lintResultCache.clear();
  compilerDiagnosticsCache.clear();
  workspaceSourceCache.clear();
  clearIndex();
  for (const doc of documents.all()) {
    safeIndexDocument(doc);
    scheduleLint(doc);
    void syncPersistentDocument(doc.uri, "change");
  }
}

connection.onDidChangeConfiguration(() => {
  configurationRevision += 1;
  for (const timer of lintTimers.values()) clearTimeout(timer);
  lintTimers.clear();
  lintQueue.length = 0;
  lintQueued.clear();
  lintResultCache.clear();
  for (const doc of documents.all()) void connection.sendDiagnostics({ uri: doc.uri, diagnostics: [] });
  void applyConfiguration();
});

/* --------------------------------- Guards -------------------------------- */
function tooLarge(doc: TextDocument, maxBytes = (globalSettings.maxFileSizeKB | 0) * 1024): boolean {
  return Buffer.byteLength(doc.getText(), "utf8") > maxBytes;
}

function cancelled(token?: CancellationToken): boolean { return !!token?.isCancellationRequested; }

class RequestTimeoutError extends Error {
  constructor() {
    super("Request timed out");
    this.name = "RequestTimeoutError";
  }
}

function documentIsCurrent(doc: TextDocument, token?: CancellationToken, expectedConfigurationRevision = configurationRevision): boolean {
  return !cancelled(token) && configurationRevision === expectedConfigurationRevision && documents.get(doc.uri)?.version === doc.version;
}

function requestDocumentIsCurrent(
  doc: TextDocument,
  requestedVersion: number | undefined,
  token: CancellationToken | undefined,
  requestedConfigurationRevision: number,
): boolean {
  return doc.version === requestedVersion && documentIsCurrent(doc, token, requestedConfigurationRevision);
}

async function resolveWorkspaceRoot(): Promise<string | undefined> {
  if (workspaceRoot) return workspaceRoot;
  try {
    const folders = await connection.workspace.getWorkspaceFolders();
    if (!folders || folders.length === 0) return undefined;
    const first = folders[0].uri;
    if (first.startsWith("file://")) {
      workspaceRoot = fileURLToPath(first);
      return workspaceRoot;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

async function resolveWorkspaceRoots(): Promise<string[]> {
  if (workspaceRoots && workspaceRoots.length > 0) return workspaceRoots;
  try {
    const folders = await connection.workspace.getWorkspaceFolders();
    if (!folders || folders.length === 0) return [];
    workspaceRoots = folders
      .map((f) => (f.uri.startsWith("file://") ? fileURLToPath(f.uri) : ""))
      .filter((p) => !!p);
    if (!workspaceRoot && workspaceRoots.length > 0) workspaceRoot = workspaceRoots[0];
    return workspaceRoots;
  } catch {
    return workspaceRoot ? [workspaceRoot] : [];
  }
}

async function resolveCompletionEnvironment(uri: string): Promise<CompletionEnvironment> {
  const roots = await resolveWorkspaceRoots();
  const workspace = Reflect.get(connection, "workspace") as RemoteWorkspace | undefined;
  let config: Record<string, unknown> = {};
  if (workspace && hasConfigurationCapability) {
    config = await getScopedVitteConfiguration(workspace, uri);
  }
  const readSetting = (key: string): unknown => {
    if (Object.prototype.hasOwnProperty.call(config, key)) return config[key];
    let current: unknown = config;
    for (const segment of key.split(".")) {
      if (!current || typeof current !== "object") return undefined;
      current = (current as Record<string, unknown>)[segment];
    }
    return current;
  };
  const configuredRoot = readSetting("project.root");
  const scope = resolveVitteProjectScope(uri, roots, typeof configuredRoot === "string" ? configuredRoot : undefined);
  const folderRoot = scope.workspaceRoot;
  const projectRoot = scope.projectRoot;
  const configuredPaths = readSetting("modulePaths");
  const modulePaths = Array.isArray(configuredPaths)
    ? configuredPaths.filter((value): value is string => typeof value === "string" && value.trim().length > 0).map((value) => resolveProjectPath(value.trim(), projectRoot))
    : [];
  const configuredCompiler = readSetting("compiler.path");
  const compilerPath = typeof configuredCompiler === "string" && configuredCompiler.trim()
    ? resolveProjectPath(configuredCompiler.trim(), folderRoot)
    : undefined;
  // A document receives only its own workspace folder and project roots. This
  // keeps module lookup isolated when multi-root folders use different toolchains.
  return { workspaceRoots: [folderRoot], projectRoot, modulePaths, compilerPath };
}

async function syncPersistentDocument(
  uri: string,
  action: "open" | "change" | "save",
): Promise<void> {
  if (serverShuttingDown) return;
  const initial = documents.get(uri);
  if (!initial) return;
  try {
    const environment = await resolveCompletionEnvironment(uri);
    const current = documents.get(uri);
    if (!current || (action !== "save" && current.version < initial.version)) return;
    await synchronizePersistentCompilerDocument(current, environment, action);
  } catch (error) {
    logErr("compilerDocumentSync", error);
  }
}

function getScopedVitteConfiguration(
  workspace: RemoteWorkspace,
  uri: string,
): Promise<Record<string, unknown>> {
  const cacheKey = `${uri}\0${configurationRevision}`;
  const cached = scopedConfigurationCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    scopedConfigurationCache.delete(cacheKey);
    scopedConfigurationCache.set(cacheKey, cached);
    return cached.result;
  }
  if (cached) scopedConfigurationCache.delete(cacheKey);

  const entry = {
    expiresAt: Number.POSITIVE_INFINITY,
    result: Promise.resolve({}),
  };
  entry.result = withTimeout(
    Promise.resolve(workspace.getConfiguration({ scopeUri: uri, section: "vitte" })),
    SCOPED_CONFIGURATION_TIMEOUT_MS,
  ).then((value): Record<string, unknown> => {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
    return {};
  }).catch((error: unknown) => {
    entry.expiresAt = Date.now() + SCOPED_CONFIGURATION_RETRY_MS;
    connection.console.warn(
      `[configuration] Failed to load scoped Vitte settings for ${safeDocumentLabel(uri)}: ${formatError(error)}`,
    );
    return {};
  });

  scopedConfigurationCache.set(cacheKey, entry);
  while (scopedConfigurationCache.size > MAX_SCOPED_CONFIGURATION_CACHE_ENTRIES) {
    const oldest = scopedConfigurationCache.keys().next().value;
    if (!oldest) break;
    scopedConfigurationCache.delete(oldest);
  }
  return entry.result;
}

async function getIndexCachePath(): Promise<string | undefined> {
  const root = await resolveWorkspaceRoot();
  if (!root) return undefined;
  return path.join(root, ".vitte", "index-cache.json");
}

async function getIndexCachePaths(): Promise<string[]> {
  const roots = await resolveWorkspaceRoots();
  if (roots.length === 0) {
    const one = await getIndexCachePath();
    return one ? [one] : [];
  }
  return roots.map((r) => path.join(r, ".vitte", "index-cache.json"));
}

async function resolveInlayPrefs(uri: string): Promise<Partial<InlayHintPrefs>> {
  const workspace = Reflect.get(connection, "workspace") as RemoteWorkspace | undefined;
  if (!workspace || !hasConfigurationCapability) {
    return { ...globalSettings.inlayHints };
  }
  try {
    const scoped = await workspace.getConfiguration({ scopeUri: uri, section: "vitte.inlayHints" }) as Partial<InlayHintPrefs> | null | undefined;
    return {
      parameterHints: scoped?.parameterHints ?? globalSettings.inlayHints.parameterHints ?? true,
      typeHints: scoped?.typeHints ?? globalSettings.inlayHints.typeHints ?? true,
      returnHints: scoped?.returnHints ?? globalSettings.inlayHints.returnHints ?? true,
      aliasHints: scoped?.aliasHints ?? globalSettings.inlayHints.aliasHints ?? true,
    };
  } catch {
    return { ...globalSettings.inlayHints };
  }
}

function isIndexSnapshot(value: unknown): value is IndexSnapshot {
  if (!value || typeof value !== "object") return false;
  const v = value as { version?: unknown; entries?: unknown };
  return v.version === 3 && Array.isArray(v.entries);
}

async function loadIndexCache(): Promise<void> {
  if (!globalSettings.indexerCacheEnabled) return;
  const folderSequence = workspaceFolderRequestSequence;
  const cachePaths = await getIndexCachePaths();
  if (cachePaths.length === 0 || folderSequence !== workspaceFolderRequestSequence) return;
  const mergedEntries: IndexSnapshot["entries"] = [];
  for (const cachePath of cachePaths) {
    try {
      const cacheStat = await fs.stat(cachePath);
      if (!cacheStat.isFile() || cacheStat.size > 32 * 1024 * 1024) continue;
      const raw = await fs.readFile(cachePath, "utf8");
      const parsed = JSON.parse(raw) as unknown;
      const snapshot: IndexSnapshot | null = isIndexSnapshot(parsed) ? parsed : null;
      if (!snapshot) continue;
      const cacheRoot = path.dirname(path.dirname(cachePath));
      let validatedBytes = 0;
      for (const entry of snapshot.entries.slice(0, 4096)) {
        if (mergedEntries.length >= 4096) break;
        if (validatedBytes >= 16 * 1024 * 1024) break;
        if (!isPathWithinRoots(entry.uri, [cacheRoot])) continue;
        try {
          const sourcePath = fileURLToPath(entry.uri);
          const sourceStat = await fs.stat(sourcePath);
          if (!sourceStat.isFile() || sourceStat.size > 1024 * 1024 || validatedBytes + sourceStat.size > 16 * 1024 * 1024) continue;
          const currentText = await fs.readFile(sourcePath, "utf8");
          validatedBytes += sourceStat.size;
          // Cache snapshots can outlive branch switches. Only restore entries
          // whose current disk content still matches the cached source hash.
          if (fastHash(currentText) === entry.hash) mergedEntries.push(entry);
        } catch { /* removed or inaccessible since the snapshot */ }
      }
      connection.console.log(`[index] validated cache ${cachePath} (${mergedEntries.length} current files)`);
    } catch {
      // ignore cache errors
    }
  }
  if (mergedEntries.length > 0 && folderSequence === workspaceFolderRequestSequence) {
    const unique = new Map<string, IndexSnapshot["entries"][number]>();
    for (const e of mergedEntries) unique.set(e.uri, e);
    const count = loadIndexSnapshot({ version: 3, entries: Array.from(unique.values()) });
    // Open buffers are authoritative, including unsaved contents.
    for (const doc of documents.all()) indexWorkspaceDocument(doc);
    connection.console.log(`[index] merged cache (${count} files)`);
  }
}

async function saveIndexCache(): Promise<void> {
  if (!globalSettings.indexerCacheEnabled) return;
  const cachePaths = await getIndexCachePaths();
  if (cachePaths.length === 0) return;
  const snapshot = exportIndexSnapshot();
  for (const cachePath of cachePaths) {
    try {
      const cacheRoot = path.dirname(path.dirname(cachePath));
      const scopedSnapshot: IndexSnapshot = {
        version: 3,
        entries: snapshot.entries.filter((entry) => isPathWithinRoots(entry.uri, [cacheRoot])).slice(0, 4096),
      };
      await fs.mkdir(path.dirname(cachePath), { recursive: true });
      const temporaryPath = `${cachePath}.${process.pid}.tmp`;
      await fs.writeFile(temporaryPath, JSON.stringify(scopedSnapshot), "utf8");
      await fs.rename(temporaryPath, cachePath);
    } catch {
      await fs.unlink(`${cachePath}.${process.pid}.tmp`).catch(() => undefined);
      // ignore cache errors
    }
  }
}

/* --------------------------------- Handlers ------------------------------- */

const breaker = { consecutiveErrors: 0, until: 0 };
const BREAKER_THRESHOLD = 5;
const BREAKER_COOLDOWN_MS = 30000;
const MAX_QUEUED_REQUESTS = 64;
interface QueuedRequest {
  run(): void;
}
const requestQueue = new StablePriorityQueue<QueuedRequest>();
let activeRequests = 0;
const boundaryTraceAt = new Map<string, number>();

function traceBoundaryInput(kind: string, count: number): void {
  const nowMs = Date.now();
  if (nowMs - (boundaryTraceAt.get(kind) ?? 0) < 10_000) return;
  boundaryTraceAt.set(kind, nowMs);
  while (boundaryTraceAt.size > 16) boundaryTraceAt.delete(boundaryTraceAt.keys().next().value!);
  connection.console.warn(`[input] ignored ${count} malformed ${kind} item${count === 1 ? "" : "s"}.`);
}

function isBreakerActive(): boolean {
  return Date.now() < breaker.until;
}

function recordSuccess(): void {
  breaker.consecutiveErrors = 0;
}

function recordFailure(): void {
  breaker.consecutiveErrors += 1;
  if (breaker.consecutiveErrors >= BREAKER_THRESHOLD) {
    breaker.until = Date.now() + BREAKER_COOLDOWN_MS;
  }
}

function featureEnabled(name: keyof ServerSettings["features"]): boolean {
  return Boolean(globalSettings.features?.[name]);
}

async function withTimeout<T>(task: Promise<T>, ms: number): Promise<T> {
  if (ms <= 0) return task;
  let tid: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    tid = setTimeout(() => reject(new RequestTimeoutError()), ms);
  });
  try {
    return await Promise.race([task, timeout]);
  } finally {
    if (tid) clearTimeout(tid);
  }
}

function timeoutFor(feature: keyof ServerSettings["requestTimeouts"]): number {
  const per = globalSettings.requestTimeouts?.[feature];
  const configured = typeof per === "number" && Number.isFinite(per) && per > 0
    ? per
    : globalSettings.requestTimeoutMs;
  // The compiler's interactive frontend can take 750ms after a document edit.
  // Keep the outer hover deadline above that analysis budget so fallback does
  // not race and cancel a valid persistent-server response at 300ms.
  return feature === "hover" ? Math.max(1500, configured) : configured;
}

async function withBackpressure<T>(fn: () => Promise<T>, token?: CancellationToken, priority = 0): Promise<T> {
  if (cancelled(token)) throw new Error("Request cancelled.");
  const max = Math.max(1, globalSettings.requestMaxConcurrent | 0);
  if (activeRequests >= max) {
    if (requestQueue.size >= MAX_QUEUED_REQUESTS) {
      connection.console.warn(`[request] queue full (${MAX_QUEUED_REQUESTS}); rejecting request`);
      throw new Error("Language server is busy; retry the request shortly.");
    }
    return new Promise<T>((resolve, reject) => {
      // The callback can fire before onCancellationRequested returns its subscription.
      // eslint-disable-next-line prefer-const
      let cancellationSubscription: { dispose(): void } | undefined;
      const queuedTask: QueuedRequest = {
        run: () => {
          cancellationSubscription?.dispose();
          if (cancelled(token)) { reject(new Error("Request cancelled.")); return; }
          void withBackpressure(fn, token, priority).then(resolve, reject);
        },
      };
      cancellationSubscription = token?.onCancellationRequested(() => {
        if (!requestQueue.remove(queuedTask)) return;
        cancellationSubscription?.dispose();
        reject(new Error("Request cancelled."));
      });
      requestQueue.enqueue(queuedTask, priority);
      if (cancelled(token)) {
        requestQueue.remove(queuedTask);
        cancellationSubscription?.dispose();
        reject(new Error("Request cancelled."));
      }
    });
  }
  activeRequests += 1;
  try {
    return await fn();
  } finally {
    activeRequests -= 1;
    if (requestQueue.size > 0 && activeRequests < max) {
      requestQueue.dequeue()?.run();
    }
  }
}

const unavailableNotices = new Set<string>();

function explainUnavailable(feature: string, reason: string): void {
  const key = `${feature}:${reason}`;
  if (unavailableNotices.has(key)) return;
  if (unavailableNotices.size >= 256) unavailableNotices.clear();
  unavailableNotices.add(key);
  const message = `Vitte ${feature} did not return a result: ${reason}. See “Vitte: Show Capabilities” for scope and status.`;
  connection.console.warn(`[capability] ${message}`);
  void connection.sendNotification("window/showMessage", { type: 2, message });
}

function failFast(feature: keyof ServerSettings["features"]): boolean {
  if (!featureEnabled(feature)) {
    explainUnavailable(feature, `disabled by vitte.features.${feature}`);
    return true;
  }
  if (isBreakerActive()) {
    explainUnavailable(feature, "language server is paused after repeated request failures");
    return true;
  }
  return false;
}

function explainLargeDocument(feature: string, maxBytes = (globalSettings.maxFileSizeKB | 0) * 1024): void {
  explainUnavailable(feature, `Le document dépasse la limite de ${(maxBytes / 1024).toLocaleString("fr-FR")} Kio.`);
}

function memoryExceeded(): boolean {
  const rss = process.memoryUsage().rss / (1024 * 1024);
  return rss > globalSettings.indexerMaxRssMB;
}

function readNumberField(
  input: unknown,
  field: string,
  fallback: number,
  min: number,
  max: number
): number {
  if (!input || typeof input !== "object") return fallback;
  const value: unknown = Reflect.get(input, field);
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

function withHierarchyBackpressure<T>(
  contextName: string,
  uri: string | undefined,
  token: CancellationToken | undefined,
  compute: (doc: TextDocument) => T | Promise<T>,
): Promise<T | null> {
  if (contextName.startsWith("callHierarchy") && !isCapabilityAdvertised("call-hierarchy")) return Promise.resolve(null);
  if (contextName.startsWith("typeHierarchy") && !isCapabilityAdvertised("type-hierarchy")) return Promise.resolve(null);
  if (isBreakerActive()) return Promise.resolve(null);
  const requestedVersion = uri ? documents.get(uri)?.version : undefined;
  const requestedConfigurationRevision = configurationRevision;
  const requestedWorkspaceRevision = workspaceContentRevision;
  return withBackpressure(() => {
    if (!uri) return Promise.resolve(null);
    const doc = documents.get(uri);
    if (!doc) return Promise.resolve(null);
    const isCurrent = (): boolean => requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)
      && workspaceContentRevision === requestedWorkspaceRevision;
    if (!isCurrent()) return Promise.resolve(null);
    if (tooLarge(doc)) { explainLargeDocument(contextName); return Promise.resolve(null); }
    try {
      return Promise.resolve(compute(doc)).then((result) => isCurrent() ? result : null);
    } catch (e) {
      logErr(contextName, e);
      return Promise.resolve(null);
    }
  }, token);
}

connection.onCompletion(async (params: CompletionParams, token?: CancellationToken): Promise<CompletionItem[]> => {
  if (failFast("completion")) return [];
  if (isBreakerActive()) return [];
  const requestedVersion = documents.get(params.textDocument.uri)?.version;
  const requestedConfigurationRevision = configurationRevision;
  const requestedWorkspaceRevision = workspaceContentRevision;
  return withBackpressure(async () => {
    const start = now();
    const doc = documents.get(params.textDocument.uri);
    if (!doc || !requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)
      || workspaceContentRevision !== requestedWorkspaceRevision) return [];
    if (tooLarge(doc)) { explainLargeDocument("completion"); return []; }
    try {
      const result = await withTimeout((async () => {
        const environment = await resolveCompletionEnvironment(doc.uri);
        if (!requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)
          || workspaceContentRevision !== requestedWorkspaceRevision) return [];
        return provideCompletions(doc, params.position, environment, token);
      })(), timeoutFor("completion"));
      if (!requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)
        || workspaceContentRevision !== requestedWorkspaceRevision) return [];
      metric("completion", start, doc.uri, result.length);
      recordSuccess();
      return result;
    } catch (e) {
      metric("completion", start, doc?.uri ?? "unknown", undefined, e);
      recordFailure();
      logErr("completion", e);
      return [];
    }
  }, token, 90);
});

// Allow the client to resolve/enrich completion items on demand (details, docs)
connection.onCompletionResolve(async (item: CompletionItem): Promise<CompletionItem> => {
  if (failFast("completion")) return item;
  if (isBreakerActive()) return item;
  return withBackpressure(async () => {
    const start = now();
    try {
      const resolved = await withTimeout(Promise.resolve(resolveCompletion(item)), timeoutFor("completion"));
      metric("completionResolve", start, "completionResolve");
      recordSuccess();
      return resolved;
    } catch (e) {
      metric("completionResolve", start, "completionResolve", undefined, e);
      recordFailure();
      logErr("completionResolve", e);
      return item;
    }
  });
});

connection.onHover(async (params: HoverParams, token?: CancellationToken): Promise<Hover | null> => {
  if (failFast("hover")) return null;
  if (isBreakerActive()) return null;
  const start = now();
  const requestedVersion = documents.get(params.textDocument.uri)?.version;
  const requestedConfigurationRevision = configurationRevision;
  const requestedWorkspaceRevision = workspaceContentRevision;
  const doc = documents.get(params.textDocument.uri);
  if (!doc || !requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)
    || workspaceContentRevision !== requestedWorkspaceRevision) return null;
  if (tooLarge(doc)) { explainLargeDocument("hover"); return null; }

  const immediate = provideHoverImmediate(doc, params.position);
  if (immediate) {
    metric("hover", start, doc.uri);
    recordSuccess();
    return immediate;
  }

  const hoverCancellation = new CancellationTokenSource();
  const parentCancellation = token?.onCancellationRequested(() => hoverCancellation.cancel());
  if (token?.isCancellationRequested) hoverCancellation.cancel();
  try {
    const hover = await withTimeout(withBackpressure(async () => {
      if (!requestDocumentIsCurrent(doc, requestedVersion, hoverCancellation.token, requestedConfigurationRevision)
        || workspaceContentRevision !== requestedWorkspaceRevision) return null;
      const environment = await resolveCompletionEnvironment(doc.uri);
      if (!requestDocumentIsCurrent(doc, requestedVersion, hoverCancellation.token, requestedConfigurationRevision)
        || workspaceContentRevision !== requestedWorkspaceRevision) return null;
      return provideHoverWithImports(doc, params.position, environment, hoverCancellation.token);
    }, hoverCancellation.token, 100), timeoutFor("hover"));
    if (!requestDocumentIsCurrent(doc, requestedVersion, hoverCancellation.token, requestedConfigurationRevision)
      || workspaceContentRevision !== requestedWorkspaceRevision) return null;
    metric("hover", start, doc.uri);
    recordSuccess();
    return hover;
  } catch (e) {
    hoverCancellation.cancel();
    if (token?.isCancellationRequested || !requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)
      || workspaceContentRevision !== requestedWorkspaceRevision) return null;
    if (e instanceof RequestTimeoutError) {
      metric("hoverFallback", start, doc.uri);
      metric("hover", start, doc.uri);
      recordSuccess();
      return provideHoverFallback(doc, params.position);
    }
    metric("hover", start, doc.uri, undefined, e);
    recordFailure();
    logErr("hover", e);
    return provideHoverFallback(doc, params.position);
  } finally {
    parentCancellation?.dispose();
    hoverCancellation.dispose();
  }
});

connection.onSignatureHelp(async (
  params: SignatureHelpParams,
  token?: CancellationToken,
): Promise<SignatureHelp | null> => {
  if (failFast("signatureHelp")) return null;
  if (isBreakerActive()) return null;
  const requestedVersion = documents.get(params.textDocument.uri)?.version;
  const requestedConfigurationRevision = configurationRevision;
  const requestedWorkspaceRevision = workspaceContentRevision;
  return withBackpressure(async () => {
    const start = now();
    const doc = documents.get(params.textDocument.uri);
    if (!doc || !requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)
      || workspaceContentRevision !== requestedWorkspaceRevision) return null;
    if (tooLarge(doc)) { explainLargeDocument("signatureHelp"); return null; }
    try {
      const rawHelp = await withTimeout((async () => {
        const environment = await resolveCompletionEnvironment(doc.uri);
        if (!requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)
          || workspaceContentRevision !== requestedWorkspaceRevision) return null;
        return provideSignatureHelpWithImports(doc, params.position, environment, token);
      })(), timeoutFor("signatureHelp"));
      if (!requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)
        || workspaceContentRevision !== requestedWorkspaceRevision) return null;
      const help = normalizeSignatureHelp(rawHelp);
      metric("signatureHelp", start, doc.uri, help?.signatures.length ?? 0);
      recordSuccess();
      return help ?? null;
    } catch (e) {
      metric("signatureHelp", start, doc.uri, undefined, e);
      recordFailure();
      logErr("signatureHelp", e);
      return null;
    }
  }, token, 80);
});

connection.onDocumentSymbol(async (params: DocumentSymbolParams, token?: CancellationToken): Promise<DocumentSymbol[]> => {
  if (failFast("documentSymbols")) return [];
  if (isBreakerActive()) return [];
  const requestedVersion = documents.get(params.textDocument.uri)?.version;
  const requestedConfigurationRevision = configurationRevision;
  const requestedWorkspaceRevision = workspaceContentRevision;
  return withBackpressure(async () => {
    const start = now();
    const doc = documents.get(params.textDocument.uri);
    if (!doc) return [];
    const isCurrent = (): boolean => requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)
      && workspaceContentRevision === requestedWorkspaceRevision;
    if (!isCurrent()) return [];
    if (tooLarge(doc)) { explainLargeDocument("documentSymbols"); return []; }
    try {
      const environment = await resolveCompletionEnvironment(doc.uri);
      const persistent = await requestPersistentCompiler<unknown>(doc, environment,
        "textDocument/documentSymbol", { textDocument: { uri: doc.uri } }, token);
      const persistentSymbols = persistent
        ? persistent.status === "ready" ? documentSymbolsFromPersistentCompiler(persistent.value) ?? [] : []
        : undefined;
      const symbols = persistentSymbols
        ?? await withTimeout(Promise.resolve(documentSymbols(doc)), timeoutFor("documentSymbols"));
      if (!isCurrent()) return [];
      metric("documentSymbols", start, doc.uri, symbols.length);
      recordSuccess();
      return symbols;
    } catch (e) {
      metric("documentSymbols", start, doc?.uri ?? "unknown", undefined, e);
      recordFailure();
      logErr("documentSymbols", e);
      return [];
    }
  }, token, 70);
});

connection.onCodeAction(async (params: CodeActionParams, token?: CancellationToken): Promise<CodeAction[]> => {
  const doc = documents.get(params.textDocument.uri);
  if (!doc) return [];
  const actions: CodeAction[] = [];
  const rawDiagnostics: unknown[] = Array.isArray(params.context?.diagnostics)
    ? params.context.diagnostics
    : [];
  const diagnostics = rawDiagnostics.flatMap((raw): Diagnostic[] => {
    const normalized = normalizeCodeActionDiagnostic(raw, doc);
    return normalized ? [normalized] : [];
  });
  if (diagnostics.length < rawDiagnostics.length) {
    traceBoundaryInput("code-action diagnostic", rawDiagnostics.length - diagnostics.length);
  }
  const requestedKinds = Array.isArray(params.context?.only)
    ? params.context.only.filter((kind) => typeof kind === "string")
    : undefined;
  const wantsQuickFix = !requestedKinds || requestedKinds.some((kind) => kind === "quickfix" || "quickfix".startsWith(kind));
  const wantsFixAll = !requestedKinds || requestedKinds.some((kind) =>
    kind === "source" || kind === "source.fixAll" || "source.fixAll.vitte".startsWith(kind));
  const wantsOrganizeImports = !requestedKinds || requestedKinds.some((kind) =>
    kind === "source" || kind === "source.organizeImports" || "source.organizeImports".startsWith(kind));

  if (wantsQuickFix) {
    let addImportAttempts = 0;
    for (const d of diagnostics) {
      const qf = quickFixForDiagnostic(doc, d);
      if (qf) actions.push(qf);
      if (token?.isCancellationRequested || actions.length >= 24 || documents.get(doc.uri)?.version !== doc.version) break;
      if (String(d.code ?? "").toUpperCase() === "E0501" && addImportAttempts < 4) {
        addImportAttempts += 1;
        actions.push(...await addImportQuickFixes(doc, d, token));
      }
    }
  }
  let importAction: CodeAction | null = null;
  if (wantsOrganizeImports || wantsFixAll) {
    try {
      const environment = await resolveCompletionEnvironment(doc.uri);
      if (token?.isCancellationRequested || documents.get(doc.uri)?.version !== doc.version) return actions;
      const snapshot = await readCompilerSemanticSnapshot(doc, environment, doc.getText(), token);
      if (token?.isCancellationRequested || documents.get(doc.uri)?.version !== doc.version) return actions;
      importAction = snapshot?.imports ? organizeImportsAction(doc, snapshot.imports) : null;
      if (wantsOrganizeImports && importAction) actions.push(importAction);
    } catch (error) {
      logErr("organizeImports", error);
    }
  }
  if (wantsFixAll) {
    const unknownObjectDiagnostics = diagnostics.filter((diagnostic) => String(diagnostic.code ?? "").toUpperCase() === "E0501");
    const provenImports = unknownObjectDiagnostics.length === 1
      ? await addImportQuickFixes(doc, unknownObjectDiagnostics[0], token)
      : [];
    const fixAll = fixAllAvailableDiagnostics(doc, diagnostics, importAction, provenImports);
    if (fixAll) actions.push(fixAll);
  }

  return actions;
});

connection.onDefinition(async (params: DefinitionParams, token?: CancellationToken): Promise<Location[]> => {
  if (failFast("definition")) return [];
  if (isBreakerActive()) return [];
  const requestedVersion = documents.get(params.textDocument.uri)?.version;
  const requestedConfigurationRevision = configurationRevision;
  const requestedWorkspaceRevision = workspaceContentRevision;
  return withBackpressure(async () => {
    const start = now();
    const doc = documents.get(params.textDocument.uri);
    if (!doc || !requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)
      || workspaceContentRevision !== requestedWorkspaceRevision) return [];
    if (tooLarge(doc)) { explainLargeDocument("definition"); return []; }
    try {
      const environment = await resolveCompletionEnvironment(doc.uri);
      if (!requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)
        || workspaceContentRevision !== requestedWorkspaceRevision) return [];
      const persistent = await requestPersistentCompiler<unknown>(doc, environment,
        "textDocument/definition", { textDocument: { uri: doc.uri }, position: params.position }, token);
      if (!requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)
        || workspaceContentRevision !== requestedWorkspaceRevision) return [];
      if (persistent) {
        const locations = locationsFromPersistentCompiler(persistent.value);
        return persistent.status === "ready" ? locations ?? [] : [];
      }
      const semanticQuery = await readCompilerSemanticQuery(doc, environment, params.position, token);
      if (!requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)
        || workspaceContentRevision !== requestedWorkspaceRevision) return [];
      if (semanticQuery?.symbol) {
        const resolved = await compilerQueryLocations(semanticQuery, environment, true, true);
        if (resolved.length > 0) {
          metric("definition", start, doc.uri, resolved.length);
          recordSuccess();
          return resolved;
        }
      }
      const outcome = await withTimeout(definitionAtPositionWithImports(doc, params.position, environment), timeoutFor("definition"));
      if (!requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)
        || workspaceContentRevision !== requestedWorkspaceRevision) return [];
      if (outcome.locations.length === 0 && outcome.unavailableReason) explainUnavailable("definition", outcome.unavailableReason);
      metric("definition", start, doc.uri, outcome.locations.length);
      recordSuccess();
      return outcome.locations;
    } catch (e) {
      metric("definition", start, doc?.uri ?? "unknown", undefined, e);
      recordFailure();
      logErr("definition", e);
      return [];
    }
  }, token);
});

connection.onDeclaration(async (params: DeclarationParams, token?: CancellationToken): Promise<Location[]> => {
  if (failFast("declaration")) return [];
  if (isBreakerActive()) return [];
  const requestedVersion = documents.get(params.textDocument.uri)?.version;
  const requestedConfigurationRevision = configurationRevision;
  const requestedWorkspaceRevision = workspaceContentRevision;
  return withBackpressure(async () => {
    const doc = documents.get(params.textDocument.uri);
    if (!doc || !requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)
      || workspaceContentRevision !== requestedWorkspaceRevision) return [];
    if (tooLarge(doc)) { explainLargeDocument("declaration"); return []; }
    try {
      const environment = await resolveCompletionEnvironment(doc.uri);
      if (!requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)
        || workspaceContentRevision !== requestedWorkspaceRevision) return [];
      const persistent = await requestPersistentCompiler<unknown>(doc, environment,
        "textDocument/definition", { textDocument: { uri: doc.uri }, position: params.position }, token);
      if (!requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)
        || workspaceContentRevision !== requestedWorkspaceRevision) return [];
      if (persistent) {
        const locations = locationsFromPersistentCompiler(persistent.value);
        return persistent.status === "ready" ? locations ?? [] : [];
      }
      const semanticQuery = await readCompilerSemanticQuery(doc, environment, params.position, token);
      if (!requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)
        || workspaceContentRevision !== requestedWorkspaceRevision) return [];
      if (semanticQuery?.symbol) {
        const resolved = await compilerQueryLocations(semanticQuery, environment, true, true);
        if (resolved.length > 0) return resolved;
      }
      const outcome = await withTimeout(declarationAtPositionWithImports(doc, params.position, environment), timeoutFor("definition"));
      if (!requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)
        || workspaceContentRevision !== requestedWorkspaceRevision) return [];
      if (!outcome.locations.length && outcome.unavailableReason) explainUnavailable("declaration", outcome.unavailableReason);
      return outcome.locations;
    } catch (error) {
      logErr("declaration", error);
      return [];
    }
  }, token);
});

connection.onTypeDefinition(async (params: TypeDefinitionParams, token?: CancellationToken): Promise<Location[]> => {
  if (failFast("typeDefinition")) return [];
  if (isBreakerActive()) return [];
  const requestedVersion = documents.get(params.textDocument.uri)?.version;
  const requestedConfigurationRevision = configurationRevision;
  const requestedWorkspaceRevision = workspaceContentRevision;
  return withBackpressure(async () => {
    const doc = documents.get(params.textDocument.uri);
    if (!doc || !requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)
      || workspaceContentRevision !== requestedWorkspaceRevision) return [];
    if (tooLarge(doc)) { explainLargeDocument("typeDefinition"); return []; }
    try {
      const environment = await resolveCompletionEnvironment(doc.uri);
      if (!requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)
        || workspaceContentRevision !== requestedWorkspaceRevision) return [];
      const persistent = await requestPersistentCompiler<unknown>(doc, environment,
        "textDocument/typeDefinition", { textDocument: { uri: doc.uri }, position: params.position }, token);
      if (!requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)
        || workspaceContentRevision !== requestedWorkspaceRevision) return [];
      if (persistent) {
        const locations = locationsFromPersistentCompiler(persistent.value);
        return persistent.status === "ready" ? locations ?? [] : [];
      }
      const outcome = await withTimeout(typeDefinitionAtPositionWithImports(doc, params.position, environment), timeoutFor("definition"));
      if (!requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)
        || workspaceContentRevision !== requestedWorkspaceRevision) return [];
      if (!outcome.locations.length && outcome.unavailableReason) explainUnavailable("type definition", outcome.unavailableReason);
      return outcome.locations;
    } catch (error) {
      logErr("typeDefinition", error);
      return [];
    }
  }, token);
});

connection.onImplementation(async (params: ImplementationParams, token?: CancellationToken): Promise<Location[]> => {
  if (failFast("implementation")) return [];
  if (isBreakerActive()) return [];
  const requestedVersion = documents.get(params.textDocument.uri)?.version;
  const requestedConfigurationRevision = configurationRevision;
  const requestedWorkspaceRevision = workspaceContentRevision;
  return withBackpressure(async () => {
    const doc = documents.get(params.textDocument.uri);
    if (!doc || !requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)) return [];
    if (tooLarge(doc)) { explainLargeDocument("implementation"); return []; }
    try {
      const environment = await resolveCompletionEnvironment(doc.uri);
      if (!requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)) return [];
      const scan = await collectWorkspaceSourceDocuments(environment, token, () => requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision) && workspaceContentRevision === requestedWorkspaceRevision);
      if (!requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)) return [];
      if (workspaceContentRevision !== requestedWorkspaceRevision) return [];
      if (!scan.complete) { explainUnavailable("implementation", scan.reason ?? "Le scan du workspace a atteint sa limite de ressources."); return []; }
      const outcome = await withTimeout(implementationAtPositionWithImports(doc, params.position, environment, scan.documents), timeoutFor("definition"));
      if (!requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)) return [];
      if (!outcome.locations.length && outcome.unavailableReason) explainUnavailable("implementation", outcome.unavailableReason);
      return outcome.locations;
    } catch (error) {
      logErr("implementation", error);
      return [];
    }
  }, token);
});

connection.onReferences(async (params: ReferenceParams, token?: CancellationToken): Promise<Location[]> => {
  if (failFast("references")) return [];
  if (isBreakerActive()) return [];
  const requestedVersion = documents.get(params.textDocument.uri)?.version;
  const requestedConfigurationRevision = configurationRevision;
  const requestedWorkspaceRevision = workspaceContentRevision;
  return withBackpressure(async () => {
    const start = now();
    const doc = documents.get(params.textDocument.uri);
    if (!doc || !requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)) return [];
      const scanBudget = workspaceSourceScanBudget("references");
      if (tooLarge(doc, scanBudget.fileByteLimit)) {
      explainLargeDocument("references", scanBudget.fileByteLimit);
      return [];
    }
    try {
      const environment = await resolveCompletionEnvironment(doc.uri);
      if (!requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)) return [];
      const persistent = await requestPersistentCompiler<unknown>(doc, environment,
        "textDocument/references", {
          textDocument: { uri: doc.uri }, position: params.position,
          context: { includeDeclaration: params.context.includeDeclaration },
        }, token);
      if (!requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)
        || workspaceContentRevision !== requestedWorkspaceRevision) return [];
      if (persistent) {
        const locations = locationsFromPersistentCompiler(persistent.value);
        if (persistent.status !== "ready") return [];
        if (locations) {
          metric("references", start, doc.uri, locations.length);
          recordSuccess();
          return locations;
        }
        return [];
      }
      const semanticQuery = await readCompilerSemanticQuery(doc, environment, params.position, token);
      if (!requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)) return [];
      const compilerLocations = semanticQuery?.symbol && semanticQuery.references.length > 0
        ? await compilerQueryLocations(semanticQuery, environment, params.context.includeDeclaration)
        : [];
      const scan = await collectWorkspaceSourceDocuments(
        environment,
        token,
        () => requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision) && workspaceContentRevision === requestedWorkspaceRevision,
        undefined,
        scanBudget,
      );
      if (!requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)) return [];
      if (workspaceContentRevision !== requestedWorkspaceRevision) return [];
      if (!scan.complete) { explainUnavailable("references", scan.reason ?? "Le scan des références a atteint sa limite de ressources."); return []; }
      const outcome = await withTimeout(
        referencesAtPositionWithWorkspace(doc, params.position, environment, scan.documents, params.context.includeDeclaration),
        timeoutFor("references"),
      );
      if (!requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)) return [];
      if (!outcome.locations.length && outcome.unavailableReason && compilerLocations.length === 0) explainUnavailable("references", outcome.unavailableReason);
      const mergedLocations = new Map<string, Location>();
      for (const location of [...outcome.locations, ...compilerLocations]) {
        const key = `${location.uri}:${location.range.start.line}:${location.range.start.character}:${location.range.end.line}:${location.range.end.character}`;
        mergedLocations.set(key, location);
      }
      const locations = Array.from(mergedLocations.values());
      metric("references", start, doc.uri, locations.length);
      recordSuccess();
      return locations;
    } catch (e) {
      metric("references", start, doc?.uri ?? "unknown", undefined, e);
      recordFailure();
      logErr("references", e);
      return [];
    }
  }, token);
});

connection.languages.callHierarchy.onPrepare((params: CallHierarchyPrepareParams, token?: CancellationToken): Promise<CallHierarchyItem[] | null> => {
  return withHierarchyBackpressure(
    "callHierarchy.prepare",
    params.textDocument.uri,
    token,
    async (doc) => {
      const environment = await resolveCompletionEnvironment(doc.uri);
      const snapshot = await requestCompilerSemanticSnapshot(doc, environment, token);
      if (snapshot?.schemaVersion === 2) {
        const prepared = prepareCompilerCallHierarchy(doc, params.position, params.textDocument.uri, snapshot, environment.projectRoot);
        if (prepared.length > 0) return prepared;
      }
      return prepareCallHierarchy(doc, params.position, params.textDocument.uri);
    },
  );
});

connection.languages.callHierarchy.onIncomingCalls((params: CallHierarchyIncomingCallsParams, token?: CancellationToken): Promise<CallHierarchyIncomingCall[] | null> => {
  const compilerRootUri = compilerCallHierarchyRootUri(params.item);
  const rootUri = compilerRootUri ?? params.item.uri;
  return withHierarchyBackpressure(
    "callHierarchy.incoming",
    rootUri,
    token,
    async (doc) => {
      const environment = await resolveCompletionEnvironment(doc.uri);
      const snapshot = await requestCompilerSemanticSnapshot(doc, environment, token);
      return compilerRootUri && snapshot?.schemaVersion === 2
        ? compilerCallHierarchyIncoming(doc, params.item, snapshot, environment.projectRoot)
        : callHierarchyIncoming(doc, params.item);
    },
  );
});

connection.languages.callHierarchy.onOutgoingCalls((params: CallHierarchyOutgoingCallsParams, token?: CancellationToken): Promise<CallHierarchyOutgoingCall[] | null> => {
  const compilerRootUri = compilerCallHierarchyRootUri(params.item);
  const rootUri = compilerRootUri ?? params.item.uri;
  return withHierarchyBackpressure(
    "callHierarchy.outgoing",
    rootUri,
    token,
    async (doc) => {
      const environment = await resolveCompletionEnvironment(doc.uri);
      const snapshot = await requestCompilerSemanticSnapshot(doc, environment, token);
      return compilerRootUri && snapshot?.schemaVersion === 2
        ? compilerCallHierarchyOutgoing(doc, params.item, snapshot, environment.projectRoot)
        : callHierarchyOutgoing(doc, params.item);
    },
  );
});

connection.languages.typeHierarchy.onPrepare((params: TypeHierarchyPrepareParams, token?: CancellationToken): Promise<TypeHierarchyItem[] | null> => {
  return withHierarchyBackpressure(
    "typeHierarchy.prepare",
    params.textDocument.uri,
    token,
    (doc) => prepareTypeHierarchy(doc, params.position, params.textDocument.uri),
  );
});

connection.languages.typeHierarchy.onSupertypes((params: TypeHierarchySupertypesParams, token?: CancellationToken): Promise<TypeHierarchyItem[] | null> => {
  return withHierarchyBackpressure(
    "typeHierarchy.supertypes",
    params.item.uri,
    token,
    (doc) => typeHierarchySupertypes(doc, params),
  );
});

connection.languages.typeHierarchy.onSubtypes((params: TypeHierarchySubtypesParams, token?: CancellationToken): Promise<TypeHierarchyItem[] | null> => {
  return withHierarchyBackpressure(
    "typeHierarchy.subtypes",
    params.item.uri,
    token,
    (doc) => typeHierarchySubtypes(doc, params),
  );
});

connection.onPrepareRename(async (params: PrepareRenameParams, token?: CancellationToken): Promise<{ range: Range; placeholder: string } | null> => {
  if (failFast("rename")) return null;
  if (isBreakerActive()) return null;
  // Rename is an interactive request and must not wait behind background
  // semantic work. Its own computation is bounded below.
  const requestedVersion = documents.get(params.textDocument.uri)?.version;
  const requestedConfigurationRevision = configurationRevision;
  const requestedWorkspaceRevision = workspaceContentRevision;
  return (async () => {
    const start = now();
    const doc = documents.get(params.textDocument.uri);
    if (!doc || !requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)) return null;
    if (tooLarge(doc)) { explainLargeDocument("rename"); return null; }
    try {
      const environment = await resolveCompletionEnvironment(doc.uri);
      if (!requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)) return null;
      const persistent = await requestPersistentCompiler<unknown>(doc, environment,
        "textDocument/prepareRename", { textDocument: { uri: doc.uri }, position: params.position }, token);
      if (!requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)
        || workspaceContentRevision !== requestedWorkspaceRevision) return null;
      if (persistent) {
        if (persistent.status !== "ready") return null;
        if (persistent.value === null) return null;
        if (persistent.value && typeof persistent.value === "object" && !Array.isArray(persistent.value)) {
          const value = persistent.value as Record<string, unknown>;
          if (value.range && typeof value.range === "object" && typeof value.placeholder === "string") {
            return { range: value.range as Range, placeholder: value.placeholder };
          }
        }
        return null;
      }
      const semanticQuery = await readCompilerSemanticQuery(doc, environment, params.position, token);
      if (!requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)) return null;
      const result = await withTimeout(resolveRenameTarget(doc, params.position, environment, semanticQuery), timeoutFor("rename"));
      if (!requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)) return null;
      if (!result.target && result.unavailableReason) explainUnavailable("rename", result.unavailableReason);
      if (result.target) metric("prepareRename", start, doc.uri);
      recordSuccess();
      return result.target ? { range: result.target.range, placeholder: result.target.name } : null;
    } catch (e) {
      metric("prepareRename", start, doc?.uri ?? "unknown", undefined, e);
      recordFailure();
      logErr("prepareRename", e);
      return null;
    }
  })();
});

// Correction de type: renvoie WorkspaceEdit
connection.onRenameRequest(async (params: RenameParams, token?: CancellationToken): Promise<WorkspaceEdit | null> => {
  if (failFast("rename")) return null;
  if (isBreakerActive()) return null;
  // Rename is an interactive request and must not wait behind background
  // semantic work. Its own computation is bounded below.
  const requestedVersion = documents.get(params.textDocument.uri)?.version;
  const requestedConfigurationRevision = configurationRevision;
  const requestedWorkspaceRevision = workspaceContentRevision;
  return (async () => {
    const start = now();
    const doc = documents.get(params.textDocument.uri);
    if (!doc || !requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)) return null;
    if (tooLarge(doc)) { explainLargeDocument("rename"); return null; }
    try {
      const environment = await resolveCompletionEnvironment(doc.uri);
      if (!requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)) return null;
      const invalidName = validateRenameName(params.newName);
      if (invalidName) {
        explainUnavailable("rename", invalidName);
        return null;
      }
      const persistent = await requestPersistentCompiler<unknown>(doc, environment,
        "textDocument/rename", {
          textDocument: { uri: doc.uri }, position: params.position, newName: params.newName,
        }, token);
      if (!requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)
        || workspaceContentRevision !== requestedWorkspaceRevision) return null;
      if (persistent) {
        if (persistent.status !== "ready") return null;
        if (!clientSupportsDocumentChanges) {
          explainUnavailable("rename", "Le client ne prend pas en charge les edits versionnés; le renommage est refusé pour protéger les buffers modifiés.");
          return null;
        }
        const edit = versionedWorkspaceEdit(persistent.value);
        if (edit === undefined) {
          explainUnavailable("rename", "Le compilateur a retourné un WorkspaceEdit invalide.");
          return null;
        }
        return edit;
      }
      const semanticQuery = await readCompilerSemanticQuery(doc, environment, params.position, token);
      if (!requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)) return null;
      const resolution = await withTimeout(resolveRenameTarget(doc, params.position, environment, semanticQuery), timeoutFor("rename"));
      if (!requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)) return null;
      const target = resolution.target;
      if (!target) {
        explainUnavailable("rename", resolution.unavailableReason ?? "Le symbole sous le curseur n’est pas renommable.");
        return null;
      }
      if (!clientSupportsDocumentChanges) {
        explainUnavailable("rename", "Le client ne prend pas en charge les edits versionnés; le renommage est refusé pour protéger les buffers modifiés.");
        return null;
      }

      const scan = requiresWorkspaceRenameScan(target)
        ? await collectWorkspaceRenameDocuments(environment, renameTargetUri(target), token, () => requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision))
        : openDocumentRenameSnapshot(doc.uri);
      if (!requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)) return null;
      if (requiresWorkspaceRenameScan(target) && !scan.complete) {
        explainUnavailable("rename", scan.reason ?? "Le workspace n’a pas pu être indexé entièrement; aucun edit partiel ne sera proposé.");
        return null;
      }
      const referenceOutcome = await withTimeout(
        renameReferencesForTarget(
          doc,
          params.position,
          target,
          environment,
          scan.documents,
          semanticQuery?.symbol
            ? await compilerQueryLocations(semanticQuery, environment, true)
            : [],
        ),
        Math.max(timeoutFor("rename"), 2500),
      );
      if (!requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)) return null;
      if (referenceOutcome.unavailableReason || referenceOutcome.locations.length === 0) {
        explainUnavailable("rename", referenceOutcome.unavailableReason ?? "Aucune référence fiable n’a été trouvée.");
        return null;
      }
      const validation = validateRenameLocations(target.name, params.newName, referenceOutcome.locations, scan.documents);
      if (validation) {
        explainUnavailable("rename", validation);
        return null;
      }
      const snapshotError = await validateRenameSnapshot(scan, token, () => requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision));
      if (!requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)) return null;
      if (snapshotError) {
        explainUnavailable("rename", snapshotError);
        return null;
      }

      const grouped = new Map<string, TextEdit[]>();
      for (const location of referenceOutcome.locations) {
        const edits = grouped.get(location.uri) ?? [];
        edits.push(TextEdit.replace(location.range, params.newName));
        grouped.set(location.uri, edits);
      }
      const documentChanges = Array.from(grouped, ([uri, edits]) => ({
        textDocument: { uri, version: documents.get(uri)?.version ?? null },
        edits: edits.sort((left, right) => right.range.start.line - left.range.start.line || right.range.start.character - left.range.start.character),
      }));
      const total = documentChanges.reduce((count, change) => count + change.edits.length, 0);
      const we: WorkspaceEdit = { documentChanges };
      metric("rename", start, doc.uri, total);
      recordSuccess();
      return we;
    } catch (e) {
      metric("rename", start, doc?.uri ?? "unknown", undefined, e);
      recordFailure();
      logErr("rename", e);
      return null;
    }
  })();
});

connection.workspace.onWillRenameFiles(async (params: RenameFilesParams, token?: CancellationToken): Promise<WorkspaceEdit | null> => {
  const requestedConfigurationRevision = configurationRevision;
  const requestedWorkspaceRevision = workspaceContentRevision;
  const keepGoing = (): boolean => configurationRevision === requestedConfigurationRevision && workspaceContentRevision === requestedWorkspaceRevision;
  if (!clientSupportsDocumentChanges) {
    explainUnavailable("file rename", "Le client ne prend pas en charge les edits versionnés; les imports ne peuvent pas être modifiés en sécurité.");
    return null;
  }
  if (params.files.length === 0) return null;
  try {
    const environment = await resolveCompletionEnvironment(params.files[0]?.oldUri ?? "");
    if (cancelled(token) || !keepGoing()) return null;
    const edit = await prepareModulePathFileRename(params, environment, token, keepGoing);
    if (cancelled(token) || !keepGoing()) return null;
    if (edit.reason) {
      explainUnavailable("file rename", edit.reason);
      return null;
    }
    return edit.workspaceEdit ?? null;
  } catch (error) {
    logErr("willRenameFiles", error);
    explainUnavailable("file rename", "La correspondance du fichier avec les chemins de modules n’a pas pu être vérifiée.");
    return null;
  }
});

connection.languages.inlayHint.on(async (params: InlayHintParams, token?: CancellationToken): Promise<InlayHint[]> => {
  if (failFast("inlayHints")) return [];
  if (isBreakerActive()) return [];
  const requestedVersion = documents.get(params.textDocument.uri)?.version;
  const requestedConfigurationRevision = configurationRevision;
  const requestedWorkspaceRevision = workspaceContentRevision;
  return withBackpressure(async () => {
    const start = now();
    const doc = documents.get(params.textDocument.uri);
    if (!doc) return [];
    const isCurrent = (): boolean => requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)
      && workspaceContentRevision === requestedWorkspaceRevision;
    if (!isCurrent()) return [];
    if (tooLarge(doc)) { explainLargeDocument("inlayHints"); return []; }
    if (!featureEnabled("inlayHints")) return [];
    try {
      const environment = await resolveCompletionEnvironment(doc.uri);
      if (!isCurrent()) return [];
      const prefs = await resolveInlayPrefs(params.textDocument.uri);
      if (!isCurrent()) return [];
      const snapshot = await requestCompilerSemanticSnapshot(doc, environment, token);
      if (!isCurrent()) return [];
      const hints = await withTimeout(
        provideInlayHints(doc, params.range, prefs, environment, snapshot),
        timeoutFor("inlayHints")
      );
      if (!isCurrent()) return [];
      metric("inlayHints", start, doc.uri, hints.length);
      recordSuccess();
      return hints;
    } catch (e) {
      metric("inlayHints", start, doc?.uri ?? "unknown", undefined, e);
      recordFailure();
      logErr("inlayHints", e);
      return [];
    }
  }, token);
});

connection.onCodeLens(async (params: CodeLensParams, token?: CancellationToken): Promise<CodeLens[]> => {
  if (!isCapabilityAdvertised("code-lens")) return [];
  const doc = documents.get(params.textDocument.uri);
  if (!doc) return [];
  if (tooLarge(doc)) { explainLargeDocument("code lens"); return []; }
  const requestedVersion = doc.version;
  const requestedConfigurationRevision = configurationRevision;
  const requestedWorkspaceRevision = workspaceContentRevision;
  const isCurrent = (): boolean => requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)
    && workspaceContentRevision === requestedWorkspaceRevision;
  try {
    const environment = await resolveCompletionEnvironment(doc.uri);
    if (!isCurrent()) return [];
    const snapshot = await requestCompilerSemanticSnapshot(doc, environment, token);
    if (!isCurrent()) return [];
    if (snapshot?.schemaVersion === 2) {
      const currentPath = path.resolve(fileURLToPath(doc.uri));
      const compilerLenses = snapshot.symbols.flatMap((symbol): CodeLens[] => {
        const location = symbol.location;
        if (!location?.path || (symbol.kind !== "function" && symbol.kind !== "type")) return [];
        const symbolPath = path.resolve(environment.projectRoot ?? path.dirname(currentPath), location.path);
        if (process.platform === "win32"
          ? symbolPath.toLowerCase() !== currentPath.toLowerCase()
          : symbolPath !== currentPath) return [];
        const lineText = doc.getText().split(/\r\n|\r|\n/)[location.line] ?? "";
        const character = lspCharacterFromCompilerColumn(lineText, location.character);
        const position = Position.create(location.line, character);
        const lens = CodeLens.create(LspRange.create(position, Position.create(location.line, character + symbol.name.length)));
        lens.command = {
          title: "Find references",
          command: "vitte.codelens.openRefs",
          arguments: [doc.uri, position],
        };
        lens.data = { stableId: symbol.stableId ?? null, functionId: symbol.functionId ?? null, typeId: symbol.typeId ?? null };
        return [lens];
      });
      if (!isCurrent()) return [];
      if (compilerLenses.length > 0) return compilerLenses;
    }
  } catch (error) {
    logErr("codeLens.compilerSnapshot", error);
  }
  return sourceIndex(doc).symbols
    .filter((symbol) => symbol.role === "procedure" || symbol.role === "type")
    .map((symbol) => {
      const position = doc.positionAt(symbol.nameStart);
      const lens = CodeLens.create(LspRange.create(position, position));
      lens.command = {
        title: "Find references",
        command: "vitte.codelens.openRefs",
        arguments: [doc.uri, position],
      };
      return lens;
    });
});

connection.onFoldingRanges((params: FoldingRangeParams): FoldingRange[] => {
  const doc = documents.get(params.textDocument.uri);
  if (!doc || !isCapabilityAdvertised("folding-ranges")) return [];
  if (tooLarge(doc)) { explainLargeDocument("folding ranges"); return []; }
  return provideFoldingRanges(doc);
});

connection.onSelectionRanges((params: SelectionRangeParams): SelectionRange[] => {
  const doc = documents.get(params.textDocument.uri);
  if (!doc || !isCapabilityAdvertised("selection-ranges")) return [];
  if (tooLarge(doc)) { explainLargeDocument("selection ranges"); return []; }
  return provideSelectionRanges(doc, params.positions);
});

connection.onDocumentLinks(async (params: DocumentLinkParams, token?: CancellationToken): Promise<DocumentLink[]> => {
  const requestedVersion = documents.get(params.textDocument.uri)?.version;
  const requestedConfigurationRevision = configurationRevision;
  const requestedWorkspaceRevision = workspaceContentRevision;
  const doc = documents.get(params.textDocument.uri);
  if (!doc || !requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision) || !isCapabilityAdvertised("document-links")) return [];
  const isCurrent = (): boolean => requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)
    && workspaceContentRevision === requestedWorkspaceRevision;
  if (tooLarge(doc)) { explainLargeDocument("document links"); return []; }
  try {
    const environment = await resolveCompletionEnvironment(doc.uri);
    if (!isCurrent()) return [];
    const links = await provideDocumentLinks(doc, environment);
    return isCurrent() ? links : [];
  } catch (error) {
    logErr("documentLinks", error);
    return [];
  }
});

connection.onWorkspaceSymbol(async (params: WorkspaceSymbolParams, token?: CancellationToken): Promise<WorkspaceSymbol[]> => {
  if (failFast("workspaceSymbols")) return [];
  if (isBreakerActive()) return [];
  const requestedConfigurationRevision = configurationRevision;
  const requestedWorkspaceRevision = workspaceContentRevision;
  return withBackpressure(async () => {
    const start = now();
    if (cancelled(token) || configurationRevision !== requestedConfigurationRevision || workspaceContentRevision !== requestedWorkspaceRevision) return [];
    try {
      const roots = await resolveWorkspaceRoots();
      const sourceDocsByUri = new Map<string, TextDocument>();
      const scanBudget = workspaceSourceScanBudget("du workspace");
      const scanDeadline = Date.now() + scanBudget.timeLimitMs;
      for (const root of roots) {
        if (cancelled(token) || configurationRevision !== requestedConfigurationRevision || workspaceContentRevision !== requestedWorkspaceRevision) return [];
        if (sourceDocsByUri.size >= scanBudget.fileLimit || Date.now() >= scanDeadline) {
          const reason = sourceDocsByUri.size >= scanBudget.fileLimit
            ? `Le scan a dépassé sa limite de ${scanBudget.fileLimit} documents.`
            : `Le scan a dépassé sa limite de ${scanBudget.timeLimitMs} ms.`;
          explainUnavailable("workspace symbols", reason);
          return [];
        }
        const environment = await resolveCompletionEnvironment(pathToFileURL(root).toString());
        if (cancelled(token) || configurationRevision !== requestedConfigurationRevision || workspaceContentRevision !== requestedWorkspaceRevision) return [];
        const scan = await collectWorkspaceSourceDocuments(environment, token, () => configurationRevision === requestedConfigurationRevision && workspaceContentRevision === requestedWorkspaceRevision, scanDeadline);
        if (!scan.complete) {
          explainUnavailable("workspace symbols", scan.reason ?? "Le workspace symbol scan exceeded its resource budget.");
          return [];
        }
        for (const item of scan.documents) {
          if (cancelled(token)) return [];
          sourceDocsByUri.set(item.uri, item.doc);
          if (sourceDocsByUri.size >= scanBudget.fileLimit) break;
        }
      }
      if (cancelled(token) || configurationRevision !== requestedConfigurationRevision || workspaceContentRevision !== requestedWorkspaceRevision) return [];
      const sourceDocs = [...sourceDocsByUri].map(([uri, doc]) => ({ uri, doc }));
      const symbols = await withTimeout(Promise.resolve(workspaceSymbols(params.query ?? "", sourceDocs, 200)), timeoutFor("workspaceSymbols"));
      metric("workspaceSymbols", start, params.query ?? "", symbols.length);
      recordSuccess();
      return cancelled(token) || configurationRevision !== requestedConfigurationRevision || workspaceContentRevision !== requestedWorkspaceRevision ? [] : symbols;
    } catch (e) {
      metric("workspaceSymbols", start, params.query ?? "workspaceSymbols", undefined, e);
      recordFailure();
      logErr("workspaceSymbols", e);
      return [];
    }
  }, token);
});

connection.languages.semanticTokens.on(async (params: SemanticTokensParams, token?: CancellationToken) => {
  if (failFast("semanticTokens")) return emptySemanticTokens();
  if (isBreakerActive()) return emptySemanticTokens();
  const requestedVersion = documents.get(params.textDocument.uri)?.version;
  const requestedConfigurationRevision = configurationRevision;
  const requestedWorkspaceRevision = workspaceContentRevision;
  return withBackpressure(async () => {
    const start = now();
    const doc = documents.get(params.textDocument.uri);
    if (!doc) return emptySemanticTokens();
    const isCurrent = (): boolean => requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)
      && workspaceContentRevision === requestedWorkspaceRevision;
    if (!isCurrent()) return emptySemanticTokens();
    if (tooLarge(doc)) { explainLargeDocument("semantic tokens"); return emptySemanticTokens(); }
    try {
      const environment = await resolveCompletionEnvironment(doc.uri);
      if (!isCurrent()) return emptySemanticTokens();
      const persistent = await requestPersistentCompiler<unknown>(doc, environment,
        "textDocument/semanticTokens/full", { textDocument: { uri: doc.uri } }, token);
      if (!isCurrent()) return emptySemanticTokens();
      const compilerTokens = persistent?.status === "ready"
        ? semanticTokensFromPersistentCompiler(persistent.value)
        : undefined;
      // The compiler currently publishes resolved symbol tokens. Keep the
      // lexical colorizer for incomplete files and spans the compiler does
      // not classify; it does not resolve names or types.
      const tokens = compilerTokens?.data.length
        ? compilerTokens
        : await withTimeout(Promise.resolve(createSemanticTokens(doc)), timeoutFor("semanticTokens"));
      if (!isCurrent()) return emptySemanticTokens();
      tokens.resultId = rememberSemanticTokens(doc.uri, tokens.data);
      metric("semanticTokens", start, doc.uri, tokens.data.length / 5);
      recordSuccess();
      return tokens;
    } catch (e) {
      metric("semanticTokens", start, doc?.uri ?? "unknown", undefined, e);
      recordFailure();
      logErr("semanticTokens", e);
      return emptySemanticTokens();
    }
  }, token);
});

connection.languages.semanticTokens.onDelta(async (params: SemanticTokensDeltaParams, token?: CancellationToken): Promise<SemanticTokens | SemanticTokensDelta> => {
  const requestedVersion = documents.get(params.textDocument.uri)?.version;
  const requestedConfigurationRevision = configurationRevision;
  const requestedWorkspaceRevision = workspaceContentRevision;
  const full = async (): Promise<SemanticTokens> => {
    const doc = documents.get(params.textDocument.uri);
    if (!doc) return { ...emptySemanticTokens(), resultId: rememberSemanticTokens(params.textDocument.uri, []) };
    const isCurrent = (): boolean => requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)
      && workspaceContentRevision === requestedWorkspaceRevision;
    if (!isCurrent()) return { ...emptySemanticTokens(), resultId: rememberSemanticTokens(params.textDocument.uri, []) };
    if (tooLarge(doc)) { explainLargeDocument("semantic tokens"); return { ...emptySemanticTokens(), resultId: rememberSemanticTokens(params.textDocument.uri, []) }; }
    try {
      const environment = await resolveCompletionEnvironment(doc.uri);
      if (!isCurrent()) return { ...emptySemanticTokens(), resultId: rememberSemanticTokens(doc.uri, []) };
      const persistent = await requestPersistentCompiler<unknown>(doc, environment,
        "textDocument/semanticTokens/full", { textDocument: { uri: doc.uri } }, token);
      if (!isCurrent()) return { ...emptySemanticTokens(), resultId: rememberSemanticTokens(doc.uri, []) };
      const compilerTokens = persistent?.status === "ready"
        ? semanticTokensFromPersistentCompiler(persistent.value)
        : undefined;
      const tokens = compilerTokens?.data.length
        ? compilerTokens
        : await withTimeout(Promise.resolve(createSemanticTokens(doc)), timeoutFor("semanticTokens"));
      if (!isCurrent()) return { ...emptySemanticTokens(), resultId: rememberSemanticTokens(params.textDocument.uri, []) };
      tokens.resultId = rememberSemanticTokens(doc.uri, tokens.data);
      return tokens;
    } catch (error) {
      logErr("semanticTokensDelta", error);
      return { ...emptySemanticTokens(), resultId: rememberSemanticTokens(doc.uri, []) };
    }
  };
  if (failFast("semanticTokens") || isBreakerActive()) return full();
  return withBackpressure(async () => {
    const doc = documents.get(params.textDocument.uri);
    if (!doc || !requestDocumentIsCurrent(doc, requestedVersion, token, requestedConfigurationRevision)) return full();
    const previous = semanticTokenHistory.get(doc.uri)?.get(params.previousResultId);
    if (!previous) return full();
    const current = await full();
    const next = current.data;
    let prefix = 0;
    const oldCount = Math.floor(previous.length / 5), newCount = Math.floor(next.length / 5);
    while (prefix < oldCount && prefix < newCount && sameSemanticToken(previous, next, prefix)) prefix++;
    if (prefix === oldCount && prefix === newCount) return { resultId: current.resultId, edits: [] };
    let suffix = 0;
    while (suffix < oldCount - prefix && suffix < newCount - prefix && sameSemanticToken(previous, next, oldCount - suffix - 1, newCount - suffix - 1)) suffix++;
    const edit: SemanticTokensEdit = {
      start: prefix * 5,
      deleteCount: (oldCount - prefix - suffix) * 5,
      data: next.slice(prefix * 5, (newCount - suffix) * 5),
    };
    return { resultId: current.resultId, edits: [edit] };
  }, token);
});

function sameSemanticToken(left: number[], right: number[], leftIndex: number, rightIndex = leftIndex): boolean {
  const offsetLeft = leftIndex * 5, offsetRight = rightIndex * 5;
  for (let field = 0; field < 5; field++) if (left[offsetLeft + field] !== right[offsetRight + field]) return false;
  return true;
}

/* -------------------------------- Diagnostics ----------------------------- */
const lintTimers = new Map<string, NodeJS.Timeout>();
const lintQueue: string[] = [];
const lintQueued = new Set<string>();
let lintWorkerRunning = false;
const lintResultCache = new Map<string, { hash: number; diagnostics: ReturnType<typeof lintToPublishable> }>();
const compilerDiagnosticsCache = new Map<string, { version: number; diagnostics: Diagnostic[] }>();

function publishCombinedDiagnostics(uri: string): void {
  const doc = documents.get(uri);
  if (!doc) return;
  const compiler = compilerDiagnosticsCache.get(uri);
  const compilerDiagnostics = compiler?.version === doc.version ? compiler.diagnostics : [];
  const lint = lintResultCache.get(uri);
  const currentLintHash = fastHash(`${doc.getText()}\0${JSON.stringify(globalSettings.lint)}`);
  const lintDiagnostics = lint?.hash === currentLintHash ? lint.diagnostics : [];
  void connection.sendDiagnostics({ uri, diagnostics: [...compilerDiagnostics, ...lintDiagnostics] });
}

setPersistentCompilerDiagnosticsHandler((published) => {
  if (serverShuttingDown) return;
  const doc = documents.get(published.uri);
  if (!doc || (published.version !== undefined && published.version !== doc.version)) return;
  compilerDiagnosticsCache.set(published.uri, { version: doc.version, diagnostics: published.diagnostics });
  publishCombinedDiagnostics(published.uri);
});

function runLint(doc: TextDocument): void {
  const t0 = now();
  try {
    if (!featureEnabled("lint") || isBreakerActive()) {
      lintResultCache.set(doc.uri, {
        hash: fastHash(`${doc.getText()}\0${JSON.stringify(globalSettings.lint)}`),
        diagnostics: [],
      });
      publishCombinedDiagnostics(doc.uri);
      return;
    }
    if (tooLarge(doc)) {
      lintResultCache.set(doc.uri, {
        hash: fastHash(`${doc.getText()}\0${JSON.stringify(globalSettings.lint)}`),
        diagnostics: [],
      });
      publishCombinedDiagnostics(doc.uri);
      return;
    }
    const text = doc.getText();
    const uri = doc.uri;
    const hash = fastHash(`${text}\0${JSON.stringify(globalSettings.lint)}`);
    const cached = lintResultCache.get(uri);
    const diags = cached?.hash === hash
      ? (cached.diagnostics ?? [])
      : (lintToPublishable(text, uri, globalSettings.lint) ?? []);
    lintResultCache.set(uri, { hash, diagnostics: diags });
    publishCombinedDiagnostics(uri);
    metric("lint", t0, uri, diags.length);
  } catch (e) {
    metric("lint", t0, doc?.uri ?? "unknown", undefined, e);
    logErr("lint", e);
  }
}

function scheduleLint(doc: TextDocument): void {
  if (!featureEnabled("lint")) {
    const timer = lintTimers.get(doc.uri);
    if (timer) clearTimeout(timer);
    lintTimers.delete(doc.uri);
    lintResultCache.set(doc.uri, {
      hash: fastHash(`${doc.getText()}\0${JSON.stringify(globalSettings.lint)}`),
      diagnostics: [],
    });
    publishCombinedDiagnostics(doc.uri);
    return;
  }
  const key = doc.uri;
  const base = Math.max(0, globalSettings.lintDebounceMs | 0);
  const sizeKB = Buffer.byteLength(doc.getText(), "utf8") / 1024;
  const isVit = doc.uri.endsWith(".vit") || doc.uri.endsWith(".vitl");
  const sizePenalty = sizeKB > 1024 ? 900 : sizeKB > 512 ? 550 : sizeKB > 256 ? 280 : sizeKB > 128 ? 120 : 0;
  const extPenalty = isVit && sizeKB > 128 ? 120 : 0;
  const delay = Math.min(2500, base + sizePenalty + extPenalty);
  const prev = lintTimers.get(key);
  if (prev) clearTimeout(prev);
  lintTimers.set(key, setTimeout(() => enqueueLint(key), delay));
}

function safeIndexDocument(doc: TextDocument): void {
  const maxIndexedDocuments = globalSettings.workspaceScan.maxFiles ?? 100_000;
  const alreadyIndexed = getIndex().has(doc.uri);
  if (tooLarge(doc) || memoryExceeded() || (!alreadyIndexed && getIndex().size >= maxIndexedDocuments)) {
    removeWorkspaceDocument(doc.uri);
    const prior = indexTimers.get(doc.uri);
    if (prior) clearTimeout(prior);
    indexTimers.delete(doc.uri);
    connection.console.warn(`[index] skipped document within configured resource limits (${safeDocumentLabel(doc.uri)})`);
    return;
  }
  // Debounce full source indexing during typing. The open TextDocument remains
  // authoritative for live LSP requests; this index serves workspace views.
  removeWorkspaceDocument(doc.uri);
  const prior = indexTimers.get(doc.uri);
  if (prior) clearTimeout(prior);
  const version = doc.version;
  indexTimers.set(doc.uri, setTimeout(() => {
    indexTimers.delete(doc.uri);
    const current = documents.get(doc.uri);
    if (current?.version !== version || serverShuttingDown) return;
    if (memoryExceeded() || getIndex().size >= maxIndexedDocuments) return;
    indexWorkspaceDocument(current);
  }, 120));
}

const MAX_LINT_QUEUE = 512;
const indexTimers = new Map<string, NodeJS.Timeout>();

function enqueueLint(uri: string): void {
  if (lintQueued.has(uri)) return;
  if (lintQueue.length >= MAX_LINT_QUEUE) {
    const dropped = lintQueue.shift();
    if (dropped) {
      lintQueued.delete(dropped);
      void connection.sendDiagnostics({ uri: dropped, diagnostics: [] });
      connection.console.warn(`[lint] queue limit reached; cleared pending diagnostics for ${safeDocumentLabel(dropped)}`);
    }
  }
  lintQueued.add(uri);
  lintQueue.push(uri);
  void processLintQueue();
}

function processLintQueue(): void {
  if (lintWorkerRunning) return;
  lintWorkerRunning = true;
  const next = (): void => {
    if (serverShuttingDown) { lintWorkerRunning = false; return; }
    const uri = lintQueue.shift();
    if (!uri) { lintWorkerRunning = false; return; }
    lintQueued.delete(uri);
    const doc = documents.get(uri);
    if (doc) runLint(doc);
    setImmediate(next);
  };
  setImmediate(next);
}

/* --------------------------------- Events -------------------------------- */

documents.onDidOpen((e) => {
  workspaceContentRevision += 1;
  compilerDiagnosticsCache.delete(e.document.uri);
  safeIndexDocument(e.document);
  scheduleLint(e.document);
  void syncPersistentDocument(e.document.uri, "open");
});
documents.onDidChangeContent((e) => {
  workspaceContentRevision += 1;
  compilerDiagnosticsCache.delete(e.document.uri);
  safeIndexDocument(e.document);
  void connection.sendDiagnostics({ uri: e.document.uri, diagnostics: [] });
  scheduleLint(e.document);
  void syncPersistentDocument(e.document.uri, "change");
});
documents.onDidSave((e) => { void syncPersistentDocument(e.document.uri, "save"); });
documents.onDidClose((e) => {
  workspaceContentRevision += 1;
  removeWorkspaceDocument(e.document.uri);
  void connection.sendDiagnostics({ uri: e.document.uri, diagnostics: [] });
  const timer = lintTimers.get(e.document.uri);
  if (timer) clearTimeout(timer);
  lintTimers.delete(e.document.uri);
  const indexTimer = indexTimers.get(e.document.uri);
  if (indexTimer) clearTimeout(indexTimer);
  indexTimers.delete(e.document.uri);
  lintResultCache.delete(e.document.uri);
  compilerDiagnosticsCache.delete(e.document.uri);
  semanticTokenHistory.delete(e.document.uri);
  void closePersistentCompilerDocument(e.document);
});

/* --------------------------------- Launch -------------------------------- */

documents.listen(connection);
connection.listen();

/* --------------------------------- Utils --------------------------------- */

function now(): number {
  if (typeof process !== "undefined" && typeof process.hrtime === "function") {
    const [sec, nanosec] = process.hrtime();
    return sec * 1000 + nanosec / 1e6;
  }
  return Date.now();
}

function safeDocumentLabel(uri: string): string {
  try { return path.basename(fileURLToPath(uri)) || "workspace"; } catch { return "document"; }
}

function metric(what: string, startMs: number, uri: string, n?: number, err?: unknown) {
  const elapsed = now() - startMs;
  recordMetric(what, elapsed, uri, n, err);
}

function recordMetric(what: string, elapsed: number, uri: string, n?: number, err?: unknown) {
  const entry = metricStore.get(what) ?? {
    count: 0,
    totalMs: 0,
    maxMs: 0,
    lastMs: 0,
    lastAt: 0,
    lastUri: "",
    errorCount: 0,
    samples: [],
  };
  entry.count += 1;
  entry.totalMs += elapsed;
  entry.maxMs = Math.max(entry.maxMs, elapsed);
  entry.lastMs = elapsed;
  entry.lastAt = Date.now();
  entry.lastUri = uri;
  entry.lastCount = typeof n === "number" ? n : undefined;
  if (err) {
    entry.errorCount += 1;
    entry.lastError = formatError(err);
  }
  entry.samples.push(elapsed);
  if (entry.samples.length > 1000) entry.samples.shift();
  metricStore.set(what, entry);

  if (globalSettings.trace === "verbose") {
    if (Math.random() < (globalSettings.traceSampleRate || 0)) {
      connection.console.log(
        `[metric] ${what} ${elapsed.toFixed(1)}ms uri=${uri}${typeof n === "number" ? ` n=${n}` : ""}`
      );
    }
  }
}

const errorRateLimit = new Map<string, number>();
const ERROR_LOG_INTERVAL_MS = 2000;

function formatError(err: unknown): string {
  if (err instanceof Error) return `${err.name}: ${err.message}`;
  if (typeof err === "string") return err;
  try {
    return JSON.stringify(err);
  } catch {
    return "[unknown error]";
  }
}

function logErr(ctx: string, err: unknown) {
  const msg = formatError(err);
  const nowTs = Date.now();
  const last = errorRateLimit.get(ctx) ?? 0;
  if (nowTs - last < ERROR_LOG_INTERVAL_MS) return;
  errorRateLimit.set(ctx, nowTs);
  if (globalSettings.trace === "verbose" && err instanceof Error && err.stack) {
    connection.console.error(`[${ctx}] ${msg}\n${err.stack}`);
  } else {
    connection.console.error(`[${ctx}] ${msg}`);
  }
}

function clampNumber(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function fastHash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function percentile(samples: number[], p: number): number {
  if (!samples.length) return 0;
  const sorted = [...samples].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

interface AddImportCandidate {
  modulePath: string;
  symbol: Location;
}

async function addImportQuickFixes(
  doc: TextDocument,
  diagnostic: Diagnostic,
  token?: CancellationToken,
): Promise<CodeAction[]> {
  if (String(diagnostic.code ?? "").toUpperCase() !== "E0501"
    || !String(diagnostic.source ?? "").startsWith("vitte")
    || diagnostic.severity !== 1
    || !/Unknown object '[A-Za-z_]\w*'/.test(diagnostic.message)
    || token?.isCancellationRequested) return [];
  const missingName = /Unknown object '([A-Za-z_]\w*)'/.exec(diagnostic.message)?.[1];
  if (!missingName) return [];

  const environment = await resolveCompletionEnvironment(doc.uri);
  const source = doc.getText();
  const imports = vitteImportPathReferences(source);
  const importedPaths = new Set(imports.map((item) => item.modulePath.replace(/\//g, "::")));
  const candidates = new Map<string, AddImportCandidate>();
  const deadline = Date.now() + 1_200;
  let scannedModules = 0;
  let scannedDirectories = 0;
  let complete = true;
  const searchRoots = new Set<string>();
  const addSearchRoot = (value: string | undefined): void => {
    if (!value?.trim()) return;
    searchRoots.add(path.resolve(environment.projectRoot ?? process.cwd(), value.trim()));
  };
  addSearchRoot(environment.projectRoot);
  for (const root of environment.workspaceRoots ?? []) addSearchRoot(root);
  for (const root of environment.modulePaths ?? []) addSearchRoot(root);
  try { addSearchRoot(path.dirname(fileURLToPath(doc.uri))); } catch { /* non-file documents use configured roots */ }
  for (const key of ["VITTE_PATH", "VITTE_MODULE_PATH"]) {
    for (const root of (process.env[key] ?? "").split(path.delimiter)) addSearchRoot(root);
  }
  addSearchRoot(path.join(os.homedir(), ".vitte", "modules"));
  if (environment.compilerPath) {
    addSearchRoot(path.resolve(path.dirname(environment.compilerPath), "..", "share", "vitte", "modules"));
  }
  addSearchRoot("/usr/local/share/vitte/modules");
  addSearchRoot("/usr/share/vitte/modules");

  const modules = new Map<string, string>();
  const skipDirectories = new Set([".git", "node_modules", ".vitte", "target", "dist", "build"]);
  const walk = async (directory: string, directoryRoot: string, depth: number): Promise<void> => {
    if (!complete) return;
    if (token?.isCancellationRequested || Date.now() >= deadline || scannedDirectories >= 2_048 || depth > 12) {
      complete = false;
      return;
    }
    scannedDirectories += 1;
    let handle: Awaited<ReturnType<typeof fs.opendir>>;
    try { handle = await fs.opendir(directory); }
    catch { complete = false; return; }
    try {
      for await (const entry of handle) {
        if (token?.isCancellationRequested || Date.now() >= deadline) { complete = false; return; }
        if (entry.isDirectory()) {
          if (entry.name.startsWith(".") || skipDirectories.has(entry.name)) continue;
          await walk(path.join(directory, entry.name), directoryRoot, depth + 1);
          if (!complete) return;
          continue;
        }
        if (entry.isSymbolicLink()) { complete = false; return; }
        if (!entry.isFile() || !/\.(?:vit|vitl)$/i.test(entry.name)) continue;
        const relative = path.relative(directoryRoot, path.join(directory, entry.name));
        const pieces = relative.split(path.sep);
        const fileName = pieces.pop() ?? "";
        const extension = path.extname(fileName);
        const baseName = path.basename(fileName, extension);
        if (baseName === "") continue;
        if (baseName === "mod") {
          if (pieces.length === 0) continue;
        } else {
          pieces.push(baseName);
        }
        if (pieces.length === 0 || pieces.some((piece) => !/^[A-Za-z_]\w*$/.test(piece))) continue;
        const modulePath = pieces.join("::");
        if (!importedPaths.has(modulePath)) modules.set(modulePath, path.join(directory, entry.name));
        scannedModules += 1;
        if (scannedModules > 400) { complete = false; return; }
      }
    } catch { complete = false; }
  };
  const visitedRoots = new Set<string>();
  for (const rawRoot of searchRoots) {
    if (!complete || token?.isCancellationRequested || Date.now() >= deadline) { complete = false; break; }
    let root: string;
    try { root = await fs.realpath(rawRoot); }
    catch { continue; }
    if (visitedRoots.has(root)) continue;
    visitedRoots.add(root);
    await walk(root, root, 0);
  }
  if (complete) {
    for (const modulePath of modules.keys()) {
      if (Date.now() >= deadline || token?.isCancellationRequested) { complete = false; break; }
      const files = await resolveModuleFiles(modulePath, doc.uri, environment);
      // Multiple files with the same import name make the target ambiguous,
      // even though the compiler's search order would pick one.
      if (files.length !== 1) continue;
      const exports = await readModuleExports(modulePath, doc.uri, environment);
      for (const symbol of exports.symbols) {
        if (symbol.name !== missingName || !symbol.location) continue;
        candidates.set(`${modulePath}\0${symbol.location.uri}`, { modulePath, symbol: symbol.location });
      }
    }
  }
  if (!complete || candidates.size !== 1 || token?.isCancellationRequested) return [];
  const candidate = candidates.values().next().value;
  if (!candidate) return [];

  const eol = /\r\n|\n|\r/.exec(source)?.[0] ?? "\n";
  const lastImport = imports[imports.length - 1];
  const formattedPath = formatVitteImportPath(candidate.modulePath, lastImport?.rawPath ?? "");
  let insertionOffset: number;
  let insertionText: string;
  if (lastImport) {
    const line = doc.positionAt(lastImport.end).line;
    const lineRange = Range.create(Position.create(line, 0), Position.create(line + 1, 0));
    const lineSource = doc.getText(lineRange).replace(/\r?\n$/, "").replace(/\r$/, "");
    const lineEnd = doc.offsetAt(Position.create(line, lineSource.length));
    const followingEol = /^(\r\n|\n|\r)/.exec(source.slice(lineEnd))?.[0];
    insertionOffset = followingEol ? lineEnd + followingEol.length : source.length;
    insertionText = followingEol
      ? `#import <${formattedPath}>${followingEol}`
      : `${eol}#import <${formattedPath}>`;
  } else {
    insertionOffset = source.length;
    const hasTrailingEol = /(?:\r\n|\n|\r)$/.test(source);
    insertionText = `${source.length > 0 && !hasTrailingEol ? eol : ""}#import <${formattedPath}>${hasTrailingEol ? eol : ""}`;
  }
  const originalOffset = doc.offsetAt(diagnostic.range.start);
  const checkedSource = source.slice(0, insertionOffset) + insertionText + source.slice(insertionOffset);
  const checkedDocument = TextDocument.create(doc.uri, "vit", doc.version, checkedSource);
  const checkedOffset = originalOffset + (insertionOffset <= originalOffset ? insertionText.length : 0);
  const query = await readCompilerSemanticQuery(
    checkedDocument,
    environment,
    checkedDocument.positionAt(checkedOffset),
    token,
    checkedSource,
  );
  if (!query?.symbol?.location?.path || query.symbol.name !== missingName || token?.isCancellationRequested
    || documents.get(doc.uri)?.version !== doc.version) return [];

  const candidatePath = fileURLToPath(candidate.symbol.uri);
  const resolvedPath = path.isAbsolute(query.symbol.location.path)
    ? query.symbol.location.path
    : path.resolve(environment.projectRoot ?? process.cwd(), query.symbol.location.path);
  let sameSource = path.resolve(candidatePath) === path.resolve(resolvedPath);
  try { sameSource = (await fs.realpath(candidatePath)) === (await fs.realpath(resolvedPath)); } catch { /* lexical absolute-path comparison remains */ }
  if (!sameSource) return [];

  const action: CodeAction = {
    title: `Vitte: Add unique import <${formattedPath}>`,
    kind: "quickfix",
    isPreferred: true,
    diagnostics: [diagnostic],
    edit: { changes: { [doc.uri]: [TextEdit.insert(doc.positionAt(insertionOffset), insertionText)] } },
  };
  return [action];
}

function normalizeCodeActionDiagnostic(value: unknown, doc: TextDocument): Diagnostic | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  if (typeof raw.message !== "string" || raw.message.trim().length === 0
    || !raw.range || typeof raw.range !== "object" || Array.isArray(raw.range)) return undefined;
  const range = raw.range as Record<string, unknown>;
  const start = range.start && typeof range.start === "object" && !Array.isArray(range.start)
    ? range.start as Record<string, unknown>
    : undefined;
  const end = range.end && typeof range.end === "object" && !Array.isArray(range.end)
    ? range.end as Record<string, unknown>
    : undefined;
  if (!start || !end
    || !Number.isSafeInteger(start.line) || !Number.isSafeInteger(start.character)
    || !Number.isSafeInteger(end.line) || !Number.isSafeInteger(end.character)
    || (start.line as number) < 0 || (start.character as number) < 0
    || (end.line as number) < 0 || (end.character as number) < 0
    || (start.line as number) >= doc.lineCount || (end.line as number) >= doc.lineCount) return undefined;
  try {
    const startOffset = doc.offsetAt(Position.create(start.line as number, start.character as number));
    const endOffset = doc.offsetAt(Position.create(end.line as number, end.character as number));
    if (endOffset < startOffset) return undefined;
    const diagnostic: Diagnostic = {
      range: Range.create(doc.positionAt(startOffset), doc.positionAt(endOffset)),
      message: raw.message,
    };
    if (raw.severity === DiagnosticSeverity.Error || raw.severity === DiagnosticSeverity.Warning
      || raw.severity === DiagnosticSeverity.Information || raw.severity === DiagnosticSeverity.Hint) {
      diagnostic.severity = raw.severity;
    }
    if (typeof raw.code === "string" || (typeof raw.code === "number" && Number.isSafeInteger(raw.code))) {
      diagnostic.code = raw.code;
    }
    if (typeof raw.source === "string") diagnostic.source = raw.source;
    return diagnostic;
  } catch {
    return undefined;
  }
}

function quickFixForDiagnostic(doc: TextDocument, d: Diagnostic): CodeAction | null {
  const code = String(d.code ?? "");
  const lineNo = d.range.start.line;
  const lineRange = lineRangeAt(doc, lineNo);
  const lineText = doc.getText(lineRange);

  if (code === "format.trailingWhitespace") {
    const fixed = lineText.replace(/[ \t]+$/g, "");
    if (fixed === lineText) return null;
    return {
      title: "Vitte: Trim trailing whitespace",
      kind: "quickfix",
      isPreferred: false,
      diagnostics: [d],
      edit: { changes: { [doc.uri]: [TextEdit.replace(lineRange, fixed)] } },
    };
  }

  if (code === "format.tabs") {
    const fixed = lineText.replace(/\t/g, "  ");
    if (fixed === lineText) return null;
    return {
      title: "Vitte: Convert tabs to spaces",
      kind: "quickfix",
      isPreferred: false,
      diagnostics: [d],
      edit: { changes: { [doc.uri]: [TextEdit.replace(lineRange, fixed)] } },
    };
  }

  return null;
}

function organizeImportsAction(doc: TextDocument, imports: readonly CompilerSemanticImport[]): CodeAction | null {
  if (imports.length === 0 || imports.some((item) => !item.resolved || !item.location)) return null;
  const source = doc.getText();
  const byLine = new Map<number, CompilerSemanticImport>();
  const lineText = (line: number): string | undefined => {
    if (line < 0 || line >= doc.lineCount) return undefined;
    const text = doc.getText(Range.create(Position.create(line, 0), Position.create(line + 1, 0)));
    return text.replace(/\r?\n$/, "").replace(/\r$/, "");
  };
  for (const item of imports) {
    const line = item.location?.line;
    if (line === undefined || byLine.has(line)) return null;
    const text = lineText(line);
    if (text === undefined || !/^\s*#import\s*<[^<>\r\n]+>\s*$/.test(text)) return null;
    byLine.set(line, item);
  }

  const sortedLines = Array.from(byLine.keys()).sort((left, right) => left - right);
  const groups: number[][] = [];
  for (const line of sortedLines) {
    const current = groups[groups.length - 1];
    if (current?.[current.length - 1] === line - 1) current.push(line);
    else groups.push([line]);
  }

  const edits: TextEdit[] = [];
  for (const group of groups) {
    const records = group.map((line) => ({ line, item: byLine.get(line)!, text: lineText(line)! }));
    const removable = new Set(records.filter(({ item }) => !item.used && !item.ambiguous).map(({ line }) => line));
    const canSort = records.length > 1 && records.every(({ item }) => !item.ambiguous);
    const retained = records.filter(({ line }) => !removable.has(line));
    const ordered = canSort
      ? [...retained].sort((left, right) => left.item.modulePath < right.item.modulePath ? -1 : left.item.modulePath > right.item.modulePath ? 1 : 0)
      : retained;
    const changed = records.some(({ text }, index) => text !== ordered[index]?.text)
      || removable.size > 0;
    if (!changed) continue;

    const first = group[0];
    const last = group[group.length - 1];
    const startOffset = doc.offsetAt(Position.create(first, 0));
    const endOffset = last + 1 < doc.lineCount
      ? doc.offsetAt(Position.create(last + 1, 0))
      : source.length;
    const original = source.slice(startOffset, endOffset);
    const eol = /\r\n|\n|\r/.exec(original)?.[0] ?? "\n";
    const trailingEol = /(?:\r\n|\n|\r)$/.test(original);
    const replacement = ordered.map(({ text }) => text).join(eol) + (trailingEol && ordered.length > 0 ? eol : "");
    edits.push(TextEdit.replace(Range.create(doc.positionAt(startOffset), doc.positionAt(endOffset)), replacement));
  }
  if (edits.length === 0) return null;
  return {
    title: "Vitte: Organize resolved imports and remove unused imports",
    kind: "source.organizeImports",
    isPreferred: false,
    edit: { changes: { [doc.uri]: edits } },
  };
}

function rangesOverlap(left: Range, right: Range): boolean {
  const compare = (a: Position, b: Position): number => a.line - b.line || a.character - b.character;
  if (compare(left.start, left.end) === 0 && compare(right.start, right.end) === 0
    && compare(left.start, right.start) === 0) return true;
  return compare(left.start, right.end) < 0 && compare(right.start, left.end) < 0;
}

function fixAllAvailableDiagnostics(
  doc: TextDocument,
  diagnostics: readonly Diagnostic[],
  importAction?: CodeAction | null,
  provenImports: readonly CodeAction[] = [],
): CodeAction | null {
  const byLine = new Map<number, Set<string>>();
  for (const diagnostic of diagnostics) {
    const code = String(diagnostic.code ?? "");
    if (code !== "format.trailingWhitespace" && code !== "format.tabs") continue;
    const codes = byLine.get(diagnostic.range.start.line) ?? new Set<string>();
    codes.add(code);
    byLine.set(diagnostic.range.start.line, codes);
  }
  const edits: TextEdit[] = [
    ...(importAction?.edit?.changes?.[doc.uri] ?? []),
    ...provenImports.flatMap((action) => action.edit?.changes?.[doc.uri] ?? []),
  ];
  const includedDiagnostics: Diagnostic[] = provenImports.flatMap((action) => action.diagnostics ?? []);
  for (const [line, codes] of byLine) {
    const range = lineRangeAt(doc, line);
    const original = doc.getText(range);
    let updated = original;
    if (codes.has("format.trailingWhitespace")) updated = updated.replace(/[ \t]+$/g, "");
    if (codes.has("format.tabs")) updated = updated.replace(/\t/g, "  ");
    let appliedLine = false;
    if (updated !== original) {
      const edit = TextEdit.replace(range, updated);
      if (!edits.some((existing) => rangesOverlap(existing.range, edit.range))) {
        edits.push(edit);
        appliedLine = true;
      }
    }
    if (appliedLine) {
      for (const diagnostic of diagnostics) {
        if (diagnostic.range.start.line === line && codes.has(String(diagnostic.code ?? ""))) includedDiagnostics.push(diagnostic);
      }
    }
  }
  if (edits.length === 0) return null;
  return {
    title: "Vitte: Fix all available compiler-proven and safe fixes",
    kind: "source.fixAll.vitte",
    isPreferred: false,
    diagnostics: includedDiagnostics,
    edit: { changes: { [doc.uri]: edits } },
  };
}

function lineRangeAt(doc: TextDocument, lineNo: number): Range {
  const line = Math.max(0, Math.min(lineNo, doc.lineCount - 1));
  const text = doc.getText(Range.create(Position.create(line, 0), Position.create(line + 1, 0)));
  const lineText = text.replace(/\r?\n$/, "");
  return Range.create(Position.create(line, 0), Position.create(line, lineText.length));
}

interface RenameWorkspaceSnapshot {
  documents: { uri: string; doc: TextDocument }[];
  complete: boolean;
  reason?: string;
  diskFiles: Map<string, { path: string; mtimeMs: number; size: number; contentHash: string }>;
  openVersions: Map<string, number>;
  roots?: string[];
  directories?: Map<string, { mtimeMs: number; ctimeMs: number }>;
}

function requiresWorkspaceRenameScan(target: RenameTarget): boolean {
  return target.kind === "imported-symbol"
    || target.kind === "compiler-field"
    || (target.kind === "source" && target.symbol.isPublic === true);
}

function renameTargetUri(target: RenameTarget): string | undefined {
  if (target.kind === "source") return target.symbol.location.uri;
  if (target.kind === "imported-symbol" || target.kind === "import-alias") return target.symbol.location?.uri;
  if (target.kind === "compiler-field") {
    const rawPath = target.symbol.location?.path;
    if (!rawPath) return undefined;
    const absolute = path.isAbsolute(rawPath) ? rawPath : path.resolve(process.cwd(), rawPath);
    return pathToFileURL(absolute).toString();
  }
  return target.module.uri;
}

function openDocumentRenameSnapshot(primaryUri?: string): RenameWorkspaceSnapshot {
  const openDocuments = primaryUri ? [documents.get(primaryUri)].filter((doc): doc is TextDocument => Boolean(doc)) : documents.all();
  const docs = openDocuments.map((doc) => ({ uri: doc.uri, doc }));
  return {
    documents: docs,
    complete: true,
    diskFiles: new Map(),
    openVersions: new Map(docs.map(({ uri, doc }) => [uri, doc.version])),
  };
}

async function collectWorkspaceRenameDocuments(
  environment: CompletionEnvironment,
  targetUri?: string,
  token?: CancellationToken,
  keepGoing: () => boolean = () => true,
): Promise<RenameWorkspaceSnapshot> {
  const roots = Array.from(new Set([...(environment.workspaceRoots ?? []), environment.projectRoot, ...(environment.modulePaths ?? [])]
    .filter((root): root is string => Boolean(root)).map((root) => path.resolve(root))));
  const inRoots = (uri: string): boolean => {
    if (!uri.startsWith("file:")) return false;
    let file: string;
    try { file = path.resolve(fileURLToPath(uri)); } catch { return false; }
    return roots.some((root) => {
      const relative = path.relative(root, file);
      return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
    });
  };
  const openDocuments = documents.all().filter((doc) => inRoots(doc.uri) || doc.uri === targetUri);
  const open: RenameWorkspaceSnapshot = {
    documents: openDocuments.map((doc) => ({ uri: doc.uri, doc })),
    complete: true,
    diskFiles: new Map(),
    openVersions: new Map(openDocuments.map((doc) => [doc.uri, doc.version])),
    roots,
    directories: new Map(),
  };
  const out = new Map(open.documents.map((entry) => [entry.uri, entry.doc]));
  const diskFiles = new Map<string, { path: string; mtimeMs: number; size: number; contentHash: string }>();
  if (roots.length === 0) {
    return { ...open, complete: false, reason: "Aucune racine de workspace n’est définie pour rechercher toutes les références.", diskFiles };
  }
  if (targetUri && !inRoots(targetUri)) {
    return { ...open, complete: false, reason: "La déclaration ciblée se trouve hors des racines indexées; les références du projet ne peuvent pas être vérifiées.", diskFiles };
  }

  const realRoots: string[] = [];
  try {
    for (const root of roots) realRoots.push(await fs.realpath(root));
  } catch {
    return { ...open, complete: false, reason: "Une racine de workspace ou de modules n’est pas accessible; le renommage est refusé.", diskFiles };
  }
  const realPathWithinRoots = (candidate: string): boolean => realRoots.some((root) => {
    const relative = path.relative(normalizedPathForComparison(root), normalizedPathForComparison(candidate));
    return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
  });
  const openRealPaths = new Set<string>();
  for (const document of openDocuments) {
    try { openRealPaths.add(normalizedPathForComparison(await fs.realpath(fileURLToPath(document.uri)))); } catch { /* untitled or removed buffer */ }
  }
  if (targetUri) {
    try { openRealPaths.add(normalizedPathForComparison(await fs.realpath(fileURLToPath(targetUri)))); } catch { /* the target read reports the failure */ }
  }

  const budget = workspaceSourceScanBudget("renommage");
  const deadline = Date.now() + budget.timeLimitMs;
  const fileLimit = budget.fileLimit;
  const fileByteLimit = budget.fileByteLimit;
  const totalByteLimit = budget.totalByteLimit;
  const filePaths = new Map<string, string>();
  const visitedDirectories = new Set<string>();
  const maxQueuedDirectories = budget.directoryLimit;
  const directorySnapshots = new Map<string, { mtimeMs: number; ctimeMs: number }>();
  const queue = [...roots];
  const skip = new Set([".git", "node_modules", ".vscode", "out", "dist", "build", "target", ".next"]);
  let totalBytes = 0;
  let complete = true;
  let reason: string | undefined;

  while (queue.length > 0) {
    if (cancelled(token) || !keepGoing()) {
      complete = false;
      reason = "Le renommage a été annulé après un changement de document, configuration ou workspace.";
      break;
    }
    if (Date.now() >= deadline) {
      complete = false;
      reason = "Le scan de renommage a atteint sa limite de temps; aucun résultat partiel ne sera appliqué.";
      break;
    }
    const directory = queue.shift()!;
    const normalizedDirectory = path.resolve(directory);
    let realDirectory: string;
    try { realDirectory = await fs.realpath(normalizedDirectory); } catch {
      complete = false;
      reason = `Le dossier « ${normalizedDirectory} » ne peut pas être résolu; l’ensemble des références est inconnu.`;
      continue;
    }
    if (!realPathWithinRoots(realDirectory)) continue;
    const canonicalDirectory = normalizedPathForComparison(realDirectory);
    if (visitedDirectories.has(canonicalDirectory)) continue;
    visitedDirectories.add(canonicalDirectory);
    if (visitedDirectories.size > budget.directoryLimit) {
      complete = false;
      reason = `Le scan de renommage dépasse la limite de ${budget.directoryLimit} dossiers.`;
      break;
    }
    let directoryHandle: Awaited<ReturnType<typeof fs.opendir>>;
    try {
      directoryHandle = await fs.opendir(normalizedDirectory);
      const stats = await fs.stat(realDirectory);
      directorySnapshots.set(realDirectory, { mtimeMs: stats.mtimeMs, ctimeMs: stats.ctimeMs });
    } catch {
      complete = false;
      reason = `Le dossier « ${normalizedDirectory} » ne peut pas être lu; l’ensemble des références est inconnu.`;
      continue;
    }
    try {
      for await (const entry of directoryHandle) {
        if (cancelled(token) || !keepGoing()) {
          complete = false;
          reason = "Le renommage a été annulé après un changement de document, configuration ou workspace.";
          break;
        }
        if (Date.now() >= deadline) {
          complete = false;
          reason = "Le scan de renommage a atteint sa limite de temps; aucun résultat partiel ne sera appliqué.";
          break;
        }
        const absolute = path.join(normalizedDirectory, entry.name);
        let isDirectory = entry.isDirectory();
        let isFile = entry.isFile();
        if (entry.isSymbolicLink()) {
          try {
            const targetStats = await fs.stat(absolute);
            const realTarget = await fs.realpath(absolute);
            if (!realPathWithinRoots(realTarget)) continue;
            isDirectory = targetStats.isDirectory();
            isFile = targetStats.isFile();
          } catch { continue; }
        }
        if (isDirectory) {
          if (skip.has(entry.name)) continue;
          if (queue.length >= maxQueuedDirectories) {
            complete = false;
            reason = "Le parcours du workspace dépasse la limite de 4 096 dossiers.";
            break;
          }
          queue.push(absolute);
          continue;
        }
        if (!isFile || !/\.(?:vit|vitl)$/i.test(entry.name)) continue;
        try {
          const realFile = await fs.realpath(absolute);
          if (realPathWithinRoots(realFile)) {
            const canonicalFile = normalizedPathForComparison(realFile);
            if (!filePaths.has(canonicalFile)) filePaths.set(canonicalFile, path.resolve(absolute));
          }
        } catch {
          complete = false;
          reason = `Le fichier « ${absolute} » ne peut pas être résolu; l’ensemble des références est inconnu.`;
        }
        if (filePaths.size > fileLimit) {
          complete = false;
          reason = `Le workspace dépasse la limite sûre de ${fileLimit} fichiers Vitte pour le renommage.`;
          break;
        }
      }
    } catch {
      complete = false;
      reason = `Le contenu du dossier « ${normalizedDirectory} » n’a pas pu être parcouru complètement.`;
    }
    if (!complete) break;
  }

  for (const [canonicalFile, file] of filePaths) {
    if (cancelled(token) || !keepGoing()) {
      complete = false;
      reason = "Le renommage a été annulé après un changement de document, configuration ou workspace.";
      break;
    }
    if (Date.now() >= deadline) {
      complete = false;
      reason = "Le scan de renommage a atteint sa limite de temps; aucun résultat partiel ne sera appliqué.";
      break;
    }
    if (openRealPaths.has(canonicalFile)) continue;
    const uri = pathToFileURL(file).toString();
    if (out.has(uri)) continue;
    try {
      const stats = await fs.stat(file);
      if (cancelled(token) || !keepGoing()) {
        complete = false;
        reason = "Le renommage a été annulé après un changement de document, configuration ou workspace.";
        break;
      }
      if (!stats.isFile() || stats.size > fileByteLimit || totalBytes + stats.size > totalByteLimit) {
        complete = false;
        reason = `Le fichier « ${file} » dépasse la limite de lecture configurée pour le renommage.`;
        continue;
      }
      totalBytes += stats.size;
      const source = await fs.readFile(file, "utf8");
      if (cancelled(token) || !keepGoing()) {
        complete = false;
        reason = "Le renommage a été annulé après un changement de document, configuration ou workspace.";
        break;
      }
      out.set(uri, TextDocument.create(uri, "vit", 0, source));
      diskFiles.set(uri, { path: file, mtimeMs: stats.mtimeMs, size: stats.size, contentHash: hashRenameText(source) });
    } catch {
      complete = false;
      reason = `Le fichier « ${file} » a changé ou n’est pas lisible pendant le scan de renommage.`;
    }
  }

  if (targetUri && !out.has(targetUri)) {
    try {
      const file = fileURLToPath(targetUri);
      if (!inRoots(targetUri)) {
        complete = false;
        reason = "La déclaration ciblée se trouve hors des racines indexées; les références du projet ne peuvent pas être vérifiées.";
      }
      const stats = await fs.stat(file);
      if (stats.size > fileByteLimit || totalBytes + stats.size > totalByteLimit) throw new Error("source exceeds configured workspace scan size");
      const source = await fs.readFile(file, "utf8");
      out.set(targetUri, TextDocument.create(targetUri, "vit", 0, source));
      diskFiles.set(targetUri, { path: file, mtimeMs: stats.mtimeMs, size: stats.size, contentHash: hashRenameText(source) });
    } catch {
      complete = false;
      reason ??= "La déclaration source n’a pas pu être lue pour vérifier le renommage.";
    }
  }

  return {
    documents: Array.from(out, ([uri, doc]) => ({ uri, doc })),
    complete,
    reason,
    diskFiles,
    openVersions: open.openVersions,
    roots,
    directories: directorySnapshots,
  };
}

async function validateRenameSnapshot(
  snapshot: RenameWorkspaceSnapshot,
  token?: CancellationToken,
  keepGoing: () => boolean = () => true,
): Promise<string | undefined> {
  if (cancelled(token) || !keepGoing()) return "Le renommage a été annulé après un changement de document, configuration ou workspace.";
  if (snapshot.roots) {
    for (const doc of documents.all()) {
      if (!doc.uri.startsWith("file:") || snapshot.openVersions.has(doc.uri)) continue;
      let file: string;
      try { file = path.resolve(fileURLToPath(doc.uri)); } catch { continue; }
      if (snapshot.roots.some((root) => {
        const relative = path.relative(root, file);
        return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
      })) return "Un nouveau buffer Vitte du workspace a été ouvert pendant l’analyse; relancez le renommage.";
    }
  }
  for (const [uri, version] of snapshot.openVersions) {
    const current = documents.get(uri);
    if (current?.version !== version) return "Un buffer ouvert a changé pendant l’analyse; relancez le renommage.";
  }
  for (const file of snapshot.diskFiles.values()) {
    if (cancelled(token) || !keepGoing()) return "Le renommage a été annulé après un changement de document, configuration ou workspace.";
    try {
      const current = await fs.stat(file.path);
      if (current.mtimeMs !== file.mtimeMs || current.size !== file.size) return `Le fichier « ${file.path} » a changé pendant l’analyse; relancez le renommage.`;
      const content = await fs.readFile(file.path, "utf8");
      if (hashRenameText(content) !== file.contentHash) return `Le contenu de « ${file.path} » a changé pendant l’analyse; relancez le renommage.`;
    } catch {
      return `Le fichier « ${file.path} » a disparu pendant l’analyse; relancez le renommage.`;
    }
  }
  for (const [directory, before] of snapshot.directories ?? []) {
    if (cancelled(token) || !keepGoing()) return "Le renommage a été annulé après un changement de document, configuration ou workspace.";
    try {
      const current = await fs.stat(directory);
      if (current.mtimeMs !== before.mtimeMs || current.ctimeMs !== before.ctimeMs) {
        return `Le dossier « ${directory} » a changé pendant l’analyse; relancez le renommage.`;
      }
    } catch {
      return `Le dossier « ${directory} » a changé pendant l’analyse; relancez le renommage.`;
    }
  }
  return undefined;
}

function hashRenameText(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

interface FileModuleMapping {
  oldUri: string;
  oldPath: string;
  newPath: string;
  oldModule: string;
  newModule: string;
}

async function prepareModulePathFileRename(
  params: RenameFilesParams,
  environment: CompletionEnvironment,
  token?: CancellationToken,
  keepGoing: () => boolean = () => true,
): Promise<{ workspaceEdit?: WorkspaceEdit; reason?: string }> {
  const roots = Array.from(new Set([...(environment.workspaceRoots ?? []), environment.projectRoot, ...(environment.modulePaths ?? [])]
    .filter((root): root is string => Boolean(root)).map((root) => path.resolve(root))));
  const mappings: FileModuleMapping[] = [];
  for (const file of params.files) {
    if (cancelled(token) || !keepGoing()) return { reason: "Le renommage du fichier a été annulé après un changement de configuration ou de workspace." };
    if (!file.oldUri.startsWith("file:") || !file.newUri.startsWith("file:")) continue;
    const oldPath = fileURLToPath(file.oldUri);
    const newPath = fileURLToPath(file.newUri);
    if (!/\.(?:vit|vitl)$/i.test(oldPath) || !/\.(?:vit|vitl)$/i.test(newPath)) continue;
    const result = findUniqueModulePathFileMove(oldPath, newPath, roots);
    if (!result.mapping) {
      return { reason: `Le fichier « ${oldPath} » correspond à ${result.candidateCount} mappings de projet; les chemins de modules ne seront pas devinés.` };
    }
    const mapping = result.mapping;
    const resolvedOld = await resolveModuleFiles(mapping.oldModule, file.oldUri, environment);
    if (cancelled(token) || !keepGoing()) return { reason: "Le renommage du fichier a été annulé après un changement de configuration ou de workspace." };
    if (resolvedOld.length !== 1 || path.resolve(resolvedOld[0] ?? "") !== path.resolve(oldPath)) {
      return { reason: `Le chemin « ${mapping.oldModule} » ne désigne pas uniquement « ${oldPath} » dans les racines Vitte.` };
    }
    if (mapping.newModule !== mapping.oldModule) {
      const resolvedNew = await resolveModuleFiles(mapping.newModule, file.oldUri, environment);
      if (cancelled(token) || !keepGoing()) return { reason: "Le renommage du fichier a été annulé après un changement de configuration ou de workspace." };
      if (resolvedNew.some((candidate) => path.resolve(candidate) !== path.resolve(oldPath))) {
        return { reason: `Le nouveau chemin « ${mapping.newModule} » existe déjà ou se résout vers plusieurs fichiers.` };
      }
    }
    mappings.push({ oldUri: file.oldUri, oldPath, newPath, oldModule: mapping.oldModule, newModule: mapping.newModule });
  }
  if (mappings.length === 0) return {};

  const scan = await collectWorkspaceRenameDocuments(environment, mappings[0]?.oldUri, token, keepGoing);
  if (!scan.complete) return { reason: scan.reason ?? "Le workspace n’a pas pu être indexé entièrement avant le renommage du fichier." };
  const grouped = new Map<string, TextEdit[]>();
  for (const { uri, doc } of scan.documents) {
    if (cancelled(token) || !keepGoing()) return { reason: "Le renommage du fichier a été annulé après un changement de configuration ou de workspace." };
    const importReferences = vitteImportPathReferences(doc.getText());
    for (const mapping of mappings) {
      for (const reference of importReferences) {
        if (reference.modulePath !== mapping.oldModule) continue;
        const resolved = await resolveModuleFiles(reference.modulePath, uri, environment);
        if (cancelled(token) || !keepGoing()) return { reason: "Le renommage du fichier a été annulé après un changement de configuration ou de workspace." };
        if (resolved.length > 1) {
          return { reason: `L’import « ${mapping.oldModule} » se résout vers plusieurs modules depuis « ${uri} »; le renommage du fichier est refusé.` };
        }
        if (resolved.length !== 1 || path.resolve(resolved[0] ?? "") !== path.resolve(mapping.oldPath)) continue;
        addFileRenameEdit(grouped, uri, doc, reference.start, reference.end - reference.start, formatVitteImportPath(mapping.newModule, reference.rawPath));
      }
    }
  }
  const snapshotError = await validateRenameSnapshot(scan, token, keepGoing);
  if (snapshotError) return { reason: snapshotError };
  if (grouped.size === 0) return {};
  const documentChanges = Array.from(grouped, ([uri, edits]) => ({
    textDocument: { uri, version: documents.get(uri)?.version ?? null },
    edits: edits.sort((left, right) => right.range.start.line - left.range.start.line || right.range.start.character - left.range.start.character),
  }));
  return { workspaceEdit: { documentChanges } };
}

function addFileRenameEdit(grouped: Map<string, TextEdit[]>, uri: string, doc: TextDocument, start: number, length: number, replacement: string): void {
  const edits = grouped.get(uri) ?? [];
  edits.push(TextEdit.replace(Range.create(doc.positionAt(start), doc.positionAt(start + length)), replacement));
  grouped.set(uri, edits);
}

interface WorkspaceSourceScan {
  documents: { uri: string; doc: TextDocument }[];
  complete: boolean;
  reason?: string;
}

interface WorkspaceSourceCacheEntry {
  mtimeMs: number;
  ctimeMs: number;
  size: number;
  weightBytes: number;
  doc: TextDocument;
}

const WORKSPACE_SOURCE_CACHE_MAX_BYTES = 64 * 1024 * 1024;
const workspaceSourceCache = new WeightedLruCache<string, WorkspaceSourceCacheEntry>({
  maxWeight: WORKSPACE_SOURCE_CACHE_MAX_BYTES,
  maxEntries: 512,
  // V8 strings are UTF-16 in the general case. Counting two bytes per code
  // unit keeps the retained source text within a conservative memory budget.
  weightOf: (entry) => entry.weightBytes,
});
const workspaceFileIndex = new WorkspaceFileIndex();

function invalidateWorkspaceSourceCacheForUri(uri: string): void {
  const suffix = `\0${uri}`;
  workspaceSourceCache.deleteWhere((key) => key.endsWith(suffix));
}

interface WorkspaceSourceScanBudget {
  fileLimit: number;
  fileByteLimit: number;
  totalByteLimit: number;
  timeLimitMs: number;
  directoryLimit: number;
  scanLabel: string;
}

function workspaceSourceScanBudget(scanLabel: string): WorkspaceSourceScanBudget {
  const settings = globalSettings.workspaceScan;
  const mib = 1024 * 1024;
  return {
    fileLimit: settings.maxFiles ?? DEFAULT_SETTINGS.workspaceScan.maxFiles!,
    fileByteLimit: (settings.maxFileSizeMB ?? DEFAULT_SETTINGS.workspaceScan.maxFileSizeMB!) * mib,
    totalByteLimit: (settings.maxTotalSizeMB ?? DEFAULT_SETTINGS.workspaceScan.maxTotalSizeMB!) * mib,
    timeLimitMs: settings.maxDurationMs ?? DEFAULT_SETTINGS.workspaceScan.maxDurationMs!,
    directoryLimit: settings.maxDirectories ?? DEFAULT_SETTINGS.workspaceScan.maxDirectories!,
    scanLabel,
  };
}

function normalizedPathForComparison(value: string): string {
  const normalized = path.resolve(value);
  return process.platform === "win32" ? normalized.toLocaleLowerCase("en-US") : normalized;
}

function isPathWithinRoots(uri: string, roots: string[]): boolean {
  if (!uri.startsWith("file://") || roots.length === 0) return false;
  let candidate: string;
  try { candidate = normalizedPathForComparison(fileURLToPath(uri)); } catch { return false; }
  return roots.some((root) => {
    const normalizedRoot = normalizedPathForComparison(root);
    const relative = path.relative(normalizedRoot, candidate);
    return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
  });
}

async function collectWorkspaceSourceDocuments(
  environment: CompletionEnvironment,
  token?: CancellationToken,
  keepGoing: () => boolean = () => true,
  sharedDeadline?: number,
  budget?: WorkspaceSourceScanBudget,
): Promise<WorkspaceSourceScan> {
  budget ??= workspaceSourceScanBudget("du workspace");
  const out = new Map<string, TextDocument>();
  const roots = Array.from(new Set([...(environment.workspaceRoots ?? []), environment.projectRoot, ...(environment.modulePaths ?? [])].filter((root): root is string => Boolean(root))));
  if (roots.length === 0) return { documents: [], complete: true };
  const cacheScope = createHash("sha256").update(JSON.stringify({
    roots: roots.map(normalizedPathForComparison).sort(),
    compilerPath: environment.compilerPath ? normalizedPathForComparison(environment.compilerPath) : "",
  })).digest("hex").slice(0, 16);
  // Use open buffers only when they belong to this project. Their unsaved text
  // takes precedence over the on-disk copy below.
  const totalByteLimit = budget.totalByteLimit;
  const fileLimit = budget.fileLimit;
  const fileByteLimit = budget.fileByteLimit;
  const mib = 1024 * 1024;
  const scanLabel = budget.scanLabel;
  let totalBytes = 0;
  for (const document of documents.all()) {
    if (cancelled(token) || !keepGoing()) return { documents: [], complete: false, reason: "La requête a été annulée après un changement de document ou de workspace." };
    if (!isPathWithinRoots(document.uri, roots)) continue;
    const bytes = Buffer.byteLength(document.getText(), "utf8");
    if (bytes > fileByteLimit) return { documents: [], complete: false, reason: `Un buffer ouvert dépasse la limite de ${fileByteLimit / mib} Mio par fichier pour le scan ${scanLabel}.` };
    if (out.size >= fileLimit) return { documents: [], complete: false, reason: `Le scan ${scanLabel} dépasse sa limite de ${fileLimit} documents.` };
    if (totalBytes + bytes > totalByteLimit) return { documents: [], complete: false, reason: `Le scan ${scanLabel} dépasse sa limite totale de ${totalByteLimit / mib} Mio.` };
    totalBytes += bytes;
    out.set(document.uri, document);
  }
  const deadline = Math.min(Date.now() + budget.timeLimitMs, sharedDeadline ?? Number.POSITIVE_INFINITY);
  workspaceFileIndex.configure(roots, budget.fileLimit, budget.directoryLimit);
  const inventory = workspaceFileIndex.snapshot(roots);
  let reason: string | undefined = inventory.complete
    ? undefined
    : "L’indexation du workspace est partielle" + (inventory.reason ? ": " + inventory.reason : " et continue en arrière-plan.");
  for (const indexed of inventory.files) {
    if (cancelled(token) || !keepGoing()) return { documents: [], complete: false, reason: "La requête a été annulée après un changement de document ou de workspace." };
    if (Date.now() >= deadline) { reason ??= "Le chargement de l’index " + scanLabel + " a dépassé sa limite de " + budget.timeLimitMs + " ms."; break; }
    if (out.size >= fileLimit) { reason ??= "L’index " + scanLabel + " dépasse sa limite de " + fileLimit + " documents."; break; }
    if (totalBytes >= totalByteLimit) { reason ??= "L’index " + scanLabel + " dépasse sa limite totale de " + totalByteLimit / mib + " Mio."; break; }
    const uri = indexed.uri;
    if (out.has(uri)) continue;
    try {
      const stats = { size: indexed.size, mtimeMs: indexed.mtimeMs, ctimeMs: indexed.ctimeMs };
      if (stats.size > fileByteLimit) {
        reason ??= "Le fichier source « " + path.basename(indexed.path) + " » dépasse la limite de " + fileByteLimit / mib + " Mio par fichier pour l’index " + scanLabel + ".";
        continue;
      }
      if (totalBytes + stats.size > totalByteLimit) {
        reason ??= "L’index " + scanLabel + " dépasserait sa limite totale de " + totalByteLimit / mib + " Mio.";
        break;
      }
      totalBytes += stats.size;
      const cacheKey = cacheScope + "\0" + uri;
      const cacheable = stats.size <= 4 * mib;
      const cached = cacheable ? workspaceSourceCache.get(cacheKey) : undefined;
      if (cached?.mtimeMs === stats.mtimeMs && cached.ctimeMs === stats.ctimeMs && cached.size === stats.size) {
        out.set(uri, cached.doc);
        continue;
      }
      if (cached || !cacheable) workspaceSourceCache.delete(cacheKey);
      const source = await fs.readFile(indexed.path, "utf8");
      if (cancelled(token) || !keepGoing()) return { documents: [], complete: false, reason: "La requête a été annulée après un changement de document ou de workspace." };
      const current = await fs.stat(indexed.path);
      if (current.size !== stats.size || current.mtimeMs !== stats.mtimeMs) {
        reason ??= "Un fichier source a changé pendant le chargement de l’index " + scanLabel + ".";
        continue;
      }
      const doc = TextDocument.create(uri, "vit", 0, source);
      if (cacheable) {
        workspaceSourceCache.set(cacheKey, {
          mtimeMs: current.mtimeMs,
          ctimeMs: current.ctimeMs,
          size: current.size,
          weightBytes: Math.max(1, source.length * 2),
          doc,
        });
      }
      out.set(uri, doc);
    } catch {
      reason ??= "Un fichier source a changé ou est devenu inaccessible pendant le chargement de l’index " + scanLabel + ".";
    }
  }
  if (!reason && (cancelled(token) || !keepGoing())) reason = "La requête a été annulée après un changement de document ou de workspace.";
  return { documents: Array.from(out, ([uri, doc]) => ({ uri, doc })), complete: !reason, ...(reason ? { reason } : {}) };
}
