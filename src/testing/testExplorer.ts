import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { locateVitteRuntime } from "../debug/runtimeLocator";
import { resolveProjectRoot } from "../utils/project";
import { spawnManaged } from "../utils/managedProcesses";
import { parseTestDiscovery, testDescriptorSourcePath } from "./testDiscovery";

interface TestRecord {
  cli: string;
  root: string;
  testId: string;
  item: vscode.TestItem;
}

interface CliInvocation {
  code: number | null;
  stdout: string;
  stderr: string;
  error?: string;
  canceled: boolean;
}

export interface TestExplorerItemSnapshot {
  id: string;
  label: string;
  uri?: string;
  line?: number;
  character?: number;
  children: TestExplorerItemSnapshot[];
}

export interface TestExplorerTestHooks {
  refresh(): Promise<void>;
  snapshot(): TestExplorerItemSnapshot[];
  records(): { testId: string; uri?: string }[];
}

const MAX_CLI_OUTPUT_BYTES = 2 * 1024 * 1024;
const TEST_CLI_SUPPORT = new Map<string, boolean>();
const MAX_TEST_CLI_SUPPORT_ENTRIES = 24;

export function registerTestExplorer(context: vscode.ExtensionContext): TestExplorerTestHooks | undefined {
  const controller = vscode.tests.createTestController("vitte-test-explorer", "Vitte Tests");
  const records = new Map<string, TestRecord>();
  const folderItems = new Map<string, vscode.TestItem>();
  const activeRuns = new Set<vscode.CancellationTokenSource>();
  let refreshGeneration = 0;
  let refreshCancellation: vscode.CancellationTokenSource | undefined;
  let refreshTimer: NodeJS.Timeout | undefined;

  const runSelection = async (
    requested: readonly vscode.TestItem[] | undefined,
    token: vscode.CancellationToken,
    excluded?: readonly vscode.TestItem[],
  ): Promise<void> => {
    if (!vscode.workspace.isTrusted) {
      void vscode.window.showWarningMessage("Trust this workspace before running Vitte tests.");
      return;
    }
    if (records.size === 0) await refreshAll();
    // A watcher/settings event can supersede an awaited discovery. Do not
    // start a run from records that are being replaced or invalidated.
    if (refreshCancellation) return;
    const excludedIds = new Set(excluded ? collectTests(excluded, records).map((item) => item.id) : []);
    const selected = (requested ? collectTests(requested, records) : collectTests([...folderItems.values()], records))
      .filter((item) => !excludedIds.has(item.id));
    const run = controller.createTestRun(new vscode.TestRunRequest(
      requested ? [...requested] : undefined,
      excluded ? [...excluded] : undefined,
    ));
    const runCancellation = new vscode.CancellationTokenSource();
    const externalCancellation = token.onCancellationRequested(() => runCancellation.cancel());
    activeRuns.add(runCancellation);
    try {
      for (const item of selected) {
        const record = records.get(item.id);
        if (!record) continue;
        run.enqueued(item);
        if (runCancellation.token.isCancellationRequested) {
          run.skipped(item);
          continue;
        }
        run.started(item);
        const startedAt = Date.now();
        const invocation = await invokeCli(
          record.cli,
          ["test", "--run", record.testId, "--format", "json"],
          record.root,
          runCancellation.token,
        );
        if (invocation.canceled || runCancellation.token.isCancellationRequested) {
          run.skipped(item);
          continue;
        }
        const duration = Date.now() - startedAt;
        const result = parseTestResult(invocation.stdout, record.testId);
        const location = item.uri ? item.range && new vscode.Location(item.uri, item.range) : undefined;
        if (result?.output?.text) run.appendOutput(result.output.text, location, item);
        if (result?.state === "passed" && invocation.code === 0) {
          run.passed(item, result.durationMs ?? duration);
          continue;
        }
        const messageText = result?.message
          ?? invocation.error
          ?? firstNonEmpty(invocation.stderr, invocation.stdout)
          ?? "The Vitte test command did not return a structured result.";
        const message = new vscode.TestMessage(messageText);
        if (location) message.location = location;
        if (result?.state === "failed") run.failed(item, [message], result.durationMs ?? duration);
        else run.errored(item, message, result?.durationMs ?? duration);
      }
    } finally {
      externalCancellation.dispose();
      activeRuns.delete(runCancellation);
      runCancellation.dispose();
      run.end();
    }
  };

  controller.createRunProfile(
    "Run Vitte Tests",
    vscode.TestRunProfileKind.Run,
    (request, token) => runSelection(request.include, token, request.exclude),
    true,
  );

  const clearFolder = (key: string): void => {
    const existing = folderItems.get(key);
    if (existing) controller.items.delete(existing.id);
    folderItems.delete(key);
    for (const [id, record] of records) {
      if (record.item.id.startsWith(`workspace:${key}/test:`)) records.delete(id);
    }
  };

  const refreshFolder = async (
    folder: vscode.WorkspaceFolder,
    generation: number,
    token: vscode.CancellationToken,
  ): Promise<void> => {
    const key = folder.uri.toString();
    const isCurrent = (): boolean => generation === refreshGeneration && !token.isCancellationRequested;
    if (!vscode.workspace.isTrusted || !isCurrent()) return;

    const root = projectRootForFolder(folder);
    const runtime = await locateVitteRuntime(undefined, folder.uri);
    if (!isCurrent()) return;
    if (!runtime.cliPath || !runtime.found
      || !await supportsStructuredTestCli(runtime.cliPath, root, token)) {
      if (isCurrent()) clearFolder(key);
      return;
    }
    const invocation = await invokeCli(runtime.cliPath, ["test", "--discover", "--format", "json"], root, token);
    if (!isCurrent() || invocation.canceled) return;
    if (invocation.code !== 0 || invocation.error) {
      if (invocation.error || invocation.stderr.trim()) {
        console.warn(`Vitte test discovery failed for ${folder.name}: ${invocation.error ?? invocation.stderr.trim()}`);
      }
      clearFolder(key);
      return;
    }
    const discovery = parseTestDiscovery(invocation.stdout, root);
    if (!discovery?.complete) {
      console.warn(`Vitte test discovery returned no complete result for ${folder.name}.`);
      clearFolder(key);
      return;
    }

    // Build the replacement tree off-controller, then publish it in one step.
    // A canceled/stale discovery never removes the last complete tree.
    const rootItem = controller.createTestItem(`workspace:${key}`, folder.name, folder.uri);
    const nextRecords = new Map<string, TestRecord>();
    for (const descriptor of discovery.tests) {
      const sourceUri = vscode.Uri.parse(descriptor.uri);
      const fileId = descriptor.fileId ?? descriptor.id;
      const sourcePath = testDescriptorSourcePath(root, descriptor);
      if (sourceUri.scheme !== "file" || !descriptor.id || !sourcePath) continue;
      let collection = rootItem.children;
      const parts = fileId.split("/");
      const folderParts = parts.slice(0, -1);
      const parentPath: string[] = [];
      for (const part of folderParts) {
        parentPath.push(part);
        const id = `workspace:${key}/dir:${parentPath.join("/")}`;
        let parent = collection.get(id);
        if (!parent) {
          parent = controller.createTestItem(id, part);
          collection.add(parent);
        }
        collection = parent.children;
      }
      if (descriptor.entry) {
        const fileItemId = `workspace:${key}/file:${fileId}`;
        let fileItem = collection.get(fileItemId);
        if (!fileItem) {
          fileItem = controller.createTestItem(fileItemId, path.posix.basename(fileId), sourceUri);
          collection.add(fileItem);
        }
        collection = fileItem.children;
      }
      const itemId = `workspace:${key}/test:${descriptor.id}`;
      const item = controller.createTestItem(itemId, descriptor.name, sourceUri);
      const line = Math.max(0, Math.trunc(descriptor.location.line));
      const character = Math.max(0, Math.trunc(descriptor.location.character));
      item.range = new vscode.Range(line, character, line, character);
      collection.add(item);
      nextRecords.set(item.id, { cli: runtime.cliPath, root, testId: descriptor.id, item });
    }
    if (!isCurrent()) return;
    clearFolder(key);
    folderItems.set(key, rootItem);
    controller.items.add(rootItem);
    for (const [id, record] of nextRecords) records.set(id, record);
  };

  const refreshAll = async (): Promise<void> => {
    refreshCancellation?.cancel();
    for (const activeRun of activeRuns) activeRun.cancel();
    refreshCancellation?.dispose();
    const cancellation = new vscode.CancellationTokenSource();
    refreshCancellation = cancellation;
    const generation = ++refreshGeneration;
    const folders = vscode.workspace.workspaceFolders ?? [];
    const activeKeys = new Set(folders.map((folder) => folder.uri.toString()));
    for (const [key, item] of folderItems) {
      if (activeKeys.has(key)) continue;
      controller.items.delete(item.id);
      folderItems.delete(key);
      for (const id of records.keys()) {
        if (id.startsWith(`workspace:${key}/test:`)) records.delete(id);
      }
    }
    try {
      await Promise.all(folders.map((folder) => refreshFolder(folder, generation, cancellation.token)));
    } finally {
      if (refreshCancellation === cancellation) {
        refreshCancellation = undefined;
        cancellation.dispose();
      }
    }
  };
  controller.refreshHandler = () => refreshAll();

  context.subscriptions.push(
    controller,
    vscode.commands.registerCommand("vitte.testCurrent", async () => {
      const document = vscode.window.activeTextEditor?.document;
      if (!document) return;
      const items = [...records.values()]
        .filter((record) => sameFileUri(record.item.uri, document.uri))
        .map((record) => record.item);
      if (items.length === 0) {
        void vscode.window.showWarningMessage("This file is not a discovered Vitte test. Add it directly under a test/ or tests/ directory.");
        return;
      }
      const cancellation = new vscode.CancellationTokenSource();
      try { await runSelection(items, cancellation.token); }
      finally { cancellation.dispose(); }
    }),
    vscode.commands.registerCommand("vitte.runTests", async () => {
      const cancellation = new vscode.CancellationTokenSource();
      try { await runSelection(undefined, cancellation.token); }
      finally { cancellation.dispose(); }
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => { void refreshAll(); }),
    vscode.workspace.onDidGrantWorkspaceTrust(() => { void refreshAll(); }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("vitte")) void refreshAll();
    }),
  );

  const watcher = vscode.workspace.createFileSystemWatcher("**/{test,tests}/**/*.vit");
  const scheduleRefresh = (): void => {
    refreshCancellation?.cancel();
    for (const activeRun of activeRuns) activeRun.cancel();
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => { void refreshAll(); }, 250);
  };
  context.subscriptions.push(
    watcher,
    watcher.onDidCreate(scheduleRefresh),
    watcher.onDidDelete(scheduleRefresh),
    watcher.onDidChange(scheduleRefresh),
    { dispose: () => {
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshCancellation?.cancel();
      for (const activeRun of activeRuns) activeRun.cancel();
    } },
  );
  void refreshAll();

  if (process.env.VSCODE_TESTING !== "1") return undefined;
  const snapshotItem = (item: vscode.TestItem): TestExplorerItemSnapshot => {
    const snapshot: TestExplorerItemSnapshot = {
      id: item.id,
      label: item.label,
      children: [],
      ...(item.uri ? { uri: item.uri.toString() } : {}),
      ...(item.range ? { line: item.range.start.line, character: item.range.start.character } : {}),
    };
    item.children.forEach((child) => snapshot.children.push(snapshotItem(child)));
    return snapshot;
  };
  return {
    refresh: refreshAll,
    snapshot: () => {
      const items: TestExplorerItemSnapshot[] = [];
      controller.items.forEach((item) => items.push(snapshotItem(item)));
      return items;
    },
    records: () => [...records.values()].map((record) => ({
      testId: record.testId,
      ...(record.item.uri ? { uri: record.item.uri.toString() } : {}),
    })),
  };
}

