#!/usr/bin/env node
import { createRequire } from "node:module";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const yauzl = require("yauzl");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourceManifest = JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8"));
const defaultArtifact = path.join(root, "dist", `${sourceManifest.name}-${sourceManifest.version}.vsix`);
const vsixPath = path.resolve(process.argv[2] ?? defaultArtifact);

const requiredEntries = [
  "extension/README.md",
  "extension/CHANGELOG.md",
  "extension/LICENSE.txt",
  "extension/THIRD_PARTY_NOTICES.txt",
  "extension/assets/logo.png",
  "extension/language-configuration.json",
  "extension/syntaxes/vitte.tmLanguage.json",
  "extension/snippets/vitte.json",
  "extension/schemas/vitte-config.schema.json",
  "extension/out/extension.js",
  "extension/out/aiIndexWorker.js",
  "extension/out/nativeAdapter.js",
  "extension/out/server.js",
  "extension/server/out/src/server.js",
  "extension/server/out/src/capability-matrix.json",
];

function readRequiredFiles(archivePath, names, contentNames) {
  return new Promise((resolve, reject) => {
    yauzl.open(archivePath, { lazyEntries: true }, (openError, zip) => {
      if (openError || !zip) {
        reject(openError ?? new Error(`Unable to open VSIX: ${archivePath}`));
        return;
      }

      const wanted = new Set(names);
      const readContents = new Set(contentNames);
      const found = new Map();
      zip.once("error", reject);
      zip.on("entry", (entry) => {
        if (entry.fileName.toLowerCase().startsWith("extension/node_modules/")) {
          reject(new Error(`Bundled VSIX unexpectedly contains node_modules: ${entry.fileName}`));
          zip.close();
          return;
        }
        if (!wanted.has(entry.fileName)) {
          zip.readEntry();
          return;
        }
        if (!readContents.has(entry.fileName)) {
          found.set(entry.fileName, undefined);
          zip.readEntry();
          return;
        }
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError || !stream) {
            reject(streamError ?? new Error(`Unable to read ${entry.fileName}`));
            zip.close();
            return;
          }
          const chunks = [];
          stream.on("data", (chunk) => chunks.push(chunk));
          stream.once("error", reject);
          stream.once("end", () => {
            found.set(entry.fileName, Buffer.concat(chunks));
            zip.readEntry();
          });
        });
      });
      zip.once("end", () => resolve(found));
      zip.readEntry();
    });
  });
}

async function main() {
  await fs.access(vsixPath);
  const files = await readRequiredFiles(vsixPath, [
    ...requiredEntries.flatMap((name) => [name, name.toLowerCase()]),
    "extension/package.json",
    "extension.vsixmanifest",
  ], ["extension/package.json", "extension.vsixmanifest", "extension/LICENSE.txt", "extension/THIRD_PARTY_NOTICES.txt"]);
  const hasEntry = (name) => files.has(name) || files.has(name.toLowerCase());
  const missing = [...requiredEntries, "extension/package.json", "extension.vsixmanifest"]
    .filter((name) => !hasEntry(name));
  if (missing.length > 0) throw new Error(`VSIX is missing packaged files: ${missing.join(", ")}`);

  const manifest = JSON.parse(files.get("extension/package.json").toString("utf8"));
  if (manifest.name !== sourceManifest.name || manifest.publisher !== sourceManifest.publisher) {
    throw new Error("Packaged extension identity does not match package.json.");
  }
  if (manifest.version !== sourceManifest.version) {
    throw new Error(`Packaged version ${manifest.version} does not match source version ${sourceManifest.version}.`);
  }
  if (!manifest.license || !files.get("extension/LICENSE.txt").length) {
    throw new Error("VSIX must include the declared extension license.");
  }
  if (!files.get("extension/THIRD_PARTY_NOTICES.txt")?.length) {
    throw new Error("VSIX must include notices for bundled third-party packages.");
  }
  if (Object.keys(sourceManifest.dependencies ?? {}).length > 0 || Object.keys(manifest.dependencies ?? {}).length > 0) {
    throw new Error("Bundled VSIX must not leave runtime dependencies external in package.json.");
  }
  const vsixManifest = files.get("extension.vsixmanifest").toString("utf8");
  if (!vsixManifest.includes(`Version="${manifest.version}"`)) {
    throw new Error("VSIX metadata version does not match the packaged extension manifest.");
  }

  console.log(`[vsix-verify] ${manifest.publisher}.${manifest.name}@${manifest.version}`);
  console.log("[vsix-verify] bundled client, server, worker and native adapter; license, changelog, docs, icon and editor resources present");
}

main().catch((error) => {
  console.error(`[vsix-verify] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
