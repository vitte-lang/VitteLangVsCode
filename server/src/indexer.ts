import { TextDocument } from "vscode-languageserver-textdocument";
import type {
  DocumentSymbol as LspDocumentSymbol,
  Location as LspLocation,
  Position as LspPosition,
  Range as LspRange,
  SymbolInformation as LspSymbolInformation,
  SymbolKind as LspSymbolKind,
} from "vscode-languageserver-types";
import { sourceIndex } from "./sourceSymbols.js";

/** LSP symbol kinds used by the source index. */
export enum SK {
  Module = 2,
  Namespace = 3,
  Class = 5,
  Method = 6,
  Property = 7,
  Field = 8,
  Constructor = 9,
  Enum = 10,
  Interface = 11,
  Function = 12,
  Variable = 13,
  Constant = 14,
  Struct = 23,
  TypeParameter = 26,
}

export interface IndexedSymbol {
  name: string;
  kind: SK;
  uri: string;
  line: number;
  character: number;
  endLine?: number;
  endCharacter?: number;
  containerName?: string;
}

export interface IndexSnapshot {
  version: number;
  entries: { uri: string; hash: number; symbols: IndexedSymbol[] }[];
}

const INDEX_VERSION = 3;
const INDEX = new Map<string, IndexedSymbol[]>();
const DOC_HASH = new Map<string, number>();

function fastHash(text: string): number {
  let value = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    value ^= text.charCodeAt(index);
    value = Math.imul(value, 16777619);
  }
  return value >>> 0;
}

