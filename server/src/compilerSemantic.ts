import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import type { CancellationToken, Position } from "vscode-languageserver/node";
import type { TextDocument } from "vscode-languageserver-textdocument";
import { getModuleSearchRoots, type CompletionEnvironment } from "./moduleResolver.js";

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
  name: string;
  qualifiedName?: string;
  kind: string;
  mutable?: boolean;
  exported?: boolean;
  type?: CompilerSemanticType | null;
  location?: { path: string | null; line: number; character: number } | null;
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
  schemaVersion: 1;
  complete: true;
  symbols: CompilerSemanticSymbol[];
  imports?: CompilerSemanticImport[];
}

interface SnapshotCacheEntry {
  expiresAt: number;
  result: Promise<CompilerSemanticSnapshot | undefined>;
}

interface QueryCacheEntry {
  expiresAt: number;
  result: CompilerSemanticQuery;
}

const SNAPSHOT_CACHE = new Map<string, SnapshotCacheEntry>();
const MAX_SNAPSHOT_CACHE_ENTRIES = 24;
const SNAPSHOT_CACHE_TTL_MS = 4_000;
const SNAPSHOT_FAILURE_CACHE_TTL_MS = 800;
const SNAPSHOT_TIMEOUT_MS = 750;
const SNAPSHOT_MAX_STDOUT_BYTES = 4 * 1024 * 1024;
const QUERY_CACHE = new Map<string, QueryCacheEntry>();
const QUERY_CACHE_TTL_MS = 1_000;
const MAX_QUERY_CACHE_ENTRIES = 24;
const QUERY_TIMEOUT_MS = 750;
const QUERY_SUPPORT_CACHE = new Map<string, Promise<boolean>>();
const MAX_QUERY_SUPPORT_CACHE_ENTRIES = 16;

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
): Promise<CompilerSemanticSnapshot | undefined> {
  if (source.length > 512 * 1024) return undefined;
  const compiler = resolveCompilerExecutable(environment.compilerPath);
  const cwd = resolveCompilerWorkingDirectory(document, environment);
  const env = compilerEnvironment(document, environment, cwd);
  const key = createHash("sha256")
    .update(compiler).update("\0").update(cwd).update("\0").update(source).update("\0")
    .update(env.VITTE_PATH ?? "")
    .update("\0").update((environment.modulePaths ?? []).join(path.delimiter))
    .digest("hex");
  const cached = SNAPSHOT_CACHE.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    SNAPSHOT_CACHE.delete(key);
    SNAPSHOT_CACHE.set(key, cached);
    return cached.result;
  }
  if (cached) SNAPSHOT_CACHE.delete(key);

  const entry: SnapshotCacheEntry = {
    expiresAt: Date.now() + SNAPSHOT_FAILURE_CACHE_TTL_MS,
    result: runCompilerSnapshot(compiler, cwd, env, source),
  };
  SNAPSHOT_CACHE.set(key, entry);
  while (SNAPSHOT_CACHE.size > MAX_SNAPSHOT_CACHE_ENTRIES) {
    const oldest = SNAPSHOT_CACHE.keys().next().value;
    if (!oldest) break;
    SNAPSHOT_CACHE.delete(oldest);
  }
  void entry.result.then((snapshot) => {
    if (SNAPSHOT_CACHE.get(key) === entry) {
      entry.expiresAt = Date.now() + (snapshot ? SNAPSHOT_CACHE_TTL_MS : SNAPSHOT_FAILURE_CACHE_TTL_MS);
    }
  });
  return entry.result;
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
  if (!await compilerSupportsCursorQueries(compiler, cwd, env) || token?.isCancellationRequested) return undefined;
  let filePath: string | undefined;
  try {
    if (document.uri.startsWith("file:")) filePath = fileURLToPath(document.uri);
  } catch {
    filePath = undefined;
  }
  const character = compilerCharacterAt(document, position);
  const key = createHash("sha256")
    .update(compiler).update("\0").update(cwd).update("\0").update(document.uri).update("\0")
    .update(source).update("\0").update(env.VITTE_PATH ?? "").update("\0")
    .update((environment.modulePaths ?? []).join(path.delimiter)).update("\0")
    .update(String(position.line)).update(":").update(String(character))
    .digest("hex");
  const cached = QUERY_CACHE.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    QUERY_CACHE.delete(key);
    QUERY_CACHE.set(key, cached);
    return cached.result;
  }
  if (cached) QUERY_CACHE.delete(key);
  const args = ["--editor-query", String(position.line), String(character)];
  if (filePath) args.push("--editor-source-path", filePath);
  args.push("-");
  const query = await runCompilerQuery(compiler, cwd, env, args, source, token);
  if (query && !token?.isCancellationRequested) {
    QUERY_CACHE.set(key, { expiresAt: Date.now() + QUERY_CACHE_TTL_MS, result: query });
    while (QUERY_CACHE.size > MAX_QUERY_CACHE_ENTRIES) {
      const oldest = QUERY_CACHE.keys().next().value;
      if (!oldest) break;
      QUERY_CACHE.delete(oldest);
    }
  }
  return query;
}

