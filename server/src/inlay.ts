import { InlayHintKind } from "vscode-languageserver/node";
import type { InlayHint, Range as LspRange } from "vscode-languageserver/node";
import type { TextDocument } from "vscode-languageserver-textdocument";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { maskNonCode, scanLexical } from "./lexical.js";
import { sourceIndex } from "./sourceSymbols.js";
import { importedCompletionModel, type CompletionEnvironment } from "./moduleResolver.js";
import { normalizeSignatureHelp, provideSignatureHelp } from "./signatureHelp.js";
import type { CompilerSemanticSnapshot } from "./compilerSemantic.js";

export interface InlayHintPrefs {
  parameterHints: boolean;
  typeHints: boolean;
  returnHints: boolean;
  aliasHints: boolean;
}

export async function provideInlayHints(
  doc: TextDocument,
  range: LspRange,
  prefs: Partial<InlayHintPrefs> | undefined,
  environment: CompletionEnvironment,
  snapshot?: CompilerSemanticSnapshot | null,
): Promise<InlayHint[]> {
  const cfg: InlayHintPrefs = {
    parameterHints: prefs?.parameterHints ?? true,
    typeHints: prefs?.typeHints ?? true,
    returnHints: prefs?.returnHints ?? true,
    aliasHints: prefs?.aliasHints ?? true,
  };
  const text = doc.getText();
  const code = maskNonCode(text);
  const lexical = scanLexical(text);
  const start = doc.offsetAt(range.start);
  const end = doc.offsetAt(range.end);
  const hints: InlayHint[] = [];
  if (cfg.typeHints) {
    if (snapshot?.schemaVersion === 2) addCompilerTypeHints(doc, range, snapshot, environment, hints);
    else if (snapshot === undefined) addLiteralTypeHints(doc, text, code, start, end, hints);
  }
  if (cfg.parameterHints) {
    const imports = await importedCompletionModel(doc, environment);
    const parentheses = matchingParentheses(code, lexical.mask);
    addUniqueParameterHints(doc, text, code, lexical.mask, lexical.spans, parentheses, start, end, imports.symbols, hints);
  }
  // Return and import alias inference is deliberately omitted: the active
  // frontend does not expose the inferred return/alias model needed to prove it.
  return hints.sort((left, right) => doc.offsetAt(left.position) - doc.offsetAt(right.position)).slice(0, 160);
}

