import * as path from "node:path";
import * as vscode from "vscode";
import { uiText } from "../utils/uiText";

type ProjectNode = WorkspaceNode | GroupNode | DirectoryNode | FileNode | StatusNode | MessageNode;

interface WorkspaceNode {
  kind: "workspace";
  id: string;
  folder: vscode.WorkspaceFolder;
}

interface GroupNode {
  kind: "group";
  id: string;
  label: string;
  icon: string;
  expanded?: boolean;
  children: ProjectNode[];
}

interface DirectoryNode {
  kind: "directory";
  id: string;
  uri: vscode.Uri;
  depth: number;
  includeConfigFiles?: boolean;
}

interface FileNode {
  kind: "file";
  id: string;
  uri: vscode.Uri;
}

interface StatusNode {
  kind: "status";
  id: string;
  label: string;
  description: string;
  icon: string;
  tooltip?: string;
  command?: string;
}

interface MessageNode {
  kind: "message";
  id: string;
  label: string;
  description?: string;
  command?: string;
}

export interface ProjectViewStatus {
  server: string;
  serverReady: boolean;
  compiler: string;
  compilerVerified: boolean;
  compilerPath?: string;
}

const MAX_DIRECTORY_ENTRIES = 120;
const MAX_DIRECTORY_DEPTH = 12;
const IGNORED_DIRECTORIES = new Set([
  ".git", "node_modules", "vendor", "target", "build", "dist", "out", "coverage", ".cache",
]);

