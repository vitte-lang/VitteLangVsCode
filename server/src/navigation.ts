import { maskNonCode, scanLexical } from "./lexical.js";
import { RESERVED_WORDS } from "./languageFacts.js";
// navigation.ts — symboles, définitions, références, rename, workspace symbols
// Version enrichie :
// - Parsing tolérant qui ignore commentaires/chaînes
// - Hiérarchie de symboles via pile d’accolades
// - Règles étendues alignées sur la syntaxe Vitte actuelle
// - Références/rename hors commentaires/chaînes
// - Cache par document/version
// - Workspace symbols avec fuzzy match et scoring stable
// - API additionnelle: prepareRename, indexDocument

import type { TextDocument } from "vscode-languageserver-textdocument";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  Location,
  Position,
  Range,
  SymbolKind,
} from "vscode-languageserver/node";
import type {
  CallHierarchyIncomingCall,
  CallHierarchyItem,
  CallHierarchyOutgoingCall,
  DocumentSymbol,
  TypeHierarchyItem,
  TypeHierarchySubtypesParams,
  TypeHierarchySupertypesParams,
  WorkspaceSymbol,
} from "vscode-languageserver/node";
import { indexDocument as indexWorkspaceDocument, getIndex as getWorkspaceIndex, SK } from "./indexer.js";
import {
  resolveSourceSymbol,
  resolveAliasType,
  sourceIndex,
  sourceTokenAt,
  visibleBindingsAt,
  type SourceIndex,
  type SourceSymbol,
} from "./sourceSymbols.js";
import { importedCompletionModel, readModuleExports, type CompletionEnvironment, type ImportedCompletionSymbol, type ImportedModuleAlias } from "./moduleResolver.js";
import type { CompilerSemanticQuery, CompilerSemanticSnapshot, CompilerSemanticSymbol } from "./compilerSemantic.js";

/* -------------------------- Shared lexical mask --------------------------- */

export function buildCodeMask(text: string): Uint8Array {
  return scanLexical(text).mask;
}

function isIdentChar(ch: number): boolean {
  return (ch >= 48 && ch <= 57) || // 0-9
         (ch >= 65 && ch <= 90) || // A-Z
         (ch >= 97 && ch <= 122) || // a-z
         ch === 95; // _
}

function isPathChar(ch: number): boolean {
  return isIdentChar(ch) || ch === 0x2f /* / */ || ch === 0x2e /* . */ || ch === 0x3a /* : */ || ch === 0x2d /* - */;
}

function wordAt(doc: TextDocument, pos: Position): string | null {
  const text = doc.getText();
  const off = doc.offsetAt(pos);
  let s = off, e = off;
  while (s > 0 && isIdentChar(text.charCodeAt(s - 1))) s--;
  while (e < text.length && isIdentChar(text.charCodeAt(e))) e++;
  return e > s ? text.slice(s, e) : null;
}

function tokenAt(doc: TextDocument, pos: Position): string | null {
  const text = doc.getText();
  const off = doc.offsetAt(pos);
  let s = off, e = off;
  while (s > 0 && isPathChar(text.charCodeAt(s - 1))) s--;
  while (e < text.length && isPathChar(text.charCodeAt(e))) e++;
  return e > s ? text.slice(s, e) : null;
}

function escapeRx(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function dedupeBy<T>(arr: T[], keyFn: (t: T) => string): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const v of arr) {
    const k = keyFn(v);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(v);
  }
  return out;
}

function isValidIdent(s: string): boolean { return /^[A-Za-z_]\w*$/.test(s); }

/* --------------------------------- API doc --------------------------------- */

export function documentSymbols(doc: TextDocument): DocumentSymbol[] {
  return sourceIndex(doc).outline;
}

export function symbolOutline(doc: TextDocument): DocumentSymbol[] {
  return documentSymbols(doc);
}

/* --------------------------- Définitions / refs ---------------------------- */

export function definitionAtPosition(doc: TextDocument, pos: Position, uri: string): Location[] {
  void uri;
  const resolved = resolveSourceSymbol(doc, pos)?.symbol;
  return resolved ? [resolved.location] : [];
}

export function referencesAtPosition(doc: TextDocument, pos: Position, uri: string): Location[] {
  const tok = tokenAt(doc, pos) ?? wordAt(doc, pos);
  if (!tok) return [];
  const pathLike = /[./:-]/.test(tok);
  const text = doc.getText();
  const mask = buildCodeMask(text);
  const out: Location[] = [];

  const re = pathLike
    ? new RegExp(`(?<![A-Za-z0-9_./:-])${escapeRx(tok)}(?![A-Za-z0-9_./:-])`, "g")
    : new RegExp(`(?<![A-Za-z0-9_])${escapeRx(tok)}(?![A-Za-z0-9_])`, "g");
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const idx = m.index ?? 0;
    if (!mask[idx]) { if (m[0].length === 0) re.lastIndex++; continue; }
    const start = doc.positionAt(idx);
    const end = doc.positionAt(idx + m[0].length);
    out.push(Location.create(uri, Range.create(start, end)));
    if (m[0].length === 0) re.lastIndex++;
  }
  return out;
}

export interface NavigationOutcome {
  locations: Location[];
  unavailableReason?: string;
}

