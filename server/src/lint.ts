import { DiagnosticSeverity, Position, Range } from "vscode-languageserver/node";
import type { Diagnostic } from "vscode-languageserver/node";
import { scanLexical } from "./lexical.js";

/** Conservative editor-only style checks. Syntax and semantic errors belong to Vitte. */
export interface LintOptions {
  maxLineLength?: number;
  allowTabs?: boolean;
  allowTrailingWhitespace?: boolean;
}

const DEFAULTS = { maxLineLength: 120, allowTabs: false, allowTrailingWhitespace: false } as const;

type LintCode = "format.tabs" | "format.trailingWhitespace" | "format.lineLength" | "note.todo";

function makeDiagnostic(
  line: number,
  start: number,
  end: number,
  message: string,
  severity: DiagnosticSeverity,
  uri: string,
  code: LintCode,
): Diagnostic {
  return {
    range: Range.create(Position.create(line, start), Position.create(line, end)),
    message,
    severity,
    source: "vitte-lint",
    code,
  };
}

export function lintText(text: string, uri = "file://unknown", options: LintOptions = {}): Diagnostic[] {
  const maxLineLength = Number.isFinite(options.maxLineLength)
    ? Math.max(40, Math.min(400, Math.floor(options.maxLineLength!)))
    : DEFAULTS.maxLineLength;
  const lines = text.split(/\r\n|\r|\n/);
  const diagnostics: Diagnostic[] = [];

  for (let line = 0; line < lines.length; line += 1) {
    const sourceLine = lines[line] ?? "";
    if (!options.allowTabs) {
      const tab = sourceLine.indexOf("\t");
      if (tab >= 0) diagnostics.push(makeDiagnostic(line, tab, tab + 1, "Use spaces instead of tabs.", DiagnosticSeverity.Warning, uri, "format.tabs"));
    }
    if (!options.allowTrailingWhitespace) {
      const trailing = /[ \t]+$/.exec(sourceLine);
      if (trailing?.index !== undefined) {
        diagnostics.push(makeDiagnostic(line, trailing.index, sourceLine.length, "Trailing whitespace.", DiagnosticSeverity.Hint, uri, "format.trailingWhitespace"));
      }
    }
    if (sourceLine.length > maxLineLength) {
      diagnostics.push(makeDiagnostic(line, maxLineLength, sourceLine.length, `Line is too long (${sourceLine.length} > ${maxLineLength}).`, DiagnosticSeverity.Information, uri, "format.lineLength"));
    }
  }

  const lineStarts = [0];
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === "\r" && text[index + 1] === "\n") { lineStarts.push(index + 2); index += 1; }
    else if (text[index] === "\r" || text[index] === "\n") lineStarts.push(index + 1);
  }
  for (const span of scanLexical(text).spans) {
    if (span.kind !== "comment") continue;
    const source = text.slice(span.start, span.end);
    const tags = /\b(TODO|FIXME|XXX)(:|\b)/g;
    let match: RegExpExecArray | null;
    while ((match = tags.exec(source))) {
      const absolute = span.start + match.index;
      let low = 0;
      let high = lineStarts.length;
      while (low + 1 < high) {
        const middle = (low + high) >>> 1;
        if ((lineStarts[middle] ?? 0) <= absolute) low = middle;
        else high = middle;
      }
      diagnostics.push(makeDiagnostic(low, absolute - (lineStarts[low] ?? 0), absolute - (lineStarts[low] ?? 0) + match[0].length, "Task marker in comment.", DiagnosticSeverity.Hint, uri, "note.todo"));
    }
  }

  return diagnostics;
}

/** Publish only advisory style markers; compiler-owned syntax and type diagnostics stay canonical. */
export function lintToPublishable(text: string, uri: string, options?: LintOptions): Diagnostic[] {
  return lintText(text, uri, options);
}
