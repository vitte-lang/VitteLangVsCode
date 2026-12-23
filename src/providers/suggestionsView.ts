import * as vscode from "vscode";

type Logger = (message: string) => void;

export interface SuggestionState {
  cInput: string;
  outputVitte: string;
  history: { title: string; output: string; ts: number }[];
  cFlavor: "c" | "cpp";
}

function mapCTypeToVitte(typeRaw: string): string | undefined {
  const cleaned = typeRaw.replace(/\b(?:const|volatile|signed|std::)\b/g, "").trim();
  const pointer = /^(.*?)\s*\*+$/.exec(cleaned);
  const base = (pointer?.[1] ?? cleaned).replace(/\bunsigned\b/g, "").trim();
  const types: Record<string, string> = {
    void: "Unit", bool: "Bool", char: "i8", short: "i16", "short int": "i16",
    int: "i32", "long": "i64", "long int": "i64", "long long": "i64",
    float: "f32", double: "f64", "std::string": "String", string: "String",
    size_t: "size", uintptr_t: "uintptr",
  };
  const mapped = types[base] ?? ( /^[A-Za-z_][A-Za-z0-9_]*$/.test(base) ? base : undefined );
  if (!mapped) return undefined;
  if (pointer) return mapped === "String" ? "String" : `*${mapped}`;
  return /\bunsigned\b/.test(cleaned) ? ({ i8: "u8", i16: "u16", i32: "u32", i64: "u64" }[mapped] ?? mapped) : mapped;
}

function parseCParams(paramList: string): string | undefined {
  const params = paramList.trim();
  if (!params || params === "void") return "";
  const converted = params.split(",").map((chunk) => {
    const match = /^\s*(.*?)\s+([A-Za-z_]\w*)\s*$/.exec(chunk);
    if (!match) return undefined;
    const name = match[2];
    const type = mapCTypeToVitte(match[1] ?? "");
    return name && type ? `${name}: ${type}` : undefined;
  });
  return converted.every((value): value is string => value !== undefined) ? converted.join(", ") : undefined;
}

