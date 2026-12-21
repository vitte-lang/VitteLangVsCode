#!/usr/bin/env node
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readVitteImportNames, renderVitteImports } from './vitte-imports.mjs';

const extensionRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outputFile = path.join(extensionRoot, 'server', 'src', 'generated', 'vitteImports.ts');

async function main() {
  const moduleNames = await readVitteImportNames(extensionRoot);
  if (moduleNames === undefined) {
    if (process.env.CI) throw new Error('No Vitte source checkout found; set VITTE_SOURCE_ROOT for CI synchronization.');
    console.warn('[imports] No Vitte source tree found; keeping the checked-in import list.');
    return;
  }

  const body = renderVitteImports(moduleNames);

  await fs.writeFile(outputFile, body, 'utf8');
  console.log(`Generated ${moduleNames.length} package imports -> ${path.relative(extensionRoot, outputFile)}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
