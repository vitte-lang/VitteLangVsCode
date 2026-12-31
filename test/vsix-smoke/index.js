const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vscode = require("vscode");
const mochaModule = require("mocha");
const Mocha = mochaModule.Mocha ?? mochaModule.default ?? mochaModule;

exports.run = async function run() {
  const mocha = new Mocha({ ui: "tdd", timeout: 90000 });
  mocha.suite.emit("pre-require", global, "vsix-smoke.test.js", mocha);

  suite("Installed Vitte VSIX", () => {
    test("activates from an isolated profile outside the checkout", async () => {
      const extensionId = process.env.VITTE_SMOKE_EXTENSION_ID ?? "vitte-lang.vitte-lang";
      const extension = vscode.extensions.getExtension(extensionId);
      assert.ok(extension, "The installed Vitte VSIX was not discovered.");

      const installedPath = path.resolve(extension.extensionPath);
      const extensionsRoot = path.resolve(process.env.VITTE_SMOKE_EXTENSIONS_DIR);
      const sourceRoot = path.resolve(process.env.VITTE_SMOKE_SOURCE_ROOT);
      assert.ok(installedPath.startsWith(`${extensionsRoot}${path.sep}`), "Vitte loaded outside the isolated extensions directory.");
      assert.ok(!installedPath.startsWith(`${sourceRoot}${path.sep}`), "Vitte loaded from the source checkout.");

      const manifestPath = path.join(installedPath, "package.json");
      const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
      assert.equal(manifest.version, process.env.VITTE_SMOKE_VERSION);
      for (const relative of [
        "assets/logo.png",
        "THIRD_PARTY_NOTICES.txt",
        "out/extension.js",
        "out/server.js",
        "server/out/src/server.js",
        "syntaxes/vitte.tmLanguage.json",
      ]) {
        assert.ok(fs.existsSync(path.join(installedPath, relative)), `Packaged resource is missing: ${relative}`);
      }

      const accessibilityArtifacts = [
        ["out/extension.js", [
          'aria-live="polite"',
          ":focus-visible",
          "forced-colors:active",
          'aria-describedby="playground-help"',
        ]],
      ];
      for (const [relative, markers] of accessibilityArtifacts) {
        const bundle = fs.readFileSync(path.join(installedPath, relative), "utf8");
        for (const marker of markers) {
          assert.ok(bundle.includes(marker), `Installed webview lacks accessibility markup or styling: ${relative} (${marker})`);
        }
      }

      const workspaces = vscode.workspace.workspaceFolders ?? [];
      assert.equal(workspaces.length, 2, "The smoke workspace must preserve both independent roots.");
      assert.ok(workspaces.every((folder) => folder.uri.fsPath.includes("é")), "Both workspace roots must retain their Unicode paths.");
      const workspace = workspaces[0];
      const hostWorkspace = workspaces[1];
      assert.ok(workspace && hostWorkspace, "The smoke workspace did not open both roots.");
      const sourceFile = path.join(workspace.uri.fsPath, "activation smoke.vit");
      fs.mkdirSync(path.dirname(sourceFile), { recursive: true });
      fs.writeFileSync(sourceFile, 'proc main()\n    println("VSIX smoke")\n', "utf8");
      const unicodeSourceFile = path.join(workspace.uri.fsPath, "src with spaces", "日本語-é.vitl");
      fs.mkdirSync(path.dirname(unicodeSourceFile), { recursive: true });
      fs.writeFileSync(unicodeSourceFile, "struct UnicodePath\n    label: String\n", "utf8");
      const document = await vscode.workspace.openTextDocument(vscode.Uri.file(sourceFile));
      assert.equal(document.languageId, "vit");
      assert.equal(vscode.workspace.getWorkspaceFolder(document.uri)?.uri.toString(), workspace.uri.toString());
      const unicodeDocument = await vscode.workspace.openTextDocument(vscode.Uri.file(unicodeSourceFile));
      assert.equal(unicodeDocument.languageId, "vit");
      assert.equal(vscode.workspace.getWorkspaceFolder(unicodeDocument.uri)?.uri.toString(), workspace.uri.toString());
      const hostSourceUri = vscode.Uri.file(path.join(hostWorkspace.uri.fsPath, "src", "main.vit"));
      assert.equal(vscode.workspace.getWorkspaceFolder(hostSourceUri)?.uri.toString(), hostWorkspace.uri.toString());
      const firstRootPath = vscode.workspace.asRelativePath(document.uri, true);
      const secondRootPath = vscode.workspace.asRelativePath(hostSourceUri, true);
      assert.notEqual(firstRootPath, secondRootPath, "Same relative source paths in separate roots must remain distinguishable.");
      await vscode.window.showTextDocument(document, { preview: false });
      await extension.activate();
      assert.equal(extension.isActive, true);
      const commands = new Set(await vscode.commands.getCommands(true));
      assert.ok(commands.has("vitte.restartServer"));
      assert.ok(commands.has("vitte.showServerLog"));
      const api = extension.exports;
      assert.equal(api?.apiVersion, "1.0.0", "The packaged extension API did not activate.");

      const sentinel = path.join(workspace.uri.fsPath, "keep-user-data.txt");
      assert.equal(fs.readFileSync(sentinel, "utf8"), "keep-this-project-file\n");
    });
  });

  await new Promise((resolve, reject) => {
    mocha.run((failures) => failures === 0 ? resolve() : reject(new Error(`${failures} packaged smoke test(s) failed.`)));
  });

  // Run the editor-host regression suite against the installed extension path.
  // This keeps the shipped VSIX, rather than the development extension, under test.
  const editorSmokeTests = [
    "Extension s’active sans erreur",
    "API publique versionnée",
    "Toutes les commandes contribuées",
    "Webviews expose keyboard, screen-reader, and high-contrast semantics",
    "Test Explorer discovers, groups, runs, cancels and replaces structured cases",
    "La commande restart redémarre le client",
    "VSIX workflow: folder-scoped compiler discovery, save, and toolchain failures",
    "Extension host test shuts down language services cleanly",
  ];
  if (process.env.VITTE_SMOKE_HAS_COMPILER === "1") editorSmokeTests.push("LSP E2E");
  else console.log("[vsix-smoke] compiler-backed LSP checks skipped: no native vittec is available on this runner");
  process.env.VITTE_TEST_GREP = editorSmokeTests.join("|");
  const editorSuite = require(path.join(process.env.VITTE_SMOKE_SOURCE_ROOT, "out/test/suite/index.js"));
  await editorSuite.run();
};
