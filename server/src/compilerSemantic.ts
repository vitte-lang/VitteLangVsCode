import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { CancellationTokenSource } from "vscode-languageserver/node";
import type { CancellationToken, Position } from "vscode-languageserver/node";
import type { TextDocument } from "vscode-languageserver-textdocument";
import { getModuleSearchRoots, type CompletionEnvironment } from "./moduleResolver.js";
import { WeightedLruCache } from "./weightedLruCache.js";
import {
  getPersistentCompilerMetrics,
  closePersistentCompilerDocument,
  notifyPersistentCompilerWorkspace,
  requestPersistentCompiler,
  resetPersistentCompilerMetrics,
  setPersistentCompilerDiagnosticsHandler,
  setPersistentCompilerTrace,
  stopPersistentCompilerSessions,
  synchronizePersistentCompilerDocument,
  type CompilerDocumentSync,
  type PersistentCompilerDiagnostics,
  type PersistentCompilerResult,
} from "./persistentCompiler.js";

export {
  getPersistentCompilerMetrics,
  closePersistentCompilerDocument,
  notifyPersistentCompilerWorkspace,
  requestPersistentCompiler,
  setPersistentCompilerDiagnosticsHandler,
  setPersistentCompilerTrace,
  stopPersistentCompilerSessions,
  synchronizePersistentCompilerDocument,
};
export type { CompilerDocumentSync, PersistentCompilerDiagnostics, PersistentCompilerResult };

export interface CompilerSemanticMember {
  name: string;
  type: string;
  offset?: number | null;
  size?: number | null;
}

export interface CompilerSemanticType {
  kind: string;
  display: string;
  members?: CompilerSemanticMember[];
  referent?: CompilerSemanticType | null;
  element?: CompilerSemanticType | null;
  underlying?: CompilerSemanticType | null;
  function?: {
    parameters: { name: string | null; type: string }[];
    returnType: string;
    variadism: string;
  };
}

export interface CompilerSemanticSymbol {
  id?: number;
  stableId?: string | null;
  typeId?: string | null;
  functionId?: string | null;
  name: string;
  qualifiedName?: string;
  kind: string;
  mutable?: boolean;
  exported?: boolean;
  type?: CompilerSemanticType | null;
  location?: { path: string | null; line: number; character: number } | null;
}

export interface CompilerSemanticLocation {
  path: string | null;
  line: number;
  character: number;
}

export interface CompilerSemanticOccurrence {
  name: string;
  kind: string;
  symbolId: number | null;
  stableId?: string | null;
  typeId?: string | null;
  definition: CompilerSemanticLocation;
  location: CompilerSemanticLocation;
  length: number;
  declaration: boolean;
  type: CompilerSemanticType | null;
}

export interface CompilerSemanticCallEdge {
  callerId: string;
  calleeId: string;
  targetSymbolId: string;
  calleeName: string;
  length: number;
  location: CompilerSemanticLocation;
}

export interface CompilerSemanticReference {
  path: string | null;
  line: number;
  character: number;
  length: number;
  declaration: boolean;
}

export interface CompilerSemanticQuery {
  schema: "vitte.semantic-query";
  schemaVersion: 1;
  complete: true;
  position: { line: number; character: number };
  symbol: CompilerSemanticSymbol | null;
  expression?: { kind: "call" | "field" | "index"; type: CompilerSemanticType | null };
  call?: { type: CompilerSemanticType | null };
  references: CompilerSemanticReference[];
}

export interface CompilerSemanticImport {
  modulePath: string;
  resolvedPath: string | null;
  resolved: boolean;
  used: boolean;
  ambiguous: boolean;
  location: { path: string | null; line: number; character: number } | null;
}

export interface CompilerSemanticSnapshot {
  schema: "vitte.semantic-analysis";
  schemaVersion: 1 | 2;
  complete: true;
  symbols: CompilerSemanticSymbol[];
  imports?: CompilerSemanticImport[];
  occurrences?: CompilerSemanticOccurrence[];
  calls?: CompilerSemanticCallEdge[];
}

interface SnapshotCacheEntry {
  expiresAt: number;
  result: CompilerSemanticSnapshot | undefined;
  weightBytes: number;
}

interface SnapshotFlight {
  readonly cancellation: CancellationTokenSource;
  promise: Promise<CompilerSemanticSnapshot | undefined>;
  waiters: number;
  settled: boolean;
}

