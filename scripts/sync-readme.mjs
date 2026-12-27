#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readmePath = path.join(root, "README.md");
const packagePath = path.join(root, "package.json");
const matrixPath = path.join(root, "server", "src", "capability-matrix.json");
const performancePath = path.join(root, "docs", "performance-baseline.json");
const mode = process.argv[2];
if (mode !== "--write" && mode !== "--check") {
  process.stderr.write("Usage: node scripts/sync-readme.mjs --write|--check\n");
  process.exit(2);
}

const manifest = JSON.parse(fs.readFileSync(packagePath, "utf8"));
const matrix = JSON.parse(fs.readFileSync(matrixPath, "utf8"));
const performance = JSON.parse(fs.readFileSync(performancePath, "utf8"));
let readme = fs.readFileSync(readmePath, "utf8").replace(/\r\n/g, "\n");

function cell(value) {
  return String(value ?? "—")
    .replaceAll("|", "\\|")
    .replaceAll("\r\n", "<br>")
    .replaceAll("\n", "<br>");
}

function code(value) {
  if (value === undefined) return "—";
  const raw = typeof value === "string" ? JSON.stringify(value) : JSON.stringify(value);
  return `\`${String(raw).replaceAll("|", "\\|").replaceAll("`", "\\`")}\``;
}

function schemaType(value, depth = 0) {
  if (!value || typeof value !== "object") return "any";
  let type = Array.isArray(value.type) ? value.type.join("|") : (value.type ?? "any");
  if (type === "array") type = `array<${schemaType(value.items, depth + 1)}>`;
  if (type === "object" && depth < 2) {
    const properties = value.properties && typeof value.properties === "object" ? Object.entries(value.properties) : [];
    const members = properties.slice(0, 7).map(([name, item]) => `${name}${value.required?.includes(name) ? "" : "?"}:${schemaType(item, depth + 1)}`);
    if (properties.length > 7) members.push("…");
    if (value.additionalProperties) members.push(`*:${schemaType(value.additionalProperties, depth + 1)}`);
    type = members.length ? `object{${members.join(", ")}}` : "object";
  }
  const constraints = [];
  if (Array.isArray(value.enum)) constraints.push(`values ${value.enum.map((entry) => JSON.stringify(entry)).join(", ")}`);
  if (typeof value.minimum === "number" || typeof value.maximum === "number") {
    constraints.push(`${value.minimum ?? "−∞"}..${value.maximum ?? "∞"}`);
  }
  if (typeof value.minItems === "number" || typeof value.maxItems === "number") {
    constraints.push(`${value.minItems ?? 0}..${value.maxItems ?? "∞"} items`);
  }
  return constraints.length ? `${type} (${constraints.join("; ")})` : type;
}