function compilerSupportsCursorQueries(
  compiler: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<boolean> {
  let fingerprint = compiler;
  try {
    const stats = fs.statSync(compiler);
    fingerprint += `\0${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeMs}`;
  } catch {
    // PATH-resolved executables are keyed by their configured command name.
  }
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
        finish(isCompilerSemanticQuery(parsed) ? parsed : undefined);
      } catch {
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
): Promise<CompilerSemanticSnapshot | undefined> {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(compiler, ["--editor-json", "-"], {
        cwd,
        env,
        windowsHide: true,
        stdio: ["pipe", "pipe", "ignore"],
      });
    } catch {
      resolve(undefined);
      return;
    }

    const chunks: Buffer[] = [];
    let stdoutBytes = 0;
    let settled = false;
    const finish = (snapshot: CompilerSemanticSnapshot | undefined): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(snapshot);
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(undefined);
    }, SNAPSHOT_TIMEOUT_MS);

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
      if (code !== 0) {
        finish(undefined);
        return;
      }
      try {
        const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        finish(isCompilerSemanticSnapshot(parsed) ? parsed : undefined);
      } catch {
        finish(undefined);
      }
    });
    child.stdin.on("error", () => finish(undefined));
    child.stdin.end(source, "utf8");
  });
}

function isCompilerSemanticSnapshot(value: unknown): value is CompilerSemanticSnapshot {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  if (!(candidate.schema === "vitte.semantic-analysis"
    && candidate.schemaVersion === 1
    && candidate.complete === true
    && Array.isArray(candidate.symbols))) return false;
  if (candidate.imports !== undefined) {
    if (!Array.isArray(candidate.imports)) return false;
    for (const rawImport of candidate.imports) {
      if (!rawImport || typeof rawImport !== "object") return false;
      const item = rawImport as Record<string, unknown>;
      if (typeof item.modulePath !== "string"
        || typeof item.resolved !== "boolean"
        || typeof item.used !== "boolean"
        || typeof item.ambiguous !== "boolean") return false;
      if (item.resolvedPath !== null && typeof item.resolvedPath !== "string") return false;
      if (!item.location || typeof item.location !== "object") return false;
      const location = item.location as Record<string, unknown>;
      if (typeof location.line !== "number" || typeof location.character !== "number") return false;
    }
  }
  return true;
}

function isCompilerSemanticQuery(value: unknown): value is CompilerSemanticQuery {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return candidate.schema === "vitte.semantic-query"
    && candidate.schemaVersion === 1
    && candidate.complete === true
    && typeof candidate.position === "object"
    && Array.isArray(candidate.references);
}