export async function definitionAtPositionWithImports(
  doc: TextDocument,
  pos: Position,
  environment: CompletionEnvironment,
): Promise<NavigationOutcome> {
  const resolved = resolveSourceSymbol(doc, pos)?.symbol;
  if (resolved?.role === "procedure" && resolved.traitOwner) {
    const index = sourceIndex(doc);
    const span = sourceTokenAt(doc, pos);
    const prefix = maskNonCode(doc.getText().slice(0, span?.start ?? doc.offsetAt(pos)));
    const receiver = /([A-Za-z_]\w*)\s*\.\s*$/.exec(prefix)?.[1];
    const receiverType = receiver ? visibleBindingsAt(index.symbols, receiver, doc.offsetAt(pos))[0]?.type?.match(/[A-Za-z_]\w*/)?.[0] : undefined;
    const owner = receiverType ? resolveAliasType(index.model.types, receiverType) : undefined;
    const activeProcedure = index.model.procedures.find((procedure) => procedure.bodyStart !== undefined && procedure.bodyStart <= doc.offsetAt(pos) && (procedure.bodyEnd ?? doc.getText().length) >= doc.offsetAt(pos));
    const isGenericReceiver = Boolean(receiverType && activeProcedure?.generics.includes(receiverType));
    if (owner && !isGenericReceiver) {
      const implementation = index.model.procedures.find((procedure) => procedure.name === resolved.name && procedure.implementedTrait === resolved.traitOwner && procedure.ownerType === owner);
      const implementationSymbol = implementation ? index.symbols.find((symbol) => symbol.role === "procedure" && symbol.nameStart === implementation.nameStart) : undefined;
      if (implementationSymbol) return { locations: [implementationSymbol.location] };
    }
  }
  const local = definitionAtPosition(doc, pos, doc.uri);
  if (local.length > 0) return { locations: local };
  const span = sourceTokenAt(doc, pos);
  if (!span) return { locations: [], unavailableReason: "Aucun nom Vitte sous le curseur." };
  const imports = await importedCompletionModel(doc, environment);
  const source = doc.getText();
  const prefix = maskNonCode(source.slice(0, span.start));
  const memberPrefix = /([A-Za-z_]\w*)\s*\.\s*$/.exec(prefix);
  if (memberPrefix?.[1]) {
    const sourceModel = sourceIndex(doc);
    const receiver = visibleBindingsAt(sourceModel.symbols, memberPrefix[1], span.start)[0];
    const receiverType = receiver?.type?.match(/[A-Za-z_]\w*/)?.[0];
    const importedType = only(imports.symbols.filter((symbol) => symbol.name === receiverType && symbol.type));
    const memberLocation = importedType?.memberLocations?.[span.name];
    if (memberLocation) return { locations: [memberLocation] };
  }
  const qualifiedPrefix = /([A-Za-z_]\w*)\s*::\s*$/.exec(prefix);
  if (qualifiedPrefix?.[1]) {
    const importedType = only(imports.symbols.filter((symbol) => symbol.name === qualifiedPrefix[1] && symbol.type));
    const memberLocation = importedType?.memberLocations?.[span.name];
    if (memberLocation) return { locations: [memberLocation] };
  }
  const matchingImports = imports.symbols.filter((symbol) => symbol.name === span.name);
  const imported = only(matchingImports);
  if (imported?.location) return { locations: [imported.location] };
  if (matchingImports.length > 1) return { locations: [], unavailableReason: `Plusieurs imports portent le nom « ${span.name} »; la cible reste ambiguë.` };
  const matchingModules = imports.modules.filter((module) => module.alias === span.name);
  const moduleAlias = only(matchingModules);
  if (moduleAlias?.uri) return { locations: [emptyModuleLocation(moduleAlias.uri)] };
  if (matchingModules.length > 1) return { locations: [], unavailableReason: `Plusieurs modules portent l’alias « ${span.name} »; la cible reste ambiguë.` };
  const modulePath = importedModulePathAt(doc, span.start, imports.modules);
  if (modulePath) {
    const exported = await readModuleExports(modulePath, doc.uri, environment);
    if (span.name === modulePath.split(/::|\//).pop() && exported.moduleUri) return { locations: [emptyModuleLocation(exported.moduleUri)] };
    const target = only(exported.symbols.filter((symbol) => symbol.name === span.name || symbol.originalName === span.name));
    if (target?.location) return { locations: [target.location] };
  }
  return { locations: [], unavailableReason: `La déclaration de « ${span.name} » n’est pas résolue dans ce fichier ni dans ses imports explicites.` };
}

export async function declarationAtPositionWithImports(
  doc: TextDocument,
  pos: Position,
  environment: CompletionEnvironment,
): Promise<NavigationOutcome> {
  // The current compiler has no separate editor declaration query; use the
  // source declaration resolved by the language server index.
  return definitionAtPositionWithImports(doc, pos, environment);
}

export async function typeDefinitionAtPositionWithImports(
  doc: TextDocument,
  pos: Position,
  environment: CompletionEnvironment,
): Promise<NavigationOutcome> {
  const resolved = resolveSourceSymbol(doc, pos);
  const typeIndex = sourceIndex(doc);
  if (!resolved?.symbol) {
    const imports = await importedCompletionModel(doc, environment);
    const importedType = only(imports.symbols.filter((candidate) => candidate.name === resolved?.token && candidate.type));
    if (!importedType?.type) return { locations: [], unavailableReason: "Le type du symbole n’est pas résolu par le frontend actif." };
    const aliasName = importedType.type.aliasTarget ? /[A-Za-z_]\w*/.exec(importedType.type.aliasTarget)?.[0] : undefined;
    const moduleExports = aliasName
      ? await readModuleExports(importedType.modulePath, doc.uri, environment)
      : undefined;
    const target = aliasName
      ? only([...(moduleExports?.symbols ?? []), ...imports.symbols].filter((candidate) => candidate.name === aliasName && candidate.type))
      : undefined;
    if (target?.location) return { locations: [target.location] };
    if (importedType.location) return { locations: [importedType.location] };
    return { locations: [], unavailableReason: `La définition du type « ${resolved?.token ?? "?"} » n’est pas résolue dans les imports explicites.` };
  }
  const symbol = resolved.symbol;
  let targetName = symbol.role === "type" ? symbol.aliasTarget ?? symbol.name : symbol.type;
  if (!targetName) {
    const procedure = typeIndex.model.procedures.find((candidate) => candidate.nameStart === symbol.nameStart);
    targetName = procedure?.returnType;
  }
  const name = targetName ? /[A-Za-z_]\w*/.exec(targetName)?.[0] : undefined;
  if (!name) return { locations: [], unavailableReason: `Aucune définition de type n’est connue pour « ${symbol.name} ».` };
  const local = typeIndex.symbols.find((candidate) => candidate.role === "type" && candidate.name === name);
  if (local) {
    let actual = local;
    const seen = new Set<string>();
    while (actual.aliasTarget && !seen.has(actual.name)) {
      seen.add(actual.name);
      const aliasName = /[A-Za-z_]\w*/.exec(actual.aliasTarget)?.[0];
      const next = typeIndex.symbols.find((candidate) => candidate.role === "type" && candidate.name === aliasName);
      if (!next) break;
      actual = next;
    }
    return { locations: [actual.location] };
  }
  const imports = await importedCompletionModel(doc, environment);
  const imported = only(imports.symbols.filter((candidate) => candidate.name === name && candidate.type));
  if (imported?.type?.aliasTarget) {
    const targetName = /[A-Za-z_]\w*/.exec(imported.type.aliasTarget)?.[0];
    const target = imports.symbols.find((candidate) => candidate.name === targetName && candidate.type);
    if (target?.location) return { locations: [target.location] };
  }
  if (imported?.location) return { locations: [imported.location] };
  return { locations: [], unavailableReason: `La définition du type « ${name} » n’est pas résolue dans le fichier ou ses imports explicites.` };
}

export async function implementationAtPositionWithImports(
  doc: TextDocument,
  pos: Position,
  environment: CompletionEnvironment,
  workspaceDocs: readonly { uri: string; doc: TextDocument }[] = [],
): Promise<NavigationOutcome> {
  const resolved = resolveSourceSymbol(doc, pos);
  const imports = await importedCompletionModel(doc, environment);
  const selected = resolved?.symbol;
  const importedType = !selected ? only(imports.symbols.filter((symbol) =>
    symbol.type?.kind === "trait" && (symbol.name === resolved?.token || symbol.type.methods.some((method) => method.name === resolved?.token)))) : undefined;
  const traitName = selected?.role === "type" && typeIsTrait(sourceIndex(doc), selected.name)
    ? selected.name
    : selected?.traitOwner ?? importedType?.type?.name;
  if (!traitName) return { locations: [], unavailableReason: `Aucune relation d’implémentation validée pour « ${selected?.name ?? resolved?.token ?? "ce symbole"} ».` };
  const methodName = selected?.role === "procedure" ? selected.name
    : importedType?.type?.methods.some((method) => method.name === resolved?.token) ? resolved?.token
      : undefined;
  const locations = new Map<string, Location>();
  for (const candidateDoc of [doc, ...workspaceDocs.filter((candidate) => candidate.uri !== doc.uri).map((candidate) => candidate.doc)]) {
    const index = sourceIndex(candidateDoc);
    for (const symbol of index.symbols) {
      if (symbol.role !== "procedure" || symbol.implementedTrait !== traitName || (methodName && symbol.name !== methodName)) continue;
      locations.set(locationKey(symbol.location), symbol.location);
    }
  }
  for (const symbol of imports.symbols) {
    const procedure = symbol.procedure;
    if (!procedure?.implementedTrait || procedure.implementedTrait !== traitName || (methodName && procedure.name !== methodName) || !symbol.location) continue;
    locations.set(locationKey(symbol.location), symbol.location);
  }
  if (importedType) {
    const exports = await readModuleExports(importedType.modulePath, doc.uri, environment);
    for (const symbol of exports.symbols) {
      const procedure = symbol.procedure;
      if (!procedure?.implementedTrait || procedure.implementedTrait !== traitName || !symbol.location) continue;
      locations.set(locationKey(symbol.location), symbol.location);
    }
  }
  if (locations.size === 0) return { locations: [], unavailableReason: `Aucune implémentation source visible de « ${traitName} » n’a été trouvée.` };
  return { locations: Array.from(locations.values()) };
}

export async function referencesAtPositionWithWorkspace(
  doc: TextDocument,
  pos: Position,
  environment: CompletionEnvironment,
  workspaceDocs: readonly { uri: string; doc: TextDocument }[],
  includeDeclaration = true,
): Promise<NavigationOutcome> {
  const resolved = resolveSourceSymbol(doc, pos);
  if (!resolved?.token) return { locations: [], unavailableReason: "Aucun nom Vitte sous le curseur." };
  const originImports = await importedCompletionModel(doc, environment);
  let localTarget = resolved.symbol;
  const matchingImportedTargets = localTarget ? [] : originImports.symbols.filter((symbol) => symbol.name === resolved.token && symbol.location);
  let importedTarget = only(matchingImportedTargets);
  if (!localTarget && matchingImportedTargets.length > 1) return { locations: [], unavailableReason: `Plusieurs imports portent le nom « ${resolved.token} »; les références ne sont pas résolues.` };
  let memberOwner: string | undefined;
  if (!localTarget && !importedTarget) {
    const prefix = maskNonCode(doc.getText().slice(0, doc.offsetAt(pos)));
    const receiverName = /([A-Za-z_]\w*)\s*\.\s*$/.exec(prefix)?.[1];
    const receiver = receiverName ? visibleBindingsAt(sourceIndex(doc).symbols, receiverName, doc.offsetAt(pos))[0] : undefined;
    const receiverType = receiver?.type?.match(/[A-Za-z_]\w*/)?.[0];
    importedTarget = only(originImports.symbols.filter((symbol) => symbol.name === receiverType
      && (Boolean(symbol.type?.fields.some((field) => field.name === resolved.token))
        || Boolean(symbol.type?.variants.some((variant) => variant.name === resolved.token)))));
    memberOwner = importedTarget?.type?.name;
    if (importedTarget?.memberLocations?.[resolved.token]) {
      const memberLocation = importedTarget.memberLocations[resolved.token];
      localTarget = {
        name: resolved.token,
        role: importedTarget.type?.variants.some((variant) => variant.name === resolved.token) ? "variant" : "field",
        ownerType: memberOwner,
        isPublic: importedTarget.type?.isPublic,
        location: memberLocation,
      } as SourceSymbol;
    }
  }
  if (!localTarget && !importedTarget?.location) return { locations: [], unavailableReason: "La référence n’est pas reliée à une déclaration connue." };
  const targetLocation = localTarget?.location ?? importedTarget?.location;
  if (!targetLocation) return { locations: [], unavailableReason: "La déclaration source de cette référence est indisponible." };
  const targetName = localTarget?.name ?? importedTarget?.originalName ?? resolved.token;
  const targetRole = localTarget?.role ?? (importedTarget?.type ? "type" : importedTarget?.procedure ? "procedure" : "binding");
  const targetPublic = localTarget?.isPublic ?? Boolean(importedTarget);
  const targetOwner = localTarget?.ownerType ?? memberOwner;
  const localScope = targetRole === "binding" || targetRole === "parameter" || ((targetRole === "field" || targetRole === "variant") && !targetPublic);
  const documents = [doc, ...workspaceDocs.filter((candidate) => candidate.uri !== doc.uri).map((candidate) => candidate.doc)];
  const locations: Location[] = [];
  if (includeDeclaration) locations.push(targetLocation);
  for (const candidateDoc of documents) {
    if (localScope && candidateDoc.uri !== doc.uri) continue;
    if (candidateDoc.uri !== doc.uri && !targetPublic) continue;
    const code = maskNonCode(candidateDoc.getText());
    let searchableNames: string[] = [];
    let importModel: Awaited<ReturnType<typeof importedCompletionModel>> | undefined;
    if (candidateDoc.uri === targetLocation.uri) searchableNames = [targetName];
    else if (candidateDoc.uri === doc.uri) searchableNames = [resolved.token];
    else {
      importModel = await importedCompletionModel(candidateDoc, environment);
      searchableNames = importModel.symbols
        .filter((symbol) => symbol.uri === targetLocation.uri && symbol.originalName === targetName)
        .map((symbol) => symbol.name);
      if (targetOwner && (targetRole === "field" || targetRole === "variant")) {
        const importsOwner = importModel.symbols.some((symbol) => symbol.uri === targetLocation.uri && symbol.type?.name === targetOwner
          && Boolean(symbol.memberLocations?.[targetName]));
        if (importsOwner) searchableNames.push(targetName);
      }
    }
    if (candidateDoc.uri === doc.uri && importedTarget) importModel = originImports;
    for (const name of new Set(searchableNames)) {
      const pattern = new RegExp(`(?<![A-Za-z0-9_])${escapeRx(name)}(?![A-Za-z0-9_])`, "g");
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(code))) {
        const start = match.index;
        const occurrenceSymbol = resolveSourceSymbol(candidateDoc, candidateDoc.positionAt(start))?.symbol;
        if (candidateDoc.uri === targetLocation.uri) {
          if (!occurrenceSymbol || locationKey(occurrenceSymbol.location) !== locationKey(targetLocation)) continue;
        } else {
          if (occurrenceSymbol) continue;
          if (!importModel?.symbols.some((symbol) => symbol.uri === targetLocation.uri && (symbol.name === name || symbol.type?.name === targetOwner))) continue;
        }
        const range = Range.create(candidateDoc.positionAt(start), candidateDoc.positionAt(start + name.length));
        if (!includeDeclaration && candidateDoc.uri === targetLocation.uri && range.start.line === targetLocation.range.start.line && range.start.character === targetLocation.range.start.character) continue;
        locations.push(Location.create(candidateDoc.uri, range));
      }
    }
  }
  return { locations: dedupeBy(locations, (location) => locationKey(location)) };
}

