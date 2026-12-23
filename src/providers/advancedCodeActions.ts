import * as path from "node:path";
import * as vscode from "vscode";
import { compilerSuggestionsFor } from "../utils/compilerDiagnostics";

function diagnosticCodeText(diagnostic: vscode.Diagnostic): string {
  const raw = diagnostic.code;
  if (typeof raw === "string" || typeof raw === "number") return String(raw);
  if (raw && typeof raw === "object" && "value" in raw) {
    const value = (raw as { value?: unknown }).value;
    if (typeof value === "string" || typeof value === "number") return String(value);
  }
  return "";
}

function canonicalCode(diagnostic: vscode.Diagnostic): string | undefined {
  const value = diagnosticCodeText(diagnostic).trim().toUpperCase();
  if (!value) return undefined;
  const code = value.slice(value.lastIndexOf(":") + 1).trim();
  return code || undefined;
}

function explainableDiagnosticCode(diagnostic: vscode.Diagnostic): string | undefined {
  const code = canonicalCode(diagnostic);
  return code && (/^E\d{4}$/.test(code) || /^VITTE-[A-Z]\d{4}$/.test(code)) ? code : undefined;
}

function isSupportedCompilerSuggestion(suggestion: ReturnType<typeof compilerSuggestionsFor>[number]): boolean {
  const kind = `${suggestion.kind ?? ""} ${suggestion.message}`.toLowerCase();
  const replacement = suggestion.replacement ?? "";
  const importOrQualification = /import|qualif/.test(kind)
    || /^\s*(?:#import|use|import|pull)\b/.test(replacement)
    || /[A-Za-z_][A-Za-z0-9_]*\s*::\s*[A-Za-z_][A-Za-z0-9_]*/.test(replacement);
  if (importOrQualification) {
    const action = (suggestion.kind ?? "").toLowerCase().replace(/[_ ]/g, "-");
    const exactImport = /^\s*#import\s*<[^<>\r\n]+>\s*;?\s*(?:\r?\n)?$/.test(replacement);
    return action === "add-import"
      && suggestion.applicability === "machine-applicable"
      && suggestion.candidateCount === 1
      && suggestion.destinationCount === 1
      && Boolean(suggestion.candidate?.trim())
      && Boolean(suggestion.destination?.trim())
      && exactImport;
  }
  return !importOrQualification;
}

function compilerSuggestionTitle(message: string): string {
  const firstSentence = message.replace(/\s+/g, " ").trim().split(/(?<=[.!?])\s/, 1)[0] ?? "";
  const concise = firstSentence.length > 68 ? `${firstSentence.slice(0, 65).trimEnd()}…` : firstSentence;
  return `Vitte: ${concise || "Apply compiler-proven fix"}`;
}

function buildCompilerSuggestionQuickFixes(document: vscode.TextDocument, diagnostic: vscode.Diagnostic): vscode.CodeAction[] {
  if (!String(diagnostic.source ?? "").startsWith("vitte") || diagnostic.severity !== vscode.DiagnosticSeverity.Error) return [];
  const code = canonicalCode(diagnostic);
  if (!code) return [];
  const start = document.offsetAt(diagnostic.range.start);
  const end = document.offsetAt(diagnostic.range.end);
  return compilerSuggestionsFor(document.uri.toString(), code, start, end).flatMap((suggestion) => {
    if (suggestion.applicability !== "machine-applicable" || suggestion.replacement === undefined) return [];
    if (!suggestion.message.trim() || /^apply (?:the )?(?:compiler )?(?:suggestion|fix)$/i.test(suggestion.message.trim())) return [];
    // The current compiler does not provide a Vitte-aware import-fix contract.
    // Keep compiler suggestions that edit expressions or punctuation only.
    if (!isSupportedCompilerSuggestion(suggestion)) return [];
    if (!suggestion.source || path.resolve(suggestion.source) !== path.resolve(document.uri.fsPath)) return [];
    if (suggestion.start < 0 || suggestion.end < suggestion.start || suggestion.end > document.getText().length) return [];

    const action = new vscode.CodeAction(compilerSuggestionTitle(suggestion.message), vscode.CodeActionKind.QuickFix);
    action.isPreferred = false;
    action.diagnostics = [diagnostic];
    action.edit = new vscode.WorkspaceEdit();
    action.edit.replace(
      document.uri,
      new vscode.Range(document.positionAt(suggestion.start), document.positionAt(suggestion.end)),
      suggestion.replacement,
    );
    return [action];
  });
}

interface SafeFixAllEdit {
  range: vscode.Range;
  replacement: string;
  diagnostic: vscode.Diagnostic;
}

function safeFixAllAction(document: vscode.TextDocument, diagnostics: readonly vscode.Diagnostic[]): vscode.CodeAction | undefined {
  const candidates: SafeFixAllEdit[] = [];
  for (const diagnostic of diagnostics) {
    const code = diagnosticCodeText(diagnostic).toLowerCase();
    if (code === "format.trailingwhitespace" || code === "format.tabs") {
      const line = document.lineAt(diagnostic.range.start.line);
      let updated = line.text;
      if (code === "format.trailingwhitespace") updated = updated.replace(/[ \t]+$/g, "");
      else updated = updated.replace(/\t/g, "  ");
      if (updated !== line.text) candidates.push({ range: line.range, replacement: updated, diagnostic });
      continue;
    }
    if (!String(diagnostic.source ?? "").startsWith("vitte") || diagnostic.severity !== vscode.DiagnosticSeverity.Error) continue;
    const codeValue = canonicalCode(diagnostic);
    if (!codeValue) continue;
    const safe = compilerSuggestionsFor(
      document.uri.toString(),
      codeValue,
      document.offsetAt(diagnostic.range.start),
      document.offsetAt(diagnostic.range.end),
    ).filter((suggestion) => suggestion.applicability === "machine-applicable"
      && suggestion.replacement !== undefined
      && isSupportedCompilerSuggestion(suggestion)
      && suggestion.source !== undefined
      && path.resolve(suggestion.source) === path.resolve(document.uri.fsPath)
      && suggestion.start >= 0
      && suggestion.end >= suggestion.start
      && suggestion.end <= document.getText().length);
    // Alternative fixes are useful as individual quick fixes, but Fix All may
    // apply a diagnostic only when the compiler supplied exactly one safe edit.
    if (safe.length !== 1) continue;
    const suggestion = safe[0]!;
    candidates.push({
      range: new vscode.Range(document.positionAt(suggestion.start), document.positionAt(suggestion.end)),
      replacement: suggestion.replacement!,
      diagnostic,
    });
  }
  if (candidates.length === 0) return undefined;

  candidates.sort((left, right) => left.range.start.compareTo(right.range.start)
    || left.range.end.compareTo(right.range.end));
  const overlaps = (left: vscode.Range, right: vscode.Range): boolean => {
    const leftStart = document.offsetAt(left.start);
    const leftEnd = document.offsetAt(left.end);
    const rightStart = document.offsetAt(right.start);
    const rightEnd = document.offsetAt(right.end);
    if (leftStart === leftEnd && rightStart === rightEnd) return leftStart === rightStart;
    if (leftStart === leftEnd) return leftStart >= rightStart && leftStart <= rightEnd;
    if (rightStart === rightEnd) return rightStart >= leftStart && rightStart <= leftEnd;
    return leftStart < rightEnd && rightStart < leftEnd;
  };
  const conflicted = new Set<number>();
  for (let left = 0; left < candidates.length; left += 1) {
    for (let right = left + 1; right < candidates.length; right += 1) {
      if (overlaps(candidates[left]!.range, candidates[right]!.range)) {
        conflicted.add(left);
        conflicted.add(right);
      }
    }
  }
  const accepted = candidates.filter((_candidate, index) => !conflicted.has(index));
  if (accepted.length === 0) return undefined;

  const action = new vscode.CodeAction("Vitte: Fix all unique compiler-proven and safe diagnostics", vscode.CodeActionKind.SourceFixAll.append("vitte"));
  action.isPreferred = false;
  action.diagnostics = [...new Set(accepted.map((item) => item.diagnostic))];
  action.edit = new vscode.WorkspaceEdit();
  for (const edit of accepted) action.edit.replace(document.uri, edit.range, edit.replacement);
  return action;
}

function advisoryAction(
  title: string,
  command: string,
  document: vscode.TextDocument,
  diagnostic: vscode.Diagnostic,
): vscode.CodeAction {
  const action = new vscode.CodeAction(`Vitte (advisory): ${title}`, vscode.CodeActionKind.Empty);
  action.diagnostics = [diagnostic];
  action.command = {
    command,
    title,
    arguments: [{ uri: document.uri, diagnostic }],
  };
  return action;
}

export function registerAdvancedCodeActions(context: vscode.ExtensionContext): void {
  const provider: vscode.CodeActionProvider = {
    provideCodeActions(document, _range, ctx) {
      if (!["vitte", "vit"].includes(document.languageId)) return [];
      const actions: vscode.CodeAction[] = [];

      for (const diagnostic of ctx.diagnostics) {
        const code = diagnosticCodeText(diagnostic);
        const doctorCode = code.toUpperCase().startsWith("DOCTOR:")
          ? code.slice("DOCTOR:".length)
          : code.toUpperCase().startsWith("DOCTOR_") ? code.slice("DOCTOR_".length) : "";
        if (doctorCode) {
          const tool = doctorCode.replace(/[_:].*$/, "").toLowerCase();
          const action = new vscode.CodeAction(`Vitte (advisory): rerun Doctor ${tool}`, vscode.CodeActionKind.Empty);
          action.diagnostics = [diagnostic];
          action.command = { command: "vitte.doctor.runTool", title: "Rerun Doctor tool", arguments: [tool] };
          actions.push(action);
        }

        if (String(diagnostic.source ?? "").startsWith("vitte")) {
          actions.push(advisoryAction("Explain this diagnostic", "vitte.diagnostics.explain", document, diagnostic));
        }
        if (explainableDiagnosticCode(diagnostic)) {
          actions.push(advisoryAction("Open diagnostics documentation", "vitte.diagnostics.openDoc", document, diagnostic));
          actions.push(advisoryAction("Copy explain command", "vitte.diagnostics.copyExplainCommand", document, diagnostic));
        }

        actions.push(...buildCompilerSuggestionQuickFixes(document, diagnostic));
      }
      const fixAll = safeFixAllAction(document, ctx.diagnostics);
      if (fixAll) actions.push(fixAll);
      return actions;
    },
  };

  context.subscriptions.push(vscode.languages.registerCodeActionsProvider(
    [{ language: "vitte" }, { language: "vit" }],
    provider,
    { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix, vscode.CodeActionKind.Empty, vscode.CodeActionKind.SourceFixAll.append("vitte")] },
  ));
}
