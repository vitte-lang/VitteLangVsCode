import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createMessageConnection, type MessageConnection } from "vscode-jsonrpc/node";
import { CancellationTokenSource, type CancellationToken, type Diagnostic } from "vscode-languageserver/node";
import type { TextDocument } from "vscode-languageserver-textdocument";
import type { CompletionEnvironment } from "./moduleResolver.js";
import { StablePriorityQueue } from "./stablePriorityQueue.js";

export interface PersistentCompilerResult<T = unknown> {
  value: T | undefined;
  protocolVersion: 1;
  status: "ready" | "failed";
}

export interface PersistentCompilerDiagnostics {
  uri: string;
  version?: number;
  diagnostics: Diagnostic[];
}

export type CompilerDocumentSync = "open" | "change" | "save" | "close";

interface SessionOptions {
  compiler: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  workspaceRoots: string[];
}

interface QueuedRequest {
  readonly method: string;
  readonly params: unknown;
  readonly key: string;
  readonly source: CancellationTokenSource;
  readonly promise: Promise<unknown>;
  resolve(value: unknown): void;
  waiters: number;
  state: "queued" | "running" | "settled";
}

interface OpenDocument {
  version: number;
  text: string;
}

const MAX_SESSIONS = 16;
const MAX_QUEUED_REQUESTS = 128;
const INITIALIZE_TIMEOUT_MS = 2500;
const REQUEST_TIMEOUT_MS = 10_000;
const SESSION_RETRY_MS = 1500;
const UNSUPPORTED_RETRY_MS = 30_000;
const PERSISTENT_METHODS = [
  "textDocument/hover", "textDocument/completion", "textDocument/signatureHelp",
  "textDocument/definition", "textDocument/typeDefinition", "textDocument/references",
  "textDocument/prepareRename", "textDocument/rename", "textDocument/documentSymbol",
  "workspace/symbol", "textDocument/semanticTokens/full",
  "vitte/semanticSnapshot",
] as const;

const sessions = new Map<string, PersistentCompilerSession>();
const startingSessions = new Map<string, Promise<PersistentCompilerSession | undefined>>();
const retryAfter = new Map<string, number>();
const knownCapabilities = new Map<string, Set<string>>();
const processStarts = { starts: 0, reconnects: 0 };
let trace: ((message: string) => void) | undefined;
let diagnosticsHandler: ((value: PersistentCompilerDiagnostics) => void) | undefined;

export function setPersistentCompilerTrace(handler: (message: string) => void): void {
  trace = handler;
}

export function setPersistentCompilerDiagnosticsHandler(
  handler: (value: PersistentCompilerDiagnostics) => void,
): void {
  diagnosticsHandler = handler;
}

export function getPersistentCompilerMetrics(): {
  sessions: number;
  processStarts: { starts: number; reconnects: number };
  queuedRequests: number;
} {
  let queuedRequests = 0;
  for (const session of sessions.values()) queuedRequests += session.queuedRequestCount;
  return { sessions: sessions.size, processStarts: { ...processStarts }, queuedRequests };
}

export function resetPersistentCompilerMetrics(): void {
  processStarts.starts = 0;
  processStarts.reconnects = 0;
}

function compilerExecutable(configuredPath: string | undefined): string {
  if (!configuredPath?.trim()) return "vittec";
  const configured = configuredPath.trim();
  const name = path.basename(configured).toLowerCase();
  if (name === "vitte" || name === "vitte.exe") {
    const sibling = path.join(path.dirname(configured), name.endsWith(".exe") ? "vittec.exe" : "vittec");
    if (fs.existsSync(sibling)) return sibling;
  }
  return configured;
}

function compilerFingerprint(compiler: string): string {
  try {
    const stats = fs.statSync(compiler);
    return `${compiler}\0${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeMs}`;
  } catch {
    return compiler;
  }
}