function importedModulePathAt(doc: TextDocument, offset: number, aliases: readonly { alias: string; modulePath: string }[]): string | undefined {
  const code = maskNonCode(doc.getText());
  const lineStart = code.lastIndexOf("\n", offset) + 1;
  const line = code.slice(lineStart, offset);
  const importMatch = /\b(?:use|pull)\s+([A-Za-z_]\w*(?:(?:::|\/)[A-Za-z_]\w*)*)/.exec(line);
  if (importMatch?.[1]) return importMatch[1];
  const qualified = /([A-Za-z_]\w*(?:::[A-Za-z_]\w*)*)::$/.exec(line);
  if (!qualified?.[1]) return undefined;
  const path = qualified[1];
  const alias = aliases.find((candidate) => candidate.alias === path || path.startsWith(candidate.alias + "::"));
  return alias ? alias.modulePath + path.slice(alias.alias.length) : path;
}

function emptyModuleLocation(uri: string): Location {
  return Location.create(uri, Range.create(Position.create(0, 0), Position.create(0, 0)));
}

function typeIsTrait(index: SourceIndex, name: string): boolean {
  return index.model.types.some((type) => type.name === name && type.kind === "trait");
}

function locationKey(location: Location): string {
  return `${location.uri}:${location.range.start.line}:${location.range.start.character}:${location.range.end.line}:${location.range.end.character}`;
}

