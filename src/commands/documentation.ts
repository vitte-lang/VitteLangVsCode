import * as vscode from "vscode";

export const OFFLINE_DOCS_VERSION = "1.0_12.2026_3";

export const INSTALLATION_DOCS = [
  {
    id: "overview",
    title: "Installation & Package Managers",
    summary: "Compare Vitte installation choices and current availability.",
    url: "https://vitte-lang.org/installation/",
    offlinePath: "docs/offline/installation.md",
  },
  {
    id: "macports",
    title: "Install with MacPorts",
    summary: "Native macOS ARM64 and Intel installation using the Vitte overlay.",
    url: "https://vitte-lang.org/installation/macports/",
    offlinePath: "docs/offline/macports.md",
  },
  {
    id: "apt",
    title: "Install with APT",
    summary: "APT publication status and CI-tested Debian/Ubuntu targets.",
    url: "https://vitte-lang.org/installation/apt/",
    offlinePath: "docs/offline/apt.md",
  },
  {
    id: "homebrew",
    title: "Install with Homebrew",
    summary: "Native macOS and Linux installation using the Vitte tap.",
    url: "https://vitte-lang.org/installation/homebrew/",
    offlinePath: "docs/offline/homebrew.md",
  },
] as const;

export function registerDocumentationCommands(context: vscode.ExtensionContext): void {
  const entries = INSTALLATION_DOCS.map((page) => ({
    label: page.title,
    description: page.summary,
    url: page.url,
    offlinePath: page.offlinePath,
    id: page.id,
  }));

  context.subscriptions.push(
    vscode.commands.registerCommand("vitte.searchOnlineDocs", async () => {
      const selected = await vscode.window.showQuickPick(entries, {
        placeHolder: "Search the official Vitte documentation",
        matchOnDescription: true,
      });
      if (!selected) return;
      const opened = await vscode.env.openExternal(vscode.Uri.parse(selected.url));
      if (!opened) void vscode.window.showErrorMessage(`Could not open ${selected.url}`);
    }),
    vscode.commands.registerCommand("vitte.searchOfflineDocs", async () => {
      const selected = await vscode.window.showQuickPick(entries, {
        placeHolder: `Search offline Vitte docs (cache ${OFFLINE_DOCS_VERSION})`,
        matchOnDescription: true,
      });
      if (!selected) return;
      try {
        const document = await vscode.workspace.openTextDocument(
          vscode.Uri.joinPath(context.extensionUri, selected.offlinePath),
        );
        await vscode.window.showTextDocument(document, { preview: false });
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        void vscode.window.showErrorMessage(`Could not open offline documentation: ${detail}`);
      }
    }),
    vscode.commands.registerCommand("vitte.openInstallationGuide", async () => {
      const preferredId = process.platform === "darwin" ? "homebrew" : "overview";
      const guide = INSTALLATION_DOCS.find((page) => page.id === preferredId);
      if (!guide) {
        void vscode.window.showErrorMessage("The Vitte installation guide is missing from the documentation index.");
        return;
      }
      const opened = await vscode.env.openExternal(vscode.Uri.parse(guide.url));
      if (!opened) void vscode.window.showErrorMessage(`Could not open ${guide.url}`);
    }),
  );
}