const commandPalette = new Map((manifest.contributes.menus?.commandPalette ?? []).map((item) => [item.command, item.when]));
const commandDescriptions = {
  "vitte.showStatusMenu": "Open the status and project-health menu for the selected workspace folder.",
  "vitte.projectActions": "Open the project action picker for the active Vitte project.",
  "vitte.selectTarget": "Choose or clear the target forwarded to compiler-backed build tasks.",
  "vitte.showServerLog": "Open the Vitte Language Server output channel.",
  "vitte.showServerMetrics": "Display request, latency, and resource metrics reported by the language server.",
  "vitte.showCapabilities": "Display the versioned feature, compiler, and platform evidence matrix.",
  "vitte.metrics.refresh": "Refresh the extension metrics view.",
  "vitte.showCommandMenu": "Open the curated Vitte command picker.",
  "vitte.openCommandCenter": "Focus the Vitte Command Center view container.",
  "vitte.suggestions.loadNextPage": "Ask the language server for the next page of completion candidates in the focused editor.",
  "vitte.inline.nextSuggestion": "Cycle the experimental inline suggestion for the active Vitte source position.",
  "vitte.inline.nextEdit": "Request another experimental inline edit for the active Vitte document.",
  "vitte.inline.toggle": "Enable or disable the experimental, potentially heuristic inline suggestion path.",
  "vitte.suggestions.refreshContext": "Refresh local suggestion context for open Vitte documents.",
  "vitte.suggestions.cloudOptIn": "Enable the optional remote suggestion path after explicit user action.",
  "vitte.suggestions.cloudOptOut": "Disable remote suggestions and force local-only mode.",
  "editor.action.inlineSuggest.trigger": "Ask VS Code to show an available Vitte inline suggestion.",
  "vitte.suggestions.resetLearning": "Clear locally stored suggestion-learning and ranking state.",
  "vitte.suggestions.exportDiagnostics": "Export a local JSON snapshot of suggestion settings and diagnostics.",
  "vitte.suggestions.openProfiler": "Open the local suggestion request timeline profiler.",
  "vitte.suggestions.showLocalEngineStats": "Show request and cache counters from the optional local suggestion engine.",
  "vitte.suggestions.profileResources": "Show local suggestion pipeline timing and process-memory counters.",
  "vitte.restartServer": "Restart the selected language-server process and reinitialize editor services.",
  "vitte.runAction": "Open the Vitte action picker and run the selected command.",
  "vitte.runActionWithArgs": "Run a Vitte action with the supplied command arguments.",
  "vitte.debug.runFile": "Launch the active Vitte file through a configured or experimental DAP adapter.",
  "vitte.debug.attachServer": "Attach the Vitte debug configuration to a DAP server.",
  "vitte.formatDocument": "Format the complete active Vitte document through the compiler-owned formatter.",
  "vitte.organizeImports": "Request compiler-backed unused-import removal and safe import sorting when metadata is available.",
  "vitte.fixAll": "Apply compatible, non-overlapping safe fixes returned by registered code-action providers.",
  "vitte.renameSymbol": "Preview and apply a source rename when the provider can validate the affected references.",
  "vitte.applyEditSample": "Run a development sample that applies an editor text edit.",
  "vitte.progressSample": "Run a development sample that displays VS Code progress UI.",
  "vitte.showInfo": "Show the extension’s informational sample message.",
  "vitte.diagnostics.refresh": "Refresh compiler diagnostics for the active Vitte document.",
  "vitte.diagnostics.refreshHelpCache": "Clear cached diagnostic explanations and request them again when needed.",
  "vitte.diagnostics.exportSnapshot": "Export a local JSON snapshot of workspace diagnostics and their summaries.",
  "vitte.diagnostics.exportExplainBundle": "Export diagnostic explanation data for local troubleshooting.",
  "vitte.diagnostics.open": "Open the source location associated with a selected diagnostic.",
  "vitte.diagnostics.explain": "Explain the selected diagnostic using compiler help when available and local help otherwise.",
  "vitte.diagnostics.copyExplainCommand": "Copy the CLI command for explaining a selected diagnostic code.",
  "vitte.diagnostics.openDoc": "Open the documentation target associated with a diagnostic.",
  "vitte.diagnostics.goToFirstErrorInFile": "Move the active editor to its first error diagnostic.",
  "vitte.topSyntaxErrors.refresh": "Refresh the Top Syntax Errors view from current diagnostics.",
  "vitte.topSyntaxErrors.setCodeFilter": "Set a diagnostic-code filter for the Top Syntax Errors view.",
  "vitte.topSyntaxErrors.clearCodeFilter": "Clear the diagnostic-code filter from the Top Syntax Errors view.",
  "vitte.modules.refresh": "Refresh the Vitte source structure view.",
  "vitte.openPlayground": "Open the extension’s local Vitte playground webview.",
  "vitte.debugActivationStatus": "Show extension and language-server activation details for troubleshooting.",
  "vitte.detectToolchain": "Discover compiler, formatter, and language-server executables for the active workspace folder.",
  "vitte.detectProject": "Report the selected project root and nearest recognized Vitte manifest.",
  "vitte.bench": "Run the Vitte compiler benchmark command supported by the selected CLI.",
  "vitte.check": "Check the active Vitte source or selected project with the configured compiler CLI.",
  "vitte.build": "Build the active Vitte source or selected project with the configured compiler CLI.",
  "vitte.clean": "Ask the Vitte CLI to remove build outputs recorded by the current project.",
  "vitte.run": "Build and run the selected Vitte source or project entry point.",
  "vitte.test": "Run compiler-repository tests when the selected compiler checkout exposes a supported Make test target.",
  "vitte.testCurrent": "Request Test Explorer execution for the current source file when the selected CLI exposes structured test discovery.",
  "vitte.switchProfile": "Select a build profile for compiler-repository Make tasks.",
  "vitte.toggleIncremental": "Toggle the incremental-build option used by workflows that support it.",
  "vitte.refreshTests": "Refresh conditional Test Explorer discovery for the selected workspace.",
  "vitte.runTests": "Run discovered Test Explorer items when the selected CLI exposes structured test execution.",
  "vitte.quickActions": "Open the configurable Quick Actions picker.",
  "vitte.quickActions.exportStats": "Export local Quick Actions usage and configuration statistics.",
  "vitte.telemetry.toggle": "Enable or disable optional local telemetry.",
  "vitte.metrics.reset": "Reset extension-local metrics counters.",
  "vitte.pingServer": "Send a health request to the active language server.",
  "vitte.offline.openLog": "Open the language-server startup and offline diagnostic log.",
  "vitte.offline.refresh": "Refresh the Vitte offline-status view.",
  "vitte.offline.copyReport": "Copy the sanitized offline status report to the clipboard.",
  "vitte.offline.explain": "Explain why language-server services are offline and show recovery actions.",
  "vitte.goOffline": "Stop language-server startup and switch the extension to offline mode.",
  "vitte.projectAssistant": "Open the project assistant for compiler and workspace setup actions.",
  "vitte.newProject": "Scaffold a Vitte project with a compiler-supported manifest and starter source.",
  "vitte.newModule": "Create a Vitte module scaffold in the selected workspace.",
  "vitte.newPackage": "Create a Vitte package scaffold in the selected workspace.",
  "vitte.generateWorkspaceConfig": "Generate VS Code workspace settings and tasks without replacing the Vitte project manifest.",
  "vitte.doctor": "Inspect local toolchain and project setup and report actionable checks.",
  "vitte.packageProblems.refresh": "Refresh the package-problems view from current workspace diagnostics.",
  "vitte.packageProblems.open": "Open a selected package-problem source location.",
  "vitte.moduleGraph.refresh": "Rebuild the Vitte import/module graph for the current project scope.",
  "vitte.moduleGraph.openModule": "Open a source module selected in the module graph.",
  "vitte.benchExtensionCi": "Measure extension-host completion, hover, definition, activation, and memory for a local fixture or open document.",
  "vitte.doctor.runTool": "Run a selected configured Vitte diagnostic tool.",
  "vitte.fixCategoryPreview": "Preview fixes for one selected diagnostic category without applying an unreviewed bulk edit.",
  "vitte.exportPerfSession": "Export a local extension performance report for inspection.",
  "vitte.observability.export": "Export local extension lifecycle, diagnostics, and language-server observability data.",
  "vitte.commandCenter.refresh": "Refresh the Vitte Command Center webview.",
  "vitte.enterprise.strict.apply": "Apply the optional enterprise strict-mode settings to the current workspace.",
  "vitte.enterprise.publishGate": "Run the local enterprise publication policy checks.",
  "vitte.perf.baseline.update": "Update the configured local extension performance baseline.",
  "vitte.perf.baseline.check": "Compare local extension performance data with the configured baseline.",
  "vitte.exportSarif": "Export available workspace diagnostics in SARIF format.",
  "vitte.exportWorkspaceState": "Export a workspace-state report for local review; inspect paths and settings before sharing.",
  "vitte.doctor.plugin": "Run a selected plugin-style security, license, or freshness check; these checks are not a substitute for dedicated audits.",
  "vitte.refactor.recipe": "Write a dry-run estimate for a selected refactoring recipe; this command does not apply the refactor.",
  "vitte.teamProfile.apply": "Apply one of the extension’s workspace configuration profiles.",
  "vitte.migration.assistant": "Run the migration workflow that generates workspace configuration and applies selected setup profiles.",
  "vitte.canary.toggle": "Toggle the extension’s local stable/canary behavior setting; this does not install a different release.",
  "vitte.crashForensics.bundle": "Create a local diagnostic bundle for crash investigation; review it for source and path data before sharing.",
  "vitte.selectRuntime": "Select the Vitte compiler executable for the active workspace folder.",
  "vitte.clearRuntimeCache": "Clear cached Vitte toolchain discovery results.",
  "vitte.openInstallationGuide": "Open the installation guide for this host; Linux opens the overview because public APT distribution is not yet available.",
  "vitte.searchOnlineDocs": "Search and open the official online Vitte installation guides.",
  "vitte.searchOfflineDocs": "Search the versioned installation guides bundled with the extension for offline use.",
};

