import { lexicalContextAt } from "./lexical.js";
import {
  CompletionItemKind,
  InsertTextFormat,
  MarkupKind,
  Range,
} from "vscode-languageserver/node";
import type {
  CompletionItem,
  CancellationToken,
  MarkupContent,
  Position,
  TextEdit,
} from "vscode-languageserver/node";
import type { TextDocument } from "vscode-languageserver-textdocument";
import {
  BOOL_LITERALS,
  KEYWORDS,
  NIL_LITERALS,
  PRIMITIVE_TYPES,
} from "./languageFacts.js";
import { parseCompletionModel, type ProcedureSymbol, type TypeSymbol } from "./completionModel.js";
import { compilerMembersForBinding, compilerMembersForType, readCompilerSemanticQuery, readCompilerSemanticSnapshot, requestPersistentCompiler, sanitizeMemberCompletionSource } from "./compilerSemantic.js";
import { COMPILER_BUILTINS } from "./callableFacts.js";
import { getKeywordDocumentation, keywordDocumentationMarkdown } from "./keywordDocs.js";
import {
  importedCompletionModel,
  importPosition,
  listModulePathCandidates,
  type CompletionEnvironment,
  type ImportedCompletionSymbol,
} from "./moduleResolver.js";

export interface CompletionSettings {
  enabledInComments: boolean;
  enabledInStrings: boolean;
  includeSnippets: boolean;
  workspaceSymbols: boolean;
  maxItems: number;
}

const DEFAULT_COMPLETION_SETTINGS: CompletionSettings = {
  enabledInComments: false,
  enabledInStrings: false,
  includeSnippets: true,
  workspaceSymbols: true,
  maxItems: 200,
};
let completionSettings: CompletionSettings = { ...DEFAULT_COMPLETION_SETTINGS };

export function configureCompletions(settings?: Partial<CompletionSettings>): void {
  completionSettings = {
    ...DEFAULT_COMPLETION_SETTINGS,
    ...(settings ?? {}),
    maxItems: clampNumber(settings?.maxItems, 16, 1000, DEFAULT_COMPLETION_SETTINGS.maxItems),
  };
}

interface CompletionSnippet {
  label: string;
  detail: string;
  documentation: string;
  body: string;
}

const SNIPPETS: readonly CompletionSnippet[] = [
  { label: "import", detail: "Importe un module Vitte", documentation: "Importe un module avec la directive reconnue par le compilateur.", body: "#import <" + ph(1, "core") + ">" },
  { label: "proc", detail: "Déclare une procédure", documentation: "Procédure à bloc indenté, avec type de retour explicite.", body: "proc " + ph(1, "name") + "() -> i32\n    return " + ph(2, "0") },
  { label: "extern", detail: "Déclare une procédure externe", documentation: "Déclaration d’une procédure fournie par le code natif lié.", body: "extern proc " + ph(1, "native_name") + "(" + ph(2, "value") + ": " + ph(3, "i32") + ") -> " + ph(4, "i32") },
  { label: "struct", detail: "Déclare une structure", documentation: "Structure composée de champs typés et indentés.", body: "struct " + ph(1, "Point") + "\n    " + ph(2, "x") + ": " + ph(3, "f64") },
  { label: "struct_generic", detail: "Déclare une structure générique", documentation: "Le frontend accepte un paramètre de type sur une structure.", body: "struct " + ph(1, "Box") + "<" + ph(2, "T") + ">\n    " + ph(3, "value") + ": " + ph(2, "T") },
  { label: "const", detail: "Déclare une valeur immuable", documentation: "Une constante exige une expression initiale.", body: "const " + ph(1, "LIMIT") + ": i32 = " + ph(2, "10") },
  { label: "mut", detail: "Déclare une valeur mutable", documentation: "Une variable mutable peut être réaffectée.", body: "mut " + ph(1, "count") + ": i32 = " + ph(2, "0") },
  { label: "if", detail: "Déclare un bloc conditionnel", documentation: "La suite du bloc est indentée de quatre espaces.", body: "if " + ph(1, "condition") + "\n    $0" },
  { label: "if_else", detail: "Déclare une condition avec alternative", documentation: "Les blocs if et else sont délimités par l’indentation.", body: "if " + ph(1, "condition") + "\n    " + ph(2, 'println("yes")') + "\nelse\n    $0" },
  { label: "while", detail: "Déclare une boucle while", documentation: "Boucle conditionnelle à indentation.", body: "while " + ph(1, "condition") + "\n    $0" },
  { label: "for", detail: "Déclare une boucle de plage", documentation: "La boucle parcourt la plage exclusive lower..upper.", body: "for " + ph(1, "index") + " in " + ph(2, "0") + ".." + ph(3, "10") + "\n    $0" },
  { label: "println", detail: "Affiche une expression avec saut de ligne", documentation: "Écrit une expression sur la sortie standard et ajoute un saut de ligne.", body: "println(" + ph(1, "value") + ")" },
  { label: "printn", detail: "Affiche une expression sans saut de ligne", documentation: "Écrit une expression sur la sortie standard sans ajouter de saut de ligne.", body: "printn(" + ph(1, "value") + ")" },
];