function only<T>(items: readonly T[]): T | undefined {
  return items.length === 1 ? items[0] : undefined;
}

/* --------------------------------- Rename ---------------------------------- */

export type RenameTarget =
  | { kind: "source"; name: string; range: Range; symbol: SourceSymbol }
  | { kind: "imported-symbol"; name: string; range: Range; symbol: ImportedCompletionSymbol }
  | { kind: "import-alias"; name: string; range: Range; symbol: ImportedCompletionSymbol }
  | { kind: "compiler-field"; name: string; range: Range; symbol: CompilerSemanticSymbol }
  | { kind: "module-alias"; name: string; range: Range; module: ImportedModuleAlias };

export interface RenameTargetOutcome {
  target?: RenameTarget;
  unavailableReason?: string;
}

export async function resolveRenameTarget(
  doc: TextDocument,
  pos: Position,
  environment: CompletionEnvironment,
  semanticQuery?: CompilerSemanticQuery,
): Promise<RenameTargetOutcome> {
  const span = sourceTokenAt(doc, pos);
  if (!span) return { unavailableReason: "Placez le curseur sur un identifiant Vitte dans du code." };
  const range = Range.create(doc.positionAt(span.start), doc.positionAt(span.end));
  if (semanticQuery?.symbol?.kind === "field"
    && semanticQuery.symbol.name === span.name
    && semanticQuery.symbol.location?.path) {
    return {
      target: {
        kind: "compiler-field",
        name: span.name,
        range,
        symbol: semanticQuery.symbol,
      },
    };
  }
  if (semanticQuery?.symbol?.name === span.name && semanticQuery.symbol.location?.path) {
    const rawPath = semanticQuery.symbol.location.path;
    let sameDocument = false;
    try {
      const sourcePath = path.isAbsolute(rawPath)
        ? rawPath
        : path.resolve(environment.projectRoot ?? process.cwd(), rawPath);
      sameDocument = pathToFileURL(sourcePath).toString() === doc.uri;
    } catch {
      sameDocument = false;
    }
    if (sameDocument) {
      const location = semanticQuery.symbol.location;
      const declarationRange = compilerPositionToRange(doc, location.line,
        location.character, span.name.length);
      const compilerResolved = declarationRange
        ? sourceIndex(doc).symbols.find((candidate) => candidate.name === span.name
          && candidate.selectionRange.start.line === declarationRange.start.line
          && candidate.selectionRange.start.character === declarationRange.start.character)
        : undefined;
      if (compilerResolved && ["procedure", "type", "binding", "global", "parameter", "field", "variant"].includes(compilerResolved.role)) {
        return { target: { kind: "source", name: span.name, range, symbol: compilerResolved } };
      }
    }
  }
  const resolved = resolveSourceSymbol(doc, pos);
  if (resolved?.symbol) {
    const symbol = resolved.symbol;
    if (symbol.role === "field") {
      return {
        unavailableReason: "Le renommage d’un champ requiert une identité et des références vérifiées par le compilateur; cette information n’est pas disponible pour la toolchain sélectionnée.",
      };
    }
    if (["procedure", "type", "binding", "global", "parameter", "variant"].includes(symbol.role)) {
      return { target: { kind: "source", name: span.name, range, symbol } };
    }
    if (symbol.role === "module") {
      return { unavailableReason: "Les chemins de module sont modifiés par le renommage du fichier uniquement lorsque leur mapping de projet est unique." };
    }
    return { unavailableReason: `La déclaration « ${span.name} » n’est pas une cible renommable.` };
  }

  const imports = await importedCompletionModel(doc, environment);
  const matchingSymbols = imports.symbols.filter((symbol) => symbol.name === span.name && symbol.location);
  if (matchingSymbols.length > 1) return { unavailableReason: `Plusieurs imports portent le nom « ${span.name} »; choisissez une déclaration non ambiguë.` };
  const imported = matchingSymbols[0];
  const importedDeclaration = imports.symbols.filter((symbol) => symbol.originalName === span.name && symbol.name !== span.name && symbol.location);
  if (!imported && importedDeclaration.length === 1) {
    const symbol = importedDeclaration[0];
    if (!symbol) return { unavailableReason: `L’import « ${span.name} » ne peut pas être résolu.` };
    return { target: { kind: "imported-symbol", name: span.name, range, symbol } };
  }
  if (!imported && importedDeclaration.length > 1) {
    return { unavailableReason: `Plusieurs imports aliasés déclarent le nom source « ${span.name} »; le renommage est ambigu.` };
  }
  if (imported) {
    return {
      target: {
        kind: imported.name === imported.originalName ? "imported-symbol" : "import-alias",
        name: span.name,
        range,
        symbol: imported,
      },
    };
  }
  const matchingModules = imports.modules.filter((module) => module.alias === span.name);
  if (matchingModules.length > 1) return { unavailableReason: `Plusieurs modules utilisent l’alias « ${span.name} ».` };
  const module = matchingModules[0];
  if (module) return { target: { kind: "module-alias", name: span.name, range, module } };
  return { unavailableReason: `« ${span.name} » n’est pas relié à une déclaration renommable; mots-clés, builtins et cibles non résolues sont exclus.` };
}

