#!/usr/bin/env node
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const verify = args.includes("--verify");
const artifactArgument = args.find((argument) => argument !== "--verify" && !argument.startsWith("-"));
const packageManifest = JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8"));
const defaultArtifact = path.join(root, "dist", `${packageManifest.name}-${packageManifest.version}.vsix`);
const artifactPath = path.resolve(artifactArgument ?? defaultArtifact);
const checksumPath = `${artifactPath}.sha256`;

async function main() {
  const contents = await fs.readFile(artifactPath);
  const digest = createHash("sha256").update(contents).digest("hex");
  const checksumLine = `${digest}  ${path.basename(artifactPath)}\n`;

  if (verify) {
    const recorded = await fs.readFile(checksumPath, "utf8");
    if (recorded !== checksumLine) {
      throw new Error(`Checksum mismatch or malformed sidecar: ${checksumPath}`);
    }
    console.log(`[vsix-sha256] verified ${digest}  ${path.basename(artifactPath)}`);
    return;
  }

  await fs.writeFile(checksumPath, checksumLine, { encoding: "utf8", mode: 0o644 });
  console.log(`[vsix-sha256] wrote ${checksumPath}: ${digest}`);
}

main().catch((error) => {
  console.error(`[vsix-sha256] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