interface QueryCacheEntry {
  expiresAt: number;
  result: CompilerSemanticQuery | undefined;
  weightBytes: number;
}

interface QueryFlight {
  readonly cancellation: CancellationTokenSource;
  promise: Promise<CompilerSemanticQuery | undefined>;
  waiters: number;
  settled: boolean;
}

const SNAPSHOT_CACHE_MAX_BYTES = 48 * 1024 * 1024;
const SNAPSHOT_CACHE = new WeightedLruCache<string, SnapshotCacheEntry>({
  maxWeight: SNAPSHOT_CACHE_MAX_BYTES,
  maxEntries: 24,
  weightOf: (entry) => entry.weightBytes,
});
const SNAPSHOT_CACHE_TTL_MS = 4_000;
const SNAPSHOT_FAILURE_CACHE_TTL_MS = 800;
const SNAPSHOT_TIMEOUT_MS = 750;
const SNAPSHOT_MAX_STDOUT_BYTES = 4 * 1024 * 1024;
const SNAPSHOT_IN_FLIGHT = new Map<string, SnapshotFlight>();
const QUERY_CACHE_MAX_BYTES = 64 * 1024 * 1024;
const QUERY_CACHE = new WeightedLruCache<string, QueryCacheEntry>({
  maxWeight: QUERY_CACHE_MAX_BYTES,
  maxEntries: 128,
  weightOf: (entry) => entry.weightBytes,
});
const QUERY_CACHE_TTL_MS = 3_000;
const QUERY_FAILURE_CACHE_TTL_MS = 750;
const QUERY_TIMEOUT_MS = 750;
const QUERY_IN_FLIGHT = new Map<string, QueryFlight>();
const QUERY_SUPPORT_CACHE = new Map<string, Promise<boolean>>();
const MAX_QUERY_SUPPORT_CACHE_ENTRIES = 16;
const compilerProcessStarts = { snapshots: 0, queries: 0, supportProbes: 0 };
let semanticTrace: ((message: string) => void) | undefined;
const semanticTraceAt = new Map<string, number>();

export function setCompilerSemanticTrace(trace: (message: string) => void): void {
  semanticTrace = trace;
}

export function getCompilerSemanticCacheMetrics(): {
  snapshots: WeightedLruCache<string, SnapshotCacheEntry>["stats"];
  queries: WeightedLruCache<string, QueryCacheEntry>["stats"];
  processStarts: { snapshots: number; queries: number; supportProbes: number };
  maxSnapshotWeight: number;
  maxQueryWeight: number;
  persistent: ReturnType<typeof getPersistentCompilerMetrics>;
} {
  return {
    snapshots: SNAPSHOT_CACHE.stats,
    queries: QUERY_CACHE.stats,
    processStarts: { ...compilerProcessStarts },
    maxSnapshotWeight: SNAPSHOT_CACHE_MAX_BYTES,
    maxQueryWeight: QUERY_CACHE_MAX_BYTES,
    persistent: getPersistentCompilerMetrics(),
  };
}

export function resetCompilerSemanticCacheMetrics(): void {
  SNAPSHOT_CACHE.resetStats();
  QUERY_CACHE.resetStats();
  compilerProcessStarts.snapshots = 0;
  compilerProcessStarts.queries = 0;
  compilerProcessStarts.supportProbes = 0;
  resetPersistentCompilerMetrics();
}

function traceInvalidCompilerPayload(kind: "snapshot" | "cursor query", reason: "invalid JSON" | "schema mismatch"): void {
  const key = `${kind}:${reason}`;
  const now = Date.now();
  if (now - (semanticTraceAt.get(key) ?? 0) < 10_000) return;
  semanticTraceAt.set(key, now);
  while (semanticTraceAt.size > 8) semanticTraceAt.delete(semanticTraceAt.keys().next().value!);
  semanticTrace?.(`[compiler semantic] ignored ${kind} response: ${reason}`);
}

export function sanitizeMemberCompletionSource(
  document: TextDocument,
  position: Position,
  receiver: string,
  tokenEnd: Position,
): string | undefined {
  const lineStart = document.offsetAt({ line: position.line, character: 0 });
  const linePrefix = document.getText({ start: { line: position.line, character: 0 }, end: position });
  const receiverStart = linePrefix.lastIndexOf(`${receiver}.`);
  if (receiverStart < 0) return undefined;
  const dotOffset = lineStart + receiverStart + receiver.length;
  const tokenEndOffset = document.offsetAt(tokenEnd);
  const source = document.getText();
  if (dotOffset >= tokenEndOffset || source[dotOffset] !== ".") return undefined;
  return source.slice(0, dotOffset) + source.slice(tokenEndOffset);
}