export async function renameReferencesForTarget(
  doc: TextDocument,
  pos: Position,
  target: RenameTarget,
  environment: CompletionEnvironment,
  workspaceDocs: readonly { uri: string; doc: TextDocument }[],
  compilerLocations: readonly Location[] = [],
): Promise<NavigationOutcome> {
  if (target.kind === "import-alias") return importedAliasReferences(doc, target, environment);
  if (target.kind === "module-alias") return moduleAliasReferences(doc, target);

  if (target.kind === "compiler-field") {
    if (compilerLocations.length === 0) {
      return {
        locations: [],
        unavailableReason: "Le compilateur n’a fourni aucune référence vérifiée pour ce champ; le renommage est refusé pour éviter de modifier des champs homonymes.",
      };
    }
    return { locations: dedupeBy([...compilerLocations], (location) => locationKey(location)) };
  }

  let references: NavigationOutcome;
  if (target.kind === "imported-symbol") {
    const sourceDoc = workspaceDocs.find((candidate) => candidate.uri === target.symbol.uri)?.doc;
    const sourceLocation = target.symbol.location;
    if (!sourceDoc || !sourceLocation) return { locations: [], unavailableReason: "La déclaration importée n’est pas incluse dans le scan vérifié du workspace." };
    references = await referencesAtPositionWithWorkspace(
      sourceDoc,
      sourceLocation.range.start,
      environment,
      workspaceDocs,
      true,
    );
  } else {
    references = await referencesAtPositionWithWorkspace(doc, pos, environment, workspaceDocs, true);
  }
  if (references.unavailableReason) return references;
  const resolvedLocations = new Map(references.locations.map((location) => [locationKey(location), location]));
  for (const location of compilerLocations) resolvedLocations.set(locationKey(location), location);
  references = { locations: Array.from(resolvedLocations.values()) };
  if (target.kind !== "imported-symbol" && !(target.kind === "source" && target.symbol.isPublic)) return references;

  const sourceUri = target.symbol.location?.uri;
  if (!sourceUri) return { locations: [], unavailableReason: "La déclaration importée ne possède pas de position source." };
  const originalName = target.kind === "source" ? target.symbol.name : target.symbol.originalName;
  const locations = new Map(references.locations.map((location) => [locationKey(location), location]));
  for (const { uri, doc: candidateDoc } of workspaceDocs) {
    const importModel = await importedCompletionModel(candidateDoc, environment);
    const aliases = importModel.symbols.filter((symbol) => symbol.uri === sourceUri
      && symbol.originalName === originalName && symbol.name !== symbol.originalName);
    for (const alias of aliases) {
      const sameAliasOtherTargets = importModel.symbols.filter((symbol) => symbol.name === alias.name && symbol.uri !== sourceUri);
      if (sameAliasOtherTargets.length > 0) {
        return { locations: [], unavailableReason: `L’alias « ${alias.name} » masque plusieurs imports dans ${uri}; le renommage est refusé.` };
      }
      for (const [key, location] of locations) {
        if (location.uri === uri && locationText(candidateDoc, location) === alias.name) locations.delete(key);
      }
      const importNameLocations = findAliasedImportNameLocations(candidateDoc, alias);
      if (importNameLocations.length !== 1) {
        return { locations: [], unavailableReason: `L’import aliasé « ${alias.originalName} as ${alias.name} » ne peut pas être relié à une position unique.` };
      }
      const location = importNameLocations[0];
      locations.set(locationKey(location), location);
    }
  }
  return { locations: Array.from(locations.values()) };
}

function compilerPositionToRange(doc: TextDocument, line: number, column: number, length: number): Range | undefined {
  if (line < 0 || column < 0 || line >= doc.lineCount) return undefined;
  const text = doc.getText().split(/\r\n|\n|\r/)[line] ?? "";
  let compilerColumn = 0;
  let character = 0;
  for (const scalar of text) {
    if (compilerColumn >= column) break;
    compilerColumn += scalar === "\t" ? 8 - (compilerColumn % 8) : 1;
    character += scalar.length;
  }
  if (compilerColumn !== column) return undefined;
  return Range.create(Position.create(line, character), Position.create(line, character + length));
}

export function validateRenameName(newName: string): string | undefined {
  if (!isValidIdent(newName)) return "Le nouveau nom doit être un identifiant Vitte valide.";
  if (RESERVED_WORDS.has(newName)) return `« ${newName} » est un mot réservé et ne peut pas être un nom de déclaration.`;
  return undefined;
}

export function validateRenameLocations(
  oldName: string,
  newName: string,
  locations: readonly Location[],
  docs: readonly { uri: string; doc: TextDocument }[],
): string | undefined {
  const byUri = new Map(docs.map((entry) => [entry.uri, entry.doc]));
  const edited = new Map<string, Set<number>>();
  for (const location of locations) {
    const doc = byUri.get(location.uri);
    if (!doc || locationText(doc, location).length === 0) return "Une position de renommage ne correspond plus à un buffer disponible.";
    const start = doc.offsetAt(location.range.start);
    if (locationText(doc, location) !== oldName) {
      return "Le contenu du buffer a changé depuis la résolution du symbole; relancez le renommage.";
    }
    const starts = edited.get(location.uri) ?? new Set<number>();
    starts.add(start);
    edited.set(location.uri, starts);
  }
  for (const [uri, starts] of edited) {
    const doc = byUri.get(uri);
    if (!doc) continue;
    const code = maskNonCode(doc.getText());
    const pattern = new RegExp(`(?<![A-Za-z0-9_])${escapeRx(newName)}(?![A-Za-z0-9_])`, "g");
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(code))) {
      if (!starts.has(match.index)) return `« ${newName} » existe déjà dans ${uri}; un conflit ou une capture de portée est possible.`;
    }
  }
  return undefined;
}

function importedAliasReferences(
  doc: TextDocument,
  target: Extract<RenameTarget, { kind: "import-alias" }>,
  environment: CompletionEnvironment,
): Promise<NavigationOutcome> {
  return importedAliasReferencesAsync(doc, target, environment);
}

async function importedAliasReferencesAsync(
  doc: TextDocument,
  target: Extract<RenameTarget, { kind: "import-alias" }>,
  environment: CompletionEnvironment,
): Promise<NavigationOutcome> {
  const model = await importedCompletionModel(doc, environment);
  const identities = model.symbols.filter((symbol) => symbol.name === target.name
    && symbol.uri === target.symbol.uri && symbol.originalName === target.symbol.originalName);
  if (identities.length !== 1) return { locations: [], unavailableReason: `L’alias « ${target.name} » ne correspond pas à un import unique.` };
  const code = maskNonCode(doc.getText());
  const pattern = new RegExp(`(?<![A-Za-z0-9_])${escapeRx(target.name)}(?![A-Za-z0-9_])`, "g");
  const locations: Location[] = [];
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(code))) {
    const occurrence = doc.positionAt(match.index);
    if (resolveSourceSymbol(doc, occurrence)?.symbol) continue;
    locations.push(Location.create(doc.uri, Range.create(occurrence, doc.positionAt(match.index + target.name.length))));
  }
  if (!locations.some((location) => location.range.start.line === target.range.start.line && location.range.start.character === target.range.start.character)) {
    return { locations: [], unavailableReason: `Aucune référence fiable à l’alias « ${target.name} » n’a été trouvée.` };
  }
  return { locations: dedupeBy(locations, locationKey) };
}

