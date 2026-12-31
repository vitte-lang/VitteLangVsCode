const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { test } = require('node:test');
const { WorkspaceFileIndex } = require('../server/out/src/workspaceFileIndex');

const waitForIndex = async (index, timeoutMs = 10_000) => {
  const deadline = Date.now() + timeoutMs;
  while (index.snapshot().scanning && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return index.snapshot();
};

test('workspace index builds once, applies file changes, and exposes partial limits', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vitte-file-index-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'src', 'main.vit'), 'proc main() {}\n');
  fs.writeFileSync(path.join(root, 'src', 'ignored.txt'), '');

  const index = new WorkspaceFileIndex();
  index.configure([root], 20, 100);
  const initial = await waitForIndex(index);
  assert.equal(initial.complete, true);
  assert.deepEqual(initial.files.map((file) => path.basename(file.path)), ['main.vit']);

  const created = path.join(root, 'src', 'later.vitl');
  fs.writeFileSync(created, 'proc later() {}\n');
  await index.apply(pathToFileURL(created).toString(), 'created');
  assert.equal(index.snapshot().files.some((file) => file.path === created), true);
  await index.apply(pathToFileURL(created).toString(), 'deleted');
  assert.equal(index.snapshot().files.some((file) => file.path === created), false);

  const limited = new WorkspaceFileIndex();
  fs.writeFileSync(path.join(root, 'src', 'second.vit'), '');
  limited.configure([root], 1, 100);
  const partial = await waitForIndex(limited);
  assert.equal(partial.complete, false);
  assert.match(partial.reason, /1 source files/);
});

test('workspace index does not follow symlinks outside the configured roots', { skip: process.platform === 'win32' }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vitte-file-index-root-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'vitte-file-index-outside-'));
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  });
  fs.writeFileSync(path.join(outside, 'external.vit'), '');
  fs.symlinkSync(outside, path.join(root, 'external'), 'dir');
  const index = new WorkspaceFileIndex();
  index.configure([root], 20, 100);
  const snapshot = await waitForIndex(index);
  assert.equal(snapshot.complete, true);
  assert.equal(snapshot.files.length, 0);
});