export async function readCompilerSemanticSnapshot(
  document: TextDocument,
  environment: CompletionEnvironment,
  source: string,
  token?: CancellationToken,
): Promise<CompilerSemanticSnapshot | undefined> {
  if (source.length > 512 * 1024 || token?.isCancellationRequested) return undefined;
  const compiler = resolveCompilerExecutable(environment.compilerPath);
  const cwd = resolveCompilerWorkingDirectory(document, environment);
  const env = compilerEnvironment(document, environment, cwd);
  const key = createHash("sha256")
    .update(compilerFingerprint(compiler)).update("\0").update(cwd).update("\0").update(source).update("\0")
    .update(document.uri).update("\0")
    .update(env.PATH ?? "").update("\0")
    .update(env.VITTE_PATH ?? "")
    .update("\0").update((environment.modulePaths ?? []).join(path.delimiter))
    .digest("hex");
  const cached = SNAPSHOT_CACHE.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return token?.isCancellationRequested ? undefined : cached.result;
  }
  if (cached) SNAPSHOT_CACHE.delete(key);

  let flight = SNAPSHOT_IN_FLIGHT.get(key);
  if (!flight) {
    const created: SnapshotFlight = {
      cancellation: new CancellationTokenSource(),
      promise: Promise.resolve(undefined),
      waiters: 0,
      settled: false,
    };
    let sourcePath: string | undefined;
    try {
      if (document.uri.startsWith("file:")) sourcePath = fileURLToPath(document.uri);
    } catch {
      sourcePath = undefined;
    }
    created.promise = runCompilerSnapshot(compiler, cwd, env, source, created.cancellation.token, sourcePath)
      .then((snapshot) => {
        if (created.cancellation.token.isCancellationRequested) return undefined;
        SNAPSHOT_CACHE.set(key, {
          expiresAt: Date.now() + (snapshot ? SNAPSHOT_CACHE_TTL_MS : SNAPSHOT_FAILURE_CACHE_TTL_MS),
          result: snapshot,
          weightBytes: estimatedCacheWeight(snapshot),
        });
        return snapshot;
      })
      .catch(() => undefined)
      .finally(() => {
        created.settled = true;
        if (SNAPSHOT_IN_FLIGHT.get(key) === created) SNAPSHOT_IN_FLIGHT.delete(key);
        created.cancellation.dispose();
      });
    SNAPSHOT_IN_FLIGHT.set(key, created);
    flight = created;
  }

  return waitForSnapshotFlight(key, flight, token);
}

export async function requestCompilerSemanticSnapshot(
  document: TextDocument,
  environment: CompletionEnvironment,
  token?: CancellationToken,
): Promise<CompilerSemanticSnapshot | null | undefined> {
  const persistent = await requestPersistentCompiler<unknown>(document, environment,
    "vitte/semanticSnapshot", { textDocument: { uri: document.uri } }, token);
  if (persistent) {
    return persistent.status === "ready"
      ? parseCompilerSemanticSnapshot(persistent.value) ?? null
      : null;
  }
  return readCompilerSemanticSnapshot(document, environment, document.getText(), token);
}

function waitForSnapshotFlight(
  key: string,
  flight: SnapshotFlight,
  token?: CancellationToken,
): Promise<CompilerSemanticSnapshot | undefined> {
  if (token?.isCancellationRequested) return Promise.resolve(undefined);
  flight.waiters += 1;

  return new Promise((resolve) => {
    let settled = false;
    const subscription: { current?: { dispose(): void } } = {};
    const finish = (snapshot: CompilerSemanticSnapshot | undefined): void => {
      if (settled) return;
      settled = true;
      subscription.current?.dispose();
      flight.waiters = Math.max(0, flight.waiters - 1);
      if (flight.waiters === 0 && !flight.settled) {
        if (SNAPSHOT_IN_FLIGHT.get(key) === flight) SNAPSHOT_IN_FLIGHT.delete(key);
        flight.cancellation.cancel();
      }
      resolve(token?.isCancellationRequested ? undefined : snapshot);
    };

    subscription.current = token?.onCancellationRequested(() => finish(undefined));
    if (settled) subscription.current?.dispose();
    if (token?.isCancellationRequested) {
      finish(undefined);
      return;
    }
    void flight.promise.then(finish, () => finish(undefined));
  });
}

