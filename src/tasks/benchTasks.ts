import * as vscode from 'vscode';
import { locateVitteRuntime } from '../debug/runtimeLocator';
import { spawnManaged } from '../utils/managedProcesses';
import { requireTrustedWorkspace } from '../utils/workspaceTrust';
import { redactLogText } from '../utils/logRedaction';

const BENCH_ARGS = ['bench', 'compiler'];

interface VitteBenchTaskDefinition extends vscode.TaskDefinition {
  type: 'vitte-bench';
  command: 'bench';
}

export function registerBenchTasks(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel('Vitte Bench');
  context.subscriptions.push(output);
  context.subscriptions.push(vscode.commands.registerCommand('vitte.bench', () => runBench(output)));

  const provider: vscode.TaskProvider = {
    provideTasks: async () => {
      if (!vscode.workspace.isTrusted) return [];
      const bin = await cliPath();
      if (!bin) return [];
      const definition: VitteBenchTaskDefinition = { type: 'vitte-bench', command: 'bench' };
      return [new vscode.Task(
        definition,
        vscode.TaskScope.Workspace,
        'Vitte Compiler Benchmark',
        'vitte',
        new vscode.ProcessExecution(bin, BENCH_ARGS),
      )];
    },
    resolveTask: async (task) => (await requireTrustedWorkspace('running a benchmark')) ? task : undefined,
  };
  context.subscriptions.push(vscode.tasks.registerTaskProvider('vitte-bench', provider));
}

async function cliPath(): Promise<string | undefined> {
  const runtime = await locateVitteRuntime();
  return runtime.cliPath ?? (runtime.found ? runtime.runtimePath : undefined);
}

async function runBench(output: vscode.OutputChannel): Promise<void> {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) {
    void vscode.window.showErrorMessage('Vitte: open a workspace before running the compiler benchmark.');
    return;
  }
  if (!(await requireTrustedWorkspace('running the compiler benchmark'))) return;

  const bin = await cliPath();
  if (!bin) {
    void vscode.window.showErrorMessage('Vitte CLI was not found. Configure vitte.compiler.path or add vitte to PATH.');
    return;
  }

  output.clear();
  output.show(true);
  output.appendLine(`[cmd] ${redactLogText([bin, ...BENCH_ARGS].map((part) => JSON.stringify(part)).join(' '))}`);
  await vscode.window.withProgress({
    location: vscode.ProgressLocation.Notification,
    title: 'Vitte: running compiler benchmark',
    cancellable: false,
  }, () => new Promise<void>((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const child = spawnManaged(bin, BENCH_ARGS, {
      cwd: folder.uri.fsPath,
      shell: false,
      env: process.env,
    });
    child.stdout?.on('data', (chunk: Buffer) => output.append(redactLogText(chunk.toString())));
    child.stderr?.on('data', (chunk: Buffer) => output.append(redactLogText(chunk.toString())));
    child.on('error', (error) => {
      output.appendLine(`\n[error] ${redactLogText(error.message)}`);
      finish();
    });
    child.on('close', (code) => {
      output.appendLine(`\n[exit] code=${code}`);
      finish();
    });
  }));
}
