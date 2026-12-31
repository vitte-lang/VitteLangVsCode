const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { WorkspaceFileIndex } = require('../server/out/src/workspaceFileIndex');

const fileCounts = [1_000, 10_000, 50_000, 100_000];
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vitte-workspace-scale-'));

async function waitForIndex(index, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  while (index.isScanning && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(index.isScanning, false, `index should finish within ${timeoutMs}ms`);
}

async function main() {
  try {
    const roots = new Map();
    for (const count of fileCounts) {
      const dataset = path.join(root, `files-${count}`);
      fs.mkdirSync(dataset);
      for (let index = 0; index < count; index += 1) {
        fs.writeFileSync(path.join(dataset, `source-${String(index).padStart(6, '0')}.vit`), '');
      }
      roots.set(count, dataset);
    }

    const measurements = [];
    for (const count of fileCounts) {
      const index = new WorkspaceFileIndex();
      const started = performance.now();
      index.configure([roots.get(count)], count, 250_000);
      await waitForIndex(index);
      const snapshot = index.snapshot();
      const durationMs = Number((performance.now() - started).toFixed(2));
      assert.equal(snapshot.files.length, count, `index should retain all ${count} files`);
      assert.equal(snapshot.complete, true, `index should be complete at ${count} files`);
      measurements.push({ files: count, complete: snapshot.complete, durationMs });
    }

    process.stdout.write(`${JSON.stringify({ platform: process.platform, architecture: process.arch, measurements }, null, 2)}\n`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