export function compilerMembersForBinding(
  snapshot: CompilerSemanticSnapshot | undefined,
  name: string,
  declarationLine: number,
  indexedReceiver = false,
): { owner: string; members: CompilerSemanticMember[] } | undefined {
  if (!snapshot) return undefined;
  const symbol = snapshot.symbols.find((candidate) =>
    candidate.name === name && candidate.location?.line === declarationLine && candidate.type);
  return compilerMembersForSymbol(symbol, indexedReceiver);
}

export function compilerMembersForSymbol(
  symbol: CompilerSemanticSymbol | undefined,
  indexedReceiver = false,
): { owner: string; members: CompilerSemanticMember[] } | undefined {
  return compilerMembersForType(symbol?.type, indexedReceiver);
}

export function compilerMembersForType(
  memberType: CompilerSemanticType | null | undefined,
  indexedReceiver = false,
): { owner: string; members: CompilerSemanticMember[] } | undefined {
  let type = memberType;
  for (let depth = 0; type && depth < 8; depth++) {
    if (Array.isArray(type.members)) return { owner: type.display, members: type.members };
    if (type.underlying) {
      type = type.underlying;
      continue;
    }
    if (type.kind === "pointer" && type.referent) {
      type = type.referent;
      continue;
    }
    if (indexedReceiver && (type.kind === "array" || type.kind === "slice") && type.element) {
      type = type.element;
      continue;
    }
    return undefined;
  }
  return undefined;
}

export async function readCompilerSemanticQuery(
  document: TextDocument,
  environment: CompletionEnvironment,
  position: Position,
  token?: CancellationToken,
  source = document.getText(),
): Promise<CompilerSemanticQuery | undefined> {
  if (source.length > 512 * 1024 || token?.isCancellationRequested) return undefined;
  const compiler = resolveCompilerExecutable(environment.compilerPath);
  const cwd = resolveCompilerWorkingDirectory(document, environment);
  const env = compilerEnvironment(document, environment, cwd);
  const supportsCursorQueries = await awaitWithCancellation(compilerSupportsCursorQueries(compiler, cwd, env), token);
  if (!supportsCursorQueries || token?.isCancellationRequested) return undefined;
  let filePath: string | undefined;
  try {
    if (document.uri.startsWith("file:")) filePath = fileURLToPath(document.uri);
  } catch {
    filePath = undefined;
  }
  const character = compilerCharacterAt(document, position);
  const fingerprint = compilerFingerprint(compiler);
  const key = createHash("sha256")
    .update(fingerprint).update("\0").update(cwd).update("\0").update(document.uri).update("\0")
    .update(source).update("\0")
    .update(env.PATH ?? "").update("\0")
    .update(env.VITTE_PATH ?? "").update("\0")
    .update((environment.modulePaths ?? []).join(path.delimiter)).update("\0")
    .update(String(position.line)).update(":").update(String(character))
    .digest("hex");
  const args = ["--editor-query", String(position.line), String(character)];
  if (filePath) args.push("--editor-source-path", filePath);
  args.push("-");
  const cached = QUERY_CACHE.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return token?.isCancellationRequested ? undefined : cached.result;
  }
  if (cached) QUERY_CACHE.delete(key);

  let flight = QUERY_IN_FLIGHT.get(key);
  if (!flight) {
    const created: QueryFlight = {
      cancellation: new CancellationTokenSource(),
      promise: Promise.resolve(undefined),
      waiters: 0,
      settled: false,
    };
    created.promise = runCompilerQuery(compiler, cwd, env, args, source, created.cancellation.token)
      .then((query) => {
        if (created.cancellation.token.isCancellationRequested) return undefined;
        const ttl = query ? QUERY_CACHE_TTL_MS : QUERY_FAILURE_CACHE_TTL_MS;
        QUERY_CACHE.set(key, { expiresAt: Date.now() + ttl, result: query, weightBytes: estimatedCacheWeight(query) });
        return query;
      })
      .catch(() => undefined)
      .finally(() => {
        created.settled = true;
        if (QUERY_IN_FLIGHT.get(key) === created) QUERY_IN_FLIGHT.delete(key);
        created.cancellation.dispose();
      });
    QUERY_IN_FLIGHT.set(key, created);
    flight = created;
  }

  return waitForQueryFlight(key, flight, token);
}