function compilerAvailable(compiler: string, cwd: string, env: NodeJS.ProcessEnv): boolean {
  const windows = process.platform === "win32";
  const hasDirectory = compiler.includes(path.sep) || (windows && compiler.includes("/"));
  const names = windows && !path.extname(compiler) ? [compiler, `${compiler}.exe`] : [compiler];
  const candidates = hasDirectory
    ? names.map((name) => path.isAbsolute(name) ? name : path.resolve(cwd, name))
    : (env.PATH ?? "").split(path.delimiter).flatMap((directory) =>
      names.map((name) => path.join(directory || cwd, name)));
  return candidates.some((candidate) => {
    try {
      return fs.statSync(candidate).isFile() && (!windows ? (fs.accessSync(candidate, fs.constants.X_OK), true) : true);
    } catch {
      return false;
    }
  });
}

function sessionOptions(document: TextDocument, environment: CompletionEnvironment): SessionOptions {
  let documentDirectory: string | undefined;
  try {
    if (document.uri.startsWith("file:")) documentDirectory = path.dirname(fileURLToPath(document.uri));
  } catch {
    documentDirectory = undefined;
  }
  const cwd = environment.projectRoot ?? documentDirectory ?? process.cwd();
  const roots = [...new Set([...(environment.workspaceRoots ?? []), environment.projectRoot, cwd]
    .filter((root): root is string => Boolean(root)))];
  const env = { ...process.env };
  const configuredCompiler = environment.compilerPath?.trim();
  env.VITTEC = configuredCompiler
    ? compilerExecutable(configuredCompiler)
    : process.env.VITTE_TEST_NO_SYSTEM_DISCOVERY === "1" ? "" : "vittec";
  const moduleRoots = [cwd, ...(environment.modulePaths ?? []), process.env.VITTE_PATH ?? "",
    process.env.VITTE_MODULE_PATH ?? ""]
    .flatMap((root) => root.split(path.delimiter))
    .map((root) => root.trim())
    .filter(Boolean);
  env.VITTE_PATH = [...new Set(moduleRoots)].join(path.delimiter);
  return { compiler: env.VITTEC, cwd, env, workspaceRoots: roots };
}

function sessionKey(options: SessionOptions): string {
  return `${compilerFingerprint(options.compiler)}\0${options.cwd}\0${options.env.PATH ?? ""}\0${options.env.VITTE_PATH ?? ""}\0${options.workspaceRoots.join(path.delimiter)}`;
}

function stableKey(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "null";
  } catch {
    return String(value);
  }
}

function methodPriority(method: string): number {
  if (method === "textDocument/hover" || method === "textDocument/completion"
    || method === "textDocument/signatureHelp") return 100;
  if (method === "textDocument/definition" || method === "textDocument/typeDefinition"
    || method === "textDocument/prepareRename") return 80;
  if (method === "textDocument/references" || method === "textDocument/rename") return 60;
  if (method === "textDocument/documentSymbol" || method === "workspace/symbol") return 30;
  if (method.startsWith("textDocument/semanticTokens")) return 20;
  if (method === "vitte/semanticSnapshot") return 25;
  return 10;
}

