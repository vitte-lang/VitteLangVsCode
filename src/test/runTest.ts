/**
 * runTest.ts — lance les tests d'intégration VS Code via @vscode/test-electron.
 */

import * as path from "node:path";
import * as os from "node:os";
import { constants as fsConstants } from "node:fs";
import * as fs from "node:fs/promises";
import { downloadAndUnzipVSCode, runTests } from "@vscode/test-electron";

interface TestRunFailedError extends Error {
  code?: number;
  signal?: string;
}

async function existingExecutable(candidate: string): Promise<string | undefined> {
  try {
    await fs.access(candidate);
    return candidate;
  } catch {
    return undefined;
  }
}

async function removeTestPath(target: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.rm(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 250 });
      return;
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
      if (!new Set(["EBUSY", "EPERM", "ENOTEMPTY"]).has(code) || attempt >= 7) throw error;
      await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
    }
  }
}

async function findCompilerOnPath(): Promise<string | undefined> {
  const executableNames = process.platform === "win32"
    ? ["vittec.exe", "vittec.cmd", "vittec.bat", "vittec"]
    : ["vittec"];
  for (const directory of (process.env.PATH ?? "").split(path.delimiter).filter(Boolean)) {
    for (const executableName of executableNames) {
      const candidate = path.join(directory, executableName);
      try {
        const info = await fs.stat(candidate);
        await fs.access(candidate, process.platform === "win32" ? fsConstants.F_OK : fsConstants.X_OK);
        if (info.isFile()) return candidate;
      } catch {
        // Continue through PATH; the host tests retain their unavailable-toolchain fallback.
      }
    }
  }
  return undefined;
}

function configureTestFilter(args: readonly string[]): void {
  const grepIndex = args.indexOf("--grep");
  const grepArgument = args.find((argument) => argument.startsWith("--grep="));
  const pattern = grepArgument?.slice("--grep=".length)
    ?? (grepIndex >= 0 ? args[grepIndex + 1] : undefined);
  if ((grepIndex >= 0 || grepArgument !== undefined) && (!pattern || pattern.startsWith("--"))) {
    throw new Error("Expected a regular expression after --grep.");
  }
  if (pattern) process.env.VITTE_TEST_GREP = pattern;
}

/**
 * Recent macOS VS Code archives use `Code` as the bundle executable while
 * older @vscode/test-electron releases still derive `Visual Studio Code`.
 * Resolve the downloaded executable once and pass it explicitly to runTests.
 */
async function resolveTestExecutable(version: string, timeout: number): Promise<string> {
  const configured = process.env.VSCODE_EXECUTABLE_PATH;
  if (configured) {
    const resolved = path.resolve(configured);
    const executable = await existingExecutable(resolved);
    if (!executable) throw new Error(`VSCODE_EXECUTABLE_PATH does not exist: ${resolved}`);
    return executable;
  }

  const downloaded = await downloadAndUnzipVSCode({ version, timeout });
  const direct = await existingExecutable(downloaded);
  if (direct) return direct;

  if (process.platform === "darwin") {
    const macCode = path.join(path.dirname(downloaded), "Code");
    const fallback = await existingExecutable(macCode);
    if (fallback) return fallback;
  }

  throw new Error(`Downloaded VS Code executable not found: ${downloaded}`);
}