function awaitWithCancellation<T>(promise: Promise<T>, token?: CancellationToken): Promise<T | undefined> {
  if (!token) return promise;
  if (token.isCancellationRequested) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    let settled = false;
    const subscription: { current?: { dispose(): void } } = {};
    const finish = (value: T | undefined): void => {
      if (settled) return;
      settled = true;
      subscription.current?.dispose();
      resolve(token.isCancellationRequested ? undefined : value);
    };
    subscription.current = token.onCancellationRequested(() => finish(undefined));
    if (settled) subscription.current?.dispose();
    if (token.isCancellationRequested) {
      finish(undefined);
      return;
    }
    void promise.then(finish, () => finish(undefined));
  });
}

function waitForQueryFlight(
  key: string,
  flight: QueryFlight,
  token?: CancellationToken,
): Promise<CompilerSemanticQuery | undefined> {
  if (token?.isCancellationRequested) return Promise.resolve(undefined);
  flight.waiters += 1;

  return new Promise((resolve) => {
    let settled = false;
    const subscription: { current?: { dispose(): void } } = {};
    const finish = (query: CompilerSemanticQuery | undefined): void => {
      if (settled) return;
      settled = true;
      subscription.current?.dispose();
      flight.waiters = Math.max(0, flight.waiters - 1);
      if (flight.waiters === 0 && !flight.settled) {
        if (QUERY_IN_FLIGHT.get(key) === flight) QUERY_IN_FLIGHT.delete(key);
        flight.cancellation.cancel();
      }
      resolve(token?.isCancellationRequested ? undefined : query);
    };

    subscription.current = token?.onCancellationRequested(() => finish(undefined));
    if (settled) subscription.current?.dispose();
    if (token?.isCancellationRequested) {
      finish(undefined);
      return;
    }
    void flight.promise.then(finish, () => finish(undefined));
  });
}

function compilerSupportsCursorQueries(
  compiler: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<boolean> {
  const fingerprint = compilerFingerprint(compiler);
  const cached = QUERY_SUPPORT_CACHE.get(fingerprint);
  if (cached) return cached;
  const result = probeCursorQuerySupport(compiler, cwd, env);
  QUERY_SUPPORT_CACHE.set(fingerprint, result);
  while (QUERY_SUPPORT_CACHE.size > MAX_QUERY_SUPPORT_CACHE_ENTRIES) {
    const oldest = QUERY_SUPPORT_CACHE.keys().next().value;
    if (!oldest) break;
    QUERY_SUPPORT_CACHE.delete(oldest);
  }
  return result;
}

function compilerFingerprint(compiler: string): string {
  try {
    const stats = fs.statSync(compiler);
    return `${compiler}\0${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeMs}`;
  } catch {
    // PATH-resolved executable names remain valid cache identities.
    return compiler;
  }
}

function probeCursorQuerySupport(
  compiler: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<boolean> {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(compiler, ["-h"], {
        cwd,
        env,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch {
      resolve(false);
      return;
    }
    compilerProcessStarts.supportProbes += 1;
    const chunks: Buffer[] = [];
    let outputBytes = 0;
    let settled = false;
    const finish = (supported: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(supported);
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(false);
    }, QUERY_TIMEOUT_MS);
    const collect = (chunk: Buffer | string): void => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      outputBytes += buffer.length;
      if (outputBytes > 64 * 1024) {
        child.kill();
        finish(false);
        return;
      }
      chunks.push(buffer);
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    child.on("error", () => finish(false));
    child.on("close", (code) => {
      const help = Buffer.concat(chunks).toString("utf8");
      finish(code === 0 && help.includes("--editor-query LINE CHARACTER"));
    });
  });
}

function compilerCharacterAt(document: TextDocument, position: Position): number {
  const prefix = document.getText({
    start: { line: position.line, character: 0 },
    end: position,
  });
  let column = 0;
  for (const character of prefix) {
    column += character === "\t" ? 8 - (column % 8) : 1;
  }
  return column;
}

function runCompilerQuery(
  compiler: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  args: string[],
  source: string,
  token?: CancellationToken,
): Promise<CompilerSemanticQuery | undefined> {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(compiler, args, {
        cwd,
        env,
        windowsHide: true,
        stdio: ["pipe", "pipe", "ignore"],
      });
    } catch {
      resolve(undefined);
      return;
    }
    compilerProcessStarts.queries += 1;

    const chunks: Buffer[] = [];
    let stdoutBytes = 0;
    let settled = false;
    const cancellation: { disposable?: { dispose(): void } } = {};
    const finish = (query: CompilerSemanticQuery | undefined): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cancellation.disposable?.dispose();
      resolve(query);
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(undefined);
    }, QUERY_TIMEOUT_MS);
    cancellation.disposable = token?.onCancellationRequested(() => {
      child.kill();
      finish(undefined);
    });
    if (settled) cancellation.disposable?.dispose();

    child.stdout.on("data", (chunk: Buffer | string) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      stdoutBytes += buffer.length;
      if (stdoutBytes > 1024 * 1024) {
        child.kill();
        finish(undefined);
        return;
      }
      chunks.push(buffer);
    });
    child.on("error", () => finish(undefined));
    child.on("close", (code) => {
      if (code !== 0 || token?.isCancellationRequested) {
        finish(undefined);
        return;
      }
      try {
        const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (isCompilerSemanticQuery(parsed)) finish(parsed);
        else {
          traceInvalidCompilerPayload("cursor query", "schema mismatch");
          finish(undefined);
        }
      } catch {
        traceInvalidCompilerPayload("cursor query", "invalid JSON");
        finish(undefined);
      }
    });
    child.stdin.on("error", () => finish(undefined));
    child.stdin.end(source, "utf8");
  });
}

