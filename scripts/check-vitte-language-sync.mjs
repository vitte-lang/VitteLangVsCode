#!/usr/bin/env node
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeLineEndings } from './vitte-imports.mjs';
import { readVitteLanguageFacts, renderVitteLanguageFacts } from './vitte-language-facts.mjs';
import { resolveVitteCompilerRoot } from './vitte-imports.mjs';

const extensionRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const compilerRoot = await resolveVitteCompilerRoot(extensionRoot);
if (!compilerRoot) {
  if (process.env.CI) throw new Error('[language-sync] No Vitte source checkout found; set VITTE_SOURCE_ROOT.');
  console.warn('[language-sync] SKIP: no Vitte source checkout found.');
  process.exit(0);
}

const expected = renderVitteLanguageFacts(await readVitteLanguageFacts(compilerRoot));
const generatedPaths = [
  path.join(extensionRoot, 'server', 'src', 'generated', 'vitteLanguageFacts.ts'),
  path.join(extensionRoot, 'src', 'generated', 'vitteLanguageFacts.ts'),
];
for (const generatedPath of generatedPaths) {
  const actual = await fs.readFile(generatedPath, 'utf8');
  if (normalizeLineEndings(actual) !== expected) {
    console.error(`[language-sync] Generated compiler vocabulary is out of date: ${path.relative(extensionRoot, generatedPath)}`);
    console.error('[language-sync] Run: npm run generate:language-facts');
    process.exit(1);
  }
}
console.log('[language-sync] OK: client and server keywords, reserved words, types, operators and delimiters match the compiler grammar.');