interface CompletionSite {
  context: "code" | "type" | "member";
  receiver?: string;
}

export async function provideCompletions(
  doc: TextDocument,
  position: Position,
  environment: CompletionEnvironment = {},
  token?: CancellationToken,
): Promise<CompletionItem[]> {
  const text = doc.getText();
  const offset = doc.offsetAt(position);
  const lexicalContext = lexicalContextAt(text, offset);
  if (lexicalContext === "comment" && !completionSettings.enabledInComments) return [];
  if (lexicalContext === "string" && !completionSettings.enabledInStrings) return [];

  const current = currentToken(doc, position);
  if (text.length > 512 * 1024) return largeFileCompletions(current.token, current.range, isTypePosition(getLinePrefix(doc, position)));
  const pathContext = importPosition(text, offset);
  if (pathContext) {
    const candidates = await listModulePathCandidates(doc, pathContext.parentPath, pathContext.partialName, environment);
    const target = Range.create(doc.positionAt(pathContext.segmentStart), doc.positionAt(pathContext.segmentEnd));
    if (candidates.length === 0) {
      return [unavailableCompletion("Aucun module Vitte trouvé", "Vérifiez le chemin ou ajoutez sa racine dans vitte.modulePaths / VITTE_MODULE_PATH.", target, text.slice(pathContext.segmentStart, pathContext.segmentEnd))];
    }
    return candidates.map((candidate, index) => ({
      label: candidate.name,
      kind: CompletionItemKind.Module,
      detail: candidate.detail,
      documentation: md("Module trouvé sur disque : " + candidate.modulePath + "."),
      sortText: tier(candidate.isDirectory ? 0 : 1, String(index).padStart(3, "0") + "_" + candidate.name),
      filterText: candidate.name,
      textEdit: edit(target, candidate.insertText),
      ...(candidate.isDirectory ? {} : { commitCharacters: SAFE_COMMIT_CHARS }),
      data: { source: "module-path", modulePath: candidate.modulePath, rootKind: candidate.isDirectory ? "directory" : "file" },
    }));
  }

  const persistent = await requestPersistentCompiler<CompletionItem[] | { items: CompletionItem[] } | null>(
    doc,
    environment,
    "textDocument/completion",
    { textDocument: { uri: doc.uri }, position },
    token,
  );
  if (persistent) {
    if (token?.isCancellationRequested) return [];
    if (persistent.status === "ready") {
      const value = persistent.value;
      const items = Array.isArray(value) ? value : value?.items ?? [];
      if (items.length > 0) return items.slice(0, completionSettings.maxItems);
    }
    // An incomplete document can have no checked completion result yet. Keep
    // the compiler authoritative for semantic items, but still offer lexical
    // language keywords while the user is finishing a token such as `ret`.
    if (completionSite(getLinePrefix(doc, position)).context === "code") {
      return keywordOnlyFallback(doc, position);
    }
  }

  const linePrefix = getLinePrefix(doc, position);
  const site = completionSite(linePrefix);
  const model = parseCompletionModel(doc, offset);
  const imported = await importedCompletionModel(doc, environment);
  const items: CompletionItem[] = [];

  if (site.context === "member") {
    const simpleReceiver = site.receiver?.match(/^([A-Za-z_]\w*)(?:\s*\[[^\]]+\])?$/);
    const receiverBase = simpleReceiver?.[1];
    const indexedReceiver = Boolean(site.receiver?.includes("["));
    const binding = receiverBase ? model.bindings.find((candidate) => candidate.name === receiverBase) : undefined;
    let compilerResolved: { owner: string; members: { name: string; type: string }[] } | undefined;
    if (site.receiver) {
      const sanitizedSource = sanitizeMemberCompletionSource(doc, position, site.receiver, current.range.end);
      if (sanitizedSource !== undefined) {
        const receiverStart = linePrefix.lastIndexOf(`${site.receiver}.`);
        const lineStart = doc.offsetAt({ line: position.line, character: 0 });
        const queryPosition = receiverStart >= 0
          ? doc.positionAt(lineStart + receiverStart)
          : position;
        const query = await readCompilerSemanticQuery(doc, environment, queryPosition, token, sanitizedSource);
        compilerResolved = compilerMembersForType(
          query?.expression?.type ?? query?.symbol?.type,
          !query?.expression && indexedReceiver,
        );
        if (!compilerResolved && binding && !token?.isCancellationRequested) {
          const declarationPosition = doc.positionAt(binding.start);
          const snapshot = await readCompilerSemanticSnapshot(doc, environment, sanitizedSource, token);
          compilerResolved = compilerMembersForBinding(snapshot, binding.name, declarationPosition.line, indexedReceiver);
        }
      }
    }
    const receiverType = normalizeTypeName(binding?.type);
    const localType = receiverType ? model.types.find((candidate) => candidate.name === receiverType) : undefined;
    const type = receiverType
      ? localType ?? imported.symbols.find((candidate) => candidate.name === receiverType)?.type
      : undefined;
    if (!compilerResolved && !receiverType) return [];
    if (!compilerResolved && !type) {
      if (binding) return [unavailableCompletion("Type du récepteur non résolu", "Ajoutez une annotation de type ou utilisez une toolchain avec API sémantique éditeur.", current.range, current.token)];
      return [];
    }
    const fields = compilerResolved?.members.map((field) => ({ ...field, documentation: undefined })) ?? type?.fields ?? [];
    const owner = compilerResolved?.owner ?? type?.name ?? receiverType ?? site.receiver;
    for (const field of fields) {
      if (fuzzyScore(field.name, current.token) <= 0) continue;
      items.push({
        label: field.name,
        kind: CompletionItemKind.Field,
        detail: field.type,
        documentation: md(field.documentation ?? "Champ " + field.name + ": " + field.type + " de " + owner + "."),
        sortText: tier(0, field.name),
        filterText: field.name,
        textEdit: edit(current.range, field.name),
        commitCharacters: SAFE_COMMIT_CHARS,
        data: { source: "field", owner, name: field.name, type: field.type },
      });
    }
    return dedupe(items.sort((left, right) => (left.sortText ?? "").localeCompare(right.sortText ?? "")), (item) => String(item.label)).slice(0, completionSettings.maxItems);
  }

  const typePosition = site.context === "type";
  if (typePosition) {
    for (const name of PRIMITIVE_TYPES) {
      if (fuzzyScore(name, current.token) <= 0) continue;
      items.push({
        label: name,
        kind: CompletionItemKind.TypeParameter,
        detail: "Type reconnu par le frontend",
        documentation: md("Type primitif Vitte " + name + "."),
        sortText: tier(0, name),
        filterText: name,
        textEdit: edit(current.range, name),
        commitCharacters: SAFE_COMMIT_CHARS,
      });
    }
    for (const name of model.genericParameters) {
      if (fuzzyScore(name, current.token) <= 0) continue;
      items.push({
        label: name,
        kind: CompletionItemKind.TypeParameter,
        detail: "Paramètre générique en portée",
        documentation: md("Paramètre générique " + name + "."),
        sortText: tier(0, "generic:" + name),
        filterText: name,
        textEdit: edit(current.range, name),
        commitCharacters: SAFE_COMMIT_CHARS,
      });
    }
    for (const type of model.types) {
      if (fuzzyScore(type.name, current.token) <= 0) continue;
      items.push(typeCompletion(type, current.range));
    }
    for (const symbol of imported.symbols) {
      if (!symbol.type || fuzzyScore(symbol.name, current.token) <= 0) continue;
      items.push(importedSymbolCompletion(symbol, current.range));
    }
  } else {
    for (const binding of model.bindings) {
      if (fuzzyScore(binding.name, current.token) <= 0) continue;
      const callableParameters = binding.type ? callableTypeParameterNames(binding.type) : undefined;
      items.push({
        label: binding.name,
        kind: binding.kind,
        detail: binding.detail,
        documentation: md("Binding visible ici : " + binding.name + (binding.type ? ": " + binding.type : "") + "."),
        sortText: tier(0, binding.name),
        filterText: binding.name,
        textEdit: edit(current.range, callableParameters ? callableSnippet(binding.name, callableParameters) : binding.name),
        ...(callableParameters ? { insertTextFormat: InsertTextFormat.Snippet } : {}),
        commitCharacters: SAFE_COMMIT_CHARS,
        data: { source: "binding", name: binding.name, type: binding.type },
      });
    }
    for (const procedure of model.procedures.filter((candidate) => !candidate.ownerType && !candidate.traitOwner)) {
      if (fuzzyScore(procedure.name, current.token) <= 0) continue;
      items.push(procedureCompletion(procedure, current.range));
    }
    for (const symbol of imported.symbols) {
      if (symbol.procedure?.ownerType) continue;
      if (fuzzyScore(symbol.name, current.token) <= 0) continue;
      items.push(importedSymbolCompletion(symbol, current.range));
    }
    for (const builtin of COMPILER_BUILTINS) {
      if (fuzzyScore(builtin.name, current.token) <= 0) continue;
      items.push({
        label: builtin.name,
        kind: CompletionItemKind.Function,
        detail: builtin.parameters.join(", ") + " -> " + builtin.returnType,
        documentation: md(builtin.documentation),
        sortText: tier(1, "builtin:" + builtin.name),
        filterText: builtin.name,
        textEdit: edit(current.range, callableSnippet(builtin.name, builtin.parameters)),
        insertTextFormat: InsertTextFormat.Snippet,
        data: { source: "compiler-builtin", signature: builtin.name + "(" + builtin.parameters.join(", ") + ") -> " + builtin.returnType },
      });
    }
    for (const type of model.types) {
      if (fuzzyScore(type.name, current.token) <= 0) continue;
      items.push(typeCompletion(type, current.range));
    }
    for (const symbol of imported.symbols) {
      if (!symbol.type || fuzzyScore(symbol.name, current.token) <= 0) continue;
      items.push(importedSymbolCompletion(symbol, current.range));
    }
    for (const literal of [...BOOL_LITERALS, ...NIL_LITERALS]) {
      if (fuzzyScore(literal, current.token) <= 0) continue;
      items.push({
        label: literal,
        kind: CompletionItemKind.Value,
        detail: "Littéral",
        documentation: md("Littéral pris en charge " + literal + "."),
        sortText: tier(2, "literal:" + literal),
        filterText: literal,
        textEdit: edit(current.range, literal),
        commitCharacters: SAFE_COMMIT_CHARS,
      });
    }
    for (const keyword of KEYWORDS) {
      if (fuzzyScore(keyword, current.token) <= 0) continue;
      const keywordDoc = getKeywordDocumentation(keyword);
      items.push({
        label: keyword,
        kind: CompletionItemKind.Keyword,
        detail: keywordDoc?.summary ?? "Mot-clé du langage",
        documentation: md(keywordDocumentationMarkdown(keyword) ?? "Mot-clé Vitte " + keyword + "."),
        sortText: tier(4, keyword),
        filterText: keyword,
        textEdit: edit(current.range, keyword),
        commitCharacters: SAFE_COMMIT_CHARS,
      });
    }
    if (completionSettings.includeSnippets) {
      for (const snippet of SNIPPETS) {
        if (fuzzyScore(snippet.label, current.token) <= 0) continue;
        items.push({
          label: snippet.label,
          kind: CompletionItemKind.Snippet,
          detail: snippet.detail,
          documentation: md(snippet.documentation),
          sortText: tier(5, snippet.label),
          filterText: snippet.label,
          textEdit: edit(current.range, snippet.body),
          insertTextFormat: InsertTextFormat.Snippet,
          data: { source: "snippet", label: snippet.label },
        });
      }
    }
  }

  return dedupe(items.sort((left, right) => (left.sortText ?? "").localeCompare(right.sortText ?? "")), (item) => String(item.label))
    .slice(0, completionSettings.maxItems);
}