function availability(command) {
  const id = command.command;
  const when = commandPalette.get(id);
  const notes = [];
  if (when) {
    notes.push(when
      .replaceAll("workspaceFolderCount > 0", "an open workspace")
      .replaceAll("editorTextFocus", "a focused editor")
      .replaceAll("config.vitte.experimental.commands", "`vitte.experimental.commands = true`"));
  } else {
    notes.push("Command Palette; action-specific context may be required.");
  }
  if (id === "vitte.test") notes.push("Compiler checkout only; requires an available repository Make test target.");
  if (["vitte.testCurrent", "vitte.refreshTests", "vitte.runTests"].includes(id)) {
    notes.push(`Requires a trusted workspace and a CLI that advertises both \`test --discover\` and \`test --run\`; zero-argument test_* procedures appear as separate cases, with file-level main cases as fallback.`);
  }
  if (id === "vitte.organizeImports") notes.push("Requires a successful compiler snapshot; only compiler-reported unused imports and unambiguous groups are eligible, with no reverse-import workspace scan.");
  if (id === "vitte.fixAll") notes.push("Combines safe non-overlapping edits from registered providers; it is not a general compiler Fix All.");
  if (id.startsWith("vitte.debug.")) notes.push("Requires a configured external DAP adapter or explicit experimental native-backend opt-in; native DAP is not a supported cross-platform claim.");
  if (id.startsWith("vitte.inline.") || id === "editor.action.inlineSuggest.trigger") notes.push("Inline suggestions are opt-in and may be heuristic; they are not compiler-checked.");
  if (id === "vitte.suggestions.cloudOptIn") notes.push("Explicitly enables the optional remote suggestion path; review privacy settings first.");
  return notes.join(" ");
}

