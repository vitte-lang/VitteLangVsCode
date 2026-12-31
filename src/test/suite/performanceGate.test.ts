import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { State as ClientState } from "vscode-languageclient/node";

interface ExtensionTestApi {
  getClientState(): ClientState | undefined;
  restart(): Promise<void>;
}

suite("Performance Gate", () => {
  test("benchExtensionCi stays within configured thresholds", async function () {
    this.timeout(60000);
    const workspace = vscode.workspace.workspaceFolders?.[0];
    if (!workspace) return;
    const sourcePath = vscode.Uri.joinPath(workspace.uri, ".vitte-perf", "performance-gate.vit");
    fs.mkdirSync(path.dirname(sourcePath.fsPath), { recursive: true });
    fs.writeFileSync(sourcePath.fsPath, [
      "proc helper(value: i32) -> i32",
      "    return value",
      "",
      "proc main()",
      "    mut count: i32 = 1",
      "    helper(count)",
    ].join("\n"), "utf8");
    const document = await vscode.workspace.openTextDocument(sourcePath);
    const editor = await vscode.window.showTextDocument(document, { preview: false });
    const position = new vscode.Position(5, 13);
    editor.selection = new vscode.Selection(position, position);

    const extension = vscode.extensions.getExtension<ExtensionTestApi>("vitte-lang.vitte-lang");
    assert.ok(extension, "Vitte Language Support extension is unavailable.");
    const extensionApi = extension.isActive ? extension.exports : await extension.activate();
    assert.ok(extensionApi, "Extension test API is unavailable.");
    await extensionApi.restart();
    const startupDeadline = Date.now() + 10_000;
    while (extensionApi.getClientState() !== ClientState.Running && Date.now() < startupDeadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(extensionApi.getClientState(), ClientState.Running, "The language server must be running for IntelliSense performance measurements.");
    await new Promise((resolve) => setTimeout(resolve, 750));
    assert.equal(extensionApi.getClientState(), ClientState.Running, "The language server must remain running before measurements start.");

    await vscode.commands.executeCommand("vitte.benchExtensionCi", document.uri, position);
    const reportPath = path.join(workspace.uri.fsPath, ".vitte-cache", "diagnostics", "extension-bench.json");
    assert.ok(fs.existsSync(reportPath), `Bench report missing: ${reportPath}`);

    const raw = fs.readFileSync(reportPath, "utf8");
    const report = JSON.parse(raw) as {
      activationMs?: number;
      rssMB?: number;
      completionAvgMs?: number;
      completionMaxMs?: number;
      completionSamples?: number;
      hoverSamples?: number;
      definitionSamples?: number;
      completionP50Ms?: number;
      completionP95Ms?: number;
      completionFirstMs?: number;
      hoverP50Ms?: number;
      hoverP95Ms?: number;
      hoverFirstMs?: number;
      definitionP50Ms?: number;
      definitionP95Ms?: number;
      definitionFirstMs?: number;
      completionServerP95Ms?: number;
      hoverServerP95Ms?: number;
      definitionServerP95Ms?: number;
      completionErrors?: number;
      hoverErrors?: number;
      definitionErrors?: number;
      documentLineCount?: number;
      documentCharacterCount?: number;
      platform?: string;
      architecture?: string;
      serverMetricError?: string;
      compilerVersion?: string | null;
      compilerAvailable?: boolean;
      vscodeVersion?: string;
      serverCacheMetrics?: {
        workspaceSource?: { maxWeight?: number; hitRate?: number };
        compilerSemantic?: {
          snapshots?: { maxWeight?: number };
          queries?: { maxWeight?: number };
          processStarts?: { snapshots?: number; queries?: number; supportProbes?: number };
        };
      };
    };

    const maxActivation = Number(process.env.VITTE_PERF_MAX_ACTIVATION_MS ?? 4000);
    const maxRss = Number(process.env.VITTE_PERF_MAX_RSS_MB ?? 1400);
    const maxCompletionAvg = Number(process.env.VITTE_PERF_MAX_COMPLETION_AVG_MS ?? 900);
    const maxCompletionMax = Number(process.env.VITTE_PERF_MAX_COMPLETION_MAX_MS ?? 1800);
    const isMacIntel = process.platform === "darwin" && process.arch === "x64";
    const isCi = process.env.CI === "true";
    const maxCompletionP95 = Number(process.env.VITTE_PERF_MAX_COMPLETION_P95_MS
      ?? (isMacIntel ? (isCi ? 400 : 80) : (isCi ? 60 : 50)));
    const maxHoverP95 = Number(process.env.VITTE_PERF_MAX_HOVER_P95_MS
      ?? (isMacIntel ? (isCi ? 120 : 100) : (isCi ? 100 : 80)));
    const maxCompletionServerP95 = Number(process.env.VITTE_PERF_MAX_COMPLETION_SERVER_P95_MS ?? 25);
    const maxHoverServerP95 = Number(process.env.VITTE_PERF_MAX_HOVER_SERVER_P95_MS ?? 25);
    const maxDefinitionServerP95 = Number(process.env.VITTE_PERF_MAX_DEFINITION_SERVER_P95_MS ?? 25);
    const maxDefinitionP95 = Number(process.env.VITTE_PERF_MAX_DEFINITION_P95_MS ?? 150);

    if (typeof report.activationMs === "number") {
      const strictActivation = process.env.VITTE_PERF_STRICT_ACTIVATION === "1";
      if (strictActivation) {
        assert.ok(report.activationMs <= maxActivation, `activationMs ${report.activationMs} > ${maxActivation}`);
      } else {
        assert.ok(report.activationMs > 0, "activationMs should be recorded");
      }
    }
    if (typeof report.rssMB === "number") {
      assert.ok(report.rssMB <= maxRss, `rssMB ${report.rssMB} > ${maxRss}`);
    }
    if (typeof report.completionAvgMs === "number") {
      assert.ok(report.completionAvgMs <= maxCompletionAvg, `completionAvgMs ${report.completionAvgMs} > ${maxCompletionAvg}`);
    }
    if (typeof report.completionMaxMs === "number") {
      assert.ok(report.completionMaxMs <= maxCompletionMax, `completionMaxMs ${report.completionMaxMs} > ${maxCompletionMax}`);
    }
    console.warn(`[perf-gate] first/warm p50/p95 (ms): completion ${report.completionFirstMs ?? "n/a"}/${report.completionP50Ms ?? "n/a"}/${report.completionP95Ms ?? "n/a"}; hover ${report.hoverFirstMs ?? "n/a"}/${report.hoverP50Ms ?? "n/a"}/${report.hoverP95Ms ?? "n/a"}; definition ${report.definitionFirstMs ?? "n/a"}/${report.definitionP50Ms ?? "n/a"}/${report.definitionP95Ms ?? "n/a"}; LSP p95 (ms): completion ${report.completionServerP95Ms ?? "n/a"}; hover ${report.hoverServerP95Ms ?? "n/a"}; definition ${report.definitionServerP95Ms ?? "n/a"}; memory ${report.rssMB ?? "n/a"} MB; activation ${report.activationMs ?? "n/a"} ms; compiler ${report.compilerVersion ?? "not detected"}; VS Code ${report.vscodeVersion ?? "?"}; ${report.serverMetricError ? `metric note: ${report.serverMetricError}; ` : ""}fixture ${report.documentLineCount ?? "?"} lines/${report.documentCharacterCount ?? "?"} chars; ${report.platform ?? "?"}/${report.architecture ?? "?"}`);
    assert.equal(report.completionSamples, 100, "completion latency must use 100 measured requests after warm-up");
    assert.equal(report.hoverSamples, 100, "hover latency must use 100 measured requests after warm-up");
    assert.equal(report.definitionSamples, 100, "definition latency must use 100 measured requests after warm-up");
    assert.equal(report.completionErrors, 0, "completion measurement requests must not fail");
    assert.equal(report.hoverErrors, 0, "hover measurement requests must not fail");
    assert.equal(report.definitionErrors, 0, "definition measurement requests must not fail");
    assert.ok(typeof report.completionFirstMs === "number" && report.completionFirstMs >= 0);
    assert.ok(typeof report.hoverFirstMs === "number" && report.hoverFirstMs >= 0);
    assert.ok(typeof report.definitionFirstMs === "number" && report.definitionFirstMs >= 0);
    assert.equal(report.documentLineCount, 6, "benchmark must report the controlled fixture document");
    assert.equal(report.documentCharacterCount, 101, "benchmark must report all fixture source characters");
    if (process.env.VITTE_TEST_NO_SYSTEM_DISCOVERY === "1" && !process.env.VITTE_COMPILER) {
      assert.equal(report.compilerAvailable, false, "isolated extension tests must not discover compiler checkout artifacts");
    }
    assert.ok(report.serverCacheMetrics?.workspaceSource, "server source-cache metrics must be available");
    assert.equal(report.serverCacheMetrics.workspaceSource.maxWeight, 64 * 1024 * 1024);
    assert.equal(report.serverCacheMetrics.compilerSemantic?.snapshots?.maxWeight, 48 * 1024 * 1024);
    assert.equal(report.serverCacheMetrics.compilerSemantic?.queries?.maxWeight, 64 * 1024 * 1024);
    assert.ok(typeof report.completionP50Ms === "number" && typeof report.completionP95Ms === "number");
    assert.ok(report.completionP50Ms <= report.completionP95Ms, "completion p50 must not exceed p95");
    assert.ok(report.completionP95Ms <= maxCompletionP95, `completionP95Ms ${report.completionP95Ms} > ${maxCompletionP95}`);
    if (typeof report.completionServerP95Ms === "number") {
      assert.ok(report.completionServerP95Ms <= maxCompletionServerP95, `completionServerP95Ms ${report.completionServerP95Ms} > ${maxCompletionServerP95}`);
    }
    assert.ok(typeof report.hoverP50Ms === "number" && typeof report.hoverP95Ms === "number");
    assert.ok(report.hoverP50Ms <= report.hoverP95Ms, "hover p50 must not exceed p95");
    assert.ok(report.hoverP95Ms <= maxHoverP95, `hoverP95Ms ${report.hoverP95Ms} > ${maxHoverP95}`);
    if (typeof report.hoverServerP95Ms === "number") {
      assert.ok(report.hoverServerP95Ms <= maxHoverServerP95, `hoverServerP95Ms ${report.hoverServerP95Ms} > ${maxHoverServerP95}`);
    }
    assert.ok(typeof report.definitionP50Ms === "number" && typeof report.definitionP95Ms === "number");
    assert.ok(report.definitionP50Ms <= report.definitionP95Ms, "definition p50 must not exceed p95");
    assert.ok(report.definitionP95Ms <= maxDefinitionP95, `definitionP95Ms ${report.definitionP95Ms} > ${maxDefinitionP95}`);
    if (typeof report.definitionServerP95Ms === "number") {
      assert.ok(report.definitionServerP95Ms <= maxDefinitionServerP95, `definitionServerP95Ms ${report.definitionServerP95Ms} > ${maxDefinitionServerP95}`);
    }
  });
});
