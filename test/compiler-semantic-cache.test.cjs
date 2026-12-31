const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { test } = require('node:test');
const { TextDocument } = require('vscode-languageserver-textdocument');
const { CancellationTokenSource } = require('vscode-languageserver/node');
const {
  getCompilerSemanticCacheMetrics,
  readCompilerSemanticQuery,
  resetCompilerSemanticCacheMetrics,
} = require('../server/out/src/compilerSemantic');
const {
  getPersistentCompilerMetrics,
  requestPersistentCompiler,
  resetPersistentCompilerMetrics,
} = require('../server/out/src/persistentCompiler');

function makeCompiler(root) {
  const counter = path.join(root, 'query-count.txt');
  const compiler = path.join(root, 'fake-vittec');
  const payload = JSON.stringify({
    schema: 'vitte.semantic-query',
    schemaVersion: 1,
    complete: true,
    position: { line: 0, character: 0 },
    symbol: null,
    references: [],
  });
  fs.writeFileSync(compiler, `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('-h')) {
  process.stdout.write('--editor-query LINE CHARACTER');
  process.exit(0);
}
fs.appendFileSync(${JSON.stringify(counter)}, 'query' + String.fromCharCode(10));
process.stdin.resume();
process.stdin.on('end', () => setTimeout(() => process.stdout.write(${JSON.stringify(payload)}), 80));
`, 'utf8');
  fs.chmodSync(compiler, 0o755);
  return {
    compiler,
    count: () => fs.existsSync(counter) ? fs.readFileSync(counter, 'utf8').trim().split('\n').filter(Boolean).length : 0,
  };
}

test('identical semantic queries share one compiler process and the warm result is reused', { skip: process.platform === 'win32' }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vitte-semantic-cache-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  resetCompilerSemanticCacheMetrics();
  const fake = makeCompiler(root);
  const uri = pathToFileURL(path.join(root, 'main.vit')).toString();
  const document = TextDocument.create(uri, 'vit', 1, 'proc main()\n    println("ok")\n');
  const environment = { projectRoot: root, workspaceRoots: [root], compilerPath: fake.compiler };
  const position = { line: 1, character: 8 };

  const [first, concurrent] = await Promise.all([
    readCompilerSemanticQuery(document, environment, position),
    readCompilerSemanticQuery(document, environment, position),
  ]);
  assert.ok(first);
  assert.deepEqual(concurrent, first);
  assert.ok(await readCompilerSemanticQuery(document, environment, position));
  assert.equal(fake.count(), 1, 'one query process must serve concurrent and subsequent requests for the same source position');
  assert.equal(getCompilerSemanticCacheMetrics().processStarts.queries, 1);
});

test('cancelling one semantic waiter does not cancel the shared query for another waiter', { skip: process.platform === 'win32' }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vitte-semantic-cancel-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  resetCompilerSemanticCacheMetrics();
  const fake = makeCompiler(root);
  const environment = { projectRoot: root, workspaceRoots: [root], compilerPath: fake.compiler };
  const warmDocument = TextDocument.create(pathToFileURL(path.join(root, 'warm.vit')).toString(), 'vit', 1, 'proc warm()\n');
  await readCompilerSemanticQuery(warmDocument, environment, { line: 0, character: 5 });

  const document = TextDocument.create(pathToFileURL(path.join(root, 'main.vit')).toString(), 'vit', 1, 'proc main()\n    println("ok")\n');
  const cancellation = new CancellationTokenSource();
  const cancelledWaiter = readCompilerSemanticQuery(document, environment, { line: 1, character: 8 }, cancellation.token);
  const activeWaiter = readCompilerSemanticQuery(document, environment, { line: 1, character: 8 });
  await new Promise((resolve) => setTimeout(resolve, 10));
  cancellation.cancel();

  const [cancelled, result] = await Promise.all([cancelledWaiter, activeWaiter]);
  cancellation.dispose();
  assert.equal(cancelled, undefined);
  assert.ok(result);
  assert.equal(fake.count(), 2, 'the cancelled waiter and active waiter must share a single second query process');
  assert.equal(getCompilerSemanticCacheMetrics().processStarts.queries, 2);
});

test('a missing persistent compiler is detected before opening JSON-RPC streams', async () => {
  resetPersistentCompilerMetrics();
  const root = path.join(os.tmpdir(), `vitte-no-compiler-${process.pid}`);
  const document = TextDocument.create(pathToFileURL(path.join(root, 'main.vit')).toString(), 'vit', 1, 'proc main()\n');
  const result = await requestPersistentCompiler(document, {
    projectRoot: root,
    workspaceRoots: [root],
    compilerPath: path.join(root, 'missing-vittec'),
  }, 'textDocument/hover', {
    textDocument: { uri: document.uri },
    position: { line: 0, character: 5 },
  });
  assert.equal(result, undefined);
  assert.deepEqual(getPersistentCompilerMetrics().processStarts, { starts: 0, reconnects: 0 });
});
