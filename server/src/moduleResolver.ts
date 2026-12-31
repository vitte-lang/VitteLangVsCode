import * as fs from "node:fs/promises";
import type { Dir, Dirent } from "node:fs";
import type { Location } from "vscode-languageserver/node";
import * as path from "node:path";
import * as os from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { TextDocument } from "vscode-languageserver-textdocument";
import { parseCompletionModel, type ProcedureSymbol, type TypeSymbol } from "./completionModel.js";
import { maskNonCode } from "./lexical.js";
import { getDocstringAtLine } from "./docstrings.js";

export interface CompletionEnvironment {
  workspaceRoots?: string[];
  projectRoot?: string;
  modulePaths?: string[];
  compilerPath?: string;
}

export interface ModulePathCandidate {
  name: string;
  insertText: string;
  isDirectory: boolean;
  modulePath: string;
  detail: string;
}

export interface ImportedCompletionSymbol {
  name: string;
  originalName: string;
  modulePath: string;
  uri: string;
  procedure?: ProcedureSymbol;
  type?: TypeSymbol;
  kind: "procedure" | "struct" | "form" | "pick" | "trait" | "type" | "opaque" | "constant" | "variable";
  documentation?: string;
  valueType?: string;
  location?: Location;
  memberLocations?: Record<string, Location>;
}

export interface ImportedModuleAlias {
  alias: string;
  modulePath: string;
  uri?: string;
}

export interface ModulePathFileMove {
  root: string;
  oldModule: string;
  newModule: string;
}

export interface ImportedCompletionModel {
  symbols: ImportedCompletionSymbol[];
  modules: ImportedModuleAlias[];
  moduleUri?: string;
}

interface ModuleFileSnapshot {
  mtimeMs: number;
  ctimeMs: number;
  size: number;
  uri: string;
  document: TextDocument;
  procedures: ProcedureSymbol[];
  types: TypeSymbol[];
  globals: ModuleGlobal[];
}

interface ModuleGlobal {
  name: string;
  nameStart: number;
  kind: "constant" | "variable";
  type?: string;
  documentation?: string;
}

export interface VitteImportPathReference {
  modulePath: string;
  rawPath: string;
  start: number;
  end: number;
}

interface VitteImport {
  modulePath: string;
}

const MODULE_FILE_CACHE = new Map<string, ModuleFileSnapshot>();
const MAX_MODULE_CACHE_ENTRIES = 64;
const MAX_MODULE_ENTRIES = 120;
const MAX_MODULE_BYTES = 1024 * 1024;
const MAX_ROOTS = 24;
const IMPORTED_COMPLETION_CACHE_TTL_MS = 750;
const IMPORTED_COMPLETION_CACHE = new WeakMap<TextDocument, {
  version: number;
  environmentKey: string;
  expiresAt: number;
  result: Promise<ImportedCompletionModel>;
}>();

export async function listModulePathCandidates(
  document: TextDocument,
  parentPath: string,
  partialName: string,
  environment: CompletionEnvironment = {},
): Promise<ModulePathCandidate[]> {
  const moduleDirectory = modulePathToFilePath(parentPath);
  const roots = getModuleSearchRoots(document.uri, environment);
  const results = new Map<string, ModulePathCandidate>();
  const pending = roots.map(async (root) => {
    const directory = path.join(root, moduleDirectory);
    const entries = await readDirectoryEntries(directory, MAX_MODULE_ENTRIES);
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
      let name = entry.name;
      const isDirectory = entry.isDirectory();
      if (entry.isFile()) {
        const extension = path.extname(name).toLowerCase();
        if (![".vit", ".vitl"].includes(extension)) continue;
        name = path.basename(name, extension);
      } else if (isDirectory) {
        if (!(await directoryContainsVitteModule(path.join(directory, entry.name)))) continue;
      } else {
        continue;
      }
      if (!/^[A-Za-z_]\w*$/.test(name) || !fuzzyPrefix(name, partialName)) continue;
      const modulePath = parentPath ? `${parentPath}::${name}` : name;
      const insertText = isDirectory ? `${name}::` : name;
      results.set(name, {
        name,
        insertText,
        isDirectory,
        modulePath,
        detail: isDirectory ? "Répertoire de modules Vitte" : "Module Vitte sur disque",
      });
    }
  });
  await Promise.all(pending);
  return Array.from(results.values()).sort((left, right) => Number(right.isDirectory) - Number(left.isDirectory) || left.name.localeCompare(right.name)).slice(0, 100);
}

