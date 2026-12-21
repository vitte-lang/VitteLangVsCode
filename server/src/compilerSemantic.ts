import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import type { Position } from "vscode-languageserver/node";
import type { TextDocument } from "vscode-languageserver-textdocument";
import { getModuleSearchRoots, type CompletionEnvironment } from "./moduleResolver.js";

export interface CompilerSemanticMember {
  name: string;
  type: string;
  offset?: number | null;
  size?: number | null;
}

export interface CompilerSemanticSymbol {
  name: string;
  kind: string;
  type?: {
    kind: string;
    display: string;
    members?: CompilerSemanticMember[];
  } | null;
  location?: { path: string; line: number; character: number } | null;
}

interface CompilerSemanticSnapshot {
  schema: "vitte.semantic-analysis";
  schemaVersion: 1;
  complete: true;
  symbols: CompilerSemanticSymbol[];
}

interface SnapshotCacheEntry {
  expiresAt: number;
  result: Promise<CompilerSemanticSnapshot | undefined>;
}

const SNAPSHOT_CACHE = new Map<string, SnapshotCacheEntry>();
const MAX_SNAPSHOT_CACHE_ENTRIES = 24;
const SNAPSHOT_CACHE_TTL_MS = 4_000;
const SNAPSHOT_FAILURE_CACHE_TTL_MS = 800;
const SNAPSHOT_TIMEOUT_MS = 750;
const SNAPSHOT_MAX_STDOUT_BYTES = 4 * 1024 * 1024;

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
): { owner: string; members: CompilerSemanticMember[] } | undefined {
  if (!snapshot) return undefined;
  const symbol = snapshot.symbols.find((candidate) =>
    candidate.name === name && candidate.location?.line === declarationLine && Array.isArray(candidate.type?.members));
  if (!symbol?.type?.members) return undefined;
  return { owner: symbol.type.display, members: symbol.type.members };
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
  return candidate.schema === "vitte.semantic-analysis"
    && candidate.schemaVersion === 1
    && candidate.complete === true
    && Array.isArray(candidate.symbols);
}
