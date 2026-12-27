import * as vscode from "vscode";
import * as path from "node:path";

interface NodeInfo {
  id: string;
  file: string;
  errors: number;
}

interface EdgeInfo {
  source: string;
  target: string;
}

interface GraphData {
  nodes: NodeInfo[];
  edges: EdgeInfo[];
  focus?: string;
  statusMessage?: string;
}

function activeModule(): string | undefined {
  const editor = vscode.window.activeTextEditor;
  if (!editor) return undefined;
  return moduleId(editor.document.uri);
}

function moduleId(uri: vscode.Uri): string {
  let relative = vscode.workspace.asRelativePath(uri, false).replace(/\\/g, "/");
  relative = relative.replace(/\.(?:vit|vitl)$/i, "");
  return relative.replace(/(?:^|\/)mod$/i, "").replace(/^\/+/, "");
}

async function buildGraph(token: vscode.CancellationToken): Promise<GraphData | undefined> {
  const files = await vscode.workspace.findFiles("**/*.{vit,vitl}", "**/{node_modules,.git,out,dist,build}/**", 4000, token);
  if (token.isCancellationRequested) return undefined;
  const nodeMap = new Map<string, NodeInfo>();
  const edges: EdgeInfo[] = [];
  const diagMap = new Map<string, number>();
  const targets = new Map<string, Set<string>>();
  const sources: { uri: vscode.Uri; id: string; text: string }[] = [];
  for (const [uri, diags] of vscode.languages.getDiagnostics()) {
    diagMap.set(uri.toString(), diags.filter((d) => (d.severity ?? vscode.DiagnosticSeverity.Hint) <= vscode.DiagnosticSeverity.Warning).length);
  }

  for (const uri of files) {
    if (token.isCancellationRequested) return undefined;
    let text = "";
    try {
      text = Buffer.from(await vscode.workspace.fs.readFile(uri)).toString("utf8");
    } catch {
      continue;
    }
    if (token.isCancellationRequested) return undefined;
    const id = moduleId(uri);
    sources.push({ uri, id, text });
    const parts = id.split("/").filter(Boolean);
    for (let start = 0; start < parts.length; start += 1) {
      const suffix = parts.slice(start).join("/");
      const candidates = targets.get(suffix) ?? new Set<string>();
      candidates.add(id);
      targets.set(suffix, candidates);
    }
    if (!nodeMap.has(id)) {
      nodeMap.set(id, { id, file: vscode.workspace.asRelativePath(uri, false).replace(/\\/g, "/"), errors: diagMap.get(uri.toString()) ?? 0 });
    }
  }

  for (const source of sources) {
    if (token.isCancellationRequested) return undefined;
    const depRx = /^\s*#import\s*<([^<>\r\n]+)>/gm;
    let m: RegExpExecArray | null;
    while ((m = depRx.exec(source.text))) {
      const rawTarget = m[1]?.trim().replace(/\\/g, "/");
      if (!rawTarget) continue;
      const normalized = rawTarget.replace(/\.(?:vit|vitl)$/i, "").replace(/^\.\//, "");
      const relative = rawTarget.startsWith("./") || rawTarget.startsWith("../")
        ? path.posix.normalize(path.posix.join(path.posix.dirname(source.id), normalized))
        : normalized;
      const candidates = targets.get(relative) ?? targets.get(normalized);
      const target = candidates?.size === 1 ? candidates.values().next().value ?? `import:${rawTarget}` : `import:${rawTarget}`;
      edges.push({ source: source.id, target });
      if (!nodeMap.has(target)) {
        nodeMap.set(target, { id: target, file: "(unresolved import)", errors: 0 });
      }
      if (m[0].length === 0) depRx.lastIndex++;
    }
  }
  const focus = activeModule();
  return focus
    ? { nodes: Array.from(nodeMap.values()), edges, focus }
    : { nodes: Array.from(nodeMap.values()), edges };
}

class ModuleGraphProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = "vitteModuleGraph";
  private view: vscode.WebviewView | undefined;
  private readonly viewSubscriptions: vscode.Disposable[] = [];
  private refreshTimer: NodeJS.Timeout | undefined;
  private activeBuild: vscode.CancellationTokenSource | undefined;
  private disposed = false;

  resolveWebviewView(view: vscode.WebviewView): void {
    this.clearViewSubscriptions();
    this.view = view;
    view.webview.options = { enableScripts: true };
    this.viewSubscriptions.push(view.webview.onDidReceiveMessage(async (msg: { type?: string; module?: string }) => {
      if (msg?.type === "open" && msg.module) {
        await vscode.commands.executeCommand("vitte.moduleGraph.openModule", msg.module);
      }
    }));
    this.viewSubscriptions.push(view.onDidChangeVisibility(() => {
      if (view.visible) void this.refresh();
      else this.cancelBuild();
    }));
    this.viewSubscriptions.push(view.onDidDispose(() => {
      if (this.view !== view) return;
      this.view = undefined;
      this.cancelBuild();
      this.clearViewSubscriptions();
    }));
    void this.refresh();
  }

  async refresh(): Promise<void> {
    const view = this.view;
    if (!view || !view.visible || this.disposed) return;
    this.cancelBuild();
    const build = new vscode.CancellationTokenSource();
    this.activeBuild = build;
    try {
      const data = await buildGraph(build.token);
      if (!data || build.token.isCancellationRequested || this.view !== view || this.disposed) return;
      view.webview.html = renderModuleGraphHtml(data);
    } catch (error) {
      if (build.token.isCancellationRequested || this.view !== view || this.disposed) return;
      const detail = error instanceof Error ? error.message : String(error);
      view.webview.html = renderModuleGraphHtml({
        nodes: [],
        edges: [],
        statusMessage: `Unable to build the module graph: ${detail}`,
      });
    } finally {
      if (this.activeBuild === build) this.activeBuild = undefined;
      build.dispose();
    }
  }

  scheduleRefresh(delayMs = 250): void {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = undefined;
      void this.refresh();
    }, delayMs);
  }

  dispose(): void {
    this.disposed = true;
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = undefined;
    this.cancelBuild();
    this.clearViewSubscriptions();
    this.view = undefined;
  }

  private cancelBuild(): void {
    this.activeBuild?.cancel();
  }

  private clearViewSubscriptions(): void {
    for (const subscription of this.viewSubscriptions.splice(0)) subscription.dispose();
  }
}