export async function importedCompletionModel(
  document: TextDocument,
  environment: CompletionEnvironment = {},
): Promise<ImportedCompletionModel> {
  const environmentKey = JSON.stringify([
    environment.projectRoot ?? "",
    environment.workspaceRoots ?? [],
    environment.modulePaths ?? [],
    environment.compilerPath ?? "",
    process.env.VITTE_MODULE_PATH ?? "",
  ]);
  const cached = IMPORTED_COMPLETION_CACHE.get(document);
  if (
    cached?.version === document.version &&
    cached.environmentKey === environmentKey &&
    cached.expiresAt > Date.now()
  ) return cached.result;

  const entry = {
    version: document.version,
    environmentKey,
    expiresAt: Number.POSITIVE_INFINITY,
    result: Promise.resolve<ImportedCompletionModel>({ symbols: [], modules: [] }),
  };
  IMPORTED_COMPLETION_CACHE.set(document, entry);
  entry.result = Promise.resolve().then(async () => {
    const source = document.getText();
    const code = maskNonCode(source);
    const imports = parseVitteImports(code);
    const symbols = new Map<string, ImportedCompletionSymbol>();

    for (const imported of imports) {
      const snapshot = await readModule(imported.modulePath, document.uri, environment);
      if (!snapshot) continue;
      // Current Vitte imports expose declarations from the imported module directly.
      addModuleExports(symbols, snapshot, imported.modulePath);
    }

    return { symbols: Array.from(symbols.values()), modules: [] };
  }).then((model) => {
    if (IMPORTED_COMPLETION_CACHE.get(document) === entry) {
      entry.expiresAt = Date.now() + IMPORTED_COMPLETION_CACHE_TTL_MS;
    }
    return model;
  }, () => {
    if (IMPORTED_COMPLETION_CACHE.get(document) === entry) IMPORTED_COMPLETION_CACHE.delete(document);
    return { symbols: [], modules: [] };
  });
  return entry.result;
}

export async function readModuleExports(
  modulePath: string,
  importerUri: string,
  environment: CompletionEnvironment = {},
): Promise<ImportedCompletionModel> {
  const snapshot = await readModule(modulePath, importerUri, environment);
  if (!snapshot) return { symbols: [], modules: [] };
  const symbols = new Map<string, ImportedCompletionSymbol>();
  addModuleExports(symbols, snapshot, modulePath);
  return { symbols: Array.from(symbols.values()), modules: [], moduleUri: snapshot.uri };
}

