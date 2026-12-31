const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { walkVitteFiles } = require('../server/out/src/workspaceFileScan');

test('workspace source scan skips generated/dependency directories and prevents symlink cycles', { skip: process.platform === 'win32' }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vitte-file-scan-'));
  const external = fs.mkdtempSync(path.join(os.tmpdir(), 'vitte-file-scan-outside-'));
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(external, { recursive: true, force: true });
  });
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.mkdirSync(path.join(root, 'node_modules', 'dependency'), { recursive: true });
  fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src', 'main.vit'), 'proc main()\n');
  fs.writeFileSync(path.join(root, 'node_modules', 'dependency', 'ignored.vit'), 'proc ignored()\n');
  fs.writeFileSync(path.join(root, 'dist', 'generated.vitl'), 'proc generated()\n');
  fs.writeFileSync(path.join(external, 'outside.vit'), 'proc outside()\n');
  fs.symlinkSync(root, path.join(root, 'src', 'cycle'), 'dir');
  fs.symlinkSync(external, path.join(root, 'external'), 'dir');

  const result = await walkVitteFiles(root, 10, Date.now() + 5000, undefined, () => true, 100);
  assert.equal(result.complete, true);
  assert.deepEqual(result.paths, [path.join(root, 'src', 'main.vit')]);
});

test('workspace source scan returns an explicit incomplete result when cancelled or capped', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vitte-file-scan-cancel-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (let index = 0; index < 3; index += 1) {
    fs.writeFileSync(path.join(root, `file-${index}.vit`), '');
  }

  const cancelled = await walkVitteFiles(root, 10, Date.now() + 5000, undefined, () => false, 100);
  assert.equal(cancelled.complete, false);

  const capped = await walkVitteFiles(root, 1, Date.now() + 5000, undefined, () => true, 100);
  assert.equal(capped.paths.length, 1);
  assert.equal(capped.complete, false);
});