export function renderModuleGraphHtml(data: GraphData): string {
  const payload = JSON.stringify(data).replace(/[<>&\u2028\u2029]/g, (character) => ({
    "<": "\\u003c", ">": "\\u003e", "&": "\\u0026", "\u2028": "\\u2028", "\u2029": "\\u2029",
  })[character] ?? character);
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8"/>
  <style>
    body { font-family: var(--vscode-font-family); margin:0; padding:8px; color:var(--vscode-foreground); background:var(--vscode-sideBar-background); }
    .toolbar { display:flex; gap:8px; align-items:center; margin-bottom:6px; flex-wrap: wrap; }
    .toolbar input[type="text"] { min-width: 180px; }
    .hint { opacity:.8; font-size:12px; }
    :focus-visible { outline:2px solid var(--vscode-focusBorder); outline-offset:2px; }
    button,input { color:var(--vscode-input-foreground); background:var(--vscode-input-background); border:1px solid var(--vscode-input-border,var(--vscode-panel-border)); min-height:28px; }
    button { padding:4px 8px; cursor:pointer; }
    svg { width:100%; height:460px; border:1px solid var(--vscode-panel-border); border-radius:6px; background: var(--vscode-editor-background); }
    .edge { stroke: var(--vscode-editorLineNumber-foreground); stroke-opacity:.7; stroke-width:1.5; }
    .node { cursor:pointer; }
    .label { font-size:10px; fill: var(--vscode-editor-foreground); pointer-events:none; }
    .node circle { fill:var(--vscode-charts-blue,#7aa2f7); stroke:var(--vscode-contrastBorder,var(--vscode-editor-foreground)); stroke-width:1.5; }
    .node.has-errors circle { fill:var(--vscode-errorForeground,#d9534f); }
    .node.is-focus circle { stroke:var(--vscode-focusBorder); stroke-width:3; }
    details { margin:8px 0; }
    details summary { cursor:pointer; padding:3px; }
    #moduleList { padding-left:20px; }
    #moduleList button { width:100%; text-align:left; margin:2px 0; }
    #graphStatus { font-size:12px; color:var(--vscode-descriptionForeground); }
    @media(forced-colors:active) {
      body,svg { forced-color-adjust:auto; }
      .edge { stroke:CanvasText; stroke-opacity:1; }
      .node circle,.node.has-errors circle { fill:Canvas; stroke:CanvasText; }
      .node.is-focus circle { stroke:Highlight; stroke-width:3; }
      .label { fill:CanvasText; }
      button,input { border:1px solid ButtonText; }
      :focus-visible { outline-color:Highlight; }
    }
  </style>
</head>
<body>
  <div class="toolbar">
    <label>Module path <input id="packageFilter" type="text" placeholder="io/descriptor or app/core"/></label>
    <label><input id="errorsOnly" type="checkbox"/> errors only</label>
    <label><input id="orphansOnly" type="checkbox"/> orphans only</label>
    <button type="button" id="focusActive">Focus active module</button>
  </div>
  <div class="hint">Select a graph node to open a module. Modules with diagnostics are also marked in the accessible module list.</div>
  <div id="graphStatus" role="status" aria-live="polite"></div>
  <details>
    <summary>Browse modules by keyboard</summary>
    <ul id="moduleList" aria-label="Modules in this workspace"></ul>
  </details>
  <svg id="g" viewBox="0 0 1000 460" aria-hidden="true" focusable="false"></svg>
  <script>
    const vscode = acquireVsCodeApi();
    const raw = ${payload};
    const svg = document.getElementById("g");
    const pkgInput = document.getElementById("packageFilter");
    const errorsOnly = document.getElementById("errorsOnly");
    const orphansOnly = document.getElementById("orphansOnly");
    const focusBtn = document.getElementById("focusActive");
    const moduleList = document.getElementById("moduleList");
    const graphStatus = document.getElementById("graphStatus");

    const W = 1000, H = 460;
    const MAX_GRAPH_NODES = 180;
    const MAX_GRAPH_EDGES = 1800;
    const state = {
      nodes: raw.nodes.map(n => ({...n, x: Math.random()*W, y: Math.random()*H, vx:0, vy:0})),
      edges: raw.edges.slice(),
      focus: raw.focus || null,
    };

    function filtered() {
      const pkg = (pkgInput.value || "").trim().toLowerCase();
      let nodes = state.nodes.filter(n => !pkg || n.id.toLowerCase().includes(pkg));
      const set = new Set(nodes.map(n => n.id));
      let edges = state.edges.filter(e => set.has(e.source) && set.has(e.target));
      const indeg = new Map(), outdeg = new Map();
      for (const n of nodes) { indeg.set(n.id, 0); outdeg.set(n.id, 0); }
      for (const e of edges) {
        indeg.set(e.target, (indeg.get(e.target) || 0) + 1);
        outdeg.set(e.source, (outdeg.get(e.source) || 0) + 1);
      }
      if (errorsOnly.checked) {
        nodes = nodes.filter(n => n.errors > 0);
      }
      if (orphansOnly.checked) {
        nodes = nodes.filter(n => (indeg.get(n.id) || 0) === 0 && (outdeg.get(n.id) || 0) === 0);
      }
      const totalNodes = nodes.length;
      const degree = new Map();
      for (const n of nodes) degree.set(n.id, (indeg.get(n.id) || 0) + (outdeg.get(n.id) || 0));
      nodes.sort((a, b) => {
        const focusDiff = Number(b.id === state.focus) - Number(a.id === state.focus);
        if (focusDiff !== 0) return focusDiff;
        const errorDiff = Number(b.errors > 0) - Number(a.errors > 0);
        if (errorDiff !== 0) return errorDiff;
        const degreeDiff = (degree.get(b.id) || 0) - (degree.get(a.id) || 0);
        return degreeDiff || a.id.localeCompare(b.id);
      });
      nodes = nodes.slice(0, MAX_GRAPH_NODES);
      const nodeIds = new Set(nodes.map(n => n.id));
      const matchingEdges = edges.filter(e => nodeIds.has(e.source) && nodeIds.has(e.target));
      return {
        nodes,
        edges: matchingEdges.slice(0, MAX_GRAPH_EDGES),
        totalNodes,
        totalEdges: matchingEdges.length,
      };
    }

    function step(nodes, edges) {
      const kRep = 12000, kLink = 0.015, damping = 0.86;
      for (let i=0; i<nodes.length; i++) {
        const a = nodes[i];
        for (let j=i+1; j<nodes.length; j++) {
          const b = nodes[j];
          const dx = a.x - b.x, dy = a.y - b.y;
          const d2 = Math.max(12, dx*dx + dy*dy);
          const f = kRep / d2;
          const fx = f * dx, fy = f * dy;
          a.vx += fx; a.vy += fy;
          b.vx -= fx; b.vy -= fy;
        }
      }
      const byId = new Map(nodes.map(n => [n.id, n]));
      for (const e of edges) {
        const s = byId.get(e.source), t = byId.get(e.target);
        if (!s || !t) continue;
        const dx = t.x - s.x, dy = t.y - s.y;
        const fx = dx * kLink, fy = dy * kLink;
        s.vx += fx; s.vy += fy;
        t.vx -= fx; t.vy -= fy;
      }
      for (const n of nodes) {
        const cx = W/2, cy = H/2;
        n.vx += (cx - n.x) * 0.0009;
        n.vy += (cy - n.y) * 0.0009;
        n.vx *= damping; n.vy *= damping;
        n.x = Math.max(20, Math.min(W-20, n.x + n.vx));
        n.y = Math.max(20, Math.min(H-20, n.y + n.vy));
      }
    }

    function render() {
      const f = filtered();
      for (let i = 0; i < 35; i++) step(f.nodes, f.edges);
      const byId = new Map(f.nodes.map(n => [n.id, n]));
      const edgesSvg = f.edges.map(e => {
        const s = byId.get(e.source), t = byId.get(e.target);
        if (!s || !t) return "";
        return '<line class="edge" x1="'+s.x+'" y1="'+s.y+'" x2="'+t.x+'" y2="'+t.y+'"/>';
      }).join("");
      const nodesSvg = f.nodes.map(n => {
        const focus = state.focus && n.id === state.focus;
        const r = focus ? 8 : 6;
        const safeId = String(n.id).replace(/[&<>"']/g, character => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[character]));
        return '<g class="node'+(n.errors > 0 ? ' has-errors' : '')+(focus ? ' is-focus' : '')+'" data-id="'+safeId+'">'+
          '<circle cx="'+n.x+'" cy="'+n.y+'" r="'+r+'"/>'+
          '<text class="label" x="'+(n.x+8)+'" y="'+(n.y+3)+'">'+safeId+'</text>'+
          '</g>';
      }).join("");
      svg.innerHTML = edgesSvg + nodesSvg;
      if (moduleList) {
        moduleList.innerHTML = f.nodes.map(n => {
          const label = String(n.file || n.id)+'; '+n.errors+' diagnostics';
          const escaped = label.replace(/[&<>"']/g, character => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[character]));
          const id = String(n.id).replace(/[&<>"']/g, character => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[character]));
          return '<li><button type="button" data-open-module="'+id+'" aria-label="'+escaped+'">'+escaped+'</button></li>';
        }).join("") || '<li>No modules match the current filters.</li>';
        moduleList.querySelectorAll("button[data-open-module]").forEach(button => button.addEventListener("click", () => {
          const id = button.getAttribute("data-open-module");
          if (id) vscode.postMessage({ type: "open", module: id });
        }));
      }
      if (graphStatus) {
        if (raw.statusMessage) {
          graphStatus.textContent = raw.statusMessage;
        } else {
          const omittedNodes = Math.max(0, f.totalNodes - f.nodes.length);
          const omittedEdges = Math.max(0, f.totalEdges - f.edges.length);
          const limits = [
            omittedNodes ? "first " + f.nodes.length + " of " + f.totalNodes + " matching modules shown; narrow the path filter to see more" : "",
            omittedEdges ? "first " + f.edges.length + " of " + f.totalEdges + " imports shown" : "",
          ].filter(Boolean).join("; ");
          graphStatus.textContent = f.nodes.length + " modules shown; " + f.edges.length + " imports shown." + (limits ? " " + limits + "." : "");
        }
      }
      svg.querySelectorAll(".node").forEach(el => {
        el.addEventListener("click", () => {
          const id = el.getAttribute("data-id");
          if (id) vscode.postMessage({ type: "open", module: id });
        });
      });
    }

    let filterTimer;
    const scheduleFilterRender = () => {
      if (filterTimer) clearTimeout(filterTimer);
      filterTimer = setTimeout(() => { filterTimer = undefined; render(); }, 90);
    };
    pkgInput.addEventListener("input", scheduleFilterRender);
    [errorsOnly, orphansOnly].forEach(el => el.addEventListener("change", render));
    focusBtn.addEventListener("click", () => { if (raw.focus) state.focus = raw.focus; render(); });
    render();
  </script>
</body>
</html>`;
}

export function registerModuleGraphView(context: vscode.ExtensionContext): void {
  const provider = new ModuleGraphProvider();
  context.subscriptions.push(
    provider,
    vscode.window.registerWebviewViewProvider(ModuleGraphProvider.viewType, provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.workspace.onDidSaveTextDocument((doc) => {
      if (doc.languageId === "vitte" || doc.languageId === "vit") provider.scheduleRefresh();
    }),
    vscode.workspace.onDidOpenTextDocument((doc) => {
      if (doc.languageId === "vitte" || doc.languageId === "vit") provider.scheduleRefresh();
    }),
    vscode.languages.onDidChangeDiagnostics(() => provider.scheduleRefresh()),
    vscode.window.onDidChangeActiveTextEditor(() => provider.scheduleRefresh(100)),
    vscode.commands.registerCommand("vitte.moduleGraph.refresh", async () => {
      await vscode.commands.executeCommand("workbench.action.focusView", ModuleGraphProvider.viewType);
      await provider.refresh();
    }),
    vscode.commands.registerCommand("vitte.moduleGraph.openModule", async (moduleName: string) => {
      if (!moduleName) return;
      const files = await vscode.workspace.findFiles("**/*.{vit,vitl}", "**/{node_modules,.git,out,dist,build}/**", 4000);
      for (const uri of files) {
        if (moduleId(uri) !== moduleName) continue;
        await vscode.window.showTextDocument(uri, { preview: true });
        return;
      }
    }),
  );
}
