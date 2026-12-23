#!/usr/bin/env node
import { createRequire } from "node:module";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sync as spawnSync } from "cross-spawn";

const require = createRequire(import.meta.url);
const { createVSIX } = require("@vscode/vsce");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8"));
const output = path.join(root, "dist", `${manifest.name}-${manifest.version}.vsix`);

async function main() {
  await fs.mkdir(path.dirname(output), { recursive: true });
  await createVSIX({ cwd: root, packagePath: output });

  const checksum = spawnSync(process.execPath, [path.join(root, "scripts", "vsix-sha256.mjs"), output], {
    cwd: root,
    shell: false,
    stdio: "inherit",
    windowsHide: true,
  });
  if (checksum.error || checksum.status !== 0) {
    throw checksum.error ?? new Error(`Unable to generate VSIX checksum (exit ${checksum.status}).`);
  }
  console.log(`[package-vsix] wrote ${path.relative(root, output)}`);
}

main().catch((error) => {
  console.error(`[package-vsix] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