export function resolveCompletion(item: CompletionItem): CompletionItem {
  const data = item.data && typeof item.data === "object" ? item.data as Record<string, unknown> : undefined;
  if (data?.resolved === true) return item;
  const initialDocumentation = item.documentation && !Array.isArray(item.documentation) && typeof item.documentation === "object" && "value" in item.documentation
    ? String(item.documentation.value)
    : typeof item.documentation === "string" ? item.documentation : "";
  const sections = [initialDocumentation];
  if (typeof data?.signature === "string") sections.push("Signature : " + data.signature);
  if (Array.isArray(data?.fields)) {
    const fields = data.fields.filter((field): field is string => typeof field === "string");
    if (fields.length > 0) sections.push("Champs :\n" + fields.map((field) => "- " + field).join("\n"));
  }
  if (typeof data?.modulePath === "string") sections.push("Module : " + data.modulePath);
  if (sections.some((section) => section.length > 0)) item.documentation = md(sections.filter(Boolean).join("\n\n"));
  if (data) item.data = { ...data, resolved: true };
  return item;
}

export function triggerCharacters(): string[] {
  return [".", ":", "#"];
}

function completionSite(linePrefix: string): CompletionSite {
  const member = /([A-Za-z_]\w*(?:\s*(?:\([^()]*\)|\[[^\[\]]*\]|\.[A-Za-z_]\w*))*)\.\s*[A-Za-z_\w]*$/.exec(linePrefix);
  if (member?.[1]) return { context: "member", receiver: member[1] };
  if (isTypePosition(linePrefix)) return { context: "type" };
  return { context: "code" };
}