function moduleAliasReferences(doc: TextDocument, target: Extract<RenameTarget, { kind: "module-alias" }>): NavigationOutcome {
  const code = maskNonCode(doc.getText());
  const locations = new Map<string, Location>();
  const declaration = /\b(?:use|pull)\s+([A-Za-z_]\w*(?:(?:::|\/)[A-Za-z_]\w*)*)\s+as\s+([A-Za-z_]\w*)/g;
  let match: RegExpExecArray | null;
  while ((match = declaration.exec(code))) {
    if (match[1] !== target.module.modulePath || match[2] !== target.name) continue;
    const start = match.index + match[0].lastIndexOf(target.name);
    const location = Location.create(doc.uri, Range.create(doc.positionAt(start), doc.positionAt(start + target.name.length)));
    locations.set(locationKey(location), location);
  }
  const pattern = new RegExp(`(?<![A-Za-z0-9_])${escapeRx(target.name)}(?![A-Za-z0-9_])`, "g");
  while ((match = pattern.exec(code))) {
    const start = match.index;
    if (resolveSourceSymbol(doc, doc.positionAt(start))?.symbol) continue;
    let after = start + target.name.length;
    while (/\s/.test(code[after] ?? "")) after++;
    if (!code.startsWith("::", after) && code[after] !== ".") continue;
    const location = Location.create(doc.uri, Range.create(doc.positionAt(start), doc.positionAt(start + target.name.length)));
    locations.set(locationKey(location), location);
  }
  return locations.size > 0
    ? { locations: Array.from(locations.values()) }
    : { locations: [], unavailableReason: `Aucune utilisation fiable de l’alias de module « ${target.name} » n’a été trouvée.` };
}

