import * as vscode from "vscode";
import { randomBytes } from "node:crypto";
import { summarizeWorkspaceDiagnostics, summarizeDiagnosticsByDirectory } from "../utils/diagnostics";
import type { LanguageClient } from "vscode-languageclient/node";
import type { ServerMetricEntry } from "../types/metrics";

type CommandCenterMetric = Pick<ServerMetricEntry, "name" | "averageMs"> & Pick<Partial<ServerMetricEntry>, "p95Ms">;

const COMMAND_CENTER_ACTIONS = [
  ["Doctor", "vitte.doctor"],
  ["Installation Guide", "vitte.openInstallationGuide"],
  ["Search Online Docs", "vitte.searchOnlineDocs"],
  ["Search Offline Docs", "vitte.searchOfflineDocs"],
  ["Perf Session", "vitte.exportPerfSession"],
  ["Module Graph", "vitte.moduleGraph.refresh"],
  ["Problems by Package", "vitte.packageProblems.refresh"],
  ["Export Workspace State", "vitte.exportWorkspaceState"],
] as const;
const COMMAND_CENTER_COMMANDS: ReadonlySet<string> = new Set(COMMAND_CENTER_ACTIONS.map(([, command]) => command));

export function isCommandCenterCommand(command: string): boolean {
  return COMMAND_CENTER_COMMANDS.has(command);
}

class CommandCenterProvider implements vscode.WebviewViewProvider {
  static readonly viewId = "vitteCommandCenter";
  private view: vscode.WebviewView | undefined;
  private refreshTimer: NodeJS.Timeout | undefined;
  private refreshGeneration = 0;
  private disposed = false;
  private readonly viewSubscriptions: vscode.Disposable[] = [];

  constructor(
    private readonly getClient: () => LanguageClient | undefined,
    private readonly hasCompiler: () => boolean,
  ) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    this.clearViewSubscriptions();
    this.view = view;
    view.webview.options = { enableScripts: true };
    this.viewSubscriptions.push(view.webview.onDidReceiveMessage(async (message: unknown) => {
      if (typeof message !== "object" || message === null || !("cmd" in message) || typeof message.cmd !== "string") return;
      const command = message.cmd;
      if (!isCommandCenterCommand(command)) return;
      try {
        await vscode.commands.executeCommand(command);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        void vscode.window.showErrorMessage(`Vitte Command Center action failed (${command}): ${detail}`);
        return;
      }
      void this.refresh();
    }));
    this.viewSubscriptions.push(view.onDidChangeVisibility(() => {
      if (view.visible) void this.refresh();
    }));
    this.viewSubscriptions.push(view.onDidDispose(() => {
      if (this.view !== view) return;
      this.view = undefined;
      this.refreshGeneration += 1;
      this.clearViewSubscriptions();
    }));
    void this.refresh();
  }

  async refresh(): Promise<void> {
    const view = this.view;
    if (!view || !view.visible || this.disposed) return;
    const generation = ++this.refreshGeneration;
    const summary = summarizeWorkspaceDiagnostics();
    const byDir = summarizeDiagnosticsByDirectory().slice(0, 10);
    let metrics: CommandCenterMetric[] = [];
    const client = this.getClient();
    if (client?.isRunning()) {
      try {
        const response = await client.sendRequest<unknown>("vitte/metrics");
        if (Array.isArray(response)) {
          metrics = response.filter(isCommandCenterMetric);
        } else {
          console.warn("[Vitte] Command Center received an invalid metrics response.");
        }
      } catch (error) {
        console.warn("[Vitte] Command Center could not load server metrics.", error);
      }
    }
    const slow = [...metrics].sort((a, b) => (b.p95Ms ?? b.averageMs) - (a.p95Ms ?? a.averageMs)).slice(0, 10);
    if (generation !== this.refreshGeneration || this.view !== view || this.disposed) return;
    view.webview.html = renderCommandCenterHtml(summary, byDir, slow, !this.hasCompiler());
  }

  scheduleRefresh(delayMs = 220): void {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = undefined;
      void this.refresh();
    }, delayMs);
  }

  dispose(): void {
    this.disposed = true;
    this.refreshGeneration += 1;
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = undefined;
    this.view = undefined;
    this.clearViewSubscriptions();
  }

  private clearViewSubscriptions(): void {
    for (const subscription of this.viewSubscriptions.splice(0)) subscription.dispose();
  }
}