function keywordOnlyFallback(doc: TextDocument, position: Position): CompletionItem[] {
  const text = doc.getText();
  if (lexicalContextAt(text, doc.offsetAt(position)) !== "code") return [];
  if (completionSite(getLinePrefix(doc, position)).context !== "code") return [];
  const current = currentToken(doc, position);
  return KEYWORDS
    .filter((keyword) => fuzzyScore(keyword, current.token) > 0)
    .map((keyword) => {
      const keywordDoc = getKeywordDocumentation(keyword);
      return {
        label: keyword,
        kind: CompletionItemKind.Keyword,
        detail: keywordDoc?.summary ?? "Mot-clé du langage",
        documentation: md(keywordDocumentationMarkdown(keyword) ?? "Mot-clé Vitte " + keyword + "."),
        sortText: tier(0, keyword),
        filterText: keyword,
        textEdit: edit(current.range, keyword),
        commitCharacters: SAFE_COMMIT_CHARS,
      };
    })
    .slice(0, completionSettings.maxItems);
}

function largeFileCompletions(token: string, range: Range, typePosition: boolean): CompletionItem[] {
  const items: CompletionItem[] = [];
  if (typePosition) {
    for (const name of PRIMITIVE_TYPES) {
      if (fuzzyScore(name, token) <= 0) continue;
      items.push({ label: name, kind: CompletionItemKind.TypeParameter, detail: "Type primitif — complétion légère pour gros fichier", sortText: tier(0, name), filterText: name, textEdit: edit(range, name), commitCharacters: SAFE_COMMIT_CHARS });
    }
  } else {
    for (const builtin of COMPILER_BUILTINS) {
      if (fuzzyScore(builtin.name, token) <= 0) continue;
      items.push({ label: builtin.name, kind: CompletionItemKind.Function, detail: builtin.parameters.join(", ") + " -> " + builtin.returnType + " — complétion légère pour gros fichier", documentation: md(builtin.documentation), sortText: tier(0, builtin.name), filterText: builtin.name, textEdit: edit(range, callableSnippet(builtin.name, builtin.parameters)), insertTextFormat: InsertTextFormat.Snippet });
    }
    for (const keyword of KEYWORDS) {
      if (fuzzyScore(keyword, token) <= 0) continue;
      const keywordDoc = getKeywordDocumentation(keyword);
      items.push({ label: keyword, kind: CompletionItemKind.Keyword, detail: (keywordDoc?.summary ?? "Mot-clé") + " — complétion légère pour gros fichier", documentation: md(keywordDocumentationMarkdown(keyword) ?? "Mot-clé Vitte " + keyword + "."), sortText: tier(2, keyword), filterText: keyword, textEdit: edit(range, keyword), commitCharacters: SAFE_COMMIT_CHARS });
    }
  }
  return items.slice(0, completionSettings.maxItems);
}