function findAliasedImportNameLocations(doc: TextDocument, imported: ImportedCompletionSymbol): Location[] {
  const code = maskNonCode(doc.getText());
  const use = /\buse\s+([A-Za-z_]\w*(?:(?:::|\/)[A-Za-z_]\w*)*)/g;
  const expectedPath = imported.modulePath.replace(/\//g, "::");
  const aliasPattern = new RegExp(`(?<![A-Za-z0-9_])${escapeRx(imported.originalName)}(?![A-Za-z0-9_])\\s+as\\s+${escapeRx(imported.name)}(?![A-Za-z0-9_])`, "g");
  const locations: Location[] = [];
  let match: RegExpExecArray | null;
  while ((match = use.exec(code))) {
    if ((match[1] ?? "").replace(/\//g, "::") !== expectedPath) continue;
    const semicolon = code.indexOf(";", use.lastIndex);
    if (semicolon < 0) continue;
    const suffixStart = use.lastIndex;
    const suffix = code.slice(suffixStart, semicolon);
    let aliasMatch: RegExpExecArray | null;
    while ((aliasMatch = aliasPattern.exec(suffix))) {
      const start = suffixStart + aliasMatch.index;
      locations.push(Location.create(doc.uri, Range.create(doc.positionAt(start), doc.positionAt(start + imported.originalName.length))));
    }
    aliasPattern.lastIndex = 0;
    use.lastIndex = semicolon + 1;
  }
  return dedupeBy(locations, locationKey);
}

function locationText(doc: TextDocument, location: Location): string {
  return doc.getText(location.range);
}

export function tokenAtPosition(doc: TextDocument, pos: Position): string | null {
  return tokenAt(doc, pos) ?? wordAt(doc, pos);
}

/* --------------------------- Call/Type hierarchy --------------------------- */

function fullRangeForLine(doc: TextDocument, line: number): Range {
  const start = Position.create(line, 0);
  const end = Position.create(line, Number.MAX_SAFE_INTEGER);
  const text = doc.getText(Range.create(start, end));
  return Range.create(start, Position.create(line, text.length));
}

interface LocalProcedure {
  name: string;
  startLine: number;
  endLine: number;
  nameStart: number;
}

function localProcedures(doc: TextDocument): LocalProcedure[] {
  const text = doc.getText();
  const mask = buildCodeMask(text);
  const lines = text.split(/\r\n|\r|\n/);
  const procedures: LocalProcedure[] = [];
  for (let line = 0; line < lines.length; line++) {
    const sourceLine = lines[line] ?? "";
    const match = /^\s*(?:proc|entry)\s+([A-Za-z_]\w*)\b/.exec(sourceLine);
    if (!match?.[1]) continue;
    const nameStart = doc.offsetAt(Position.create(line, match[0].lastIndexOf(match[1])));
    if (!mask[nameStart]) continue;
    const previous = procedures[procedures.length - 1];
    if (previous) previous.endLine = line - 1;
    procedures.push({ name: match[1], startLine: line, endLine: lines.length - 1, nameStart });
  }
  return procedures;
}

function callItem(doc: TextDocument, procedure: LocalProcedure, uri: string): CallHierarchyItem {
  const start = doc.positionAt(procedure.nameStart);
  const endText = doc.getText().split(/\r\n|\r|\n/)[procedure.endLine] ?? "";
  return {
    name: procedure.name,
    kind: SymbolKind.Function,
    uri,
    range: Range.create(Position.create(procedure.startLine, 0), Position.create(procedure.endLine, endText.length)),
    selectionRange: Range.create(start, Position.create(start.line, start.character + procedure.name.length)),
  };
}

function findCallSites(doc: TextDocument, name: string, procedures: LocalProcedure[]): Range[] {
  const text = doc.getText();
  const mask = buildCodeMask(text);
  const rx = new RegExp(`(?<![A-Za-z0-9_])${escapeRx(name)}\\s*\\(`, "g");
  const declarations = new Set(procedures.map((procedure) => procedure.nameStart));
  const out: Range[] = [];
  let match: RegExpExecArray | null;
  while ((match = rx.exec(text))) {
    const offset = match.index ?? 0;
    if (!mask[offset] || declarations.has(offset)) continue;
    const start = doc.positionAt(offset);
    out.push(Range.create(start, Position.create(start.line, start.character + name.length)));
  }
  return out;
}

function ownerAtLine(procedures: LocalProcedure[], line: number): LocalProcedure | undefined {
  return procedures.find((procedure) => line > procedure.startLine && line <= procedure.endLine);
}

export function prepareCallHierarchy(doc: TextDocument, pos: Position, uri: string): CallHierarchyItem[] {
  const name = wordAt(doc, pos);
  if (!name) return [];
  const text = doc.getText();
  const mask = buildCodeMask(text);
  let offset = doc.offsetAt(pos);
  if (offset >= text.length || !isIdentChar(text.charCodeAt(offset))) offset--;
  while (offset > 0 && isIdentChar(text.charCodeAt(offset - 1))) offset--;
  if (offset < 0 || !mask[offset]) return [];
  return localProcedures(doc)
    .filter((procedure) => procedure.name === name)
    .map((procedure) => callItem(doc, procedure, uri));
}

export function prepareCompilerCallHierarchy(
  doc: TextDocument,
  pos: Position,
  uri: string,
  snapshot: CompilerSemanticSnapshot,
  projectRoot: string | undefined,
): CallHierarchyItem[] {
  if (snapshot.schemaVersion !== 2 || !snapshot.occurrences) return [];
  const offset = doc.offsetAt(pos);
  const occurrence = snapshot.occurrences.find((candidate) => {
    if (!candidate.location.path || !sameCompilerPath(doc.uri, candidate.location.path, projectRoot)) return false;
    const start = compilerOffset(doc, candidate.location.line, candidate.location.character);
    return start !== undefined && offset >= start && offset <= start + candidate.name.length;
  });
  if (!occurrence?.stableId) return [];
  const symbol = snapshot.symbols.find((candidate) => candidate.stableId === occurrence.stableId && candidate.functionId);
  if (!symbol?.functionId) return [];
  const item = compilerCallItem(symbol, uri, projectRoot, doc);
  return item ? [item] : [];
}

export function compilerCallHierarchyIncoming(
  doc: TextDocument,
  item: CallHierarchyItem,
  snapshot: CompilerSemanticSnapshot,
  projectRoot: string | undefined,
): CallHierarchyIncomingCall[] {
  const functionId = compilerCallItemFunctionId(item);
  if (!functionId || snapshot.schemaVersion !== 2 || !snapshot.calls) return [];
  const byCaller = new Map<string, { from: CallHierarchyItem; fromRanges: Range[] }>();
  for (const edge of snapshot.calls) {
    if (edge.calleeId !== functionId) continue;
    const symbol = snapshot.symbols.find((candidate) => candidate.functionId === edge.callerId);
    if (!symbol) continue;
    const from = compilerCallItem(symbol, item.uri, projectRoot, doc);
    if (!from) continue;
    let group = byCaller.get(edge.callerId);
    if (!group) {
      group = { from, fromRanges: [] };
      byCaller.set(edge.callerId, group);
    }
    const range = compilerCallRange(edge.location.path, edge.location.line, edge.location.character,
      edge.calleeName, projectRoot, doc);
    if (range) group.fromRanges.push(range);
  }
  return [...byCaller.values()].filter((group) => group.fromRanges.length > 0);
}

export function compilerCallHierarchyOutgoing(
  doc: TextDocument,
  item: CallHierarchyItem,
  snapshot: CompilerSemanticSnapshot,
  projectRoot: string | undefined,
): CallHierarchyOutgoingCall[] {
  const functionId = compilerCallItemFunctionId(item);
  if (!functionId || snapshot.schemaVersion !== 2 || !snapshot.calls) return [];
  const byCallee = new Map<string, { to: CallHierarchyItem; fromRanges: Range[] }>();
  for (const edge of snapshot.calls) {
    if (edge.callerId !== functionId) continue;
    const symbol = snapshot.symbols.find((candidate) => candidate.functionId === edge.calleeId);
    if (!symbol) continue;
    const to = compilerCallItem(symbol, item.uri, projectRoot, doc);
    if (!to) continue;
    let group = byCallee.get(edge.calleeId);
    if (!group) {
      group = { to, fromRanges: [] };
      byCallee.set(edge.calleeId, group);
    }
    const range = compilerCallRange(edge.location.path, edge.location.line, edge.location.character,
      edge.calleeName, projectRoot, doc);
    if (range) group.fromRanges.push(range);
  }
  return [...byCallee.values()].filter((group) => group.fromRanges.length > 0);
}

function compilerCallItem(
  symbol: CompilerSemanticSymbol,
  fallbackUri: string,
  projectRoot: string | undefined,
  doc: TextDocument,
): CallHierarchyItem | undefined {
  const location = symbol.location;
  if (!location || !symbol.functionId) return undefined;
  const uri = compilerPathUri(location.path, fallbackUri, projectRoot);
  const character = location.path && sameCompilerPath(doc.uri, location.path, projectRoot)
    ? lspCharacterFromCompilerColumn(doc, location.line, location.character) : location.character;
  const start = Position.create(location.line, character);
  const end = Position.create(location.line, character + symbol.name.length);
  return {
    name: symbol.name,
    kind: SymbolKind.Function,
    uri,
    range: Range.create(start, end),
    selectionRange: Range.create(start, end),
    data: { functionId: symbol.functionId, stableId: symbol.stableId ?? null, rootUri: doc.uri },
  };
}

function compilerCallItemFunctionId(item: CallHierarchyItem): string | undefined {
  const data = callHierarchyItemData(item);
  if (!data) return undefined;
  const functionId = data.functionId;
  return typeof functionId === "string" && /^function:[0-9a-f]{16}$/.test(functionId)
    ? functionId : undefined;
}

export function compilerCallHierarchyRootUri(item: CallHierarchyItem): string | undefined {
  const data = callHierarchyItemData(item);
  if (!data) return undefined;
  const rootUri = data.rootUri;
  return typeof rootUri === "string" && rootUri.length > 0 ? rootUri : undefined;
}

function callHierarchyItemData(item: CallHierarchyItem): Record<string, unknown> | undefined {
  const value = item.data as unknown;
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function compilerCallRange(
  sourcePath: string | null,
  line: number,
  character: number,
  name: string,
  projectRoot: string | undefined,
  doc: TextDocument,
): Range | undefined {
  if (!sourcePath) return undefined;
  const lspCharacter = sameCompilerPath(doc.uri, sourcePath, projectRoot)
    ? lspCharacterFromCompilerColumn(doc, line, character) : character;
  const start = Position.create(line, lspCharacter);
  return Range.create(start, Position.create(line, lspCharacter + name.length));
}

function compilerOffset(doc: TextDocument, line: number, column: number): number | undefined {
  const character = lspCharacterFromCompilerColumn(doc, line, column);
  if (line < 0 || line >= doc.lineCount) return undefined;
  return doc.offsetAt(Position.create(line, character));
}

function lspCharacterFromCompilerColumn(doc: TextDocument, lineNumber: number, targetColumn: number): number {
  const line = doc.getText().split(/\r\n|\r|\n/)[lineNumber] ?? "";
  let compilerColumn = 0;
  let utf16Character = 0;
  for (const scalar of line) {
    if (compilerColumn >= targetColumn) break;
    compilerColumn += scalar === "\t" ? 8 - (compilerColumn % 8) : 1;
    utf16Character += scalar.length;
  }
  return utf16Character;
}

function compilerPathUri(sourcePath: string | null, fallbackUri: string, projectRoot: string | undefined): string {
  if (!sourcePath) return fallbackUri;
  const absolute = path.isAbsolute(sourcePath) ? sourcePath : path.resolve(projectRoot ?? process.cwd(), sourcePath);
  return pathToFileURL(absolute).toString();
}

function sameCompilerPath(uri: string, sourcePath: string, projectRoot: string | undefined): boolean {
  try {
    const actual = path.resolve(fileURLToPath(uri));
    const candidate = path.resolve(projectRoot ?? path.dirname(actual), sourcePath);
    return process.platform === "win32" ? actual.toLowerCase() === candidate.toLowerCase() : actual === candidate;
  } catch {
    return false;
  }
}

export function callHierarchyIncoming(doc: TextDocument, item: CallHierarchyItem): CallHierarchyIncomingCall[] {
  const procedures = localProcedures(doc);
  const refs = findCallSites(doc, item.name, procedures);
  const byCaller = new Map<number, { caller: CallHierarchyItem; fromRanges: Range[] }>();
  for (const reference of refs) {
    const owner = ownerAtLine(procedures, reference.start.line);
    if (!owner) continue;
    let entry = byCaller.get(owner.nameStart);
    if (!entry) {
      entry = { caller: callItem(doc, owner, item.uri), fromRanges: [] };
      byCaller.set(owner.nameStart, entry);
    }
    entry.fromRanges.push(reference);
  }
  return Array.from(byCaller.values()).map((entry) => ({ from: entry.caller, fromRanges: entry.fromRanges }));
}

export function callHierarchyOutgoing(doc: TextDocument, item: CallHierarchyItem): CallHierarchyOutgoingCall[] {
  const procedures = localProcedures(doc);
  const owner = procedures.find((procedure) => procedure.name === item.name
    && procedure.startLine === item.selectionRange.start.line);
  if (!owner) return [];

  const callsByTarget = new Map<number, { target: LocalProcedure; fromRanges: Range[] }>();
  for (const target of procedures) {
    const fromRanges = findCallSites(doc, target.name, procedures)
      .filter((range) => range.start.line > owner.startLine && range.start.line <= owner.endLine);
    if (fromRanges.length === 0) continue;
    const existing = callsByTarget.get(target.nameStart);
    if (existing) existing.fromRanges.push(...fromRanges);
    else callsByTarget.set(target.nameStart, { target, fromRanges });
  }
  return Array.from(callsByTarget.values()).map(({ target, fromRanges }) => ({
    to: callItem(doc, target, item.uri),
    fromRanges,
  }));
}

export function prepareTypeHierarchy(doc: TextDocument, pos: Position, uri: string): TypeHierarchyItem[] {
  const name = wordAt(doc, pos);
  if (!name) return [];
  const text = doc.getText();
  const rx = new RegExp(`\\b(?:type|form|trait|pick)\\s+${escapeRx(name)}\\b`, "g");
  let m: RegExpExecArray | null;
  const out: TypeHierarchyItem[] = [];
  while ((m = rx.exec(text))) {
    const off = (m.index ?? 0) + m[0].lastIndexOf(name);
    const s = doc.positionAt(off);
    out.push({
      name,
      kind: SymbolKind.Class,
      uri,
      range: fullRangeForLine(doc, s.line),
      selectionRange: Range.create(s, Position.create(s.line, s.character + name.length)),
    });
    if (m[0].length === 0) rx.lastIndex++;
  }
  return out;
}

export function typeHierarchySupertypes(doc: TextDocument, params: TypeHierarchySupertypesParams): TypeHierarchyItem[] {
  const item = params.item;
  const lines = doc.getText().split(/\r?\n/);
  const line = lines[item.selectionRange.start.line] ?? "";
  const out: TypeHierarchyItem[] = [];
  const m1 = /\b(?:type|trait|form|pick)\s+[A-Za-z_]\w*\s+as\s+([A-Za-z_]\w*)/.exec(line);
  const m2 = /\bis\s+([A-Za-z_]\w*)/.exec(line);
  for (const candidate of [m1?.[1], m2?.[1]]) {
    if (!candidate) continue;
    out.push({
      name: candidate,
      kind: SymbolKind.Interface,
      uri: item.uri,
      range: item.range,
      selectionRange: item.selectionRange,
    });
  }
  return out;
}

export function typeHierarchySubtypes(doc: TextDocument, params: TypeHierarchySubtypesParams): TypeHierarchyItem[] {
  const name = params.item.name;
  const text = doc.getText();
  const rx = new RegExp(`\\b(?:type|trait|form|pick)\\s+([A-Za-z_]\\w*)\\s+as\\s+${escapeRx(name)}\\b`, "g");
  let m: RegExpExecArray | null;
  const out: TypeHierarchyItem[] = [];
  while ((m = rx.exec(text))) {
    const sub = m[1];
    if (!sub) continue;
    const off = (m.index ?? 0) + m[0].indexOf(sub);
    const s = doc.positionAt(off);
    out.push({
      name: sub,
      kind: SymbolKind.Class,
      uri: params.item.uri,
      range: fullRangeForLine(doc, s.line),
      selectionRange: Range.create(s, Position.create(s.line, s.character + sub.length)),
    });
    if (m[0].length === 0) rx.lastIndex++;
  }
  return out;
}

/* ----------------------------- Workspace symbols --------------------------- */

export function workspaceSymbols(
  query: string,
  openDocs: { uri: string; doc: TextDocument }[],
  limit = 200
): WorkspaceSymbol[] {
  const q = query.trim();
  const result: { ws: WorkspaceSymbol; score: number; idx: number }[] = [];
  let seq = 0;
  const workspaceIndex = getWorkspaceIndex();
  for (const { uri, doc } of openDocs) {
    indexWorkspaceDocument(doc);
    const symbols = workspaceIndex.get(uri) ?? [];
    for (const s of symbols) {
      if (s.kind === SK.Module || s.kind === SK.Namespace) continue;
      const score = q ? fuzzyScore(s.name, q) : 1;
      if (q && score <= 0) continue;
      const start = Position.create(s.line, s.character);
      const end = Position.create(s.line, s.character + s.name.length);
      result.push({
        ws: {
          name: s.name,
          kind: s.kind,
          location: Location.create(uri, Range.create(start, end)),
          ...(s.containerName ? { containerName: s.containerName } : {}),
        },
        score,
        idx: seq++,
      });
      if (result.length >= limit * 4) break; // cap intermédiaire avant tri
    }
  }
  result.sort((a, b) => b.score - a.score || a.idx - b.idx);
  return result.slice(0, limit).map(r => r.ws);
}

/* --------------------------------- Helpers -------------------------------- */

function fuzzyScore(name: string, query: string): number {
  // subsequence scoring sensible à la casse avec bonus pour débuts de mots et camelCase
  let i = 0, j = 0, score = 0, lastMatch = -2;
  while (i < name.length && j < query.length) {
    const nc = name[i];
    const qc = query[j];
    if (nc.toLowerCase() === qc.toLowerCase()) {
      let s = 1;
      if (i === 0 || !isIdentChar(name.charCodeAt(i - 1))) s += 2; // début de mot
      if (nc === qc) s += 1; // casse exacte
      if (i === lastMatch + 1) s += 2; // consécutif
      score += s;
      lastMatch = i;
      j++; i++;
    } else {
      i++;
    }
  }
  return j === query.length ? score : -1;
}