export function renderCommandCenterHtml(
  summary: { errors: number; warnings: number; info: number; hints: number },
  byDir: { dir: string; errors: number; warnings: number }[],
  slow: CommandCenterMetric[],
  showInstallationGuide = false,
): string {
  const noisy = byDir.map((d) => `<li>${escapeHtml(d.dir)}: ${d.errors} errors, ${d.warnings} warnings</li>`).join("") || "<li>No noisy modules</li>";
  const slowRows = slow.map((s) => `<li>${escapeHtml(s.name)}: ${(s.p95Ms ?? s.averageMs).toFixed(1)} ms</li>`).join("") || "<li>No metric yet</li>";
  const nonce = randomBytes(16).toString("base64");
  const csp = `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}';`;
  const btn = COMMAND_CENTER_ACTIONS
    .filter(([, command]) => command !== "vitte.openInstallationGuide" || showInstallationGuide)
    .map(([label, cmd]) => `<button type="button" data-cmd="${cmd}" aria-label="${label}">${label}</button>`)
    .join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/><title>Vitte Command Center</title>
    <meta http-equiv="Content-Security-Policy" content="${csp}">
    <style nonce="${nonce}">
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
    ${showInstallationGuide ? '<p role="status">No Vitte compiler detected. Choose an installation guide for this system.</p>' : ""}
    <nav aria-label="Vitte workspace actions">${btn}</nav>
    <div class="grid">
      <section aria-labelledby="noisy-modules-title"><h2 id="noisy-modules-title">Top 10 noisy modules</h2><ul>${noisy}</ul></section>
      <section aria-labelledby="slow-files-title"><h2 id="slow-files-title">Top 10 slow files/features</h2><ul>${slowRows}</ul></section>
    </div>
    </main>
      <script nonce="${nonce}">
      const vscode = acquireVsCodeApi();
      document.querySelectorAll("button[data-cmd]").forEach((b)=>b.addEventListener("click",()=>vscode.postMessage({cmd:b.getAttribute("data-cmd")})));
    </script>
  </body></html>`;
}

function isCommandCenterMetric(value: unknown): value is CommandCenterMetric {
  if (typeof value !== "object" || value === null || !("name" in value) || !("averageMs" in value)) return false;
  if (typeof value.name !== "string" || typeof value.averageMs !== "number" || !Number.isFinite(value.averageMs)) return false;
  return !("p95Ms" in value) || value.p95Ms === undefined || (typeof value.p95Ms === "number" && Number.isFinite(value.p95Ms));
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;",
  })[character] ?? character);
}

export function registerCommandCenterView(
  context: vscode.ExtensionContext,
  getClient: () => LanguageClient | undefined,
  hasCompiler: () => boolean,
): void {
  const p = new CommandCenterProvider(getClient, hasCompiler);
  context.subscriptions.push(
    p,
    vscode.window.registerWebviewViewProvider(CommandCenterProvider.viewId, p, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.languages.onDidChangeDiagnostics(() => p.scheduleRefresh()),
    vscode.workspace.onDidChangeWorkspaceFolders(() => p.scheduleRefresh()),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (
        event.affectsConfiguration("vitte.compiler.path") ||
        event.affectsConfiguration("vitte.toolchain.root") ||
        event.affectsConfiguration("vitte.toolchainPath") ||
        event.affectsConfiguration("vitte.project.root") ||
        event.affectsConfiguration("vitte.lang")
      ) p.scheduleRefresh();
    }),
    vscode.commands.registerCommand("vitte.commandCenter.refresh", async () => {
      await vscode.commands.executeCommand("workbench.action.focusView", CommandCenterProvider.viewId);
      await p.refresh();
    }),
  );
}
