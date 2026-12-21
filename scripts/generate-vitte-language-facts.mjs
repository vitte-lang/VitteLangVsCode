#!/usr/bin/env node
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readVitteLanguageFacts, renderVitteLanguageFacts } from './vitte-language-facts.mjs';
import { resolveVitteCompilerRoot } from './vitte-imports.mjs';

const extensionRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const compilerRoot = await resolveVitteCompilerRoot(extensionRoot);
if (!compilerRoot) {
  if (process.env.CI) throw new Error('No Vitte source checkout found; set VITTE_SOURCE_ROOT for CI synchronization.');
  console.warn('[language-facts] No Vitte source tree found; keeping checked-in compiler facts.');
  process.exit(0);
}

const facts = await readVitteLanguageFacts(compilerRoot);
const generated = renderVitteLanguageFacts(facts);
const outputFiles = [
  path.join(extensionRoot, 'server', 'src', 'generated', 'vitteLanguageFacts.ts'),
  path.join(extensionRoot, 'src', 'generated', 'vitteLanguageFacts.ts'),
];
for (const outputFile of outputFiles) {
  await fs.mkdir(path.dirname(outputFile), { recursive: true });
  await fs.writeFile(outputFile, generated, 'utf8');
}
console.log(`Generated compiler vocabulary from ${compilerRoot}`);
