#!/usr/bin/env node
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const common = {
  absWorkingDir: root,
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  sourcemap: false,
  legalComments: "eof",
  logLevel: "warning",
  metafile: true,
};

const results = await Promise.all([
  build({ ...common, entryPoints: ["src/extension.ts"], outfile: "out/extension.js", external: ["vscode"] }),
  build({ ...common, entryPoints: ["server/src/server.ts"], outfile: "server/out/src/server.js" }),
  build({ ...common, entryPoints: ["src/utils/aiIndexWorker.ts"], outfile: "out/aiIndexWorker.js" }),
  build({ ...common, entryPoints: ["src/debug/nativeAdapter.ts"], outfile: "out/nativeAdapter.js" }),
]);

const runtimePackages = new Map();
for (const result of results) {
  for (const input of Object.keys(result.metafile.inputs)) {
    const parts = input.split(/[\\/]/);
    const modulesIndex = parts.lastIndexOf("node_modules");
    if (modulesIndex < 0) continue;
    const packageStart = modulesIndex + 1;
    const packageEnd = parts[packageStart]?.startsWith("@") ? packageStart + 2 : packageStart + 1;
    const packagePath = parts.slice(0, packageEnd).join(path.sep);
    const packageRoot = path.resolve(root, packagePath);
    const manifest = JSON.parse(await readFile(path.join(packageRoot, "package.json"), "utf8"));
    runtimePackages.set(`${manifest.name}@${manifest.version}`, packageRoot);
  }
}

const notices = [
  "Third-party software bundled in Vitte Language Support",
  "======================================================",
  "",
  "The following packages are included in the extension and language-server bundles. Their license text and package notices are reproduced from the locked npm packages used by this build.",
  "",
];
for (const [identity, packageRoot] of [...runtimePackages.entries()].sort(([left], [right]) => left.localeCompare(right))) {
  const files = await readdir(packageRoot);
  const licenseFile = files.find((name) => /^(?:license|copying)(?:\.[^.]+)?$/i.test(name));
  if (!licenseFile) throw new Error(`Bundled package has no recognized license file: ${identity}`);
  notices.push(`--- ${identity} ---`, "", await readFile(path.join(packageRoot, licenseFile), "utf8"));
  const additionalNotices = files.find((name) => /^thirdpartynotices(?:\.[^.]+)?$/i.test(name));
  if (additionalNotices) notices.push(await readFile(path.join(packageRoot, additionalNotices), "utf8"));
  notices.push("");
}
await writeFile(path.join(root, "THIRD_PARTY_NOTICES.txt"), notices.join("\n"), "utf8");

console.log(`[bundle-extension] bundled four runtime entry points and recorded licenses for ${runtimePackages.size} packages`);