export class ProjectViewProvider implements vscode.TreeDataProvider<ProjectNode>, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<ProjectNode | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;
  private readonly directoryCache = new Map<string, ProjectNode[]>();
  private refreshTimer: NodeJS.Timeout | undefined;
  private disposed = false;

  constructor(private readonly readStatus: (folder: vscode.WorkspaceFolder) => ProjectViewStatus) {}

  refresh(): void {
    this.directoryCache.clear();
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = undefined;
      if (!this.disposed) this.emitter.fire(undefined);
    }, 100);
  }

  dispose(): void {
    this.disposed = true;
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = undefined;
    this.directoryCache.clear();
    this.emitter.dispose();
  }

  getTreeItem(node: ProjectNode): vscode.TreeItem {
    switch (node.kind) {
      case "workspace": {
        const item = new vscode.TreeItem(node.folder.name, vscode.TreeItemCollapsibleState.Expanded);
        item.id = node.id;
        item.contextValue = "vitteProjectWorkspace";
        item.iconPath = new vscode.ThemeIcon("root-folder");
        item.tooltip = node.folder.uri.fsPath;
        return item;
      }
      case "group": {
        const item = new vscode.TreeItem(
          node.label,
          node.expanded ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed,
        );
        item.id = node.id;
        item.contextValue = "vitteProjectGroup";
        item.iconPath = new vscode.ThemeIcon(node.icon);
        return item;
      }
      case "directory": {
        const item = new vscode.TreeItem(path.basename(node.uri.fsPath), vscode.TreeItemCollapsibleState.Collapsed);
        item.id = node.id;
        item.contextValue = "vitteProjectDirectory";
        item.resourceUri = node.uri;
        item.iconPath = vscode.ThemeIcon.Folder;
        item.tooltip = node.uri.fsPath;
        return item;
      }
      case "file": {
        const item = new vscode.TreeItem(path.basename(node.uri.fsPath), vscode.TreeItemCollapsibleState.None);
        item.id = node.id;
        item.contextValue = "vitteProjectFile";
        item.resourceUri = node.uri;
        item.iconPath = vscode.ThemeIcon.File;
        item.tooltip = node.uri.fsPath;
        item.command = {
          command: "vscode.open",
          title: uiText("Open file", "Ouvrir le fichier"),
          arguments: [node.uri],
        };
        return item;
      }
      case "status": {
        const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.None);
        item.id = node.id;
        item.contextValue = "vitteProjectStatus";
        item.description = node.description;
        item.tooltip = node.tooltip ?? `${node.label}: ${node.description}`;
        item.iconPath = new vscode.ThemeIcon(node.icon);
        if (node.command) item.command = { command: node.command, title: node.label };
        return item;
      }
      case "message": {
        const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.None);
        item.id = node.id;
        item.contextValue = "vitteProjectMessage";
        if (node.description) item.description = node.description;
        if (node.command) item.command = { command: node.command, title: node.label };
        return item;
      }
    }
    return new vscode.TreeItem("Unsupported project item");
  }

  async getChildren(node?: ProjectNode): Promise<ProjectNode[]> {
    if (!node) {
      const folders = vscode.workspace.workspaceFolders ?? [];
      if (folders.length === 0) {
        return [{
          kind: "message",
          id: "vitte-project-no-workspace",
          label: uiText("Open a folder to view the Vitte project", "Ouvrez un dossier pour afficher le projet Vitte"),
          command: "workbench.action.files.openFolder",
        }];
      }
      return folders.map((folder) => ({
        kind: "workspace",
        id: `workspace:${folder.uri.toString()}`,
        folder,
      }));
    }

    if (node.kind === "group") return node.children;
    if (node.kind === "workspace") return this.getWorkspaceChildren(node.folder);
    if (node.kind === "directory") return this.getDirectoryChildren(node.uri, node.depth, node.includeConfigFiles);
    return [];
  }

  private async getWorkspaceChildren(folder: vscode.WorkspaceFolder): Promise<ProjectNode[]> {
    const status = this.readStatus(folder);
    const statusGroup: GroupNode = {
      kind: "group",
      id: `status:${folder.uri.toString()}`,
      label: uiText("Status", "État"),
      icon: "pulse",
      expanded: true,
      children: [
        {
          kind: "status",
          id: `server:${folder.uri.toString()}`,
          label: uiText("Language server", "Serveur de langage"),
          description: status.server,
          tooltip: uiText("Open the Vitte language server output.", "Ouvrir la sortie du serveur de langage Vitte."),
          icon: status.serverReady ? "check" : "server-process",
          command: "vitte.showServerLog",
        },
        {
          kind: "status",
          id: `compiler:${folder.uri.toString()}`,
          label: uiText("Compiler", "Compilateur"),
          description: status.compiler,
          tooltip: status.compilerPath ?? status.compiler,
          icon: status.compilerVerified ? "verified" : "warning",
          command: "vitte.selectRuntime",
        },
      ],
    };

    let entries: [string, vscode.FileType][];
    try {
      entries = await vscode.workspace.fs.readDirectory(folder.uri);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return [
        statusGroup,
        {
          kind: "group",
          id: `workspace-error:${folder.uri.toString()}`,
          label: uiText("Project files unavailable", "Fichiers du projet indisponibles"),
          icon: "error",
          children: [{
            kind: "message",
            id: `error:${folder.uri.toString()}`,
            label: uiText("Could not read this folder", "Impossible de lire ce dossier"),
            description: detail,
          }],
        },
      ];
    }

    const sorted = entries.slice().sort(([left], [right]) => left.localeCompare(right));
    const sourceEntries = sorted.filter(([name, type]) => {
      if (type === vscode.FileType.Directory) return !IGNORED_DIRECTORIES.has(name) && !name.startsWith(".");
      return type === vscode.FileType.File && /\.(?:vit|vitl)$/i.test(name);
    });
    const sourceChildren: ProjectNode[] = sourceEntries
      .slice(0, MAX_DIRECTORY_ENTRIES)
      .map(([name, type]): ProjectNode => {
        const uri = vscode.Uri.joinPath(folder.uri, name);
        if (type === vscode.FileType.Directory) {
          return { kind: "directory", id: `directory:${uri.toString()}`, uri, depth: 0 };
        }
        return { kind: "file", id: `file:${uri.toString()}`, uri };
      });
    if (sourceEntries.length > MAX_DIRECTORY_ENTRIES) sourceChildren.push(this.truncatedMessage(folder.uri));

    const configChildren: ProjectNode[] = sorted
      .filter(([name, type]) => type === vscode.FileType.File && ["vitte.toml", "Vitte.toml", "package.json", "README.md"].includes(name))
      .map(([name]) => {
        const uri = vscode.Uri.joinPath(folder.uri, name);
        return { kind: "file", id: `file:${uri.toString()}`, uri };
      });

    for (const directoryName of [".vitte", ".vscode"]) {
      const configDirectory = sorted.find(([name, type]) => name === directoryName && type === vscode.FileType.Directory);
      if (configDirectory) {
        configChildren.push({
          kind: "directory",
          id: `directory:${folder.uri.toString()}:${directoryName}`,
          uri: vscode.Uri.joinPath(folder.uri, directoryName),
          depth: 0,
          includeConfigFiles: true,
        });
      }
    }

    if (sourceChildren.length === 0) {
      sourceChildren.push({
        kind: "message",
        id: `no-sources:${folder.uri.toString()}`,
        label: uiText("No source files or folders found", "Aucun fichier source ou dossier trouvé"),
      });
    }
    if (configChildren.length === 0) {
      configChildren.push({
        kind: "message",
        id: `no-config:${folder.uri.toString()}`,
        label: uiText("No project configuration found", "Aucune configuration de projet trouvée"),
      });
    }

    return [
      statusGroup,
      {
        kind: "group",
        id: `sources:${folder.uri.toString()}`,
        label: uiText("Sources and packages", "Sources et paquets"),
        icon: "files",
        children: sourceChildren,
      },
      {
        kind: "group",
        id: `config:${folder.uri.toString()}`,
        label: uiText("Project files", "Fichiers du projet"),
        icon: "settings-gear",
        children: configChildren,
      },
    ];
  }

  private truncatedMessage(uri: vscode.Uri): MessageNode {
    return {
      kind: "message",
      id: `truncated:${uri.toString()}`,
      label: uiText(
        `Showing the first ${MAX_DIRECTORY_ENTRIES} entries`,
        `Affichage des ${MAX_DIRECTORY_ENTRIES} premières entrées`,
      ),
      description: uiText(
        "Use the VS Code Explorer to browse the full folder.",
        "Utilisez l’Explorateur VS Code pour parcourir tout le dossier.",
      ),
    };
  }

  private async getDirectoryChildren(uri: vscode.Uri, depth: number, includeConfigFiles = false): Promise<ProjectNode[]> {
    const cached = this.directoryCache.get(uri.toString());
    if (cached) return cached;
    if (depth >= MAX_DIRECTORY_DEPTH) {
      return [{
        kind: "message",
        id: `depth:${uri.toString()}`,
        label: uiText("Maximum folder depth reached", "Profondeur maximale atteinte"),
      }];
    }

    let entries: [string, vscode.FileType][];
    try {
      entries = await vscode.workspace.fs.readDirectory(uri);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return [{
        kind: "message",
        id: `read-error:${uri.toString()}`,
        label: uiText("Could not read this folder", "Impossible de lire ce dossier"),
        description: detail,
      }];
    }

    const eligible = entries
      .filter(([name, type]) => !name.startsWith(".") && (type !== vscode.FileType.Directory || !IGNORED_DIRECTORIES.has(name)))
      .filter(([name, type]) => type === vscode.FileType.Directory || (type === vscode.FileType.File && (
        /\.(?:vit|vitl)$/i.test(name) || (includeConfigFiles && /\.(?:toml|json|jsonc|md|yaml|yml)$/i.test(name))
      )))
      .sort(([leftName, leftType], [rightName, rightType]) => {
        const leftDirectory = leftType === vscode.FileType.Directory;
        const rightDirectory = rightType === vscode.FileType.Directory;
        if (leftDirectory !== rightDirectory) return leftDirectory ? -1 : 1;
        return leftName.localeCompare(rightName);
      });

    const children = eligible.slice(0, MAX_DIRECTORY_ENTRIES)
      .map(([name, type]): ProjectNode => {
        const childUri = vscode.Uri.joinPath(uri, name);
        if (type === vscode.FileType.Directory) {
          return {
            kind: "directory",
            id: `directory:${childUri.toString()}`,
            uri: childUri,
            depth: depth + 1,
            includeConfigFiles,
          };
        }
        return { kind: "file", id: `file:${childUri.toString()}`, uri: childUri };
      });

    if (eligible.length > MAX_DIRECTORY_ENTRIES) children.push(this.truncatedMessage(uri));
    if (children.length === 0) {
      children.push({
        kind: "message",
        id: `empty:${uri.toString()}`,
        label: uiText("No Vitte source files in this folder", "Aucun fichier source Vitte dans ce dossier"),
      });
    }

    this.directoryCache.set(uri.toString(), children);
    return children;
  }
}