function resolveCompilerExecutable(configuredPath: string | undefined): string {
  if (!configuredPath?.trim()) return "vittec";
  const configured = configuredPath.trim();
  const name = path.basename(configured).toLowerCase();
  if (name === "vitte" || name === "vitte.exe") {
    const compilerName = name.endsWith(".exe") ? "vittec.exe" : "vittec";
    const sibling = path.join(path.dirname(configured), compilerName);
    if (fs.existsSync(sibling)) return sibling;
  }
  return configured;
}

function resolveCompilerWorkingDirectory(document: TextDocument, environment: CompletionEnvironment): string {
  if (environment.projectRoot) return environment.projectRoot;
  try {
    if (document.uri.startsWith("file:")) return path.dirname(fileURLToPath(document.uri));
  } catch {
    // Non-file documents use the process working directory.
  }
  return process.cwd();
}

function compilerEnvironment(document: TextDocument, environment: CompletionEnvironment, cwd: string): NodeJS.ProcessEnv {
  const result = { ...process.env };
  if (process.platform !== "win32") {
    const roots = [cwd, ...getModuleSearchRoots(document.uri, environment), process.env.VITTE_PATH ?? ""]
      .flatMap((value) => value.split(":"))
      .map((value) => value.trim())
      .filter(Boolean);
    result.VITTE_PATH = [...new Set(roots)].join(":");
  }
  return result;
}

function runCompilerSnapshot(
  compiler: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  source: string,
  token?: CancellationToken,
  sourcePath?: string,
): Promise<CompilerSemanticSnapshot | undefined> {
  return new Promise((resolve) => {
    let child;
    try {
      const args = ["--editor-json"];
      if (sourcePath) args.push("--editor-source-path", sourcePath);
      args.push("-");
      child = spawn(compiler, args, {
        cwd,
        env,
        windowsHide: true,
        stdio: ["pipe", "pipe", "ignore"],
      });
    } catch {
      resolve(undefined);
      return;
    }
    compilerProcessStarts.snapshots += 1;

    const chunks: Buffer[] = [];
    let stdoutBytes = 0;
    let settled = false;
    const cancellation: { disposable?: { dispose(): void } } = {};
    const finish = (snapshot: CompilerSemanticSnapshot | undefined): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cancellation.disposable?.dispose();
      resolve(snapshot);
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(undefined);
    }, SNAPSHOT_TIMEOUT_MS);
    cancellation.disposable = token?.onCancellationRequested(() => {
      child.kill();
      finish(undefined);
    });
    if (settled) cancellation.disposable?.dispose();

    child.stdout.on("data", (chunk: Buffer | string) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      stdoutBytes += buffer.length;
      if (stdoutBytes > SNAPSHOT_MAX_STDOUT_BYTES) {
        child.kill();
        finish(undefined);
        return;
      }
      chunks.push(buffer);
    });
    child.on("error", () => finish(undefined));
    child.on("close", (code) => {
      if (code !== 0 || token?.isCancellationRequested) {
        finish(undefined);
        return;
      }
      try {
        const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (isCompilerSemanticSnapshot(parsed)) finish(parsed);
        else {
          traceInvalidCompilerPayload("snapshot", "schema mismatch");
          finish(undefined);
        }
      } catch {
        traceInvalidCompilerPayload("snapshot", "invalid JSON");
        finish(undefined);
      }
    });
    child.stdin.on("error", () => finish(undefined));
    child.stdin.end(source, "utf8");
  });
}

