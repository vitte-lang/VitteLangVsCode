import * as path from "node:path";
import { spawnManaged } from "../utils/managedProcesses";
import { scopedFormatEdit } from "../utils/formattingEdits";
import { getToolchain } from "../utils/toolchain";
import * as vscode from "vscode";

const FORMAT_TIMEOUT_MS = 15_000;
const MAX_FORMAT_OUTPUT_BYTES = 16 * 1024 * 1024;

/** Register the compiler-owned formatter for Vitte source documents. */
export function registerVitteFormatting(context: vscode.ExtensionContext): void {
  context.subscriptions.push(vscode.languages.registerDocumentFormattingEditProvider(
    { language: "vit", scheme: "file" },
    {
      async provideDocumentFormattingEdits(document, _options, token) {
        const formatted = await formatWithCompiler(document, token, context);
        if (formatted === undefined || formatted === document.getText()) return [];
        return [vscode.TextEdit.replace(fullDocumentRange(document), formatted)];
      },
    },
  ));
  context.subscriptions.push(vscode.languages.registerDocumentRangeFormattingEditProvider(
    { language: "vit", scheme: "file" },
    {
      async provideDocumentRangeFormattingEdits(document, range, _options, token) {
        return formatScopedRange(document, range.start.line, range.end.line, token, context);
      },
    },
  ));
  context.subscriptions.push(vscode.languages.registerOnTypeFormattingEditProvider(
    { language: "vit", scheme: "file" },
    {
      async provideOnTypeFormattingEdits(document, position, character, _options, token) {
        if (character !== "\n") return [];
        return formatScopedRange(document, Math.max(0, position.line - 1), position.line, token, context);
      },
    },
    "\n",
  ));
}

/** Format a document with the formatter shipped alongside the selected compiler. */
export async function provideVitteFormattingEdits(
  document: vscode.TextDocument,
  token: vscode.CancellationToken,
  context?: vscode.ExtensionContext,
): Promise<vscode.TextEdit[]> {
  const formatted = await formatWithCompiler(document, token, context);
  if (formatted === undefined || formatted === document.getText()) return [];
  return [vscode.TextEdit.replace(fullDocumentRange(document), formatted)];
}

async function formatScopedRange(
  document: vscode.TextDocument,
  startLine: number,
  endLine: number,
  token: vscode.CancellationToken,
  context?: vscode.ExtensionContext,
): Promise<vscode.TextEdit[]> {
  const formatted = await formatWithCompiler(document, token, context);
  if (formatted === undefined) return [];
  const edit = scopedFormatEdit(document.getText(), formatted, startLine, endLine);
  if (!edit) return [];
  return [vscode.TextEdit.replace(
    new vscode.Range(document.positionAt(edit.start), document.positionAt(edit.end)),
    edit.text,
  )];
}

async function formatWithCompiler(
  document: vscode.TextDocument,
  token: vscode.CancellationToken,
  context?: vscode.ExtensionContext,
): Promise<string | undefined> {
  if (!vscode.workspace.isTrusted || token.isCancellationRequested) return undefined;

  const toolchain = await getToolchain(context, false);
  const formatter = toolchain.bins.fmt;
  if (!formatter) return undefined;

  return new Promise<string | undefined>((resolve) => {
    const child = spawnManaged(formatter, ["--stdin", "--path", document.uri.fsPath], {
      cwd: path.dirname(document.uri.fsPath),
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let outputBytes = 0;
    let settled = false;
    const finish = (value: string | undefined): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      cancellation.dispose();
      resolve(value);
    };
    const timeout = setTimeout(() => {
      child.kill();
      finish(undefined);
    }, FORMAT_TIMEOUT_MS);
    const cancellation = token.onCancellationRequested(() => {
      child.kill();
      finish(undefined);
    });

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      outputBytes += Buffer.byteLength(chunk, "utf8");
      if (outputBytes > MAX_FORMAT_OUTPUT_BYTES) {
        child.kill();
        finish(undefined);
        return;
      }
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      if (stderr.length < 8_192) stderr += chunk.slice(0, 8_192 - stderr.length);
    });
    child.once("error", () => finish(undefined));
    child.once("close", (code) => finish(code === 0 ? stdout : undefined));
    child.stdin?.once("error", () => finish(undefined));
    child.stdin?.end(document.getText());
  });
}

function fullDocumentRange(document: vscode.TextDocument): vscode.Range {
  return new vscode.Range(new vscode.Position(0, 0), document.lineAt(document.lineCount - 1).range.end);
}