function hasCapability(capabilities: Record<string, unknown>, method: string): boolean {
  switch (method) {
    case "textDocument/hover": return capabilities.hoverProvider === true;
    case "textDocument/completion": return isRecord(capabilities.completionProvider);
    case "textDocument/signatureHelp": return isRecord(capabilities.signatureHelpProvider);
    case "textDocument/definition": return capabilities.definitionProvider === true;
    case "textDocument/typeDefinition": return capabilities.typeDefinitionProvider === true;
    case "textDocument/references": return capabilities.referencesProvider === true;
    case "textDocument/prepareRename":
    case "textDocument/rename": return capabilities.renameProvider === true || isRecord(capabilities.renameProvider);
    case "textDocument/documentSymbol": return capabilities.documentSymbolProvider === true;
    case "workspace/symbol": return capabilities.workspaceSymbolProvider === true;
    case "textDocument/semanticTokens/full": return isRecord(capabilities.semanticTokensProvider);
    default: return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isPosition(value: unknown): boolean {
  return isRecord(value) && Number.isSafeInteger(value.line) && (value.line as number) >= 0
    && Number.isSafeInteger(value.character) && (value.character as number) >= 0;
}

function isRange(value: unknown): boolean {
  return isRecord(value) && isPosition(value.start) && isPosition(value.end);
}

function isLocation(value: unknown): boolean {
  return isRecord(value) && typeof value.uri === "string" && isRange(value.range);
}

function isLocationLink(value: unknown): boolean {
  return isRecord(value) && typeof value.targetUri === "string"
    && isRange(value.targetRange) && isRange(value.targetSelectionRange);
}

function isMarkup(value: unknown): boolean {
  if (typeof value === "string") return true;
  return isRecord(value) && (value.kind === "markdown" || value.kind === "plaintext")
    && typeof value.value === "string";
}

function isTextEdit(value: unknown): boolean {
  return isRecord(value) && isRange(value.range) && typeof value.newText === "string";
}

function isWorkspaceEdit(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (value.changes !== undefined) {
    if (!isRecord(value.changes)) return false;
    for (const [uri, edits] of Object.entries(value.changes)) {
      if (!uri || !Array.isArray(edits) || !edits.every(isTextEdit)) return false;
    }
  }
  if (value.documentChanges !== undefined) {
    if (!Array.isArray(value.documentChanges)) return false;
    for (const change of value.documentChanges) {
      if (!isRecord(change) || !isRecord(change.textDocument)
        || typeof change.textDocument.uri !== "string"
        || !(change.textDocument.version === null
          || (Number.isSafeInteger(change.textDocument.version) && (change.textDocument.version as number) >= 0))
        || !Array.isArray(change.edits) || !change.edits.every(isTextEdit)) return false;
    }
  }
  return value.changes !== undefined || value.documentChanges !== undefined;
}

function validResponse(method: string, value: unknown): boolean {
  if (method === "vitte/semanticSnapshot") {
    if (value === null || !isRecord(value) || value.schema !== "vitte.semantic-analysis"
      || (value.schemaVersion !== 1 && value.schemaVersion !== 2) || value.complete !== true
      || !Array.isArray(value.symbols)) return false;
    if (value.schemaVersion === 2 && (!Array.isArray(value.occurrences) || !Array.isArray(value.calls))) return false;
    return true;
  }
  if (method === "textDocument/hover") {
    return value === null || (isRecord(value) && isMarkup(value.contents));
  }
  if (method === "textDocument/completion") {
    const item = (candidate: unknown): boolean => isRecord(candidate) && typeof candidate.label === "string";
    return value === null || (Array.isArray(value) && value.every(item))
      || (isRecord(value) && Array.isArray(value.items) && value.items.every(item));
  }
  if (method === "textDocument/signatureHelp") {
    return value === null || (isRecord(value) && Array.isArray(value.signatures)
      && value.signatures.every((signature) => isRecord(signature) && typeof signature.label === "string"));
  }
  if (method === "textDocument/definition" || method === "textDocument/typeDefinition"
    || method === "textDocument/references") {
    return value === null || isLocation(value) || isLocationLink(value)
      || (Array.isArray(value) && value.every((location) => isLocation(location) || isLocationLink(location)));
  }
  if (method === "textDocument/prepareRename") {
    return value === null || (isRecord(value) && (isRange(value.range)
      || value.defaultBehavior === true));
  }
  if (method === "textDocument/rename") {
    return value === null || isWorkspaceEdit(value);
  }
  if (method === "textDocument/documentSymbol") {
    return value === null || (Array.isArray(value) && value.every((item) => isRecord(item)
      && typeof item.name === "string" && Number.isSafeInteger(item.kind)
      && (isRange(item.range) || isLocation(item.location))));
  }
  if (method === "workspace/symbol") {
    return value === null || (Array.isArray(value) && value.every((item) => isRecord(item)
      && typeof item.name === "string" && Number.isSafeInteger(item.kind)
      && (isLocation(item.location) || isLocationLink(item.location))));
  }
  if (method === "textDocument/semanticTokens/full") {
    return value === null || (isRecord(value) && Array.isArray(value.data)
      && value.data.length % 5 === 0
      && value.data.every((part) => Number.isSafeInteger(part) && (part as number) >= 0));
  }
  return false;
}

function parsePublishedDiagnostics(value: unknown): PersistentCompilerDiagnostics | undefined {
  if (!isRecord(value) || typeof value.uri !== "string" || !Array.isArray(value.diagnostics)) return undefined;
  if (value.version !== undefined
    && (!Number.isSafeInteger(value.version) || (value.version as number) < 0)) return undefined;
  const diagnostics: Diagnostic[] = [];
  for (const raw of value.diagnostics) {
    if (!isRecord(raw) || !isRange(raw.range) || typeof raw.message !== "string") return undefined;
    if (raw.severity !== undefined
      && (!Number.isSafeInteger(raw.severity) || (raw.severity as number) < 1 || (raw.severity as number) > 4)) return undefined;
    if (raw.code !== undefined && typeof raw.code !== "string" && typeof raw.code !== "number") return undefined;
    if (raw.source !== undefined && typeof raw.source !== "string") return undefined;
    diagnostics.push({
      range: raw.range as Diagnostic["range"],
      message: raw.message,
      ...(raw.severity === undefined ? {} : { severity: raw.severity as Diagnostic["severity"] }),
      ...(raw.code === undefined ? {} : { code: raw.code }),
      ...(raw.source === undefined ? {} : { source: raw.source }),
    });
  }
  return {
    uri: value.uri,
    ...(value.version === undefined ? {} : { version: value.version as number }),
    diagnostics,
  };
}

class PersistentCompilerSession {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly rpc: MessageConnection;
  private readonly queue = new StablePriorityQueue<QueuedRequest>();
  private readonly pending = new Map<string, QueuedRequest>();
  private readonly openDocuments = new Map<string, OpenDocument>();
  private capabilities: Record<string, unknown> = {};
  private customCapabilities = new Set<string>();
  private syncTail: Promise<void> = Promise.resolve();
  private draining = false;
  private ready = false;
  private closed = false;
  private failed = false;
  private nextUri = "";
  private nextVersion = -1;

  constructor(
    private readonly options: SessionOptions,
    private readonly onExit: (session: PersistentCompilerSession) => void,
  ) {
    this.child = spawn(options.compiler, ["serve", "--stdio"], {
      cwd: options.cwd,
      env: options.env,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.rpc = createMessageConnection(this.child.stdout, this.child.stdin);
    this.child.stderr.on("data", (data: Buffer | string) => {
      const message = (Buffer.isBuffer(data) ? data.toString("utf8") : data).trim();
      if (message) trace?.(`[compiler server] ${message.slice(0, 1000)}`);
    });
    this.child.on("error", (error) => this.fail(`process error: ${error.message}`));
    this.child.on("exit", (code, signal) => {
      if (!this.closed) this.fail(`process exited (${code ?? signal ?? "unknown"})`);
    });
    this.rpc.onClose(() => {
      if (!this.closed) this.fail("JSON-RPC stream closed");
    });
    this.rpc.onError(([error]) => this.fail(`JSON-RPC error: ${error.message}`));
    this.rpc.onNotification("textDocument/publishDiagnostics", (params: unknown) => {
      const published = parsePublishedDiagnostics(params);
      if (published) diagnosticsHandler?.(published);
      else trace?.("[compiler server] ignored malformed publishDiagnostics notification");
    });
    this.rpc.listen();
  }

  get isReady(): boolean {
    return this.ready && !this.failed && !this.closed;
  }

  get hasFailed(): boolean {
    return this.failed;
  }

  get queuedRequestCount(): number {
    return this.queue.size;
  }

  supports(method: string): boolean {
    return this.isReady && (method === "vitte/semanticSnapshot"
      ? this.customCapabilities.has("semanticSnapshot")
      : hasCapability(this.capabilities, method));
  }

  async initialize(): Promise<boolean> {
    const workspaceFolders = this.options.workspaceRoots.map((root) => ({
      uri: pathToFileURL(root).toString(),
      name: path.basename(root) || root,
    }));
    const firstRoot = workspaceFolders[0]?.uri;
    const params = {
      processId: process.pid,
      rootUri: firstRoot ?? null,
      rootPath: firstRoot ? this.options.workspaceRoots[0] : null,
      workspaceFolders,
      capabilities: {
        general: { positionEncodings: ["utf-16"] },
        workspace: { workspaceFolders: { supported: true, changeNotifications: true } },
      },
      experimental: { vitte: { protocolVersion: 1 } },
    };
    try {
      const response = await withTimeout(this.rpc.sendRequest<unknown>("initialize", params), INITIALIZE_TIMEOUT_MS);
      if (!isRecord(response) || !isRecord(response.capabilities)) return false;
      const experimental = isRecord(response.experimental) ? response.experimental : undefined;
      const vitte = experimental && isRecord(experimental.vitte) ? experimental.vitte : undefined;
      if (vitte?.protocolVersion !== 1 || vitte.negotiated !== true) return false;
      this.capabilities = response.capabilities;
      this.customCapabilities = new Set(Array.isArray(vitte.capabilities)
        ? vitte.capabilities.filter((capability): capability is string => typeof capability === "string")
        : []);
      await this.rpc.sendNotification("initialized", {});
      this.ready = true;
      return true;
    } catch (error) {
      trace?.(`[compiler server] initialize failed: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }

  async synchronize(document: TextDocument, action: CompilerDocumentSync = "change"): Promise<boolean> {
    if (!this.isReady) return false;
    const snapshot = { uri: document.uri, version: document.version, text: document.getText(), languageId: "vit" };
    const operation = this.syncTail.then(async () => {
      if (!this.isReady) return false;
      const previous = this.openDocuments.get(snapshot.uri);
      if (action === "close") {
        if (!previous) return true;
        await this.rpc.sendNotification("textDocument/didClose", { textDocument: { uri: snapshot.uri } });
        this.openDocuments.delete(snapshot.uri);
        return true;
      }
      if (action === "save") {
        if (!previous || snapshot.version >= previous.version) {
          await this.rpc.sendNotification("textDocument/didSave", {
            textDocument: { uri: snapshot.uri }, text: snapshot.text,
          });
          this.openDocuments.set(snapshot.uri, { version: snapshot.version, text: snapshot.text });
        }
        return true;
      }
      if (previous && snapshot.version <= previous.version) return true;
      if (!previous) {
        await this.rpc.sendNotification("textDocument/didOpen", {
          textDocument: { uri: snapshot.uri, languageId: snapshot.languageId,
            version: snapshot.version, text: snapshot.text },
        });
      } else {
        await this.rpc.sendNotification("textDocument/didChange", {
          textDocument: { uri: snapshot.uri, version: snapshot.version },
          contentChanges: [{ text: snapshot.text }],
        });
      }
      this.openDocuments.set(snapshot.uri, { version: snapshot.version, text: snapshot.text });
      return true;
    });
    this.syncTail = operation.then(() => undefined, () => undefined);
    try {
      return await operation;
    } catch (error) {
      this.fail(`document synchronization failed: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }

  async request(
    document: TextDocument,
    method: string,
    params: unknown,
    token?: CancellationToken,
  ): Promise<unknown> {
    if (token?.isCancellationRequested || !this.supports(method)
      || !await this.synchronize(document, "change") || token?.isCancellationRequested) return undefined;
    const key = `${document.uri}\0${document.version}\0${method}\0${stableKey(params)}`;
    let flight = this.pending.get(key);
    if (!flight) {
      if (this.queue.size >= MAX_QUEUED_REQUESTS) return undefined;
      let resolve!: (value: unknown) => void;
      const promise = new Promise<unknown>((done) => { resolve = done; });
      flight = {
        method, params, key, source: new CancellationTokenSource(), promise, resolve,
        waiters: 0, state: "queued",
      };
      this.pending.set(key, flight);
      this.queue.enqueue(flight, methodPriority(method));
      void this.drain();
    }
    return waitForRequest(flight, token);
  }

  async notify(method: string, params: unknown): Promise<boolean> {
    if (!this.isReady) return false;
    try {
      await this.rpc.sendNotification(method, params);
      return true;
    } catch {
      return false;
    }
  }

  async stop(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const request of this.pending.values()) {
      request.source.cancel();
      request.resolve(undefined);
    }
    this.pending.clear();
    try {
      if (this.ready) await withTimeout(this.rpc.sendRequest("shutdown", {}), 250);
      if (this.ready) await this.rpc.sendNotification("exit", {});
    } catch {
      // Process shutdown is best effort; the child is killed below if needed.
    }
    this.rpc.dispose();
    if (this.child.exitCode === null && !this.child.killed) this.child.kill();
  }

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.isReady) {
        const request = this.queue.dequeue();
        if (!request) break;
        if (request.state !== "queued" || request.source.token.isCancellationRequested) {
          request.state = "settled";
          this.pending.delete(request.key);
          request.resolve(undefined);
          continue;
        }
        request.state = "running";
        let timer: NodeJS.Timeout | undefined;
        try {
          const result = await Promise.race([
            this.rpc.sendRequest<unknown>(request.method, request.params, request.source.token),
            new Promise<undefined>((resolve) => {
              timer = setTimeout(() => {
                request.source.cancel();
                resolve(undefined);
              }, REQUEST_TIMEOUT_MS);
            }),
          ]);
          request.resolve(validResponse(request.method, result) ? result : undefined);
        } catch (error) {
          trace?.(`[compiler server] ${request.method} failed: ${error instanceof Error ? error.message : String(error)}`);
          request.resolve(undefined);
        } finally {
          if (timer) clearTimeout(timer);
          request.state = "settled";
          this.pending.delete(request.key);
          request.source.dispose();
        }
      }
    } finally {
      this.draining = false;
      if (this.queue.size > 0 && this.isReady) void this.drain();
    }
  }

  private fail(reason: string): void {
    if (this.failed || this.closed) return;
    this.failed = true;
    trace?.(`[compiler server] ${reason}`);
    for (const request of this.pending.values()) {
      request.source.cancel();
      request.resolve(undefined);
    }
    this.pending.clear();
    this.onExit(this);
    if (this.child.exitCode === null && !this.child.killed) this.child.kill();
  }
}

function waitForRequest(request: QueuedRequest, token?: CancellationToken): Promise<unknown> {
  if (token?.isCancellationRequested) return Promise.resolve(undefined);
  request.waiters += 1;
  return new Promise((resolve) => {
    let settled = false;
    const subscription: { current?: { dispose(): void } } = {};
    const finish = (value: unknown): void => {
      if (settled) return;
      settled = true;
      subscription.current?.dispose();
      request.waiters = Math.max(0, request.waiters - 1);
      if (request.waiters === 0 && request.state !== "settled") {
        request.source.cancel();
      }
      resolve(token?.isCancellationRequested ? undefined : value);
    };
    subscription.current = token?.onCancellationRequested(() => finish(undefined));
    if (settled) subscription.current?.dispose();
    if (token?.isCancellationRequested) {
      finish(undefined);
      return;
    }
    void request.promise.then(finish, () => finish(undefined));
  });
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), timeoutMs);
    void promise.then((value) => {
      clearTimeout(timer);
      resolve(value);
    }, () => {
      clearTimeout(timer);
      resolve(undefined);
    });
  });
}