function extract(doc: TextDocument): IndexedSymbol[] {
  const index = sourceIndex(doc);
  const symbols: IndexedSymbol[] = [];
  for (const symbol of index.symbols) {
    // Keep declarations that can be useful in outlines and workspace search.
    // Local bindings and parameters remain in the richer source index for
    // navigation, but are too noisy for workspace-wide symbol results.
    if (!["module", "procedure", "type", "field", "global"].includes(symbol.role)) continue;
    const start = doc.positionAt(symbol.nameStart);
    const end = doc.positionAt(symbol.nameEnd);
    symbols.push({
      name: symbol.name,
      kind: symbol.kind as unknown as SK,
      uri: doc.uri,
      line: start.line,
      character: start.character,
      endLine: end.line,
      endCharacter: end.character,
      ...(symbol.containerName ? { containerName: symbol.containerName } : {}),
    });
  }
  const seen = new Set<string>();
  return symbols.filter((symbol) => {
    const key = `${symbol.kind}:${symbol.name}:${symbol.line}:${symbol.character}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function indexDocument(doc: TextDocument): void {
  const hash = fastHash(doc.getText());
  if (DOC_HASH.get(doc.uri) === hash) return;
  INDEX.set(doc.uri, extract(doc));
  DOC_HASH.set(doc.uri, hash);
}

export function indexText(uri: string, text: string): void {
  const hash = fastHash(text);
  if (DOC_HASH.get(uri) === hash) return;
  const document = TextDocument.create(uri, "vit", 0, text);
  INDEX.set(uri, extract(document));
  DOC_HASH.set(uri, hash);
}

export function updateDocument(doc: TextDocument): void {
  indexDocument(doc);
}

export function removeDocument(uri: string): void {
  INDEX.delete(uri);
  DOC_HASH.delete(uri);
}

export function clearIndex(): void {
  INDEX.clear();
  DOC_HASH.clear();
}

export function getIndex(): ReadonlyMap<string, IndexedSymbol[]> {
  return INDEX;
}

export function getDocumentIndex(uri: string): IndexedSymbol[] {
  return INDEX.get(uri) ?? [];
}

export function exportIndexSnapshot(): IndexSnapshot {
  return {
    version: INDEX_VERSION,
    entries: Array.from(INDEX.entries()).map(([uri, symbols]) => ({ uri, hash: DOC_HASH.get(uri) ?? 0, symbols })),
  };
}

export function loadIndexSnapshot(snapshot: IndexSnapshot | null | undefined): number {
  if (snapshot?.version !== INDEX_VERSION || !Array.isArray(snapshot.entries)) return 0;
  INDEX.clear();
  DOC_HASH.clear();
  let count = 0;
  for (const entry of snapshot.entries) {
    if (!entry || typeof entry.uri !== "string" || !Array.isArray(entry.symbols)) continue;
    INDEX.set(entry.uri, entry.symbols);
    DOC_HASH.set(entry.uri, Number.isFinite(entry.hash) ? entry.hash : 0);
    count += 1;
  }
  return count;
}

export function searchWorkspaceSymbols(query: string, limit = 400): IndexedSymbol[] {
  const trimmed = query.trim().toLowerCase();
  const all = Array.from(INDEX.values()).flat();
  if (!trimmed) return all.slice(0, limit);
  return all
    .map((symbol) => ({ symbol, score: fuzzyScore(symbol.name.toLowerCase(), trimmed) }))
    .filter((entry) => entry.score > 0)
    .sort((left, right) => right.score - left.score || rankKind(right.symbol.kind) - rankKind(left.symbol.kind) || left.symbol.name.localeCompare(right.symbol.name))
    .slice(0, limit)
    .map((entry) => entry.symbol);
}

export function toWorkspaceSymbols(symbols: IndexedSymbol[]): LspSymbolInformation[] {
  return symbols.map((symbol) => ({
    name: symbol.name,
    kind: symbol.kind as unknown as LspSymbolKind,
    location: {
      uri: symbol.uri,
      range: rangeAt(symbol.line, symbol.character, symbol.endLine ?? symbol.line, symbol.endCharacter ?? symbol.character),
    } as LspLocation,
    ...(symbol.containerName ? { containerName: symbol.containerName } : {}),
  }));
}

export function toDocumentSymbols(doc: TextDocument): LspDocumentSymbol[] {
  return sourceIndex(doc).outline;
}

export function symbolsAtPosition(uri: string, position: LspPosition): IndexedSymbol[] {
  return getDocumentIndex(uri).filter((symbol) => containsPosition(position, symbol));
}

export function findDefinition(uri: string, name: string): IndexedSymbol | undefined {
  return getDocumentIndex(uri).find((symbol) => symbol.name === name)
    ?? Array.from(INDEX.values()).flat().find((symbol) => symbol.name === name);
}

export function findReferences(_uri: string, name: string, limit = 500): IndexedSymbol[] {
  return Array.from(INDEX.values()).flat().filter((symbol) => symbol.name === name).slice(0, limit);
}

function containsPosition(position: LspPosition, symbol: IndexedSymbol): boolean {
  const afterStart = position.line > symbol.line || (position.line === symbol.line && position.character >= symbol.character);
  const endLine = symbol.endLine ?? symbol.line;
  const endCharacter = symbol.endCharacter ?? symbol.character;
  const beforeEnd = position.line < endLine || (position.line === endLine && position.character <= endCharacter);
  return afterStart && beforeEnd;
}

function rangeAt(startLine: number, startCharacter: number, endLine: number, endCharacter: number): LspRange {
  return {
    start: { line: startLine, character: startCharacter } as LspPosition,
    end: { line: endLine, character: endCharacter } as LspPosition,
  };
}

function fuzzyScore(candidate: string, query: string): number {
  if (candidate === query) return 1000;
  if (candidate.startsWith(query)) return 800 - Math.min(200, candidate.length - query.length);
  let queryIndex = 0;
  let streak = 0;
  let score = 0;
  for (const character of candidate) {
    if (character === query[queryIndex]) {
      queryIndex += 1;
      streak += 1;
      score += 5 + Math.min(10, streak);
    } else streak = 0;
    if (queryIndex === query.length) return 300 + score;
  }
  return 0;
}

function rankKind(kind: SK): number {
  switch (kind) {
    case SK.Module:
    case SK.Namespace: return 6;
    case SK.Class:
    case SK.Struct:
    case SK.Interface:
    case SK.Enum: return 5;
    case SK.Function:
    case SK.Method:
    case SK.Constructor: return 4;
    case SK.Property:
    case SK.Field: return 3;
    case SK.Variable:
    case SK.Constant: return 2;
    default: return 1;
  }
}