function isTypePosition(prefix: string): boolean {
  return /(?::|->|\bas\s+)\s*[\w<>&*?\[\],/\s]*$/.test(prefix)
    || /\bstruct\s+[A-Za-z_]\w*\s*<[^>]*$/.test(prefix)
    || /\bproc\s+[A-Za-z_]\w*\s*\([^)]*:\s*[\w<>&*?\[\],/\s]*$/.test(prefix);
}

function procedureCompletion(procedure: ProcedureSymbol, range: Range, label = procedure.name): CompletionItem {
  const signature = signatureLabel({ ...procedure, name: label });
  const details = procedure.documentation ?? "Procédure " + signature + ".";
  return {
    label,
    kind: CompletionItemKind.Function,
    detail: signature,
    documentation: md(details),
    sortText: tier(1, procedure.name),
    filterText: label,
    textEdit: edit(range, callableSnippet(label, procedure.parameters.map((parameter) => parameter.name + (parameter.type ? ": " + parameter.type : "")))),
    insertTextFormat: InsertTextFormat.Snippet,
    data: { source: "procedure", signature, name: label },
  };
}

function importedSymbolCompletion(symbol: ImportedCompletionSymbol, range: Range): CompletionItem {
  if (symbol.procedure) return procedureCompletion(symbol.procedure, range, symbol.name);
  if (symbol.kind === "constant" || symbol.kind === "variable") {
    const isConstant = symbol.kind === "constant";
    return {
      label: symbol.name,
      kind: isConstant ? CompletionItemKind.Constant : CompletionItemKind.Variable,
      detail: `${isConstant ? "constante" : "variable mutable"} publique${symbol.valueType ? ": " + symbol.valueType : ""}`,
      documentation: md(symbol.documentation ?? `${isConstant ? "Constante" : "Variable mutable"} exportée par ${symbol.modulePath}.`),
      sortText: tier(1, symbol.name),
      filterText: symbol.name,
      textEdit: edit(range, symbol.name),
      commitCharacters: SAFE_COMMIT_CHARS,
      data: { source: isConstant ? "imported-constant" : "imported-variable", modulePath: symbol.modulePath, type: symbol.valueType },
    };
  }
  return typeCompletion(symbol.type, range, symbol.name, symbol.modulePath, symbol.documentation);
}