export function parseCompilerSemanticSnapshot(value: unknown): CompilerSemanticSnapshot | undefined {
  if (!isRecord(value)) return undefined;
  const candidate = value;
  if (!(candidate.schema === "vitte.semantic-analysis"
    && (candidate.schemaVersion === 1 || candidate.schemaVersion === 2)
    && candidate.complete === true
    && Array.isArray(candidate.symbols))) return undefined;
  if (!candidate.symbols.every(isCompilerSemanticSymbol)) return undefined;
  if (candidate.schemaVersion === 2 && !candidate.symbols.every((symbol) =>
    isRecord(symbol) && symbol.stableId !== undefined && symbol.typeId !== undefined && symbol.functionId !== undefined)) return undefined;
  if (candidate.imports !== undefined) {
    if (!Array.isArray(candidate.imports)) return undefined;
    if (!candidate.imports.every(isCompilerSemanticImport)) return undefined;
  }
  if (candidate.schemaVersion === 2) {
    if (!Array.isArray(candidate.occurrences) || !candidate.occurrences.every(isCompilerSemanticOccurrence)
      || !candidate.occurrences.every((occurrence) => isRecord(occurrence)
        && occurrence.stableId !== undefined && occurrence.typeId !== undefined)
      || !Array.isArray(candidate.calls) || !candidate.calls.every(isCompilerSemanticCallEdge)) return undefined;
  } else {
    if (candidate.occurrences !== undefined
      && (!Array.isArray(candidate.occurrences) || !candidate.occurrences.every(isCompilerSemanticOccurrence))) return undefined;
    if (candidate.calls !== undefined
      && (!Array.isArray(candidate.calls) || !candidate.calls.every(isCompilerSemanticCallEdge))) return undefined;
  }
  return candidate as unknown as CompilerSemanticSnapshot;
}

function isCompilerSemanticSnapshot(value: unknown): value is CompilerSemanticSnapshot {
  return parseCompilerSemanticSnapshot(value) !== undefined;
}

function isCompilerSemanticQuery(value: unknown): value is CompilerSemanticQuery {
  if (!isRecord(value)) return false;
  const candidate = value;
  return candidate.schema === "vitte.semantic-query"
    && candidate.schemaVersion === 1
    && candidate.complete === true
    && isCompilerPosition(candidate.position)
    && (candidate.symbol === null || isCompilerSemanticSymbol(candidate.symbol))
    && (candidate.expression === undefined || isCompilerSemanticExpression(candidate.expression))
    && (candidate.call === undefined || isCompilerSemanticCall(candidate.call))
    && Array.isArray(candidate.references)
    && candidate.references.every(isCompilerSemanticReference);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function estimatedCacheWeight(value: unknown): number {
  if (value === undefined) return 64;
  try {
    const serialized = JSON.stringify(value);
    return Math.max(64, Buffer.byteLength(serialized ?? "", "utf16le"));
  } catch {
    return 64;
  }
}

function isSafeInteger(value: unknown, minimum = 0): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= minimum;
}

function isCompilerPosition(value: unknown): value is { line: number; character: number } {
  return isRecord(value) && isSafeInteger(value.line) && isSafeInteger(value.character);
}

function isCompilerLocation(value: unknown): value is NonNullable<CompilerSemanticSymbol["location"]> {
  return isRecord(value)
    && (value.path === null || typeof value.path === "string")
    && isSafeInteger(value.line)
    && isSafeInteger(value.character);
}

function isCompilerSemanticSymbol(value: unknown): value is CompilerSemanticSymbol {
  if (!isRecord(value)
    || typeof value.name !== "string"
    || typeof value.kind !== "string") return false;
  if (value.id !== undefined && !isSafeInteger(value.id)) return false;
  if (value.stableId !== undefined
    && !isStableSemanticId(value.stableId, value.kind === "field" ? "field" : "symbol")) return false;
  if (value.typeId !== undefined && !isStableSemanticId(value.typeId, "type")) return false;
  if (value.functionId !== undefined && !isStableSemanticId(value.functionId, "function")) return false;
  if (value.qualifiedName !== undefined && typeof value.qualifiedName !== "string") return false;
  if (value.mutable !== undefined && typeof value.mutable !== "boolean") return false;
  if (value.exported !== undefined && typeof value.exported !== "boolean") return false;
  if (value.type !== undefined && value.type !== null && !isCompilerSemanticType(value.type)) return false;
  return value.location === undefined || value.location === null || isCompilerLocation(value.location);
}