async function supportsStructuredTestCli(cli: string, root: string, token: vscode.CancellationToken): Promise<boolean> {
  const key = testCliFingerprint(cli);
  const cached = TEST_CLI_SUPPORT.get(key);
  if (cached !== undefined) return cached;
  const result = await invokeCli(cli, ["help"], root, token).catch(() => undefined);
  if (!result || result.canceled || token.isCancellationRequested) return false;
  const help = `${result.stdout}\n${result.stderr}`;
  const supported = result.code === 0 && !result.error && /\btest\b[^\r\n]*--discover[^\r\n]*--run\b/.test(help);
  TEST_CLI_SUPPORT.set(key, supported);
  while (TEST_CLI_SUPPORT.size > MAX_TEST_CLI_SUPPORT_ENTRIES) {
    const oldest = TEST_CLI_SUPPORT.keys().next().value;
    if (!oldest) break;
    TEST_CLI_SUPPORT.delete(oldest);
  }
  return supported;
}

function testCliFingerprint(cli: string): string {
  const resolved = path.resolve(cli);
  try {
    const stat = fs.statSync(resolved);
    return `${resolved}\0${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}`;
  } catch {
    return `${resolved}\0missing`;
  }
}

function projectRootForFolder(folder: vscode.WorkspaceFolder): string {
  const config = vscode.workspace.getConfiguration("vitte", folder.uri);
  const configured = config.get<string>("project.root");
  return path.resolve(resolveProjectRoot(configured, folder.uri.fsPath) ?? folder.uri.fsPath);
}

