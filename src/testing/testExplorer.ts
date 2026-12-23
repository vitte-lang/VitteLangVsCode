import * as path from "node:path";
import * as vscode from "vscode";
import { locateVitteRuntime } from "../debug/runtimeLocator";
import { resolveProjectRoot } from "../utils/project";
import { spawnManaged } from "../utils/managedProcesses";

interface CliTestLocation {
  uri: string;
  line: number;
  character: number;
}

interface CliTestDescriptor {
  id: string;
  name: string;
  uri: string;
  location: CliTestLocation;
}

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

const MAX_CLI_OUTPUT_BYTES = 2 * 1024 * 1024;
const TEST_CLI_SUPPORT = new Map<string, Promise<boolean>>();
const MAX_TEST_CLI_SUPPORT_ENTRIES = 24;

export function registerTestExplorer(context: vscode.ExtensionContext): void {
  const controller = vscode.tests.createTestController("vitte-test-explorer", "Vitte Tests");
  const records = new Map<string, TestRecord>();
  const folderItems = new Map<string, vscode.TestItem>();
  let refreshGeneration = 0;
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
    const excludedIds = new Set(excluded ? collectTests(excluded, records).map((item) => item.id) : []);
    const selected = (requested ? collectTests(requested, records) : collectTests([...folderItems.values()], records))
      .filter((item) => !excludedIds.has(item.id));
    const run = controller.createTestRun(new vscode.TestRunRequest(
      requested ? [...requested] : undefined,
      excluded ? [...excluded] : undefined,
    ));
    try {
      for (const item of selected) {
        const record = records.get(item.id);
        if (!record) continue;
        run.enqueued(item);
        if (token.isCancellationRequested) {
          run.skipped(item);
          continue;
        }
        run.started(item);
        const startedAt = Date.now();
        const invocation = await invokeCli(
          record.cli,
          ["test", "--run", record.testId, "--format", "json"],
          record.root,
          token,
        );
        if (invocation.canceled || token.isCancellationRequested) {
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
      run.end();
    }
  };

  controller.createRunProfile(
    "Run Vitte Tests",
    vscode.TestRunProfileKind.Run,
    (request, token) => runSelection(request.include, token, request.exclude),
    true,
  );

  const refreshFolder = async (folder: vscode.WorkspaceFolder, generation: number): Promise<void> => {
    const key = folder.uri.toString();
    const existing = folderItems.get(key);
    if (existing) controller.items.delete(existing.id);
    folderItems.delete(key);
    for (const id of records.keys()) {
      if (id.startsWith(`workspace:${key}/test:`)) records.delete(id);
    }
    if (!vscode.workspace.isTrusted || generation !== refreshGeneration) return;

    const root = projectRootForFolder(folder);
    const runtime = await locateVitteRuntime(undefined, folder.uri);
    if (generation !== refreshGeneration || !runtime.cliPath || !runtime.found) return;
    if (!await supportsStructuredTestCli(runtime.cliPath, root)) return;
    const invocation = await invokeCli(runtime.cliPath, ["test", "--discover", "--format", "json"], root);
    if (generation !== refreshGeneration || invocation.code !== 0 || invocation.error) {
      if (invocation.error || invocation.stderr.trim()) {
        console.warn(`Vitte test discovery failed for ${folder.name}: ${invocation.error ?? invocation.stderr.trim()}`);
      }
      return;
    }
    const discovery = parseDiscovery(invocation.stdout, root);
    if (!discovery?.complete) {
      console.warn(`Vitte test discovery returned no complete result for ${folder.name}.`);
      return;
    }

    const rootItem = controller.createTestItem(`workspace:${key}`, folder.name, folder.uri);
    folderItems.set(key, rootItem);
    controller.items.add(rootItem);
    for (const descriptor of discovery.tests) {
      const sourceUri = vscode.Uri.parse(descriptor.uri);
      const resolvedRoot = path.resolve(root);
      const resolvedSource = path.resolve(sourceUri.fsPath);
      const relative = path.relative(resolvedRoot, resolvedSource);
      if (sourceUri.scheme !== "file" || !descriptor.id || path.isAbsolute(relative)
        || relative === ".." || relative.startsWith(`..${path.sep}`)
        || comparablePath(path.resolve(resolvedRoot, descriptor.id)) !== comparablePath(resolvedSource)) continue;
      let collection = rootItem.children;
      const parts = descriptor.id.split("/");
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
      const itemId = `workspace:${key}/test:${descriptor.id}`;
      const item = controller.createTestItem(itemId, descriptor.name, sourceUri);
      const line = Math.max(0, Math.trunc(descriptor.location.line));
      const character = Math.max(0, Math.trunc(descriptor.location.character));
      item.range = new vscode.Range(line, character, line, character);
      collection.add(item);
      records.set(item.id, { cli: runtime.cliPath, root, testId: descriptor.id, item });
    }
  };

  const refreshAll = async (): Promise<void> => {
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
    await Promise.all(folders.map((folder) => refreshFolder(folder, generation)));
  };
  controller.refreshHandler = () => refreshAll();

  context.subscriptions.push(
    controller,
    vscode.commands.registerCommand("vitte.testCurrent", async () => {
      const document = vscode.window.activeTextEditor?.document;
      if (!document) return;
      const item = [...records.values()].find((record) => record.item.uri?.toString() === document.uri.toString())?.item;
      if (!item) {
        void vscode.window.showWarningMessage("This file is not a discovered Vitte test. Add it directly under a test/ or tests/ directory.");
        return;
      }
      const cancellation = new vscode.CancellationTokenSource();
      try { await runSelection([item], cancellation.token); }
      finally { cancellation.dispose(); }
    }),
    vscode.commands.registerCommand("vitte.runTests", async () => {
      const cancellation = new vscode.CancellationTokenSource();
      try { await runSelection(undefined, cancellation.token); }
      finally { cancellation.dispose(); }
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => { void refreshAll(); }),
    vscode.workspace.onDidGrantWorkspaceTrust(() => { void refreshAll(); }),
  );

  const watcher = vscode.workspace.createFileSystemWatcher("**/{test,tests}/**/*.vit");
  const scheduleRefresh = (): void => {
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => { void refreshAll(); }, 250);
  };
  context.subscriptions.push(
    watcher,
    watcher.onDidCreate(scheduleRefresh),
    watcher.onDidDelete(scheduleRefresh),
    watcher.onDidChange(scheduleRefresh),
    { dispose: () => { if (refreshTimer) clearTimeout(refreshTimer); } },
  );
  void refreshAll();
}

function supportsStructuredTestCli(cli: string, root: string): Promise<boolean> {
  const cached = TEST_CLI_SUPPORT.get(cli);
  if (cached) return cached;
  const probe = invokeCli(cli, ["help"], root).then((result) => {
    const help = `${result.stdout}\n${result.stderr}`;
    return result.code === 0 && !result.error && /\btest\b[^\r\n]*--discover[^\r\n]*--run\b/.test(help);
  }).catch(() => false);
  TEST_CLI_SUPPORT.set(cli, probe);
  while (TEST_CLI_SUPPORT.size > MAX_TEST_CLI_SUPPORT_ENTRIES) {
    const oldest = TEST_CLI_SUPPORT.keys().next().value;
    if (!oldest) break;
    TEST_CLI_SUPPORT.delete(oldest);
  }
  return probe;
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

function parseDiscovery(stdout: string, root: string): { complete: boolean; tests: CliTestDescriptor[] } | undefined {
  try {
    const value = JSON.parse(stdout) as Record<string, unknown>;
    if (value.schema !== "vitte.test-discovery" || value.schemaVersion !== 1 || typeof value.root !== "string"
      || typeof value.complete !== "boolean" || !Array.isArray(value.tests)) return undefined;
    const responseRoot = vscode.Uri.parse(value.root);
    if (responseRoot.scheme !== "file" || comparablePath(responseRoot.fsPath) !== comparablePath(root)) return undefined;
    const tests = value.tests.filter((candidate): candidate is CliTestDescriptor => {
      if (!candidate || typeof candidate !== "object") return false;
      const item = candidate as Record<string, unknown>;
      const location = item.location as Record<string, unknown> | undefined;
      return typeof item.id === "string" && typeof item.name === "string" && typeof item.uri === "string"
        && Boolean(location) && typeof location?.uri === "string"
        && Number.isInteger(location?.line) && Number.isInteger(location?.character)
        && location?.uri === item.uri;
    });
    if (tests.length !== value.tests.length) return undefined;
    return { complete: value.complete, tests };
  } catch {
    return undefined;
  }
}

function comparablePath(value: string): string {
  const resolved = path.resolve(value);
  return process.platform === "win32" ? resolved.toLocaleLowerCase("en-US") : resolved;
}

function firstNonEmpty(...values: readonly string[]): string | undefined {
  return values.map((value) => value.trim()).find((value) => value.length > 0);
}

function parseTestResult(stdout: string, testId: string): {
  state: string;
  message?: string;
  durationMs?: number;
  output?: { text?: string };
} | undefined {
  try {
    const value = JSON.parse(stdout) as Record<string, unknown>;
    if (value.schema !== "vitte.test-results" || value.schemaVersion !== 1 || !Array.isArray(value.results)) return undefined;
    const result = value.results.find((candidate) => Boolean(candidate) && typeof candidate === "object"
      && (candidate as Record<string, unknown>).id === testId) as Record<string, unknown> | undefined;
    if (!result || typeof result.state !== "string") return undefined;
    const output = result.output && typeof result.output === "object" ? result.output as { text?: unknown } : undefined;
    return {
      state: result.state,
      ...(typeof result.message === "string" ? { message: result.message } : {}),
      ...(typeof result.durationMs === "number" ? { durationMs: result.durationMs } : {}),
      ...(output && typeof output.text === "string" ? { output: { text: output.text } } : {}),
    };
  } catch {
    return undefined;
  }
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
