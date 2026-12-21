import { CompletionItemKind } from "vscode-languageserver/node";
import type { TextDocument } from "vscode-languageserver-textdocument";
import { getDocstringAtLine } from "./docstrings.js";
import { maskNonCode } from "./lexical.js";

export interface ProcedureParameter {
  name: string;
  type?: string;
  mode?: string;
  documentation?: string;
  nameStart?: number;
  nameEnd?: number;
}

export interface ProcedureSymbol {
  name: string;
  parameters: ProcedureParameter[];
  generics: string[];
  returnType?: string;
  documentation?: string;
  isPublic: boolean;
  start: number;
  nameStart?: number;
  nameEnd?: number;
  bodyStart?: number;
  bodyEnd?: number;
  declarationEnd: number;
  ownerType?: string;
  scopeGenerics?: string[];
  isInstanceMethod?: boolean;
  traitOwner?: string;
  implementedTrait?: string;
  genericTraitBounds?: Record<string, string[]>;
}

export interface FormFieldSymbol {
  name: string;
  type: string;
  documentation?: string;
  nameStart?: number;
  nameEnd?: number;
}

export interface PickVariantSymbol {
  name: string;
  payload: string[];
  documentation?: string;
  nameStart?: number;
  nameEnd?: number;
}

export interface TypeSymbol {
  name: string;
  kind: "struct" | "form" | "pick" | "trait" | "type" | "opaque";
  generics: string[];
  fields: FormFieldSymbol[];
  variants: PickVariantSymbol[];
  methods: ProcedureSymbol[];
  aliasTarget?: string;
  documentation?: string;
  isPublic: boolean;
  start: number;
  nameStart?: number;
  nameEnd?: number;
  bodyStart?: number;
  bodyEnd?: number;
  declarationEnd: number;
}

export interface LocalBinding {
  name: string;
  type?: string;
  kind: CompletionItemKind;
  detail: string;
  start: number;
  nameStart?: number;
  nameEnd?: number;
  scopeStart?: number;
  scopeEnd?: number;
}

export interface DocumentCompletionModel {
  procedures: ProcedureSymbol[];
  types: TypeSymbol[];
  bindings: LocalBinding[];
  genericParameters: string[];
}

interface BraceBlock {
  open: number;
  close: number;
  parent?: number;
}

export function parseCompletionModel(doc: TextDocument, cursorOffset = doc.getText().length): DocumentCompletionModel {
  const text = doc.getText();
  const code = maskNonCode(text);
  const blocks = findIndentationBlocks(code);
  const procedures = parseProcedures(doc, text, code);
  const types = parseTypes(doc, text, code);
  const bindings = parseVisibleBindings(text, code, cursorOffset, blocks, procedures);
  const genericParameters = parseVisibleGenericParameters(code, cursorOffset, procedures, types);
  return { procedures, types, bindings, genericParameters };
}

function parseProcedures(doc: TextDocument, text: string, code: string): ProcedureSymbol[] {
  const result: ProcedureSymbol[] = [];
  const declaration = /\b(?:extern\s+)?proc\s+([A-Za-z_]\w*)/g;
  let match: RegExpExecArray | null;
  while ((match = declaration.exec(code))) {
    const name = match[1];
    if (!name || !isCodeAt(code, match.index)) continue;
    let cursor = declaration.lastIndex;
    while (/\s/.test(code[cursor] ?? "")) cursor++;
    while (/\s/.test(code[cursor] ?? "")) cursor++;
    if (code[cursor] !== "(") continue;
    const open = cursor;
    const close = findClosing(code, open, "(", ")");
    if (close === undefined) continue;
    const parameterText = text.slice(open + 1, close);
    const parameterCode = code.slice(open + 1, close);
    const parameters = splitTopLevelFields(parameterText, parameterCode)
      .map((segment) => parseParameter(segment.text, open + 1 + segment.start))
      .filter(isPresent);
    const post = close + 1;
    const body = findIndentationBody(code, match.index);
    const declarationEnd = body?.end ?? findDeclarationEnd(code, post);
    const returnType = readReturnType(text, code, close + 1);
    const line = doc.positionAt(match.index).line;
    result.push({
      name,
      parameters,
      generics: [],
      genericTraitBounds: {},
      returnType,
      documentation: getDocstringAtLine(doc, line) ?? undefined,
      isPublic: isPublicDeclaration(code, match.index),
      start: match.index,
      nameStart: match.index + match[0].lastIndexOf(name),
      nameEnd: match.index + match[0].lastIndexOf(name) + name.length,
      bodyStart: body?.start,
      bodyEnd: body?.end,
      declarationEnd,
    });
    declaration.lastIndex = close + 1;
  }
  return result;
}

