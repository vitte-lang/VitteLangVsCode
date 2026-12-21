import * as path from "node:path";
import { spawnManaged } from "../utils/managedProcesses";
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