async function getSession(document: TextDocument, environment: CompletionEnvironment): Promise<PersistentCompilerSession | undefined> {
  const options = sessionOptions(document, environment);
  const key = sessionKey(options);
  const existing = sessions.get(key);
  if (existing?.isReady) {
    sessions.delete(key);
    sessions.set(key, existing);
    return existing;
  }
  if ((retryAfter.get(key) ?? 0) > Date.now()) return undefined;
  if (!compilerAvailable(options.compiler, options.cwd, options.env)) {
    retryAfter.set(key, Date.now() + UNSUPPORTED_RETRY_MS);
    trace?.(`[compiler server] executable not found: ${options.compiler}`);
    return undefined;
  }
  let starting = startingSessions.get(key);
  if (!starting) {
    const reconnecting = retryAfter.has(key);
    const task = (async (): Promise<PersistentCompilerSession | undefined> => {
      let session: PersistentCompilerSession;
      try {
        session = new PersistentCompilerSession(options, (failed) => {
          if (sessions.get(key) === failed) sessions.delete(key);
          retryAfter.set(key, Date.now() + SESSION_RETRY_MS);
        });
      } catch (error) {
        trace?.(`[compiler server] spawn failed: ${error instanceof Error ? error.message : String(error)}`);
        retryAfter.set(key, Date.now() + UNSUPPORTED_RETRY_MS);
        return undefined;
      }
      processStarts.starts += 1;
      if (reconnecting) processStarts.reconnects += 1;
      if (!await session.initialize()) {
        await session.stop();
        retryAfter.set(key, Date.now() + (session.hasFailed ? SESSION_RETRY_MS : UNSUPPORTED_RETRY_MS));
        return undefined;
      }
      knownCapabilities.set(key, new Set(PERSISTENT_METHODS.filter((method) => session.supports(method))));
      retryAfter.delete(key);
      sessions.set(key, session);
      while (sessions.size > MAX_SESSIONS) {
        const oldestKey = sessions.keys().next().value;
        if (!oldestKey) break;
        const oldest = sessions.get(oldestKey);
        sessions.delete(oldestKey);
        if (oldest) void oldest.stop();
      }
      return session;
    })();
    startingSessions.set(key, task);
    starting = task.finally(() => {
      if (startingSessions.get(key) === starting) startingSessions.delete(key);
    });
    startingSessions.set(key, starting);
  }
  return starting;
}