function parseTypes(doc: TextDocument, text: string, code: string): TypeSymbol[] {
  const result: TypeSymbol[] = [];
  const declaration = /\bstruct\s+([A-Za-z_]\w*)/g;
  let match: RegExpExecArray | null;
  while ((match = declaration.exec(code))) {
    const name = match[1];
    if (!name || !isCodeAt(code, match.index)) continue;
    let cursor = declaration.lastIndex;
    while (/\s/.test(code[cursor] ?? "")) cursor++;
    let generics: string[] = [];
    if (code[cursor] === "<") {
      const genericEnd = findClosing(code, cursor, "<", ">");
      const parameter = genericEnd === undefined ? undefined : /^\s*([A-Za-z_]\w*)\s*$/.exec(text.slice(cursor + 1, genericEnd));
      if (!parameter?.[1] || genericEnd === undefined) continue;
      generics = [parameter[1]];
      cursor = genericEnd + 1;
    }
    const body = findIndentationBody(code, match.index);
    const bodyEnd = body?.end;
    const declarationEnd = body ? (bodyEnd ?? code.length) : findDeclarationEnd(code, cursor);
    const line = doc.positionAt(match.index).line;
    const typeSymbol: TypeSymbol = {
      name,
      kind: "struct",
      generics,
      fields: [],
      variants: [],
      methods: [],
      documentation: getDocstringAtLine(doc, line) ?? undefined,
      isPublic: isPublicDeclaration(code, match.index),
      start: match.index,
      nameStart: match.index + match[0].lastIndexOf(name),
      nameEnd: match.index + match[0].lastIndexOf(name) + name.length,
      bodyStart: body?.start,
      bodyEnd,
      declarationEnd,
    };
    if (body && bodyEnd !== undefined) typeSymbol.fields = parseFields(doc, text, code, body.start, bodyEnd);
    result.push(typeSymbol);
    if (bodyEnd !== undefined) declaration.lastIndex = bodyEnd + 1;
  }
  return result;
}

function parseFields(doc: TextDocument, text: string, code: string, start: number, end: number): FormFieldSymbol[] {
  const fields: FormFieldSymbol[] = [];
  const body = text.slice(start, end);
  const codeBody = code.slice(start, end);
  for (const segment of splitTopLevelFields(body, codeBody)) {
    const match = /^\s*([A-Za-z_]\w*)\s*:\s*(.+?)\s*$/.exec(segment.text);
    const name = match?.[1];
    const type = match?.[2]?.trim();
    if (!name || !type) continue;
    const offset = start + segment.start + segment.text.indexOf(name);
    fields.push({
      name,
      type,
      documentation: getDocstringAtLine(doc, doc.positionAt(offset).line) ?? undefined,
      nameStart: offset,
      nameEnd: offset + name.length,
    });
  }
  return dedupeByName(fields);
}

function parseVisibleBindings(
  text: string,
  code: string,
  cursorOffset: number,
  blocks: BraceBlock[],
  procedures: ProcedureSymbol[],
): LocalBinding[] {
  const activeBlocks = blocks.filter((block) => block.open < cursorOffset && cursorOffset <= block.close);
  const activeIds = new Set(activeBlocks.map((block) => block.open));
  const depthById = new Map(activeBlocks.map((block, depth) => [block.open, depth]));
  const candidates: LocalBinding[] = [];
  const declaration = /\b(const|mut)\s+([A-Za-z_]\w*)(?:\s*:\s*([^=,\n]+))?/g;
  let match: RegExpExecArray | null;
  while ((match = declaration.exec(code))) {
    const name = match[2];
    if (!name || match.index >= cursorOffset) continue;
    const block = innermostBlock(blocks, match.index);
    const blockId = block?.open ?? -1;
    if (block && !activeIds.has(blockId)) continue;
    const kind = match[1] === "const"
      ? CompletionItemKind.Constant
      : CompletionItemKind.Variable;
    const annotatedType = match[3]?.trim();
    const initializerType = inferInitializerType(text, code, declaration.lastIndex, name);
    candidates.push({
      name,
      type: annotatedType || initializerType,
      kind,
      detail: `${kind === CompletionItemKind.Constant ? "const" : "mut"}${annotatedType ? `: ${annotatedType}` : initializerType ? `: ${initializerType}` : ""}`,
      start: match.index,
      nameStart: match.index + match[0].indexOf(name),
      nameEnd: match.index + match[0].indexOf(name) + name.length,
      scopeStart: block?.open,
      scopeEnd: block?.close,
    });
  }

  for (const procedure of procedures) {
    if (procedure.bodyStart === undefined || cursorOffset < procedure.bodyStart || (procedure.bodyEnd !== undefined && cursorOffset > procedure.bodyEnd)) continue;
    for (const parameter of procedure.parameters) {
      const type = parameter.type;
      candidates.push({
        name: parameter.name,
        type,
        kind: CompletionItemKind.Variable,
        detail: `paramètre${type ? `: ${type}` : ""}`,
        start: procedure.bodyStart + 1,
        nameStart: parameter.nameStart,
        nameEnd: parameter.nameEnd,
        scopeStart: procedure.bodyStart,
        scopeEnd: procedure.bodyEnd,
      });
    }
  }

  const best = new Map<string, LocalBinding & { depth: number }>();
  for (const candidate of candidates) {
    const block = innermostBlock(blocks, candidate.start);
    const depth = block ? depthById.get(block.open) ?? -1 : -1;
    const existing = best.get(candidate.name);
    if (!existing || depth > existing.depth || (depth === existing.depth && candidate.start >= existing.start)) {
      best.set(candidate.name, { ...candidate, depth });
    }
  }
  return Array.from(best.values()).sort((left, right) => right.depth - left.depth || right.start - left.start);
}