const commandRows = manifest.contributes.commands.map((item) => {
  const summary = item.title.replace(/^Vitte(?: Debug)?:\s*/, "");
  const description = commandDescriptions[item.command] ?? `${summary}.`;
  return `| \`${cell(item.command)}\` | ${cell(item.title)} | ${cell(description)} | ${cell(availability(item))} |`;
}).join("\n");
const undocumentedCommands = manifest.contributes.commands.map((item) => item.command).filter((id) => !commandDescriptions[id]);
if (undocumentedCommands.length > 0) {
  throw new Error(`Add an explicit README description for contributed command(s): ${undocumentedCommands.join(", ")}`);
}

const properties = manifest.contributes.configuration?.properties ?? {};
const settingRows = Object.entries(properties).map(([name, setting]) => {
  const scope = setting.scope ? setting.scope : "resource (VS Code default)";
  const description = [setting.description, `Scope: ${scope}.`].filter(Boolean).join(" ");
  return `| \`${cell(name)}\` | ${cell(schemaType(setting))} | ${code(setting.default)} | ${cell(description)} |`;
}).join("\n");

const keybindings = manifest.contributes.keybindings ?? [];
const keybindingRows = keybindings.length
  ? `| Command ID | Windows/Linux | macOS | When |\n| --- | --- | --- | --- |\n${keybindings.map((item) => `| \`${cell(item.command)}\` | \`${cell(item.key)}\` | \`${cell(item.mac ?? item.key)}\` | ${cell(item.when ?? "Always")} |`).join("\n")}`
  : "No extension-contributed default keybindings are declared. Commands are available through the Command Palette, and normal VS Code shortcuts remain in effect.";

const featureRows = matrix.editorFeatures.map((feature) => {
  const advertised = feature.advertised ? "Yes" : "No";
  const details = [feature.description, feature.limitation ? `**Limit:** ${feature.limitation}` : "", feature.followUp ? `**Follow-up:** ${feature.followUp}` : ""].filter(Boolean).join(" ");
  return `| ${cell(feature.label || feature.id)} | ${cell(feature.status)} | ${advertised} | ${cell(details)} |`;
}).join("\n");

const platformRows = matrix.platforms.map((entry) => {
  const evidence = (entry.evidence ?? []).join("; ");
  return `| ${cell(entry.product)} | ${cell(entry.platform)} | ${cell(entry.status)} | ${cell(entry.description)} | ${cell(evidence || "No platform-specific evidence recorded.")} |`;
}).join("\n");

const dependencyRows = Object.entries(manifest.dependencies ?? {}).map(([name, version]) => `| \`${cell(name)}\` | \`${cell(version)}\` |`).join("\n")
  || "| Bundled runtime JavaScript | Built by esbuild; no production `node_modules` entries are shipped. |";