export async function synchronizePersistentCompilerDocument(
  document: TextDocument,
  environment: CompletionEnvironment,
  action: CompilerDocumentSync,
): Promise<boolean> {
  if (action === "close") {
    const options = sessionOptions(document, environment);
    const existing = sessions.get(sessionKey(options));
    return existing ? existing.synchronize(document, action) : false;
  }
  const session = await getSession(document, environment);
  return session ? session.synchronize(document, action) : false;
}

export async function closePersistentCompilerDocument(document: TextDocument): Promise<void> {
  await Promise.all([...sessions.values()].map((session) => session.synchronize(document, "close")));
}

export async function requestPersistentCompiler<T = unknown>(
  document: TextDocument,
  environment: CompletionEnvironment,
  method: string,
  params: unknown,
  token?: CancellationToken,
): Promise<PersistentCompilerResult<T> | undefined> {
  if (token?.isCancellationRequested) return undefined;
  const key = sessionKey(sessionOptions(document, environment));
  const session = await getSession(document, environment);
  if (!session?.supports(method)) {
    return knownCapabilities.get(key)?.has(method)
      ? { value: undefined, protocolVersion: 1, status: "failed" }
      : undefined;
  }
  const value = await session.request(document, method, params, token);
  if (value === undefined) return { value: undefined, protocolVersion: 1, status: "failed" };
  return { value: value as T, protocolVersion: 1, status: "ready" };
}

export async function notifyPersistentCompilerWorkspace(
  environment: CompletionEnvironment | undefined,
  method: string,
  params: unknown,
): Promise<void> {
  const wanted = environment ? compilerFingerprint(compilerExecutable(environment.compilerPath)) : undefined;
  await Promise.all([...sessions.entries()].map(async ([key, session]) => {
    if (wanted && !key.startsWith(`${wanted}\0`)) return;
    await session.notify(method, params);
  }));
}

export async function stopPersistentCompilerSessions(): Promise<void> {
  await Promise.allSettled([...startingSessions.values()]);
  const current = [...sessions.values()];
  sessions.clear();
  startingSessions.clear();
  retryAfter.clear();
  knownCapabilities.clear();
  await Promise.all(current.map((session) => session.stop()));
}
