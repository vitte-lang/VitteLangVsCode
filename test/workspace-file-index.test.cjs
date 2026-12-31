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

test('workspace index contains symlink traversal to the real root and accepts Unicode file names', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vitte-file-index-root-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'vitte-file-index-outside-'));
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  });
  fs.mkdirSync(path.join(root, 'données 日本語'));
  const unicodeFile = path.join(root, 'données 日本語', 'café.vit');
  fs.writeFileSync(unicodeFile, 'proc café() {}');
  fs.writeFileSync(path.join(outside, 'external.vit'), '');
  try {
    fs.symlinkSync(outside, path.join(root, 'external'), 'dir');
    fs.symlinkSync(root, path.join(root, 'cycle'), 'dir');
  } catch (error) {
    if (['EPERM', 'EACCES', 'ENOTSUP', 'EOPNOTSUPP'].includes(error.code)) return t.skip('host does not permit directory symlink fixtures');
    throw error;
  }
  const index = new WorkspaceFileIndex();
  index.configure([root], 20, 100);
  const snapshot = await waitForIndex(index);
  assert.equal(snapshot.complete, true);
  assert.equal(snapshot.files.length, 1);
  assert.equal(snapshot.files[0].path, unicodeFile);
  assert.equal(snapshot.files.some((file) => file.path.includes('external.vit')), false);

  const upper = path.join(root, 'CaseProbe.vit');
  fs.writeFileSync(upper, 'proc caseProbe() {}');
  const caseInsensitiveVolume = fs.existsSync(path.join(root, 'caseprobe.vit'));
  await index.apply(pathToFileURL(upper).toString(), 'created');
  await index.apply(pathToFileURL(path.join(root, 'caseprobe.vit')).toString(), 'changed');
  const afterCaseAlias = index.snapshot();
  assert.equal(afterCaseAlias.files.filter((file) => file.path.toLocaleLowerCase('en-US') === upper.toLocaleLowerCase('en-US')).length, 1);
  if (!caseInsensitiveVolume) assert.equal(afterCaseAlias.files.some((file) => file.path === path.join(root, 'caseprobe.vit')), false);
});