export function registerProjectView(
  context: vscode.ExtensionContext,
  readStatus: (folder: vscode.WorkspaceFolder) => ProjectViewStatus,
): ProjectViewProvider {
  const provider = new ProjectViewProvider(readStatus);
  const tree = vscode.window.createTreeView<ProjectNode>("vitteProject", {
    treeDataProvider: provider,
    showCollapseAll: true,
  });
  const refresh = () => provider.refresh();

  context.subscriptions.push(
    provider,
    tree,
    vscode.commands.registerCommand("vitte.project.open", () => vscode.commands.executeCommand("vitteProject.focus")),
    vscode.commands.registerCommand("vitte.project.refresh", refresh),
    vscode.workspace.onDidChangeWorkspaceFolders(refresh),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (
        event.affectsConfiguration("vitte.compiler.path") ||
        event.affectsConfiguration("vitte.toolchain.root") ||
        event.affectsConfiguration("vitte.toolchainPath") ||
        event.affectsConfiguration("vitte.project.root") ||
        event.affectsConfiguration("vitte.build.target") ||
        event.affectsConfiguration("vitte.lang")
      ) refresh();
    }),
  );

  for (const pattern of [
    "**/*.{vit,vitl}",
    "**/{vitte.toml,Vitte.toml,package.json,README.md}",
    "**/.vitte/**",
    "**/.vscode/**",
  ]) {
    const watcher = vscode.workspace.createFileSystemWatcher(pattern);
    context.subscriptions.push(watcher, watcher.onDidCreate(refresh), watcher.onDidDelete(refresh));
  }
  refresh();
  return provider;
}