const followUpRows = (matrix.followUps ?? []).map((item) => `| \`${cell(item.id)}\` | ${cell(item.label)} | ${cell(item.status)} | ${cell(item.description)} |`).join("\n");
const validationGates = [
  ["check:readme-sync", "Checks every generated README block against the extension manifest and capability matrix."],
  ["lint", "Runs the configured ESLint rules over the extension and language server."],
  ["test", "Runs synchronization and manifest checks, unit/LSP tests, and the VS Code extension-host suite."],
  ["test:perf-gate", "Measures extension-host activation/memory and completion, hover, and definition latency on the controlled fixture."],
  ["vsix:verify-artifact", "Inspects the generated VSIX manifest and required package contents."],
  ["vsix:verify-checksum", "Recomputes the packaged VSIX SHA-256 and checks its sidecar."],
  ["vsix:smoke", "Installs and activates the packaged VSIX in an isolated profile and checks its lifecycle."],
];
for (const [script] of validationGates) {
  if (!manifest.scripts?.[script]) throw new Error(`README validation gate references missing npm script: ${script}`);
}
const validationRows = validationGates.map(([script, scope]) => `| \`npm run ${cell(script)}\` | ${cell(scope)} |`).join("\n");
const performanceRows = Object.entries(performance.operations).map(([name, result]) =>
  `| ${cell(name)} | ${cell(result.p50Ms)} ms | ${cell(result.p95Ms)} ms | ${cell(result.languageServerP95Ms)} ms |`,
).join("\n");