function isStableSemanticId(value: unknown, domain?: "symbol" | "type" | "function" | "field"): boolean {
  return value === null || (typeof value === "string"
    && /^(?:symbol|type|function|field):[0-9a-f]{16}$/.test(value)
    && (!domain || value.startsWith(`${domain}:`)));
}

function isCompilerSemanticOccurrence(value: unknown): value is CompilerSemanticOccurrence {
  return isRecord(value)
    && typeof value.name === "string" && value.name.length > 0
    && typeof value.kind === "string"
    && (value.symbolId === null || isSafeInteger(value.symbolId))
    && (value.stableId === undefined || isStableSemanticId(value.stableId))
    && (value.typeId === undefined || isStableSemanticId(value.typeId, "type"))
    && isCompilerLocation(value.definition)
    && isCompilerLocation(value.location)
    && isSafeInteger(value.length, 1)
    && typeof value.declaration === "boolean"
    && (value.type === null || isCompilerSemanticType(value.type));
}

function isCompilerSemanticCallEdge(value: unknown): value is CompilerSemanticCallEdge {
  return isRecord(value)
    && typeof value.callerId === "string" && /^function:[0-9a-f]{16}$/.test(value.callerId)
    && typeof value.calleeId === "string" && /^function:[0-9a-f]{16}$/.test(value.calleeId)
    && typeof value.targetSymbolId === "string" && /^symbol:[0-9a-f]{16}$/.test(value.targetSymbolId)
    && typeof value.calleeName === "string" && value.calleeName.length > 0
    && isSafeInteger(value.length, 1)
    && isCompilerLocation(value.location);
}

function isCompilerSemanticType(value: unknown, depth = 0): value is CompilerSemanticType {
  if (depth > 32 || !isRecord(value)
    || typeof value.kind !== "string"
    || typeof value.display !== "string") return false;
  if (value.members !== undefined) {
    if (!Array.isArray(value.members) || !value.members.every((member) => {
      if (!isRecord(member) || typeof member.name !== "string" || typeof member.type !== "string") return false;
      return (member.offset === undefined || member.offset === null || isSafeInteger(member.offset))
        && (member.size === undefined || member.size === null || isSafeInteger(member.size));
    })) return false;
  }
  for (const key of ["referent", "element", "underlying"] as const) {
    const nested = value[key];
    if (nested !== undefined && nested !== null && !isCompilerSemanticType(nested, depth + 1)) return false;
  }
  if (value.function !== undefined) {
    if (!isRecord(value.function)
      || typeof value.function.returnType !== "string"
      || typeof value.function.variadism !== "string"
      || !Array.isArray(value.function.parameters)
      || !value.function.parameters.every((parameter) => isRecord(parameter)
        && (parameter.name === null || typeof parameter.name === "string")
        && typeof parameter.type === "string")) return false;
  }
  return true;
}

function isCompilerSemanticImport(value: unknown): value is CompilerSemanticImport {
  if (!isRecord(value)
    || typeof value.modulePath !== "string"
    || (value.resolvedPath !== null && typeof value.resolvedPath !== "string")
    || typeof value.resolved !== "boolean"
    || typeof value.used !== "boolean"
    || typeof value.ambiguous !== "boolean") return false;
  return value.location === null || isCompilerLocation(value.location);
}

function isCompilerSemanticReference(value: unknown): value is CompilerSemanticReference {
  return isRecord(value)
    && (value.path === null || typeof value.path === "string")
    && isSafeInteger(value.line)
    && isSafeInteger(value.character)
    && isSafeInteger(value.length)
    && typeof value.declaration === "boolean";
}

function isCompilerSemanticExpression(value: unknown): boolean {
  return isRecord(value)
    && (value.kind === "call" || value.kind === "field" || value.kind === "index")
    && (value.type === null || isCompilerSemanticType(value.type));
}

function isCompilerSemanticCall(value: unknown): boolean {
  return isRecord(value) && (value.type === null || isCompilerSemanticType(value.type));
}