export function importPosition(text: string, offset: number): { parentPath: string; partialName: string; segmentStart: number; segmentEnd: number } | undefined {
  const code = maskNonCode(text);
  const lineStart = code.lastIndexOf("\n", offset) + 1;
  const prefix = code.slice(lineStart, offset);
  const match = /^\s*#import\s*<([^<>\r\n]*)$/.exec(prefix);
  if (!match) return undefined;
  const raw = match[1] ?? "";
  const pathStart = lineStart + prefix.indexOf(raw);
  const hasTrailingSeparator = /(?:::|\/)$/.test(raw);
  const segments = raw.split(/::|\//).filter((segment, index, all) => segment || index < all.length - 1);
  const partialName = hasTrailingSeparator ? "" : (segments.pop() ?? "");
  const parentPath = segments.join("::");
  const segmentStart = pathStart + raw.length - partialName.length;
  const rightLineEnd = (() => {
    const end = code.indexOf("\n", offset);
    return end < 0 ? code.length : end;
  })();
  const rest = code.slice(offset, rightLineEnd);
  const rightSegmentLength = /^[A-Za-z0-9_]*/.exec(rest)?.[0].length ?? 0;
  return { parentPath, partialName, segmentStart, segmentEnd: offset + rightSegmentLength };
}

export function vitteImportPathReferences(text: string): VitteImportPathReference[] {
  const code = maskNonCode(text);
  const result: VitteImportPathReference[] = [];
  const declaration = /^\s*#import\s*<([^<>\r\n]+)>/gm;
  let match: RegExpExecArray | null;
  while ((match = declaration.exec(code))) {
    const rawPath = match[1] ?? "";
    const trimmed = rawPath.trim();
    if (!trimmed) continue;
    const trimOffset = rawPath.indexOf(trimmed);
    const start = match.index + match[0].indexOf(rawPath) + trimOffset;
    result.push({
      modulePath: normalizeImportModulePath(trimmed),
      rawPath: trimmed,
      start,
      end: start + trimmed.length,
    });
  }
  return result;
}

export function formatVitteImportPath(modulePath: string, existingPath: string): string {
  const separator = existingPath.includes("/") && !existingPath.includes("::") ? "/" : "::";
  return modulePath.replace(/::/g, separator);
}

export function getModuleSearchRoots(uri: string, environment: CompletionEnvironment = {}): string[] {
  const roots: string[] = [];
  const add = (value: string | undefined): void => {
    if (!value) return;
    const expanded = expandHome(value.trim());
    if (expanded && !roots.includes(path.resolve(expanded))) roots.push(path.resolve(expanded));
  };
  const filePath = filePathFromUri(uri);
  if (filePath) {
    let current = path.dirname(filePath);
    for (let depth = 0; depth < 12; depth++) {
      add(current);
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }
  add(environment.projectRoot);
  for (const root of environment.workspaceRoots ?? []) add(root);
  for (const root of environment.modulePaths ?? []) add(root);
  for (const root of (process.env.VITTE_MODULE_PATH ?? "").split(path.delimiter)) add(root);
  add(path.join(os.homedir(), ".vitte", "modules"));
  if (environment.compilerPath) {
    const binDirectory = path.dirname(expandHome(environment.compilerPath));
    add(path.resolve(binDirectory, "..", "share", "vitte", "modules"));
  }
  add("/usr/local/share/vitte/modules");
  add("/usr/share/vitte/modules");
  return roots.slice(0, MAX_ROOTS);
}

export function findUniqueModulePathFileMove(oldPath: string, newPath: string, roots: readonly string[]): {
  mapping?: ModulePathFileMove;
  candidateCount: number;
} {
  const candidates = roots.flatMap((root) => {
    const oldModule = modulePathForFile(oldPath, root);
    const newModule = modulePathForFile(newPath, root);
    return oldModule && newModule ? [{ root, oldModule, newModule }] : [];
  });
  return candidates.length === 1 ? { mapping: candidates[0], candidateCount: 1 } : { candidateCount: candidates.length };
}

function modulePathForFile(file: string, root: string): string | undefined {
  const relative = path.relative(root, file);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return undefined;
  const parsed = path.parse(relative);
  const segments = parsed.dir ? parsed.dir.split(path.sep).concat(parsed.name) : [parsed.name];
  if (segments[segments.length - 1] === "mod") segments.pop();
  if (segments.length === 0 || segments.some((segment) => !/^[A-Za-z_]\w*$/.test(segment))) return undefined;
  return segments.join("::");
}

export async function resolveModuleFile(
  modulePath: string,
  importerUri: string,
  environment: CompletionEnvironment = {},
): Promise<string | undefined> {
  return (await resolveModuleFiles(modulePath, importerUri, environment))[0];
}

export async function resolveModuleFiles(
  modulePath: string,
  importerUri: string,
  environment: CompletionEnvironment = {},
): Promise<string[]> {
  const relative = modulePathToFilePath(modulePath);
  const resolved = new Map<string, string>();
  for (const root of getModuleSearchRoots(importerUri, environment)) {
    const base = path.join(root, relative);
    for (const candidate of [`${base}.vit`, `${base}.vitl`, path.join(base, "mod.vit"), path.join(base, "mod.vitl")]) {
      try {
        if (!(await fs.stat(candidate)).isFile()) continue;
        // macOS commonly exposes the same temporary directory through both
        // /var and /private/var. Canonicalize existing files so one module is
        // never mistaken for an ambiguous import merely because its roots use
        // different symlink paths.
        const realPath = await fs.realpath(candidate);
        const identity = process.platform === "win32" ? realPath.toLocaleLowerCase("en-US") : realPath;
        // Preserve the workspace's spelling in returned URIs; the canonical
        // path is only the identity used to collapse aliases.
        resolved.set(identity, path.resolve(candidate));
      }
      catch { /* continue through the compiler-compatible roots */ }
    }
  }
  return Array.from(resolved.values());
}

async function readModule(modulePath: string, importerUri: string, environment: CompletionEnvironment): Promise<ModuleFileSnapshot | undefined> {
  const resolved = await resolveModuleFile(modulePath, importerUri, environment);
  if (!resolved) return undefined;
  try {
    const stats = await fs.stat(resolved);
    if (stats.size > MAX_MODULE_BYTES) return undefined;
    const cached = MODULE_FILE_CACHE.get(resolved);
    if (cached?.mtimeMs === stats.mtimeMs && cached.ctimeMs === stats.ctimeMs && cached.size === stats.size) return cached;
    const text = await fs.readFile(resolved, "utf8");
    const uri = pathToFileUri(resolved);
    const document = requireTextDocument(uri, text);
    const model = parseCompletionModel(document);
    const code = maskNonCode(text);
    const globals = parseModuleGlobals(document, code);
    const snapshot: ModuleFileSnapshot = { mtimeMs: stats.mtimeMs, ctimeMs: stats.ctimeMs, size: stats.size, uri, document, procedures: model.procedures, types: model.types, globals };
    if (!cached && MODULE_FILE_CACHE.size >= MAX_MODULE_CACHE_ENTRIES) {
      const oldest = MODULE_FILE_CACHE.keys().next().value;
      if (oldest) MODULE_FILE_CACHE.delete(oldest);
    }
    MODULE_FILE_CACHE.set(resolved, snapshot);
    return snapshot;
  } catch {
    return undefined;
  }
}

function requireTextDocument(uri: string, text: string): TextDocument {
  // Avoid importing another TextDocument implementation or storing mutable editor state.
  return TextDocument.create(uri, "vit", 0, text);
}

function parseVitteImports(code: string): VitteImport[] {
  const imports: VitteImport[] = [];
  const declaration = /^\s*#import\s*<([^<>\r\n]+)>/gm;
  let match: RegExpExecArray | null;
  while ((match = declaration.exec(code))) {
    const modulePath = match[1]?.trim();
    if (modulePath) imports.push({ modulePath });
  }
  return imports;
}

function normalizeImportModulePath(modulePath: string): string {
  return modulePath.replace(/\s+/g, "").replace(/\//g, "::");
}

function parseModuleGlobals(document: TextDocument, code: string): ModuleGlobal[] {
  const result: ModuleGlobal[] = [];
  const declaration = /^(const|mut)\s+([A-Za-z_]\w*)([^\r\n]*)/gm;
  let match: RegExpExecArray | null;
  while ((match = declaration.exec(code))) {
    const keyword = match[1];
    const name = match[2];
    const rest = match[3] ?? "";
    const constant = keyword === "const" ? /^\s*(?::\s*([^=\r\n]+?))?\s*=/.exec(rest) : undefined;
    const mutableWithType = keyword === "mut" ? /^\s*:\s*([^=\r\n]+?)(?:\s*=.*)?\s*$/.exec(rest) : undefined;
    const mutableWithInitializer = keyword === "mut" && /^\s*=/.test(rest);
    if (!name || (keyword === "const" && !constant) || (keyword === "mut" && !mutableWithType && !mutableWithInitializer)) continue;
    const offset = match.index + match[0].indexOf(name);
    result.push({
      name,
      nameStart: offset,
      kind: keyword === "const" ? "constant" : "variable",
      type: (constant?.[1] ?? mutableWithType?.[1])?.trim(),
      documentation: getDocstringAtLine(document, document.positionAt(offset).line) ?? undefined,
    });
  }
  return result;
}

function addModuleExports(
  target: Map<string, ImportedCompletionSymbol>,
  module: ModuleFileSnapshot,
  modulePath: string,
  wanted?: Map<string, string>,
): void {
  for (const procedure of module.procedures) {
    const importedWithOwnerType = Boolean(procedure.ownerType && wanted?.has(procedure.ownerType));
    const publicTraitMethod = Boolean(procedure.implementedTrait && module.types.some((type) => type.kind === "trait" && type.name === procedure.implementedTrait && type.isPublic));
    if ((!procedure.isPublic && !publicTraitMethod) || (wanted && !wanted.has(procedure.name) && !importedWithOwnerType)) continue;
    const name = wanted?.get(procedure.name) ?? procedure.name;
    const nameStart = procedure.nameStart ?? procedure.start;
    target.set(`${name}:${module.uri}`, {
      name,
      originalName: procedure.name,
      modulePath,
      uri: module.uri,
      procedure,
      kind: "procedure",
      documentation: procedure.documentation,
      location: moduleLocation(module, nameStart, nameStart + procedure.name.length),
    });
  }
  for (const type of module.types) {
    if (!type.isPublic || (wanted && !wanted.has(type.name))) continue;
    const name = wanted?.get(type.name) ?? type.name;
    const nameStart = type.nameStart ?? type.start;
    target.set(`${name}:${module.uri}`, {
      name,
      originalName: type.name,
      modulePath,
      uri: module.uri,
      type,
      kind: type.kind,
      documentation: type.documentation,
      location: moduleLocation(module, nameStart, nameStart + type.name.length),
      memberLocations: Object.fromEntries([
        ...type.fields.filter((field) => field.nameStart !== undefined).map((field) => [field.name, moduleLocation(module, field.nameStart ?? 0, (field.nameStart ?? 0) + field.name.length)] as const),
        ...type.variants.filter((variant) => variant.nameStart !== undefined).map((variant) => [variant.name, moduleLocation(module, variant.nameStart ?? 0, (variant.nameStart ?? 0) + variant.name.length)] as const),
        ...type.methods.filter((method) => method.nameStart !== undefined).map((method) => [method.name, moduleLocation(module, method.nameStart ?? 0, (method.nameStart ?? 0) + method.name.length)] as const),
      ]),
    });
  }
  for (const global of module.globals) {
    if (wanted && !wanted.has(global.name)) continue;
    const name = wanted?.get(global.name) ?? global.name;
    target.set(`${name}:${module.uri}`, {
      name,
      originalName: global.name,
      modulePath,
      uri: module.uri,
      kind: global.kind,
      valueType: global.type,
      documentation: global.documentation,
      location: moduleLocation(module, global.nameStart, global.nameStart + global.name.length),
    });
  }
}

function directoryContainsVitteModule(directory: string, depth = 0): Promise<boolean> {
  return (async () => {
    if (depth > 3) return false;
    const entries = await readDirectoryEntries(directory, MAX_MODULE_ENTRIES);
    const subdirectories: string[] = [];
    for (const entry of entries) {
      if (entry.isFile() && [".vit", ".vitl"].includes(path.extname(entry.name).toLowerCase())) return true;
      if (entry.isDirectory() && !entry.name.startsWith(".") && entry.name !== "node_modules") subdirectories.push(path.join(directory, entry.name));
    }
    for (const subdirectory of subdirectories.slice(0, 12)) {
      if (await directoryContainsVitteModule(subdirectory, depth + 1)) return true;
    }
    return false;
  })();
}

async function readDirectoryEntries(directory: string, limit: number): Promise<Dirent[]> {
  let dir: Dir;
  try { dir = await fs.opendir(directory); }
  catch { return []; }
  const entries: Dirent[] = [];
  try {
    while (entries.length < limit) {
      const entry = await dir.read();
      if (!entry) break;
      entries.push(entry);
    }
  } catch {
    // A directory may disappear while module roots are being refreshed.
  } finally {
    try { await dir.close(); }
    catch { /* already closed after reaching EOF */ }
  }
  return entries;
}

function modulePathToFilePath(modulePath: string): string {
  return modulePath.trim().replace(/::/g, path.sep).replace(/\//g, path.sep).replace(/^(?:[.][\/])/, "");
}

function pathToFileUri(file: string): string {
  return pathToFileURL(path.resolve(file)).toString();
}

function moduleLocation(module: ModuleFileSnapshot, start: number, end: number): Location {
  const textLength = module.document.getText().length;
  const safeStart = Math.max(0, Math.min(start, textLength));
  const safeEnd = Math.max(safeStart, Math.min(end, textLength));
  return {
    uri: module.uri,
    range: {
      start: module.document.positionAt(safeStart),
      end: module.document.positionAt(safeEnd),
    },
  };
}

function filePathFromUri(uri: string): string | undefined {
  try { return uri.startsWith("file:") ? fileURLToPath(uri) : undefined; }
  catch { return undefined; }
}

function expandHome(value: string): string {
  return value === "~" ? os.homedir() : value.startsWith(`~${path.sep}`) ? path.join(os.homedir(), value.slice(2)) : value;
}

function fuzzyPrefix(candidate: string, query: string): boolean {
  if (!query) return true;
  if (candidate.toLowerCase().startsWith(query.toLowerCase())) return true;
  let index = 0;
  for (const character of candidate.toLowerCase()) if (character === query.toLowerCase()[index]) index++;
  return index === query.length;
}