function parseVisibleGenericParameters(
  code: string,
  cursorOffset: number,
  procedures: ProcedureSymbol[],
  types: TypeSymbol[],
): string[] {
  const visible = new Set<string>();
  for (const procedure of procedures) {
    const scopeEnd = procedure.bodyEnd ?? procedure.declarationEnd;
    if (procedure.start <= cursorOffset && cursorOffset <= scopeEnd) {
      [...procedure.generics, ...(procedure.scopeGenerics ?? [])].forEach((generic) => visible.add(generic));
    }
  }
  for (const type of types) {
    const scopeEnd = type.bodyEnd ?? type.declarationEnd;
    if (type.start <= cursorOffset && cursorOffset <= scopeEnd) {
      type.generics.forEach((generic) => visible.add(generic));
    }
  }
  return Array.from(visible);
}

function parseParameter(raw: string, startOffset = 0): ProcedureParameter | undefined {
  const value = raw.trim();
  if (!value) return undefined;
  const match = /^([A-Za-z_]\w*)\s*:\s*(.+)$/.exec(value);
  if (!match?.[1] || !match[2]) return undefined;
  const name = match[1];
  const nameStart = startOffset + raw.indexOf(name);
  return {
    name,
    type: match[2].trim(),
    nameStart,
    nameEnd: nameStart + name.length,
  };
}

function readReturnType(text: string, code: string, start: number): string | undefined {
  let cursor = start;
  while (/\s/.test(code[cursor] ?? "")) cursor++;
  if (!code.startsWith("->", cursor)) return undefined;
  cursor += 2;
  const typeStart = cursor;
  const stack: string[] = [];
  let angleDepth = 0;
  while (cursor < code.length) {
    const character = code[cursor];
    if (character === "(" || character === "[") {
      stack.push(character);
    } else if (character === ")" || character === "]") {
      if (stack.length === 0) break;
      stack.pop();
    } else if (character === "\n" || character === "\r") break;
    else if (stack.length === 0 && character === "<") angleDepth++;
    else if (stack.length === 0 && character === ">" && angleDepth > 0) angleDepth--;
    else if (stack.length === 0 && angleDepth === 0 && character === ";") break;
    cursor++;
  }
  return text.slice(typeStart, cursor).trim() || undefined;
}

function findDeclarationEnd(code: string, start: number): number {
  for (let cursor = start; cursor < code.length; cursor++) {
    if (code[cursor] === ";") return cursor;
    if (code[cursor] === "\n" || code[cursor] === "\r") return cursor;
  }
  return code.length;
}

/** Derive editor scopes from indentation without accepting braces as Vitte blocks. */
function findIndentationBlocks(code: string): BraceBlock[] {
  const lines: { start: number; end: number; indent: number; contentStart: number; blank: boolean }[] = [];
  let start = 0;
  while (start < code.length) {
    let end = code.indexOf("\n", start);
    if (end < 0) end = code.length;
    const raw = code.slice(start, end).replace(/\r$/, "");
    const indentText = /^\s*/.exec(raw)?.[0] ?? "";
    const content = raw.slice(indentText.length);
    lines.push({ start, end, indent: indentText.replace(/\t/g, "    ").length, contentStart: start + indentText.length, blank: !content.trim() });
    start = end + 1;
  }
  const blocks: BraceBlock[] = [];
  for (let index = 0; index < lines.length; index++) {
    const header = lines[index];
    if (!header || header.blank) continue;
    let firstBody: typeof header | undefined;
    for (let child = index + 1; child < lines.length; child++) {
      const line = lines[child];
      if (!line || line.blank) continue;
      if (line.indent > header.indent) firstBody = line;
      break;
    }
    if (!firstBody) continue;
    let lastBody: typeof header | undefined = firstBody;
    for (let child = lines.indexOf(firstBody) + 1; child < lines.length; child++) {
      const line = lines[child];
      if (!line || line.blank) continue;
      if (line.indent <= header.indent) break;
      lastBody = line;
    }
    if (lastBody) blocks.push({ open: firstBody.contentStart, close: lastBody.end });
  }
  return blocks.sort((left, right) => left.open - right.open || right.close - left.close);
}