function typeCompletion(type: TypeSymbol | undefined, range: Range, alias?: string, modulePath?: string, documentation?: string): CompletionItem {
  const name = alias ?? type?.name ?? "";
  const kind = CompletionItemKind.Struct;
  const newText = name;
  const generic = type?.generics.length ? "<" + type.generics.join(", ") + ">" : "";
  const signature = (type?.kind ?? "type") + " " + name + generic;
  return {
    label: name,
    kind,
    detail: signature,
    documentation: md(documentation ?? type?.documentation ?? "Type Vitte déclaré" + (modulePath ? " dans " + modulePath : "") + " : " + signature + "."),
    sortText: tier(1, name),
    filterText: name,
    textEdit: edit(range, newText),
    commitCharacters: SAFE_COMMIT_CHARS,
    data: { source: "type", signature, modulePath, name, fields: type?.fields.map((field) => field.name + ": " + field.type) },
  };
}

function normalizeTypeName(type: string | undefined): string | undefined {
  if (!type) return undefined;
  const value = type.trim().replace(/^const\s+/, "").trim();
  const match = /^([A-Za-z_]\w*)/.exec(value);
  if (!match?.[1]) return undefined;
  const remainder = value.slice(match[0].length).trim();
  if (!remainder) return match[1];
  if (!remainder.startsWith("<") || !remainder.endsWith(">")) return undefined;
  let depth = 0;
  for (let index = 0; index < remainder.length; index++) {
    if (remainder[index] === "<") depth++;
    else if (remainder[index] === ">" && --depth < 0) return undefined;
    if (depth === 0 && index < remainder.length - 1) return undefined;
  }
  return depth === 0 && remainder.length > 2 ? match[1] : undefined;
}

function signatureLabel(procedure: ProcedureSymbol): string {
  const generic = procedure.generics.length ? "<" + procedure.generics.join(", ") + ">" : "";
  const parameters = procedure.parameters.map((parameter) => (parameter.mode ? parameter.mode + " " : "") + parameter.name + (parameter.type ? ": " + parameter.type : "")).join(", ");
  return "proc " + procedure.name + generic + "(" + parameters + ")" + (procedure.returnType ? " -> " + procedure.returnType : "");
}