function convertCToVitte(input: string): string {
  const lines = input.split(/\r?\n/);
  const out: string[] = [];
  const blocks: ("proc" | "struct" | "if" | "else" | "while" | "unsupported")[] = [];
  const indent = (): string => "    ".repeat(blocks.length);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) { out.push(""); continue; }
    if (/^}\s*;?$/.test(line)) { blocks.pop(); continue; }

    let converted: string | undefined;
    let kind: typeof blocks[number] | undefined;
    const struct = /^struct\s+([A-Za-z_]\w*)\s*\{?$/.exec(line);
    const signature = /^([A-Za-z_][\w\s:*]*?)\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*\{?$/.exec(line);
    const ifStatement = /^if\s*\((.*)\)\s*\{?$/.exec(line);
    const elseStatement = /^else\s*\{?$/.exec(line);
    const whileStatement = /^while\s*\((.*)\)\s*\{?$/.exec(line);
    const returnStatement = /^return(?:\s+(.*?))?\s*;?$/.exec(line);

    if (struct?.[1]) { converted = `struct ${struct[1]}`; kind = "struct"; }
    else if (signature?.[1] && signature[2] && signature[3] !== undefined) {
      const returnType = mapCTypeToVitte(signature[1]);
      const params = parseCParams(signature[3]);
      if (returnType && params !== undefined) {
        converted = `proc ${signature[2]}(${params})${returnType === "Unit" ? "" : ` -> ${returnType}`}`;
        kind = "proc";
      }
    } else if (ifStatement?.[1] !== undefined) {
      converted = `if ${ifStatement[1].replace(/&&/g, " and ").replace(/\|\|/g, " or ").replace(/!(?!=)/g, "not ").trim()}`;
      kind = "if";
    } else if (elseStatement) { converted = "else"; kind = "else"; }
    else if (whileStatement?.[1] !== undefined) {
      converted = `while ${whileStatement[1].replace(/&&/g, " and ").replace(/\|\|/g, " or ").replace(/!(?!=)/g, "not ").trim()}`;
      kind = "while";
    } else if (returnStatement) {
      converted = returnStatement[1] ? `return ${returnStatement[1].replace(/;$/, "").trim()}` : "return";
    } else {
      const declaration = /^(const\s+)?(.+?)\s+([A-Za-z_]\w*)\s*(?:=\s*(.*?))?\s*;$/.exec(line);
      if (declaration?.[2] && declaration[3] && declaration[4]) {
        const type = mapCTypeToVitte(declaration[2]);
        if (type) converted = `${declaration[1] ? "const" : "mut"} ${declaration[3]}: ${type} = ${declaration[4]}`;
      }
      if (!converted && blocks[blocks.length - 1] === "struct") {
        const field = /^(.+?)\s+([A-Za-z_]\w*)\s*;$/.exec(line);
        const type = field?.[1] ? mapCTypeToVitte(field[1]) : undefined;
        if (field?.[2] && type) converted = `${field[2]}: ${type}`;
      }
    }

    if (converted) {
      out.push(indent() + converted);
      if (kind) blocks.push(kind);
      continue;
    }
    if (/\{\s*$/.test(line)) {
      out.push(indent() + `# TODO: translate this C/C++ block manually: ${line}`);
      blocks.push("unsupported");
    } else {
      const comment = line.replace(/^\/\/\s?/, "").replace(/^\/\*\s?/, "").replace(/\s*\*\/$/, "");
      out.push(indent() + `# TODO: translate this C/C++ statement manually: ${comment}`);
    }
  }
  return out.join("\n");
}

function createConverterSession(webview: vscode.Webview, title: string, log?: Logger): void {
  webview.options = { enableScripts: true };
  const state: SuggestionState = {
    cInput: "",
    outputVitte: "",
    history: [],
    cFlavor: "cpp"
  };
  const update = () => {
    try {
      webview.html = renderSuggestionsHtml(state, title);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      log?.(`Webview render error: ${message}`);
      webview.html = `<!doctype html><html><body><pre>Vitte converter failed to render: ${message}</pre></body></html>`;
    }
  };
  webview.html = `<!doctype html><html><body><p>Loading Vitte converter…</p></body></html>`;
  update();
  log?.("Converter session initialized.");

  webview.onDidReceiveMessage(async (msg) => {
    const data = asRecord(msg);
    if (!data) return;
    const type = typeof data.type === "string" ? data.type : "";
    if (type === "convertFromC") {
      const input = typeof data.input === "string" ? data.input : "";
      const flavor = data.flavor === "c" ? "c" : "cpp";
      state.cInput = input;
      state.cFlavor = flavor;
      state.outputVitte = convertCToVitte(state.cInput);
      state.history.unshift({ title: "Convert: C/C++ -> Vitte", output: state.outputVitte, ts: Date.now() });
      state.history = state.history.slice(0, 12);
      update();
      return;
    }
    if (type === "insert") {
      const editor = vscode.window.activeTextEditor;
      if (!editor) {
        void vscode.window.showWarningMessage("Open a Vitte/Vit file to insert code.");
        return;
      }
      await editor.edit((edit) => {
        edit.insert(editor.selection.active, state.outputVitte + "\n");
      });
      return;
    }
    if (type === "copy") {
      await vscode.env.clipboard.writeText(state.outputVitte);
      void vscode.window.showInformationMessage("Vitte code copied.");
      return;
    }
    if (type === "clear") {
      state.cInput = "";
      state.outputVitte = "";
      state.history = [];
      update();
      return;
    }
  });
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object") return null;
  return value as Record<string, unknown>;
}

export function registerSuggestionsView(
  context: vscode.ExtensionContext,
  viewId = "vitteSuggestions",
  title = "Vitte C/C++ Converter",
  log?: Logger
): void {
  const provider = {
    resolveWebviewView(view: vscode.WebviewView) {
      log?.(`Resolve view: ${viewId}`);
      createConverterSession(view.webview, title, log);
    },
  } satisfies vscode.WebviewViewProvider;

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(viewId, provider)
  );
}

export function openSuggestionsPanel(
  context: vscode.ExtensionContext,
  title = "Vitte C/C++ Converter",
  log?: Logger
): void {
  const panel = vscode.window.createWebviewPanel(
    "vitteCodeGeneratorPanel",
    title,
    vscode.ViewColumn.One,
    { enableScripts: true, retainContextWhenHidden: true }
  );
  log?.("Open converter panel.");
  createConverterSession(panel.webview, title, log);
  context.subscriptions.push(panel);
}

export function renderSuggestionsHtml(state: SuggestionState, title: string): string {
  const cInput = escapeHtml(state.cInput);
  const outputVitte = escapeHtml(state.outputVitte);
  const history = state.history
    .map((entry) => {
      const when = new Date(entry.ts).toLocaleTimeString();
      const entryPrompt = escapeHtml(entry.title || "Prompt");
      const entryOutput = escapeHtml(entry.output || "");
      return `<li class="bubble"><div class="bubble-header">${entryPrompt} <span class="time">${when}</span></div><pre>${entryOutput}</pre></li>`;
    })
    .join("");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<style>
  :root { color-scheme: light dark; }
  body { font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif); padding: 12px; color:var(--vscode-foreground); background:var(--vscode-editor-background); }
  h1 { margin: 0 0 8px; font-size:1.2em; }
  h2 { margin: 12px 0 6px; font-size:1.05em; }
  textarea { width: 100%; box-sizing: border-box; min-height: 160px; color:var(--vscode-input-foreground); background:var(--vscode-input-background); border:1px solid var(--vscode-input-border,var(--vscode-panel-border)); }
  select,button { color:var(--vscode-button-secondaryForeground); background:var(--vscode-button-secondaryBackground); border:1px solid var(--vscode-button-border,var(--vscode-panel-border)); }
  .row { display: flex; gap: 8px; margin-top: 8px; }
  button { flex: 1; padding: 6px 10px; min-height:32px; cursor:pointer; }
  button:hover { background:var(--vscode-button-secondaryHoverBackground,var(--vscode-button-hoverBackground)); }
  :focus-visible { outline:2px solid var(--vscode-focusBorder); outline-offset:2px; }
  pre { white-space: pre-wrap; color:var(--vscode-editor-foreground); background:var(--vscode-textCodeBlock-background,var(--vscode-editor-background)); border:1px solid var(--vscode-panel-border); padding: 8px; border-radius: 6px; margin: 0; }
  .history { list-style:none; margin:0; padding:0; }
  .bubble { border: 1px solid var(--vscode-panel-border); border-radius: 8px; padding: 8px; margin-top: 8px; }
  .bubble-header { font-weight: 600; margin-bottom: 6px; display: flex; justify-content: space-between; gap: 8px; }
  .time { font-weight: 400; opacity: 0.7; font-size: 11px; }
  .muted { opacity: 0.7; font-size: 12px; }
  @media(forced-colors:active) { body,textarea,pre { forced-color-adjust:auto; background:Canvas; color:CanvasText; border-color:CanvasText; } button,select { border:1px solid ButtonText; } :focus-visible { outline-color:Highlight; } }
</style>
</head>
<body>
  <main aria-labelledby="converter-title">
  <h1 id="converter-title">${escapeHtml(title)}</h1>
  <div class="muted">Paste C/C++ code for a conservative preview. Unsupported statements become Vitte comments marked TODO.</div>
  <label for="c-input">C / C++ input</label>
  <textarea id="c-input" placeholder="Paste C or C++ code here">${cInput}</textarea>
  <div class="row">
    <label for="c-flavor">Input language</label>
    <select id="c-flavor" aria-label="Input language">
      <option value="cpp">C++</option>
      <option value="c">C</option>
    </select>
    <button type="button" id="convert">Convert to Vitte</button>
  </div>
  <div class="row">
    <button type="button" id="insert">Insert Vitte</button>
    <button type="button" id="copy">Copy Vitte</button>
    <button type="button" id="clear">Clear</button>
  </div>
  <h2 id="output-title">Vitte output</h2>
  <pre id="out-vitte" role="region" aria-labelledby="output-title" aria-live="polite" tabindex="0">${outputVitte || "(no Vitte output yet)"}</pre>
  <section aria-labelledby="history-title" style="margin-top:10px;">
    <h2 id="history-title">History</h2>
    <ol class="history" aria-label="Conversion history">${history || `<li class="muted">(no history yet)</li>`}</ol>
  </section>
  </main>

<script>
  const vscode = acquireVsCodeApi();
  document.getElementById('convert').addEventListener('click', () => {
    const input = document.getElementById('c-input').value || '';
    const flavor = document.getElementById('c-flavor').value || 'cpp';
    vscode.postMessage({ type: 'convertFromC', input, flavor });
  });
  document.getElementById('insert').addEventListener('click', () => {
    vscode.postMessage({ type: 'insert' });
  });
  document.getElementById('copy').addEventListener('click', () => {
    vscode.postMessage({ type: 'copy' });
  });
  document.getElementById('clear').addEventListener('click', () => {
    vscode.postMessage({ type: 'clear' });
  });
</script>
</body>
</html>`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