const generated = {
  "manifest": [
    `- **Extension:** ${manifest.publisher}.${manifest.name} ${manifest.version}`,
    `- **License:** ${manifest.license}`,
    `- **VS Code engine:** ${manifest.engines?.vscode ?? "unspecified"}`,
    `- **Language ID and files:** \`${(manifest.contributes.languages ?? []).map((language) => `${language.id}: ${(language.extensions ?? []).join(", ")}`).join("; ")}\``,
    `- **Capability evidence:** matrix ${matrix.matrixVersion}, last updated ${matrix.updated}; compiler evidence ${matrix.versions.compilerEvidence}.`,
    `- **Runtime JavaScript:** bundled by esbuild; ${(Object.keys(manifest.dependencies ?? {}).length)} external production dependencies.`,
  ].join("\n"),
  "commands": `| Command ID | Command Palette title | Description | Availability |\n| --- | --- | --- | --- |\n${commandRows}`,
  "settings": `| Setting | Type and constraints | Default | Description and scope |\n| --- | --- | --- | --- |\n${settingRows}`,
  "keybindings": keybindingRows,
  "capabilities": `| Capability | Status | Advertised | Verified behavior and limitation |\n| --- | --- | --- | --- |\n${featureRows}`,
  "platforms": `| Product | Platform | Status | Recorded scope | Evidence |\n| --- | --- | --- | --- | --- |\n${platformRows}`,
  "dependencies": `| Package | Manifest range |\n| --- | --- |\n${dependencyRows}`,
  "performance": `**Recorded:** ${cell(performance.measuredOn)} on ${cell(performance.platform)} · **VS Code:** ${cell(performance.vscodeVersion)} · **Compiler:** ${cell(performance.compilerVersion)} · **Fixture:** ${cell(performance.fixture.lines)} lines / ${cell(performance.fixture.characters)} characters · **Requests:** ${cell(performance.fixture.warmupRequestsPerOperation)} warm-ups and ${cell(performance.fixture.measuredRequestsPerOperation)} samples per operation.\n\n| Operation | End-to-end p50 | End-to-end p95 | Language-server p95 |\n| --- | ---: | ---: | ---: |\n${performanceRows}\n\n- Extension-host activation: ${cell(performance.activationMs)} ms\n- Extension-host resident memory: ${cell(performance.rssMB)} MB\n- Scope: ${cell(performance.scope)}`,
  "validation": `**Evidence snapshot:** capability matrix ${matrix.matrixVersion}, updated ${matrix.updated}; CI run references and platform results are recorded in the generated platform table above. The matrix describes its recorded baseline and is not evidence that current local changes have passed the full platform matrix.\n\n| Gate | Scope |\n| --- | --- |\n${validationRows}`,
  "roadmap": `| Tracking ID | Follow-up | Status | Scope |\n| --- | --- | --- | --- |\n${followUpRows}`,
};

let changed = false;
for (const [name, content] of Object.entries(generated)) {
  const begin = `<!-- BEGIN GENERATED:${name} -->`;
  const end = `<!-- END GENERATED:${name} -->`;
  const startCount = readme.split(begin).length - 1;
  const endCount = readme.split(end).length - 1;
  if (startCount !== 1 || endCount !== 1) {
    throw new Error(`README must contain exactly one marker pair for ${name}; found ${startCount} begin and ${endCount} end markers.`);
  }
  const beginIndex = readme.indexOf(begin);
  const endIndex = readme.indexOf(end, beginIndex);
  if (endIndex < beginIndex) throw new Error(`Generated README end marker appears before begin marker: ${name}`);
  const current = readme.slice(beginIndex, endIndex + end.length);
  const next = `${begin}\n${content}\n${end}`;
  if (current !== next) {
    readme = `${readme.slice(0, beginIndex)}${next}${readme.slice(endIndex + end.length)}`;
    changed = true;
  }
}

if (mode === "--write") {
  if (changed) fs.writeFileSync(readmePath, readme, "utf8");
  process.stdout.write(`[readme-sync] ${changed ? "updated" : "already current"}; ${manifest.contributes.commands.length} commands, ${Object.keys(properties).length} settings, ${matrix.editorFeatures.length} capabilities, ${matrix.platforms.length} platform records.\n`);
} else if (changed) {
  process.stderr.write("[readme-sync] README generated sections are stale. Run `npm run generate:readme`.\n");
  process.exit(1);
} else {
  process.stdout.write(`[readme-sync] OK: README matches ${manifest.version}, ${manifest.contributes.commands.length} commands, ${Object.keys(properties).length} settings, and capability matrix ${matrix.matrixVersion}.\n`);
}
