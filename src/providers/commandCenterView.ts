import * as vscode from "vscode";
import { summarizeWorkspaceDiagnostics, summarizeDiagnosticsByDirectory } from "../utils/diagnostics";
import type { LanguageClient } from "vscode-languageclient/node";
import type { ServerMetricEntry } from "../types/metrics";

class CommandCenterProvider implements vscode.WebviewViewProvider {
  static readonly viewId = "vitteCommandCenter";
  private view?: vscode.WebviewView;

  constructor(private readonly getClient: () => LanguageClient | undefined) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.webview.options = { enableScripts: true };
    view.webview.onDidReceiveMessage(async (m: { cmd?: string }) => {
      if (!m?.cmd) return;
      await vscode.commands.executeCommand(m.cmd);
      void this.refresh();
    });
    void this.refresh();
  }

  async refresh(): Promise<void> {
    if (!this.view) return;
    const summary = summarizeWorkspaceDiagnostics();
    const byDir = summarizeDiagnosticsByDirectory().slice(0, 8);
    let metrics: ServerMetricEntry[] = [];
    const client = this.getClient();
    if (client) {
      try { metrics = await client.sendRequest<ServerMetricEntry[]>("vitte/metrics"); } catch { /* ignore */ }
    }
    const slow = [...metrics].sort((a, b) => (b.p95Ms ?? b.averageMs) - (a.p95Ms ?? a.averageMs)).slice(0, 10);
    this.view.webview.html = renderCommandCenterHtml(summary, byDir, slow);
  }
}

export function renderCommandCenterHtml(
  summary: { errors: number; warnings: number; info: number; hints: number },
  byDir: { dir: string; errors: number; warnings: number }[],
  slow: { name: string; p95Ms?: number; averageMs: number }[]
): string {
  const noisy = byDir.map((d) => `<li>${escapeHtml(d.dir)}: ${d.errors} errors, ${d.warnings} warnings</li>`).join("") || "<li>No noisy modules</li>";
  const slowRows = slow.map((s) => `<li>${escapeHtml(s.name)}: ${(s.p95Ms ?? s.averageMs).toFixed(1)} ms</li>`).join("") || "<li>No metric yet</li>";
  const buttons = [
    ["Doctor", "vitte.doctor"],
    ["Perf Session", "vitte.exportPerfSession"],
    ["Module Graph", "vitte.moduleGraph.refresh"],
    ["Problems by Package", "vitte.packageProblems.refresh"],
    ["Export Workspace State", "vitte.exportWorkspaceState"],
  ] as const;
  const btn = buttons.map(([label, cmd]) => `<button type="button" data-cmd="${cmd}" aria-label="${label}">${label}</button>`).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/><title>Vitte Command Center</title><style>
    body{font-family:var(--vscode-font-family);padding:10px;color:var(--vscode-foreground);background:var(--vscode-sideBar-background)}
    .grid{display:grid;grid-template-columns:1fr 1fr;gap:12px}
    button{margin:4px;padding:6px 10px;min-height:32px;color:var(--vscode-button-foreground);background:var(--vscode-button-background);border:1px solid var(--vscode-button-border,transparent);cursor:pointer}
    button:hover{background:var(--vscode-button-hoverBackground)}
    :focus-visible{outline:2px solid var(--vscode-focusBorder);outline-offset:2px}
    h1{font-size:1.25em;margin:8px 0}h2{font-size:1.05em;margin:8px 0}
    ul{padding-left:18px}
    @media(forced-colors:active){button{border:1px solid ButtonText}button:hover{forced-color-adjust:none;background:Highlight;color:HighlightText}:focus-visible{outline-color:Highlight}}
  </style></head><body>
    <main aria-labelledby="command-center-title">
    <h1 id="command-center-title">Vitte Command Center</h1>
    <p id="diagnostics-summary" role="status" aria-live="polite">Diagnostics: ${summary.errors} errors, ${summary.warnings} warnings, ${summary.info} information, ${summary.hints} hints</p>
    <nav aria-label="Vitte workspace actions">${btn}</nav>
    <div class="grid">
      <section aria-labelledby="noisy-modules-title"><h2 id="noisy-modules-title">Top 10 noisy modules</h2><ul>${noisy}</ul></section>
      <section aria-labelledby="slow-files-title"><h2 id="slow-files-title">Top 10 slow files/features</h2><ul>${slowRows}</ul></section>
    </div>
    </main>
    <script>
      const vscode = acquireVsCodeApi();
      document.querySelectorAll("button[data-cmd]").forEach((b)=>b.addEventListener("click",()=>vscode.postMessage({cmd:b.getAttribute("data-cmd")})));
    </script>
  </body></html>`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;",
  })[character] ?? character);
}

export function registerCommandCenterView(context: vscode.ExtensionContext, getClient: () => LanguageClient | undefined): void {
  const p = new CommandCenterProvider(getClient);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(CommandCenterProvider.viewId, p, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.languages.onDidChangeDiagnostics(() => void p.refresh()),
    vscode.commands.registerCommand("vitte.commandCenter.refresh", async () => p.refresh()),
  );
}