function addCompilerTypeHints(
  doc: TextDocument,
  range: LspRange,
  snapshot: CompilerSemanticSnapshot,
  environment: CompletionEnvironment,
  hints: InlayHint[],
): void {
  if (!snapshot.occurrences) return;
  let documentPath: string;
  try {
    documentPath = path.resolve(fileURLToPath(doc.uri));
  } catch {
    return;
  }
  const baseDirectory = environment.projectRoot ?? path.dirname(documentPath);
  const start = doc.offsetAt(range.start);
  const end = doc.offsetAt(range.end);
  for (const occurrence of snapshot.occurrences) {
    if (!occurrence.declaration || !["variable", "constant", "global"].includes(occurrence.kind)
      || !occurrence.type?.display || !occurrence.location.path) continue;
    const occurrencePath = path.resolve(baseDirectory, occurrence.location.path);
    if (occurrencePath !== documentPath) continue;
    const lineStart = doc.offsetAt({ line: occurrence.location.line, character: 0 });
    const line = doc.getText({
      start: { line: occurrence.location.line, character: 0 },
      end: { line: occurrence.location.line + 1, character: 0 },
    }).replace(/[\r\n]+$/, "");
    const character = lspCharacterFromCompilerColumn(line, occurrence.location.character) + occurrence.name.length;
    const position = { line: occurrence.location.line, character };
    const offset = doc.offsetAt(position);
    if (offset < start || offset > end) continue;
    const afterName = doc.getText().slice(offset, Math.min(doc.getText().length, lineStart + line.length));
    if (!/^\s*=/.test(afterName)) continue;
    hints.push({
      position,
      label: `: ${occurrence.type.display}`,
      kind: InlayHintKind.Type,
      paddingLeft: true,
      data: { stableId: occurrence.stableId, typeId: occurrence.typeId },
    });
  }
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

function addLiteralTypeHints(
  doc: TextDocument,
  text: string,
  code: string,
  start: number,
  end: number,
  hints: InlayHint[],
): void {
  const types = sourceIndex(doc).symbols.filter((symbol) =>
    (symbol.role === "binding" || symbol.role === "global") && symbol.type && symbol.nameEnd >= start && symbol.nameEnd <= end,
  );
  for (const symbol of types) {
    const lineEndIndex = code.indexOf("\n", symbol.nameEnd);
    const lineEnd = lineEndIndex < 0 ? code.length : lineEndIndex;
    const declaration = code.slice(symbol.start, lineEnd);
    const escapedName = escapeRegExp(symbol.name);
    const match = new RegExp(`^(?:const|mut)\\s+${escapedName}\\s*=`).exec(declaration);
    if (!match) continue;
    const expressionStart = symbol.start + match[0].length + declaration.indexOf(match[0]);
    const parsed = literalAt(text, expressionStart, lineEnd);
    const inferred = parsed?.type;
    if (!inferred || inferred !== symbol.type) continue;
    hints.push({
      position: doc.positionAt(symbol.nameEnd),
      label: `: ${inferred}`,
      kind: InlayHintKind.Type,
      paddingLeft: true,
    });
  }
}

function addUniqueParameterHints(
  doc: TextDocument,
  text: string,
  code: string,
  mask: Uint8Array,
  spans: ReturnType<typeof scanLexical>["spans"],
  parentheses: ReadonlyMap<number, number>,
  start: number,
  end: number,
  importedSymbols: Awaited<ReturnType<typeof importedCompletionModel>>["symbols"],
  hints: InlayHint[],
): void {
  const callOpen = /\b[A-Za-z_]\w*(?:(?:::|\.)[A-Za-z_]\w*)*\s*\(/g;
  let match: RegExpExecArray | null;
  let calls = 0;
  while ((match = callOpen.exec(code))) {
    if (match.index > end) break;
    const open = match.index + match[0].lastIndexOf("(");
    if (!mask[open]) continue;
    const close = parentheses.get(open);
    if (open > end || (close !== undefined && close < start)) continue;
    const prefix = code.slice(Math.max(0, match.index - 24), match.index);
    if (/\b(?:proc|intrinsic|if|while|for|match|select|when)\s*$/.test(prefix)) continue;
    if (calls++ >= 120) break;
    const segments = topLevelArguments(code, mask, open, close ?? code.length);
    const firstIndex = segments.findIndex((segment) => findArgumentStart(text, spans, segment.start, segment.end) < segment.end);
    if (firstIndex < 0) continue;
    const firstSegment = segments[firstIndex];
    if (!firstSegment) continue;
    const firstStart = findArgumentStart(text, spans, firstSegment.start, firstSegment.end);
    if (/^[A-Za-z_]\w*\s*=/.test(code.slice(firstStart, firstSegment.end))) continue;
    const help = normalizeSignatureHelp(provideSignatureHelp(doc, doc.positionAt(firstStart), importedSymbols));
    if (
      !help ||
      !Array.isArray(help.signatures) ||
      help.signatures.length !== 1 ||
      help.activeParameter === undefined
    ) continue;
    const signature = help.signatures[0];
    if (!signature || typeof signature.label !== "string") continue;
    for (let segmentIndex = firstIndex; segmentIndex < segments.length; segmentIndex++) {
      const segment = segments[segmentIndex];
      if (!segment) continue;
      const argumentStart = findArgumentStart(text, spans, segment.start, segment.end);
      if (argumentStart >= segment.end || argumentStart < start || argumentStart > end) continue;
      if (/^[A-Za-z_]\w*\s*=/.test(code.slice(argumentStart, segment.end))) continue;
      const parameterIndex = help.activeParameter + segmentIndex - firstIndex;
      const parameter = signature.parameters?.[parameterIndex];
      if (!parameter) continue;
      let parameterLabel: string;
      if (typeof parameter.label === "string") {
        parameterLabel = parameter.label;
      } else if (
        Array.isArray(parameter.label) &&
        parameter.label.length === 2 &&
        Number.isInteger(parameter.label[0]) &&
        Number.isInteger(parameter.label[1]) &&
        parameter.label[0] >= 0 &&
        parameter.label[1] >= parameter.label[0] &&
        parameter.label[1] <= signature.label.length
      ) {
        parameterLabel = signature.label.slice(parameter.label[0], parameter.label[1]);
      } else {
        continue;
      }
      const name = parameterLabel.replace(/^(?:mut|in|out)\s+/, "").split(/\s*:/, 1)[0]?.trim();
      if (!name || !/^[A-Za-z_]\w*$/.test(name)) continue;
      hints.push({
        position: doc.positionAt(argumentStart),
        label: `${name}:`,
        kind: InlayHintKind.Parameter,
        paddingRight: true,
      });
    }
  }
}

function matchingParentheses(code: string, mask: Uint8Array): Map<number, number> {
  const stack: number[] = [];
  const pairs = new Map<number, number>();
  for (let index = 0; index < code.length; index++) {
    if (!mask[index]) continue;
    if (code[index] === "(") stack.push(index);
    else if (code[index] === ")") {
      const open = stack.pop();
      if (open !== undefined) pairs.set(open, index);
    }
  }
  return pairs;
}

function topLevelArguments(code: string, mask: Uint8Array, open: number, close: number): { start: number; end: number }[] {
  const result: { start: number; end: number }[] = [];
  let paren = 0, bracket = 0, brace = 0, argumentStart = open + 1;
  for (let index = open + 1; index < close; index++) {
    if (!mask[index]) continue;
    const char = code[index];
    if (char === "(" ) paren++;
    else if (char === ")") {
      if (paren === 0 && bracket === 0 && brace === 0) {
        if (index > argumentStart || result.length > 0) result.push({ start: argumentStart, end: index });
        return result;
      }
      paren = Math.max(0, paren - 1);
    } else if (char === "[") bracket++;
    else if (char === "]") bracket = Math.max(0, bracket - 1);
    else if (char === "{") brace++;
    else if (char === "}") brace = Math.max(0, brace - 1);
    else if (char === "," && paren === 0 && bracket === 0 && brace === 0) {
      result.push({ start: argumentStart, end: index });
      argumentStart = index + 1;
    }
  }
  if (argumentStart < close) result.push({ start: argumentStart, end: close });
  return result;
}

function findArgumentStart(text: string, spans: ReturnType<typeof scanLexical>["spans"], start: number, end: number): number {
  let offset = start;
  while (offset < end) {
    while (offset < end && /\s/.test(text[offset] ?? "")) offset++;
    const comment = spans.find((span) => span.kind === "comment" && span.start <= offset && offset < span.end);
    if (comment) { offset = comment.end; continue; }
    break;
  }
  return offset;
}

function literalAt(text: string, start: number, limit: number): { type: string; end: number } | undefined {
  let offset = start;
  while (offset < limit && /\s/.test(text[offset] ?? "")) offset++;
  const rest = text.slice(offset, limit);
  const quoted = /^(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])')/.exec(rest);
  let type: string | undefined;
  let length = 0;
  if (quoted) {
    type = "String";
    length = quoted[0].length;
  } else {
    const token = /^(?:true|false|0[xX][0-9A-Fa-f]+|0[bB][01]+|0[oO][0-7]+|\d+\.\d+(?:[eE][+-]?\d+)?|\d+[eE][+-]?\d+|\d+)/.exec(rest)?.[0];
    if (token) {
      type = token === "true" || token === "false" ? "Bool" : token.includes(".") || /[eE]/.test(token) ? "f64" : "i32";
      length = token.length;
    }
  }
  if (!type) return undefined;
  let after = offset + length;
  while (after < limit && /\s/.test(text[after] ?? "")) after++;
  if (after < limit && text[after] !== "\n" && text[after] !== "\r" && text[after] !== ")" && text[after] !== ",") return undefined;
  return { type, end: offset + length };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