function collectTests(items: readonly vscode.TestItem[], records: ReadonlyMap<string, TestRecord>): vscode.TestItem[] {
  const found = new Map<string, vscode.TestItem>();
  const visit = (item: vscode.TestItem): void => {
    if (records.has(item.id)) found.set(item.id, item);
    item.children.forEach(visit);
  };
  for (const item of items) visit(item);
  return [...found.values()];
}

function firstNonEmpty(...values: readonly string[]): string | undefined {
  return values.map((value) => value.trim()).find((value) => value.length > 0);
}

function sameFileUri(left: vscode.Uri | undefined, right: vscode.Uri): boolean {
  if (!left) return false;
  if (left.scheme !== "file" || right.scheme !== "file") return left.toString() === right.toString();
  if (left.toString() === right.toString()) return true;
  try {
    const leftPath = fs.realpathSync.native(left.fsPath);
    const rightPath = fs.realpathSync.native(right.fsPath);
    return process.platform === "win32"
      ? leftPath.toLocaleLowerCase("en-US") === rightPath.toLocaleLowerCase("en-US")
      : leftPath === rightPath;
  } catch {
    return false;
  }
}

function parseTestResult(stdout: string, testId: string): {
  state: string;
  message?: string;
  durationMs?: number;
  output?: { text?: string };
} | undefined {
  try {
    const parsed: unknown = JSON.parse(stdout);
    if (!isRecord(parsed)) return undefined;
    const value = parsed;
    if (value.schema !== "vitte.test-results" || value.schemaVersion !== 1 || !Array.isArray(value.results)) return undefined;
    const results: unknown[] = value.results;
    const result = results.find((candidate): candidate is Record<string, unknown> =>
      isRecord(candidate) && candidate.id === testId,
    );
    if (!result || (result.state !== "passed" && result.state !== "failed")) return undefined;
    const output = isRecord(result.output) ? result.output : undefined;
    const durationMs = typeof result.durationMs === "number" && Number.isFinite(result.durationMs) && result.durationMs >= 0
      ? Math.min(result.durationMs, 86_400_000)
      : undefined;
    return {
      state: result.state,
      ...(typeof result.message === "string" ? { message: result.message.slice(0, 16_384) } : {}),
      ...(durationMs === undefined ? {} : { durationMs }),
      ...(output && typeof output.text === "string" ? { output: { text: output.text.slice(0, 65_536) } } : {}),
    };
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function invokeCli(
  cli: string,
  args: readonly string[],
  cwd: string,
  token?: vscode.CancellationToken,
): Promise<CliInvocation> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let outputBytes = 0;
    let settled = false;
    let canceled = false;
    let overflow = false;
    const child = spawnManaged(cli, [...args], {
      cwd,
      shell: false,
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const cancellation = token?.onCancellationRequested(() => {
      canceled = true;
      terminateCli(child);
    });
    const finish = (result: CliInvocation): void => {
      if (settled) return;
      settled = true;
      cancellation?.dispose();
      resolve(result);
    };
    const collect = (target: "stdout" | "stderr", chunk: Buffer): void => {
      outputBytes += chunk.length;
      if (outputBytes > MAX_CLI_OUTPUT_BYTES) {
        overflow = true;
        child.kill();
        return;
      }
      if (target === "stdout") stdout += chunk.toString("utf8");
      else stderr += chunk.toString("utf8");
    };
    child.stdout?.on("data", (chunk: Buffer) => collect("stdout", chunk));
    child.stderr?.on("data", (chunk: Buffer) => collect("stderr", chunk));
    child.once("error", (error) => finish({ code: null, stdout, stderr, error: error.message, canceled }));
    child.once("close", (code) => finish({
      code,
      stdout,
      stderr,
      ...(overflow ? { error: "The Vitte CLI exceeded the 2 MiB structured-output limit." } : {}),
      canceled,
    }));
    if (token?.isCancellationRequested) {
      canceled = true;
      terminateCli(child);
    }
  });
}

function terminateCli(child: ReturnType<typeof spawnManaged>): void {
  try {
    if (process.platform !== "win32" && child.pid) process.kill(-child.pid, "SIGTERM");
    else child.kill();
  } catch {
    try { child.kill(); } catch { /* the process may already be gone */ }
  }
}