async function main(): Promise<void> {
  configureTestFilter(process.argv.slice(2));
  const extensionDevelopmentPath = path.resolve(__dirname, "../../");
  const extensionTestsPath = path.resolve(__dirname, "./suite/index");
  const testDataRoot = path.join(extensionDevelopmentPath, ".vscode-test");
  await fs.mkdir(testDataRoot, { recursive: true });
  const hostProjectPath = await fs.mkdtemp(path.join(os.tmpdir(), "vitte editor é project "));
  const peerProjectPath = await fs.mkdtemp(path.join(os.tmpdir(), "vitte editor peer "));
  const hostCompilerPath = process.env.VITTE_COMPILER ?? await findCompilerOnPath() ?? process.execPath;
  const hostSourcePath = path.join(hostProjectPath, "src", "main.vit");
  const hostSettingsPath = path.join(hostProjectPath, ".vscode", "settings.json");
  const workspaceFile = path.join(testDataRoot, `host-workspace-${process.pid}.code-workspace`);
  const testProfileRoot = path.join(os.tmpdir(), `vt-${process.pid}`);
  const testUserData = path.join(testProfileRoot, "u");
  const testExtensions = path.join(testProfileRoot, "e");
  await fs.mkdir(path.dirname(hostSourcePath), { recursive: true });
  await fs.mkdir(path.dirname(hostSettingsPath), { recursive: true });
  await fs.writeFile(path.join(hostProjectPath, "vitte.toml"), 'schema-version = 1\n\n[package]\nname = "editor-host-test"\nversion = "1.0.0"\ntype = "bin"\n\n[build]\nentry = "src/main.vit"\n', "utf8");
  await fs.writeFile(hostSourcePath, "proc main()\n    return 0\n", "utf8");
  await fs.writeFile(hostSettingsPath, JSON.stringify({ "vitte.compiler.path": hostCompilerPath }, null, 2) + "\n", "utf8");
  await fs.writeFile(workspaceFile, JSON.stringify({
    folders: [
      { path: hostProjectPath },
      { path: peerProjectPath },
    ],
  }, null, 2) + "\n", "utf8");

  delete process.env.ELECTRON_RUN_AS_NODE;
  process.env.VSCODE_TESTING = "1";

  const version = process.env.VSCODE_TEST_VERSION ?? "stable";
  const timeout = Number(process.env.VSCODE_TEST_DOWNLOAD_TIMEOUT_MS ?? 120_000);
  const vscodeExecutablePath = await resolveTestExecutable(version, timeout);

  try {
    await runTests({
      extensionDevelopmentPath,
      extensionTestsPath,
      vscodeExecutablePath,
      launchArgs: [workspaceFile, `--user-data-dir=${testUserData}`, `--extensions-dir=${testExtensions}`, "--new-window"],
      extensionTestsEnv: {
        VSCODE_TESTING: "1",
        VITTE_HOST_TEST_FOLDER: hostProjectPath,
        VITTE_HOST_TEST_COMPILER: hostCompilerPath,
        ...(process.env.VITTE_COMPILER ? { VITTE_COMPILER: process.env.VITTE_COMPILER } : {}),
        ...(process.env.VITTE_RUN_NATIVE_DAP_TESTS ? { VITTE_RUN_NATIVE_DAP_TESTS: process.env.VITTE_RUN_NATIVE_DAP_TESTS } : {}),
        ...(process.env.VITTE_RUN_NATIVE_DAP_TESTS_ON_UNSUPPORTED
          ? { VITTE_RUN_NATIVE_DAP_TESTS_ON_UNSUPPORTED: process.env.VITTE_RUN_NATIVE_DAP_TESTS_ON_UNSUPPORTED }
          : {}),
        ...(process.env.VITTE_TEST_GREP ? { VITTE_TEST_GREP: process.env.VITTE_TEST_GREP } : {}),
      },
    });
  } finally {
    await removeTestPath(hostProjectPath);
    await removeTestPath(peerProjectPath);
    await removeTestPath(workspaceFile);
    await removeTestPath(testUserData);
    await removeTestPath(testExtensions);
    await removeTestPath(testProfileRoot);
  }
}

main().catch((err: TestRunFailedError) => {
  const message = String(err?.message ?? err);
  const signal = typeof err?.signal === "string" ? err.signal : "";
  const isMacSandboxIssue =
    process.platform === "darwin" &&
    (err?.code === 9 ||
      signal === "SIGABRT" ||
      message.includes("signal SIGABRT") ||
      message.includes("bad option: --no-sandbox") ||
      message.includes("SecCodeCheckValidity"));

  if (isMacSandboxIssue) {
    console.warn("[tests] Impossible de lancer VS Code dans cet environnement (restriction/runtime macOS).");
    console.warn("[tests] Exécutez `xattr -dr com.apple.quarantine <Visual Studio Code.app>` si vous souhaitez lancer les tests localement.");
    return;
  }

  console.error("[tests] Échec des tests VS Code :", err);
  process.exit(1);
});