function callableSnippet(name: string, parameters: readonly string[]): string {
  if (parameters.length === 0) return name + "($0)";
  return name + "(" + parameters.map((parameter, index) => {
    const parameterName = parameter.split(":", 1)[0]?.trim() || "arg" + (index + 1);
    return ph(index + 1, escapeSnippet(parameterName));
  }).join(", ") + ")$0";
}

function callableTypeParameterNames(type: string): string[] | undefined {
  const match = /^proc\s*\(([\s\S]*)\)\s*(?:->\s*[\s\S]+)?$/.exec(type.trim());
  if (!match) return undefined;
  const parameters = splitCallableParameters(match[1] ?? "");
  return parameters.map((parameter, index) => {
    const colon = parameter.indexOf(":");
    const name = (colon < 0 ? "" : parameter.slice(0, colon)).trim();
    return name || "arg" + (index + 1);
  });
}

function splitCallableParameters(value: string): string[] {
  const result: string[] = [];
  const stack: string[] = [];
  let angleDepth = 0;
  let start = 0;
  for (let index = 0; index < value.length; index++) {
    const character = value[index];
    if (character === "(" || character === "[" || character === "{") stack.push(character);
    else if (character === ")" || character === "]" || character === "}") stack.pop();
    else if (stack.length === 0 && character === "<") angleDepth++;
    else if (stack.length === 0 && character === ">" && angleDepth > 0) angleDepth--;
    else if (character === "," && stack.length === 0 && angleDepth === 0) {
      result.push(value.slice(start, index).trim());
      start = index + 1;
    }
  }
  if (start < value.length) result.push(value.slice(start).trim());
  return result.filter(Boolean);
}

function currentToken(doc: TextDocument, position: Position): { token: string; range: Range } {
  const line = doc.getText(Range.create({ line: position.line, character: 0 }, { line: position.line, character: 10_000 }));
  const index = Math.min(position.character, line.length);
  const left = /[A-Za-z_]\w*$/.exec(line.slice(0, index));
  const right = /^\w*/.exec(line.slice(index));
  const start = left ? index - left[0].length : index;
  const end = right ? index + right[0].length : index;
  return { token: line.slice(start, end), range: Range.create({ line: position.line, character: start }, { line: position.line, character: end }) };
}

function getLinePrefix(doc: TextDocument, position: Position): string {
  return doc.getText(Range.create({ line: position.line, character: 0 }, position));
}

function fuzzyScore(candidate: string, query: string): number {
  if (!query) return 1;
  if (candidate.toLowerCase().startsWith(query.toLowerCase())) return 2;
  let queryIndex = 0;
  const normalized = query.toLowerCase();
  for (const character of candidate.toLowerCase()) if (character === normalized[queryIndex]) queryIndex++;
  return queryIndex === normalized.length ? 1 : 0;
}

function dedupe<T>(values: T[], keyFor: (value: T) => string): T[] {
  const seen = new Set<string>();
  return values.filter((value) => {
    const key = keyFor(value);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function tier(priority: number, value = ""): string { return String(priority).padStart(2, "0") + "_" + value; }
function md(value: string): MarkupContent { return { kind: MarkupKind.Markdown, value }; }
function edit(range: Range, newText: string): TextEdit { return { range, newText }; }
function ph(index: number, placeholder: string): string { return "$" + "{" + index + ":" + placeholder + "}"; }
function escapeSnippet(value: string): string { return value.replace(/[\\$}]/g, "\\$&"); }
function unavailableCompletion(label: string, detail: string, range: Range, preserveText: string): CompletionItem {
  return {
    label,
    kind: CompletionItemKind.Text,
    detail,
    documentation: md("Cette entrée explique pourquoi aucune suggestion sémantique fiable n’est disponible ici."),
    filterText: preserveText,
    sortText: tier(99, label),
    preselect: false,
    textEdit: edit(range, preserveText),
    data: { source: "unavailable" },
  };
}
function clampNumber(value: number | undefined, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(value)));
}
const SAFE_COMMIT_CHARS = [" ", "\t", "=", ",", ";", "."];