function findIndentationBody(code: string, declarationStart: number): { start: number; end: number } | undefined {
  const headerStart = code.lastIndexOf("\n", declarationStart) + 1;
  const headerIndent = /^\s*/.exec(code.slice(headerStart, declarationStart))?.[0].length ?? 0;
  const headerEndIndex = code.indexOf("\n", declarationStart);
  if (headerEndIndex < 0) return undefined;
  const lines: { start: number; end: number; indent: number; contentStart: number; blank: boolean }[] = [];
  let lineStart = headerEndIndex + 1;
  while (lineStart <= code.length) {
    let lineEnd = code.indexOf("\n", lineStart);
    if (lineEnd < 0) lineEnd = code.length;
    const raw = code.slice(lineStart, lineEnd).replace(/\r$/, "");
    const leading = /^\s*/.exec(raw)?.[0] ?? "";
    const content = raw.slice(leading.length);
    lines.push({ start: lineStart, end: lineEnd, indent: leading.replace(/\t/g, "    ").length, contentStart: lineStart + leading.length, blank: !content.trim() });
    if (lineEnd === code.length) break;
    lineStart = lineEnd + 1;
  }
  const bodyLines = lines.filter(line => !line.blank);
  const first = bodyLines[0];
  if (!first || first.indent <= headerIndent) return undefined;
  let last = first;
  for (const line of bodyLines.slice(1)) {
    if (line.indent <= headerIndent) break;
    last = line;
  }
  return { start: first.contentStart, end: last.end };
}

function innermostBlock(blocks: BraceBlock[], offset: number): BraceBlock | undefined {
  let best: BraceBlock | undefined;
  for (const block of blocks) {
    if (block.open < offset && offset <= block.close && (!best || block.open > best.open)) best = block;
  }
  return best;
}

function findClosing(code: string, open: number, left: string, right: string): number | undefined {
  let depth = 0;
  for (let index = open; index < code.length; index++) {
    if (code[index] === left) depth++;
    else if (code[index] === right && --depth === 0) return index;
  }
  return undefined;
}

function splitTopLevelFields(text: string, code: string): { text: string; start: number }[] {
  const result: { text: string; start: number }[] = [];
  const stack: string[] = [];
  let angleDepth = 0;
  let start = 0;
  for (let index = 0; index < code.length; index++) {
    const character = code[index];
    if (character === "(" || character === "[" || character === "{") stack.push(character);
    else if (character === ")" || character === "]" || character === "}") stack.pop();
    else if (stack.length === 0 && character === "<") angleDepth++;
    else if (stack.length === 0 && character === ">" && angleDepth > 0) angleDepth--;
    else if ((character === "," || character === ";" || character === "\n" || character === "\r") && stack.length === 0 && angleDepth === 0) {
      result.push({ text: text.slice(start, index), start });
      start = index + 1;
    }
  }
  if (start < text.length) result.push({ text: text.slice(start), start });
  return result;
}

function inferInitializerType(text: string, code: string, afterDeclaration: number, name: string): string | undefined {
  const lineEnd = code.indexOf("\n", afterDeclaration);
  const end = lineEnd < 0 ? code.length : lineEnd;
  const line = text.slice(afterDeclaration, end);
  const equals = line.indexOf("=");
  if (equals < 0) return undefined;
  const value = line.slice(equals + 1).trim();
  if (/^(?:true|false)\b/.test(value)) return "Bool";
  if (value.startsWith("\"")) return "String";
  if (/^(?:0[xX][0-9A-Fa-f]+|0[bB][01]+|0[oO][0-7]+|[0-9]+\.[0-9]+(?:[eE][+-]?[0-9]+)?|[0-9]+[eE][+-]?[0-9]+|[0-9]+)\b/.test(value)) {
    return value.includes(".") || /[eE]/.test(value) ? "f64" : "i32";
  }
  void name;
  return undefined;
}

function isPublicDeclaration(code: string, start: number): boolean {
  void code;
  void start;
  return true;
}

function dedupeByName<T extends { name: string }>(values: T[]): T[] {
  const seen = new Set<string>();
  return values.filter((value) => {
    if (seen.has(value.name)) return false;
    seen.add(value.name);
    return true;
  });
}

function isCodeAt(code: string, offset: number): boolean {
  return code[offset] !== " ";
}

function isPresent<T>(value: T | undefined): value is T {
  return value !== undefined;
}
