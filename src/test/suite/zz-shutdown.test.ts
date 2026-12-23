import * as assert from "node:assert/strict";
import * as vscode from "vscode";

interface ExtensionTestApi {
  getClientState(): unknown;
  shutdownForTest(): Promise<void>;
}

suite("Extension host shutdown", () => {
  test("releases language services cleanly after all editor tests", async () => {
    const extension = vscode.extensions.getExtension<ExtensionTestApi>("vitte-lang.vitte-lang");
    assert.ok(extension, "Vitte Language Support extension is unavailable.");
    const api = extension.isActive ? extension.exports : await extension.activate();
    assert.ok(api, "Extension test API is unavailable.");
    await api.shutdownForTest();
    assert.equal(api.getClientState(), undefined, "Shutdown must release the active language client.");
  });
});
