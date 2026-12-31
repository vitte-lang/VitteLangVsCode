const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { test, before, after } = require('node:test');
const { TextDocument } = require('vscode-languageserver-textdocument');
const { CompletionItemKind, Location, Range, SymbolKind } = require('vscode-languageserver/node');
const { Registry } = require('vscode-textmate');
const oniguruma = require('vscode-oniguruma');
const { findRunnableExecutable } = require('./helpers/nativeTools.cjs');
const { scanLexical, maskNonCode, lexicalContextAt } = require('../server/out/src/lexical');
const facts = require('../server/out/src/languageFacts');
const { buildSemanticTokens, getSemanticTokensLegend } = require('../server/out/src/semantic');
const {
  buildCodeMask,
  documentSymbols,
  workspaceSymbols,
  definitionAtPosition,
  definitionAtPositionWithImports,
  declarationAtPositionWithImports,
  typeDefinitionAtPositionWithImports,
  implementationAtPositionWithImports,
  referencesAtPositionWithWorkspace,
  resolveRenameTarget,
  renameReferencesForTarget,
  validateRenameName,
  validateRenameLocations,
  prepareCallHierarchy,
  callHierarchyIncoming,
  callHierarchyOutgoing,
  prepareCompilerCallHierarchy,
  compilerCallHierarchyIncoming,
  compilerCallHierarchyOutgoing,
} = require('../server/out/src/navigation');
const { provideCompletions, configureCompletions } = require('../server/out/src/completion');
const { readCompilerSemanticQuery, readCompilerSemanticSnapshot } = require('../server/out/src/compilerSemantic');
const { findUniqueModulePathFileMove, vitteImportPathReferences, formatVitteImportPath } = require('../server/out/src/moduleResolver');
const { indexDocument, getDocumentIndex, clearIndex } = require('../server/out/src/indexer');
const { provideSignatureHelp, provideSignatureHelpWithImports } = require('../server/out/src/signatureHelp');
const { provideHover, provideHoverWithImports } = require('../server/out/src/semantic');
const { provideInlayHints } = require('../server/out/src/inlay');
const { provideFoldingRanges, provideSelectionRanges } = require('../server/out/src/documentFeatures');
const { provideDocumentLinks } = require('../server/out/src/documentLinks');
const { stopPersistentCompilerSessions } = require('../server/out/src/persistentCompiler');
const { resolveVitteProjectScope, resolveProjectPath } = require('../server/out/src/projectScope');
const { isCapabilityAdvertised } = require('../server/out/src/intellisenseCapabilities');
const root = path.resolve(__dirname, '..');
const compilerRoot = (() => {
  const configured = process.env.VITTE_SOURCE_ROOT;
  const candidates = configured
    ? [path.resolve(root, configured)]
    : [path.resolve(root, 'vitte-source'), path.resolve(root, '../vitte')];
  return candidates.find(candidate => fs.existsSync(path.join(candidate, 'syntax/grammar.ebnf')));
})();
const nativeSemanticCompiler = process.env.VITTE_NATIVE_COMPILER_TESTS === '0'
  ? undefined
  : findRunnableExecutable([
    process.env.VITTE_NATIVE_COMPILER,
    compilerRoot && path.join(compilerRoot, '.bin', process.platform === 'win32' ? 'vittec.exe' : 'vittec'),
    'vittec',
  ], ['-h']);
const nativeSemanticQueryAvailable = (() => {
  if (!nativeSemanticCompiler) return false;
  try {
    const help = spawnSync(nativeSemanticCompiler, ['-h'], { encoding: 'utf8' });
    return `${help.stdout ?? ''}${help.stderr ?? ''}`.includes('--editor-query LINE CHARACTER');
  } catch {
    return false;
  }
})();
const doc = (text) => TextDocument.create('file:///vitte-editor-test.vit', 'vit', 1, text);

after(async () => {
  await stopPersistentCompilerSessions();
});

test('multi-root LSP project scopes select the containing folder and its own CLI config', (t) => {
  const temp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'vitte-project-scope-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const alpha = path.join(temp, 'alpha');
  const nested = path.join(alpha, 'nested');
  const beta = path.join(temp, 'beta');
  fs.mkdirSync(path.join(nested, 'src'), { recursive: true });
  fs.mkdirSync(beta, { recursive: true });
  fs.writeFileSync(path.join(alpha, 'vitte.toml'), 'schema-version = 1\n');
  fs.writeFileSync(path.join(beta, 'vitte.toml'), 'schema-version = 1\n');
  const alphaFile = path.join(nested, 'src', 'main.vit');
  const betaFile = path.join(beta, 'main.vit');
  fs.writeFileSync(alphaFile, 'proc main()\n    println("alpha")\n');
  fs.writeFileSync(betaFile, 'proc main()\n    println("beta")\n');

  const alphaScope = resolveVitteProjectScope(require('node:url').pathToFileURL(alphaFile).toString(), [alpha, nested, beta]);
  const betaScope = resolveVitteProjectScope(require('node:url').pathToFileURL(betaFile).toString(), [alpha, beta]);
  assert.equal(alphaScope.workspaceRoot, nested, 'the most specific VS Code folder owns the file');
  assert.equal(alphaScope.projectRoot, alpha, 'nearest parent CLI config is detected');
  assert.equal(alphaScope.configFile, path.join(alpha, 'vitte.toml'));
  assert.equal(betaScope.workspaceRoot, beta);
  assert.equal(betaScope.projectRoot, beta);
  assert.equal(betaScope.configFile, path.join(beta, 'vitte.toml'));
  assert.equal(resolveVitteProjectScope(require('node:url').pathToFileURL(alphaFile).toString(), [alpha, nested], 'build').projectRoot, path.join(nested, 'build'));
  assert.equal(resolveProjectPath('modules', alphaScope.projectRoot), path.join(alpha, 'modules'));
});
let grammar;
before(async () => {
  const wasm = fs.readFileSync(require.resolve('vscode-oniguruma/release/onig.wasm'));
  await oniguruma.loadWASM(wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength));
  const registry = new Registry({
    onigLib: Promise.resolve({ createOnigScanner: (patterns) => new oniguruma.OnigScanner(patterns), createOnigString: (s) => new oniguruma.OnigString(s) }),
    loadGrammar: async () => JSON.parse(fs.readFileSync(path.join(root, 'syntaxes/vitte.tmLanguage.json'), 'utf8')),
  });
  grammar = await registry.loadGrammar('source.vitte');
});
function scopesAt(text, needle) {
  let stack;
  let result;
  for (const line of text.split('\n')) {
    result = grammar.tokenizeLine(line, stack);
    stack = result.ruleStack;
    const index = line.indexOf(needle);
    if (index >= 0) return result.tokens.find(t => t.startIndex <= index && t.endIndex > index).scopes;
  }
  throw new Error(`Missing token ${needle}`);
}
function semanticTokens(text) {
  const document = doc(text);
  const data = buildSemanticTokens(document).data;
  const types = getSemanticTokensLegend().tokenTypes;
  let line = 0, character = 0;
  const tokens = [];
  for (let i = 0; i < data.length; i += 5) {
    line += data[i]; character = data[i] ? data[i + 1] : character + data[i + 1];
    const value = document.getText({ start: { line, character }, end: { line, character: character + data[i + 2] } });
    assert.ok(data[i + 2] > 0);
    assert.ok(!/[\r\n]/.test(value));
    const modifiers = getSemanticTokensLegend().tokenModifiers;
    const modifierBits = data[i + 4];
    tokens.push({ value, type: types[data[i + 3]], modifiers: modifiers.filter((_, index) => modifierBits & (1 << index)) });
  }
  return tokens;
}

test('semantic tokenization terminates for ordinary r identifiers and return', () => {
  execFileSync(process.execPath, ['-e', `
    const { TextDocument } = require('vscode-languageserver-textdocument');
    const { buildSemanticTokens } = require('./server/out/src/semantic');
    buildSemanticTokens(TextDocument.create('file:///test.vit', 'vit', 1, 'proc run() -> i32 { return 0; }'));
  `], { cwd: root, timeout: 5000 });
});

test('semantic tokens remain responsive on a real compiler source file', () => {
  const compilerSource = compilerRoot && path.join(compilerRoot, 'package/core/types.vitl');
  if (!compilerSource) return;
  if (!fs.existsSync(compilerSource)) return; // Standalone extension checkout.
  const source = fs.readFileSync(compilerSource, 'utf8');
  const document = TextDocument.create(require('node:url').pathToFileURL(compilerSource).toString(), 'vit', 1, source);
  const started = Date.now();
  const tokens = buildSemanticTokens(document);
  assert.ok(tokens.data.length > 0);
  assert.ok(Date.now() - started < 5000, 'semantic tokens must not rescan a large source for each identifier');
});

test('language facts distinguish implemented keywords, reserved words and primitive types', () => {
  const generated = require('../server/out/src/generated/vitteLanguageFacts');
  assert.deepEqual(facts.KEYWORDS, generated.COMPILER_KEYWORDS);
  assert.deepEqual(facts.RESERVED_ONLY_KEYWORDS, generated.COMPILER_RESERVED_ONLY_KEYWORDS);
  assert.deepEqual(facts.PRIMITIVE_TYPES, generated.COMPILER_PRIMITIVE_TYPES);
  assert.equal(facts.classifyWord('proc'), 'keyword');
  assert.equal(facts.classifyWord('let'), 'reservedKeyword');
  assert.equal(facts.classifyWord('give'), 'identifier');
  assert.equal(facts.classifyWord('i32'), 'type');
  assert.ok(facts.suggestCompletions('nu').includes('null'));
  assert.ok(facts.OPERATORS.includes('and'));
  assert.ok(!facts.OPERATORS.includes('!'));
});

test('shared lexical masking follows hash comments, quoted strings and UTF-16', () => {
  const source = '# proc hidden()\r\n#import <core>\r\nconst text: String = "😀 \\" proc hiddenString()"\r\nproc visible()\r\n    println("visible")';
  const masked = maskNonCode(source);
  assert.equal(masked.length, source.length);
  for (const hidden of ['hidden', 'hiddenString']) assert.ok(!masked.includes(hidden), hidden);
  assert.ok(masked.includes('#import <core>'));
  assert.ok(masked.includes('proc visible()'));
  assert.deepEqual(buildCodeMask(source), scanLexical(source).mask);
  for (let i = 0; i < source.length; i++) if (source[i] === '\r' || source[i] === '\n') assert.equal(masked[i], source[i]);
});

test('completion is suppressed inside current comment and string forms, including EOF', async () => {
  configureCompletions();
  assert.equal(lexicalContextAt('# pro\n', 5), 'comment');
  for (const source of ['# pro', '"pro']) {
    const document = doc(source);
    assert.notEqual(lexicalContextAt(source, source.length), 'code', source);
    assert.deepEqual(await provideCompletions(document, document.positionAt(source.length)), [], source);
  }
  assert.equal(lexicalContextAt('"done"', 6), 'code');
  const document = doc('ret');
  assert.ok((await provideCompletions(document, document.positionAt(3))).some(item => item.label === 'return'));
});

test('completion follows current struct fields, primitive types and indentation scopes', async () => {
  configureCompletions();
  const source = [
    'struct Point<T>',
    '    x: T',
    '    y: f64',
    'proc inspect(point: Point<i32>)',
    '    point.',
  ].join('\n');
  const document = doc(source);
  const memberOffset = source.indexOf('point.') + 'point.'.length;
  const members = await provideCompletions(document, document.positionAt(memberOffset));
  assert.deepEqual(members.map(item => item.label).sort(), ['x', 'y']);

  const nativeEnvironment = nativeSemanticQueryAvailable
    ? { compilerPath: nativeSemanticCompiler, projectRoot: compilerRoot }
    : { compilerPath: path.join(root, '.vitte-tests-no-compiler') };
  for (const type of ['*Point']) {
    const wrappedSource = `struct Point\n    x: i32\nproc inspect(point: ${type})\n    point.`;
    const wrappedDocument = doc(wrappedSource);
    const wrappedItems = await provideCompletions(wrappedDocument, wrappedDocument.positionAt(wrappedSource.lastIndexOf('point.') + 6), nativeEnvironment);
    assert.deepEqual(
      wrappedItems.map(item => item.label),
      nativeSemanticQueryAvailable ? ['x'] : [],
      `member completion follows compiler-resolved fields through ${type}`,
    );
  }
  for (const type of ['Point[2]', 'Point[]']) {
    const indexedSource = `struct Point\n    x: i32\nproc inspect(points: ${type})\n    points[0].`;
    const indexedDocument = doc(indexedSource);
    const indexedItems = await provideCompletions(indexedDocument, indexedDocument.positionAt(indexedSource.length), nativeEnvironment);
    assert.deepEqual(
      indexedItems.map(item => item.label),
      nativeSemanticQueryAvailable ? ['x'] : [],
      `member completion follows compiler-resolved indexed element fields through ${type}`,
    );
  }

  const genericType = doc('struct Box<T>\n    value: T\n');
  const genericItems = await provideCompletions(genericType, genericType.positionAt(genericType.getText().indexOf('value: T') + 8));
  assert.ok(genericItems.some(item => item.label === 'T' && item.detail === 'Paramètre générique en portée'));

  const scopes = 'proc scope()\n    mut outer: i32 = 0\n    if true\n        mut inner: i32 = 1\n        inn\n    out';
  const scopeDocument = doc(scopes);
  const innerItems = await provideCompletions(scopeDocument, scopeDocument.positionAt(scopes.indexOf('inn') + 3));
  assert.ok(innerItems.some(item => item.label === 'inner'));
  const outerItems = await provideCompletions(scopeDocument, scopeDocument.positionAt(scopes.lastIndexOf('out') + 3));
  assert.ok(outerItems.some(item => item.label === 'outer'));
  assert.ok(!outerItems.some(item => item.label === 'inner'));

  const shadowSource = 'proc shadow()\n    mut value: i32 = 0\n    if true\n        mut value: String = ""\n        val';
  const shadowDocument = doc(shadowSource);
  const shadowItems = await provideCompletions(shadowDocument, shadowDocument.positionAt(shadowSource.lastIndexOf('val') + 3));
  assert.equal(shadowItems.find(item => item.label === 'value').detail, 'mut: String');

  const unresolvedMemberSource = 'proc inspect(value: MissingType)\n    value.';
  const unresolvedMemberDocument = doc(unresolvedMemberSource);
  const unresolvedMemberItems = await provideCompletions(unresolvedMemberDocument, unresolvedMemberDocument.positionAt(unresolvedMemberSource.indexOf('value.') + 6));
  assert.equal(unresolvedMemberItems[0].data.source, 'unavailable');
  assert.match(unresolvedMemberItems[0].label, /Type du récepteur non résolu/);
});

test('member completion uses compiler-inferred aggregate fields when a binding has no source annotation', {
  skip: !nativeSemanticQueryAvailable,
}, async () => {
  const source = [
    'struct InferredPoint',
    '    x: i32',
    '    y: i32',
    'proc make_point() -> InferredPoint',
    '    mut point: InferredPoint',
    '    return point',
    'proc inspect()',
    '    mut point = make_point()',
    '    point.',
  ].join('\n');
  const document = doc(source);
  const items = await provideCompletions(document, document.positionAt(source.length), {
    compilerPath: nativeSemanticCompiler,
    projectRoot: compilerRoot,
  });
  assert.deepEqual(items.map(item => item.label).sort(), ['x', 'y']);
  assert.ok(items.every(item => item.data.source === 'field' && item.data.owner === 'InferredPoint'));
});

test('completion resolves current #import paths and imported module declarations', async (t) => {
  const project = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'vitte-completion-'));
  t.after(() => fs.rmSync(project, { recursive: true, force: true }));
  fs.writeFileSync(path.join(project, 'pkg.vitl'), [
    'struct Point',
    '    x: i32',
    '    y: f64',
    'proc compute(value: i32) -> i32',
    '    return value',
    'const MAX: i32 = 4',
    'mut COUNTER: i32 = 0',
  ].join('\n'));
  const uri = require('node:url').pathToFileURL(path.join(project, 'main.vit')).toString();
  const environment = { projectRoot: project, workspaceRoots: [project] };

  const pathDocument = TextDocument.create(uri, 'vit', 1, '#import <pk');
  const pathItems = await provideCompletions(pathDocument, pathDocument.positionAt(pathDocument.getText().length), environment);
  assert.ok(pathItems.some(item => item.label === 'pkg'));
  const configuredRoot = path.join(project, 'extra-modules');
  fs.mkdirSync(configuredRoot);
  fs.writeFileSync(path.join(configuredRoot, 'configured.vitl'), 'proc configured()\n    return');
  const configuredSource = '#import <conf';
  const configuredDocument = TextDocument.create(uri, 'vit', 1, configuredSource);
  const configuredItems = await provideCompletions(configuredDocument, configuredDocument.positionAt(configuredSource.length), { modulePaths: [configuredRoot] });
  assert.ok(configuredItems.some(item => item.label === 'configured'));
  const missingPath = TextDocument.create(uri, 'vit', 1, '#import <absent');
  const missingPathItems = await provideCompletions(missingPath, missingPath.positionAt(missingPath.getText().length), environment);
  assert.equal(missingPathItems[0].data.source, 'unavailable');
  assert.equal(missingPathItems[0].textEdit.newText, 'absent', 'unavailable-result selection preserves the typed import path');

  const importedSource = '#import <pkg>\nproc main()\n    com';
  const importedDocument = TextDocument.create(uri, 'vit', 1, importedSource);
  const items = await provideCompletions(importedDocument, importedDocument.positionAt(importedSource.length), environment);
  assert.ok(items.some(item => item.label === 'compute' && item.textEdit.newText.startsWith('compute(')));

  const constantSource = '#import <pkg>\nproc main()\n    MA';
  const constantDocument = TextDocument.create(uri, 'vit', 1, constantSource);
  const constantItems = await provideCompletions(constantDocument, constantDocument.positionAt(constantSource.length), environment);
  assert.equal(constantItems.find(item => item.label === 'MAX').kind, CompletionItemKind.Constant);
  assert.match(constantItems.find(item => item.label === 'MAX').detail, /i32/);

  const variableSource = '#import <pkg>\nproc main()\n    COUN';
  const variableDocument = TextDocument.create(uri, 'vit', 1, variableSource);
  const variableItems = await provideCompletions(variableDocument, variableDocument.positionAt(variableSource.length), environment);
  assert.equal(variableItems.find(item => item.label === 'COUNTER').kind, CompletionItemKind.Variable);
  assert.match(variableItems.find(item => item.label === 'COUNTER').detail, /i32/);

  const memberSource = '#import <pkg>\nproc inspect(point: Point)\n    point.';
  const memberDocument = TextDocument.create(uri, 'vit', 1, memberSource);
  const memberItems = await provideCompletions(memberDocument, memberDocument.positionAt(memberSource.indexOf('point.') + 6), environment);
  assert.deepEqual(memberItems.map(item => item.label).sort(), ['x', 'y']);

  const importedCall = '#import <pkg>\nproc main()\n    compute(1, ';
  const callDocument = TextDocument.create(uri, 'vit', 1, importedCall);
  const help = await provideSignatureHelpWithImports(callDocument, callDocument.positionAt(importedCall.length), environment);
  assert.ok(help);
  assert.match(help.signatures[0].label, /compute\(value: i32\) -> i32/);
});

test('module path rename references follow current #import syntax and preserve separators', () => {
  const source = [
    '#import <src::old>',
    '# a comment mentioning #import <src::old>',
    '#import <src/old>',
    'proc note() -> String',
    '    return "#import <src::old>"',
  ].join('\n');
  const references = vitteImportPathReferences(source);
  assert.deepEqual(references.map(reference => reference.modulePath), ['src::old', 'src::old']);
  assert.deepEqual(references.map(reference => reference.rawPath), ['src::old', 'src/old']);
  assert.deepEqual(references.map(reference => source.slice(reference.start, reference.end)), ['src::old', 'src/old']);
  assert.equal(formatVitteImportPath('src::renamed', references[0].rawPath), 'src::renamed');
  assert.equal(formatVitteImportPath('src::renamed', references[1].rawPath), 'src/renamed');
});

test('indexing ignores declarations in comments/strings and preserves locations after emoji', () => {
  clearIndex();
  const source = '# proc hidden()\nconst text: String = "😀 proc hiddenString()"\nproc visible() -> i32\n    return 0';
  const document = doc(source);
  indexDocument(document);
  const symbols = getDocumentIndex(document.uri);
  assert.ok(!symbols.some(s => ['hidden', 'hiddenString'].includes(s.name)));
  const visible = symbols.find(s => s.name === 'visible');
  assert.ok(visible);
  assert.deepEqual({ line: visible.line, character: visible.character }, document.positionAt(source.indexOf('visible')));
  clearIndex();
});

test('signature help counts arguments after strings containing surrogate pairs', () => {
  const source = 'proc call(a: String, b: i32) -> i32\n    return b\nproc main()\n    call("😀,", ';
  const document = doc(source);
  const help = provideSignatureHelp(document, document.positionAt(source.length));
  assert.ok(help);
  assert.equal(help.activeParameter, 1);
});

test('signature help tracks current procedure declarations and imported calls', async (t) => {
  const source = [
    'proc combine(left: i32, right: i32) -> i32',
    '    return left',
    'proc wrapper()',
    '    combine(1, ',
  ].join('\n');
  const document = doc(source);
  const help = provideSignatureHelp(document, document.positionAt(source.length));
  assert.ok(help);
  assert.match(help.signatures[0].label, /combine\(left: i32, right: i32\) -> i32/);
  assert.equal(help.activeParameter, 1);

  const project = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'vitte-signature-'));
  t.after(() => fs.rmSync(project, { recursive: true, force: true }));
  fs.writeFileSync(path.join(project, 'pkg.vitl'), 'proc combine(left: i32, right: String) -> i32\n    return left');
  const uri = require('node:url').pathToFileURL(path.join(project, 'main.vit')).toString();
  const importedSource = '#import <pkg>\nproc main()\n    combine(1, ';
  const importedDocument = TextDocument.create(uri, 'vit', 1, importedSource);
  const importedHelp = await provideSignatureHelpWithImports(importedDocument, importedDocument.positionAt(importedSource.length), { projectRoot: project });
  assert.ok(importedHelp);
  assert.match(importedHelp.signatures[0].label, /combine\(left: i32, right: String\) -> i32/);
  assert.equal(importedHelp.activeParameter, 1);
});

test('signature help uses declared parameter labels without struct initializer syntax', () => {
  const source = 'struct Point\n    x: i32\nproc set(point: Point, value: i32)\n    return\nproc main()\n    set(';
  const document = doc(source);
  const help = provideSignatureHelp(document, document.positionAt(source.length));
  assert.ok(help);
  assert.equal(help.activeParameter, 0);
  assert.match(help.signatures[0].label, /set\(point: Point, value: i32\)/);
});

test('hover explains builtins, keywords and unresolved user symbols', () => {
  const source = 'proc main() -> i32\n    return missing_value';
  const document = doc(source);
  const returnHover = provideHover(document, document.positionAt(source.indexOf('return')));
  assert.match(returnHover.contents.value, /Returns from the current procedure/);
  const typeHover = provideHover(document, document.positionAt(source.indexOf('i32')));
  assert.match(typeHover.contents.value, /i32/);
  const missingHover = provideHover(document, document.positionAt(source.indexOf('missing_value') + 2));
  assert.ok(!missingHover || !/proc missing_value/.test(missingHover.contents.value));
  assert.equal(provideHover(doc('# printn is only a comment'), { line: 0, character: 8 }), null);
  const outputHover = provideHover(doc('proc main()\n    printn("x")'), { line: 1, character: 8 });
  assert.match(outputHover.contents.value, /without appending a newline/i);
});

test('source hover resolves current procedure, struct, field and binding declarations', () => {
  const source = [
    'struct Point',
    '    x: i32',
    'proc add(left: i32, point: Point) -> i32',
    '    return left',
    'proc run(point: Point)',
    '    const count: i32 = 7',
    '    point.x',
    '    add(count, point)',
  ].join('\n');
  const document = doc(source);
  const hover = (needle, offset = 1) => provideHover(document, document.positionAt(source.indexOf(needle) + offset)).contents.value;
  assert.match(hover('add(left', 1), /proc add\(left: i32, point: Point\) -> i32/);
  assert.match(hover('left: i32', 1), /paramètre left: i32/);
  assert.match(hover('point.x', 6), /x: i32/);
  assert.match(hover('count: i32', 1), /const count: i32/);
  assert.match(hover('Point', 1), /struct Point/);
});

test('call hierarchy resolves local incoming and outgoing calls and ignores comments', () => {
  const text = [
    'proc leaf()',
    '    return',
    'proc middle()',
    '    leaf()',
    '    leaf()',
    'proc main()',
    '    middle()',
    '# leaf()',
    'proc literal()',
    '    println("leaf()")',
  ].join('\n');
  const document = doc(text);
  const uri = document.uri;
  const leafItems = prepareCallHierarchy(document, document.positionAt(text.indexOf('leaf()', text.indexOf('proc middle')) + 1), uri);
  assert.equal(leafItems.length, 1);
  assert.equal(leafItems[0].name, 'leaf');
  assert.equal(leafItems[0].selectionRange.start.line, 0);

  const incoming = callHierarchyIncoming(document, leafItems[0]);
  assert.equal(incoming.length, 1);
  assert.equal(incoming[0].from.name, 'middle');
  assert.equal(incoming[0].fromRanges.length, 2);

  const main = prepareCallHierarchy(document, document.positionAt(text.indexOf('main') + 1), uri)[0];
  const outgoing = callHierarchyOutgoing(document, main);
  assert.equal(outgoing.length, 1);
  assert.equal(outgoing[0].to.name, 'middle');
  assert.equal(outgoing[0].fromRanges.length, 1);
  assert.deepEqual(prepareCallHierarchy(document, document.positionAt(text.indexOf('# leaf()') + 3), uri), []);
});

test('checked semantic snapshot IDs drive inferred type hints and call hierarchy edges', async (t) => {
  if (!nativeSemanticCompiler || !nativeSemanticQueryAvailable) return t.skip('native semantic snapshot compiler is unavailable');
  const temporary = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'vitte-semantic-identities-'));
  t.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
  const file = path.join(temporary, 'main.vit');
  const uri = require('node:url').pathToFileURL(file).toString();
  const source = [
    'proc leaf() -> i32',
    '    return 7',
    'proc root() -> i32',
    '    const answer = leaf()',
    '    return answer',
  ].join('\n');
  const document = TextDocument.create(uri, 'vit', 1, source);
  const environment = { compilerPath: nativeSemanticCompiler, projectRoot: temporary, workspaceRoots: [temporary] };
  const snapshot = await readCompilerSemanticSnapshot(document, environment, source);
  assert.equal(snapshot?.schemaVersion, 2);
  assert.ok(snapshot.symbols.some(symbol => symbol.stableId?.startsWith('symbol:') && symbol.typeId?.startsWith('type:')));
  assert.equal(snapshot.calls.length, 1);
  assert.match(snapshot.calls[0].callerId, /^function:[0-9a-f]{16}$/);
  assert.match(snapshot.calls[0].calleeId, /^function:[0-9a-f]{16}$/);

  const root = path.dirname(file);
  const leafItem = prepareCompilerCallHierarchy(document,
    document.positionAt(source.indexOf('leaf')), uri, snapshot, root)[0];
  const rootItem = prepareCompilerCallHierarchy(document,
    document.positionAt(source.indexOf('root') + 1), uri, snapshot, root)[0];
  assert.equal(leafItem?.name, 'leaf');
  assert.equal(rootItem?.name, 'root');
  assert.equal(compilerCallHierarchyIncoming(document, leafItem, snapshot, root)[0]?.from.name, 'root');
  assert.equal(compilerCallHierarchyOutgoing(document, rootItem, snapshot, root)[0]?.to.name, 'leaf');

  const hints = await provideInlayHints(document,
    { start: { line: 0, character: 0 }, end: { line: 4, character: 100 } },
    { parameterHints: false, returnHints: false, aliasHints: false }, environment, snapshot);
  assert.ok(hints.some(hint => hint.label === ': i32' && hint.position.line === 3));
});

test('navigation resolves current procedures, struct fields, imports and workspace references', async (t) => {
  const project = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'vitte-navigation-'));
  t.after(() => fs.rmSync(project, { recursive: true, force: true }));
  const packageSource = 'struct Point\n    x: i32\nproc compute(value: i32) -> i32\n    return value\n';
  fs.writeFileSync(path.join(project, 'pkg.vitl'), packageSource);
  const environment = { projectRoot: project, workspaceRoots: [project] };
  const source = [
    '#import <pkg>',
    'proc inspect(point: Point)',
    '    mut value: i32 = 0',
    '    if true',
    '        mut inner: i32 = 1',
    '        inner',
    '    value',
    '    point.x',
    '    compute(value)',
  ].join('\n');
  const uri = require('node:url').pathToFileURL(path.join(project, 'main.vit')).toString();
  const document = TextDocument.create(uri, 'vit', 1, source);
  const at = (needle, delta = 0) => document.positionAt(source.indexOf(needle) + delta);
  const innerValueDefinition = definitionAtPosition(document, at('inner\n', 1));
  assert.deepEqual(innerValueDefinition[0].range.start, document.positionAt(source.indexOf('inner: i32')));
  const outerValuePosition = at('value)', 1);
  const outerDefinition = definitionAtPosition(document, outerValuePosition);
  assert.deepEqual(outerDefinition[0].range.start, document.positionAt(source.indexOf('value: i32')));
  const refs = await referencesAtPositionWithWorkspace(document, outerValuePosition, environment, [], true);
  assert.equal(refs.locations.length, 3, 'references include the declaration and both executable uses');

  const importedHover = await provideHoverWithImports(document, at('compute(value', 2), environment);
  assert.match(importedHover.contents.value, /proc compute\(value: i32\) -> i32/);
  const importedDefinition = await definitionAtPositionWithImports(document, at('compute(value', 2), environment);
  assert.equal(importedDefinition.locations[0].uri, require('node:url').pathToFileURL(path.join(project, 'pkg.vitl')).toString());
  const importedDeclaration = await declarationAtPositionWithImports(document, at('compute(value', 2), environment);
  assert.equal(importedDeclaration.locations[0].uri, importedDefinition.locations[0].uri);
  const fieldDefinition = await definitionAtPositionWithImports(document, at('point.x', 6), environment);
  assert.equal(fieldDefinition.locations[0].range.start.line, 1);
  assert.equal(fieldDefinition.locations[0].range.start.character, packageSource.split('\n')[1].indexOf('x: i32'));
  const typeDefinition = await typeDefinitionAtPositionWithImports(document, at('point.x', 1), environment);
  assert.equal(typeDefinition.locations[0].uri, require('node:url').pathToFileURL(path.join(project, 'pkg.vitl')).toString());
  const workspaceRefs = await referencesAtPositionWithWorkspace(document, at('compute(', 1), environment, [
    { uri: require('node:url').pathToFileURL(path.join(project, 'other.vit')).toString(), doc: TextDocument.create(require('node:url').pathToFileURL(path.join(project, 'other.vit')).toString(), 'vit', 1, '#import <pkg>\nproc main()\n    compute(2)') },
  ], true);
  assert.ok(workspaceRefs.locations.some(location => location.uri.endsWith('/other.vit')));

  const outline = documentSymbols(doc('struct Point\n    x: i32\nproc run(point: Point)\n    const value: i32 = 1'));
  const flatten = items => items.flatMap(item => [item, ...flatten(item.children ?? [])]);
  const outlineItems = flatten(outline);
  assert.ok(outlineItems.some(item => item.name === 'x' && item.kind === SymbolKind.Field));
  assert.ok(outlineItems.some(item => item.name === 'value'));
  const packageUri = require('node:url').pathToFileURL(path.join(project, 'pkg.vitl')).toString();
  const packageDocument = TextDocument.create(packageUri, 'vitl', 1, packageSource);
  const grouped = workspaceSymbols('compute', [{ uri, doc: document }, { uri: packageUri, doc: packageDocument }], 20);
  assert.ok(grouped.some(item => item.name === 'compute'));
  const unresolved = await definitionAtPositionWithImports(doc('proc main()\n    mystery()'), { line: 1, character: 8 }, {});
  assert.equal(unresolved.locations.length, 0);
  assert.match(unresolved.unavailableReason, /n’est pas résolue/i);
});

test('rename resolves current source declarations and ignores comments and strings', async (t) => {
  const source = fs.readFileSync(path.join(root, 'test/fixtures/editor/safe-edits.vit'), 'utf8');
  const sourceDoc = doc(source);
  const localPosition = sourceDoc.positionAt(source.indexOf('compute(1)') + 1);
  const localTarget = await resolveRenameTarget(sourceDoc, localPosition, {});
  assert.equal(localTarget.target?.kind, 'source');
  const localReferences = await renameReferencesForTarget(sourceDoc, localPosition, localTarget.target, {}, [{ uri: sourceDoc.uri, doc: sourceDoc }]);
  assert.deepEqual(localReferences.locations.map(location => sourceDoc.getText(location.range)), ['compute', 'compute']);
  assert.equal(validateRenameName('return')?.includes('mot réservé'), true);
  assert.equal(validateRenameLocations('compute', 'computed', localReferences.locations, [{ uri: sourceDoc.uri, doc: sourceDoc }]), undefined);

  const unsafeEditSource = fs.readFileSync(path.join(root, 'test/fixtures/editor/unsafe-edits.vit'), 'utf8');
  const commentDoc = doc(unsafeEditSource);
  const invalid = await resolveRenameTarget(commentDoc, { line: 0, character: 5 }, {});
  assert.equal(invalid.target, undefined);
  assert.match(invalid.unavailableReason, /identifiant Vitte/);
  assert.equal(fs.readFileSync(path.join(root, 'test/fixtures/editor/unsafe-edits.vit'), 'utf8'), unsafeEditSource, 'refusing an unsafe target must leave the source fixture untouched');
});

test('field rename requires compiler identity and keeps same-named aggregate fields separate', async () => {
  const source = [
    'struct Left',
    '    value: i32',
    'struct Right',
    '    value: i32',
    'proc inspect(left: Left, right: Right)',
    '    left.value',
    '    right.value',
  ].join('\n');
  const document = doc(source);
  const position = document.positionAt(source.indexOf('left.value') + 'left.'.length + 1);
  const unverified = await resolveRenameTarget(document, position, {});
  assert.equal(unverified.target, undefined, 'source spelling alone must not authorize field rename');
  assert.match(unverified.unavailableReason, /requiert une identité et des références vérifiées/);
  if (!nativeSemanticQueryAvailable) return;

  const environment = { compilerPath: nativeSemanticCompiler, projectRoot: compilerRoot };
  const query = await readCompilerSemanticQuery(document, environment, position);
  assert.equal(query?.symbol?.kind, 'field');
  assert.equal(query?.symbol?.name, 'value');
  const target = await resolveRenameTarget(document, position, environment, query);
  assert.equal(target.target?.kind, 'compiler-field');
  const compilerLocations = query.references
    .filter(reference => reference.path === '/vitte-editor-test.vit' || reference.path === document.uri)
    .map(reference => Location.create(document.uri, Range.create(
      { line: reference.line, character: reference.character },
      { line: reference.line, character: reference.character + reference.length },
    )));
  const references = await renameReferencesForTarget(document, position, target.target, environment, [
    { uri: document.uri, doc: document },
  ], compilerLocations);
  assert.equal(references.locations.length, 2, 'compiler references include only the selected declaration and its use');
  assert.deepEqual(references.locations.map(location => document.getText(location.range)), ['value', 'value']);
});

test('semantic tokens classify types, mutable bindings, fields and canonical numbers', () => {
  const text = 'struct Point\r\n    x: i32\r\nproc run() -> i32\r\n    mut result: i32 = 0XFF\r\n    return result\r\n';
  const tokens = semanticTokens(text);
  for (const [value, type] of [['i32', 'type'], ['result', 'variable'], ['x', 'property'], ['return', 'keyword'], ['0XFF', 'number']]) assert.ok(tokens.some(t => t.value === value && t.type === type), `${value}: ${type}`);
  const numbers = '0x1 1e3 1.0 0B101 0O755 1000 0..4';
  assert.deepEqual(semanticTokens(numbers).filter(t => t.type === 'number').map(t => t.value), ['0x1', '1e3', '1.0', '0B101', '0O755', '1000', '0', '4']);
});

test('semantic tokenization colors logical word operators and ordinary identifiers', () => {
  const tokens = semanticTokens('proc run(left: Bool, right: Bool) -> Bool\n    return left and not right or left');
  for (const word of ['and', 'not', 'or']) assert.ok(tokens.some(token => token.value === word && token.type === 'operator'), word);
  assert.ok(tokens.some(token => token.value === 'left' && token.type === 'parameter'));
});

test('semantic tokens classify current declarations and mask hash comments and strings', () => {
  const text = 'struct Point\n    x: i32\nproc run(value: Bool)\n    mut item: i32 = 1\n    const fixed: i32 = 2\n    # run(fake)\n    const text: String = "item and run"\n    println(item)';
  const tokens = semanticTokens(text);
  const token = (value, type) => tokens.find(candidate => candidate.value === value && (!type || candidate.type === type));
  assert.equal(token('run', 'function')?.modifiers.includes('declaration'), true);
  assert.ok(token('x', 'property'));
  assert.ok(token('value', 'parameter'));
  assert.equal(token('item', 'variable')?.modifiers.includes('modification'), true);
  assert.equal(token('fixed', 'variable')?.modifiers.includes('readonly'), true);
  assert.ok(!tokens.some(candidate => candidate.value === 'fake'));
  const itemTokens = tokens.filter(candidate => candidate.value === 'item' && candidate.type === 'variable');
  assert.equal(itemTokens.length, 2, 'only the declaration and source use are tokenized');
  const legend = getSemanticTokensLegend();
  assert.ok(legend.tokenModifiers.includes('readonly'));
  assert.ok(legend.tokenModifiers.includes('modification'));
});

test('inlay hints show only literal types and uniquely resolved parameter names', async () => {
  const document = doc('proc combine(left: i32, right: Bool) -> i32\n    return left\nproc main()\n    const count = 3\n    combine(count, true)');
  const hints = await provideInlayHints(document, { start: { line: 0, character: 0 }, end: { line: 4, character: 100 } }, {}, {});
  assert.ok(hints.some(hint => hint.label === ': i32'));
  assert.ok(hints.some(hint => hint.label === 'left:'));
  assert.ok(hints.some(hint => hint.label === 'right:'));
  assert.ok(!hints.some(hint => /^arg\d+:$/.test(hint.label)));
  assert.deepEqual(await provideInlayHints(document, { start: { line: 0, character: 0 }, end: { line: 4, character: 100 } }, { typeHints: false, parameterHints: false }, {}), []);
});

test('folding and selection ranges follow indentation blocks and hash comments', () => {
  const document = doc('proc outer()\n    # comment one\n    # comment two\n    const text: String = "ignored { }"\n    if true\n        return 1\n    else\n        return 2\n');
  const folds = provideFoldingRanges(document);
  assert.ok(folds.some(range => range.startLine === 0 && range.endLine === 7));
  assert.ok(folds.some(range => range.kind === 'comment' && range.startLine === 1 && range.endLine === 2));
  assert.ok(folds.some(range => range.startLine === 4 && range.endLine === 5));
  const selections = provideSelectionRanges(document, [{ line: 5, character: 16 }]);
  const chain = [];
  for (let range = selections[0]; range; range = range.parent) chain.push(document.getText(range.range));
  assert.ok(chain.some(value => value.includes('return 1')));
  assert.ok(chain.some(value => value.includes('if true')));
  assert.ok(chain.some(value => value.includes('proc outer')));
});

test('document links resolve one workspace module and omit ambiguous or external targets', async () => {
  const workspace = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'vitte-doclinks-'));
  try {
    fs.writeFileSync(path.join(workspace, 'lib.vit'), 'proc api()\n    return');
    const importer = TextDocument.create(require('node:url').pathToFileURL(path.join(workspace, 'main.vit')).toString(), 'vit', 1, '#import <lib>\n# use missing\nconst text = "use missing"');
    const links = await provideDocumentLinks(importer, { workspaceRoots: [workspace] });
    assert.equal(links.length, 1);
    assert.match(links[0].target, /lib\.vit$/);
    assert.equal(importer.getText(links[0].range), 'lib');
    fs.writeFileSync(path.join(workspace, 'lib.vitl'), 'proc api()\n    return');
    assert.deepEqual(await provideDocumentLinks(importer, { workspaceRoots: [workspace] }), [], 'ambiguous module mappings are not linked');
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

test('TextMate separates implemented keywords from reserved tokens and matches compiler numbers', () => {
  for (const word of ['return', 'proc', 'while', 'and']) assert.ok(scopesAt(word, word).some(s => s.startsWith('keyword.')), word);
  assert.ok(scopesAt('let', 'let').includes('keyword.other.reserved.vitte'));
  for (const literal of ['0XFF', '0B101', '0O755', '1.25', '1e3', '1000']) {
    const result = grammar.tokenizeLine(literal);
    assert.equal(result.tokens.length, 1, literal);
    assert.ok(result.tokens[0].scopes.some(s => s.startsWith('constant.numeric.')), literal);
  }
  for (const unsupported of ['0x1.fp+2', '1.', '1_000']) {
    const result = grammar.tokenizeLine(unsupported);
    assert.ok(result.tokens.length !== 1 || result.tokens[0].endIndex !== unsupported.length, unsupported);
  }
  const ranges = grammar.tokenizeLine('0..4').tokens.filter(t => t.scopes.some(s => s.startsWith('constant.numeric.')));
  assert.deepEqual(ranges.map(t => [t.startIndex, t.endIndex]), [[0, 1], [3, 4]]);
});

test('TextMate recognizes hash comments, double-quoted strings and compiler escape forms', () => {
  assert.ok(scopesAt('# return is a comment', 'return').some(s => s.startsWith('comment.')));
  assert.ok(scopesAt('"text" return', 'text').some(s => s.startsWith('string.')));
  assert.ok(scopesAt('"text" return', 'return').includes('keyword.control.vitte'));
  for (const escape of ['\\n', '\\r', '\\t', '\\0', '\\\\', '\\"', '\\x4A']) {
    assert.ok(scopesAt(`"${escape}"`, escape).includes('constant.character.escape.vitte'), escape);
  }
  assert.ok(scopesAt('"\\u0041"', '\\u0041').includes('invalid.illegal.escape.vitte'));
});

test('snippets use current indentation syntax and only compiler-owned package names', () => {
  const snippets = JSON.parse(fs.readFileSync(path.join(root, 'snippets/vitte.json'), 'utf8'));
  const byPrefix = Object.fromEntries(Object.values(snippets).map(snippet => [snippet.prefix, snippet]));
  for (const prefix of ['main', 'proc', 'extern', 'struct', 'struct_generic', 'const', 'mut', 'if', 'while', 'for', 'array4', 'pointer', 'import', 'read_line', 'core', 'math', 'io']) {
    assert.ok(byPrefix[prefix], `missing ${prefix} snippet`);
  }
  assert.match(byPrefix.extern.body.join('\n'), /^extern proc /);
  assert.match(byPrefix.import.body.join('\n'), /^#import </);
  assert.match(byPrefix.read_line.body.join('\n'), /io_console_read_line/);
  const allBodies = Object.values(snippets).map(snippet => snippet.body.join('\n').replace(/\$\{\d+(?::[^}]*)?\}|\$\d+/g, 'placeholder')).join('\n');
  assert.doesNotMatch(allBodies, /\b(?:give|let|form|pick|match|use)\b|\/\/|\{|\}|package\/module\.placeholder/);

  const sharedCatalogPath = path.resolve(root, '../../editors/snippets/catalog.json');
  if (fs.existsSync(sharedCatalogPath)) {
    const catalog = JSON.parse(fs.readFileSync(sharedCatalogPath, 'utf8'));
    const expected = Object.fromEntries(catalog.map(entry => [entry.description, {
      scope: 'vit', prefix: entry.prefix, body: entry.body.split('\n'), description: entry.description,
    }]));
    assert.deepEqual(snippets, expected, 'the packaged VS Code snippets must be generated from the maintained shared catalog');
  }
});

test('language configuration uses canonical comment pairs and stable block indentation', () => {
  const config = JSON.parse(fs.readFileSync(path.join(root, 'language-configuration.json'), 'utf8'));
  assert.equal(config.comments.lineComment, '#');
  assert.equal(config.comments.blockComment, undefined);
  for (const pair of [['[', ']'], ['(', ')']]) assert.ok(config.brackets.some(item => JSON.stringify(item) === JSON.stringify(pair)));
  for (const pair of [['[', ']'], ['(', ')'], ['"', '"']]) {
    assert.ok(config.autoClosingPairs.some(item => Array.isArray(item)
      ? item[0] === pair[0] && item[1] === pair[1]
      : item.open === pair[0] && item.close === pair[1]), `missing auto-close ${pair.join('')}`);
    assert.ok(config.surroundingPairs.some(item => Array.isArray(item)
      ? item[0] === pair[0] && item[1] === pair[1]
      : item.open === pair[0] && item.close === pair[1]), `missing surround ${pair.join('')}`);
  }
  assert.ok(config.onEnterRules.some(rule => /struct/.test(rule.beforeText ?? '')));
  assert.match(config.indentationRules.increaseIndentPattern, /struct/);
  assert.doesNotMatch(JSON.stringify(config), /\\\{|\\\/\\\/|triple/);
});

test('versioned capability matrix records evidence and gates advertised behavior', () => {
  const matrix = JSON.parse(fs.readFileSync(path.join(root, 'server/src/capability-matrix.json'), 'utf8'));
  assert.equal(matrix.schema, 'vitte-capabilities@1');
  assert.match(matrix.matrixVersion, /^\d+\.\d+\.\d+$/);
  assert.deepEqual({
    files: matrix.runtimeControls.limits.workspaceScanFiles,
    bytes: matrix.runtimeControls.limits.workspaceScanBytes,
    fileBytes: matrix.runtimeControls.limits.workspaceScanFileBytes,
    milliseconds: matrix.runtimeControls.limits.workspaceScanMilliseconds,
  }, { files: 100000, bytes: 256 * 1024 * 1024, fileBytes: 8 * 1024 * 1024, milliseconds: 10000 });
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const configProperties = manifest.contributes.configuration.properties;
  assert.equal(configProperties['vitte.workspaceScan.maxFiles'].default, 100000);
  assert.equal(configProperties['vitte.workspaceScan.maxFiles'].maximum, 100000);
  assert.equal(configProperties['vitte.workspaceScan.maxFileSizeMB'].default, 8);
  assert.equal(configProperties['vitte.workspaceScan.maxTotalSizeMB'].default, 256);
  assert.equal(configProperties['vitte.workspaceScan.maxDurationMs'].default, 10000);
  assert.equal(configProperties['vitte.workspaceScan.maxDirectories'].default, 250000);
  for (const feature of matrix.editorFeatures) {
    assert.ok(feature.id && feature.label && feature.status && feature.description, JSON.stringify(feature));
    if (feature.advertised) {
      assert.ok(feature.evidence.length > 0, `${feature.id} has no evidence`);
      assert.ok(!['planned', 'unavailable'].includes(feature.status), feature.id);
    }
    assert.equal(isCapabilityAdvertised(feature.id), Boolean(feature.advertised && feature.evidence.length));
  }
  const nativeDebug = matrix.editorFeatures.find(feature => feature.id === 'native-debug');
  assert.equal(nativeDebug.advertised, false, 'native debugging is not advertised without passing evidence for the active toolchain/platform');
  assert.equal(nativeDebug.followUp, 'CAP-DBG-001');
  assert.equal(matrix.editorFeatures.find(feature => feature.id === 'editor-configuration').advertised, true);
  assert.equal(matrix.editorFeatures.find(feature => feature.id === 'on-type-formatting').advertised, true, 'on-type formatting is limited to tested in-scope edits');
  assert.equal(matrix.editorFeatures.find(feature => feature.id === 'type-hierarchy').status, 'unavailable', 'Vitte syntax has no subtype relation');
  assert.equal(matrix.editorFeatures.find(feature => feature.id === 'organize-imports').advertised, false);
  for (const group of [matrix.compilerFrontends, matrix.cliCommands, matrix.platforms]) {
    for (const entry of group) assert.ok(entry.evidence?.length, `${entry.id} has no evidence`);
  }
  const compilerSemanticApi = matrix.compilerFrontends.find(feature => feature.id === 'editor-semantic-api');
  assert.equal(compilerSemanticApi.status, 'partial', 'snapshot-backed persistent LSP requests are implemented');
  assert.match(compilerSemanticApi.description, /persistent stdio server/i);
  assert.match(compilerSemanticApi.limitation, /complete compiler semantic pass/i);
  assert.ok(matrix.followUps.length > 0);
  assert.ok(matrix.followUps.every(item => /^CAP-[A-Z]+-\d+$/.test(item.id)
    && (item.id === 'CAP-LSP-004' ? item.status === 'partial' : item.status === 'planned')));
  assert.equal(matrix.versions.compilerEvidence, '2.1_01.2026');
  assert.equal(matrix.versions.nativeDebugCompilerEvidence, '1.0_12.2026_4');
  assert.equal(matrix.versions.compilerRevision, '3d3f19696a07e052d98e9f06234407e81ec697c0');
});

test('every advertised editor capability has positive and negative regression evidence', () => {
  const matrix = JSON.parse(fs.readFileSync(path.join(root, 'server/src/capability-matrix.json'), 'utf8'));
  const coverage = JSON.parse(fs.readFileSync(path.join(root, 'test/fixtures/editor/capability-coverage.json'), 'utf8'));
  const advertised = matrix.editorFeatures.filter(feature => feature.advertised).map(feature => feature.id).sort();
  assert.deepEqual(Object.keys(coverage.advertisedFeatures).sort(), advertised, 'newly advertised behavior must add regression evidence');
  for (const fixture of Object.values(coverage.fixtures)) {
    const text = fs.readFileSync(path.join(root, 'test/fixtures/editor', fixture), 'utf8');
    assert.ok(text.trim().length > 0, `${fixture} must not be an empty placeholder`);
  }
  const positive = fs.readFileSync(path.join(root, 'test/fixtures/editor', coverage.fixtures.positive), 'utf8');
  const negative = fs.readFileSync(path.join(root, 'test/fixtures/editor', coverage.fixtures.negative), 'utf8');
  assert.match(positive, /proc main\(\)/);
  assert.match(negative, /unresolved_name/);
  const amountLine = /mut amount: i32 = 1\r?\n/;
  assert.match(negative, amountLine);
  const windowsNegative = negative.replace(/\r\n/g, '\n').replace(/\n/g, '\r\n');
  assert.match(windowsNegative, amountLine, 'the capability fixture check must accept Windows CRLF checkouts');

  for (const [feature, cases] of Object.entries(coverage.advertisedFeatures)) {
    for (const mode of ['positive', 'negative']) {
      const evidence = cases[mode];
      const suiteSource = fs.readFileSync(path.join(root, evidence.file), 'utf8');
      assert.ok(suiteSource.includes(evidence.title), `${feature} ${mode} test is missing: ${evidence.title}`);
    }
  }

  for (const [feature, mutation] of Object.entries(coverage.sourceMutations)) {
    assert.ok(advertised.includes(feature), `${feature} source mutation is not advertised`);
    for (const fixture of [mutation.safe, mutation.unsafe]) {
      assert.ok(fs.readFileSync(path.join(root, 'test/fixtures/editor', fixture), 'utf8').trim(), `${fixture} must contain a source-edit regression case`);
    }
    const suiteSource = fs.readFileSync(path.join(root, mutation.fixtureTest.file), 'utf8');
    assert.ok(suiteSource.includes(mutation.fixtureTest.title), `${feature} fixture test is missing`);
    assert.ok(suiteSource.includes(mutation.safe) && suiteSource.includes(mutation.unsafe), `${feature} test must load both mutation fixtures`);
  }
  assert.deepEqual(Object.keys(coverage.sourceMutations).sort(), ['rename']);
});

test('extension manifest exposes the matrix and keeps unverified hints off', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(manifest.name, 'vitte-lang');
  assert.equal(manifest.publisher, 'vitte-lang');
  assert.equal(manifest.displayName, 'Vitte Language Support');
  assert.equal(manifest.description, 'Official language support for Vitte, featuring advanced IntelliSense, semantic highlighting, compiler integration, diagnostics, formatting and documentation.');
  assert.equal(manifest.homepage, 'https://vitte-lang.org');
  assert.equal(manifest.icon, 'assets/logo.png');
  const commands = manifest.contributes.commands.map(command => command.command);
  assert.ok(commands.includes('vitte.showCapabilities'));
  assert.ok(commands.includes('vitte.detectProject'));
  assert.ok(commands.includes('vitte.check'));
  assert.ok(commands.includes('vitte.formatDocument'));
  assert.equal(manifest.contributes.commands.find(command => command.command === 'vitte.formatDocument').title, 'Vitte: Format Document');
  assert.equal(manifest.contributes.commands.find(command => command.command === 'vitte.openCommandCenter').title, 'Vitte: Command Center');
  assert.equal(manifest.contributes.commands.find(command => command.command === 'vitte.selectRuntime').title, 'Vitte: Select Compiler');
  const settings = manifest.contributes.configuration.properties;
  assert.equal(settings['vitte.features.formatting'], undefined);
  assert.equal(settings['vitte.format.onSave'], undefined);
  assert.equal(settings['vitte.suggestions.localEngine.enabled'].default, false);
  assert.equal(settings['vitte.suggestions.ghostTextTop1Stable'].default, false);
  assert.equal(settings['vitte.features.workspaceSymbols'].default, true);
  assert.equal(settings['vitte.requestTimeouts.workspaceSymbols'].default, 2500);
  assert.equal(settings['vitte.features.inlayHints'].default, true);
  assert.match(settings['vitte.features.inlayHints'].description, /source-derived/i);
  assert.equal(settings['vitte.inlayHints.returnHints'].default, false);
  assert.equal(settings['vitte.inlayHints.aliasHints'].default, false);
  assert.ok(!commands.includes('vitte.codelens.runProc'));
  assert.ok(!commands.includes('vitte.codelens.explainCode'));
  assert.equal(manifest.main, './out/extension.js');
  assert.equal(manifest.engines.vscode, '^1.105.0');
  const capabilityMatrix = JSON.parse(fs.readFileSync(path.join(root, 'server/src/capability-matrix.json'), 'utf8'));
  assert.equal(capabilityMatrix.versions.extension, manifest.version);
  assert.equal(capabilityMatrix.versions.languageServer.split('.').slice(0, 2).join('.'), manifest.version.split('.').slice(0, 2).join('.'));
  assert.deepEqual(new Set(manifest.contributes.languages.flatMap(language => language.extensions)), new Set(['.vit', '.vitl']));
  for (const event of ['onLanguage:vit', 'workspaceContains:vitte.toml']) {
    assert.ok(manifest.activationEvents.includes(event), `missing activation event ${event}`);
  }
  assert.ok(!manifest.activationEvents.includes('*'));
  for (const [key, setting] of Object.entries(settings)) {
    assert.ok(setting.type, `${key} must declare a schema type`);
    assert.ok(setting.description, `${key} must be documented`);
    assert.ok(['application', 'machine', 'window', 'resource', 'machine-overridable', 'language-overridable'].includes(setting.scope), `${key} must have a valid settings scope`);
  }
  assert.equal(settings['vitte.compiler.path'].type, 'string');
  assert.equal(settings['vitte.serverPath'].type, 'string');
  assert.equal(settings['vitte.lsp.path'].type, 'string');
  assert.equal(settings['vitte.lsp.args'].type, 'array');
  assert.equal(settings['vitte.build.args'].type, 'array');
  assert.equal(settings['vitte.build.target'].type, 'string');
  assert.equal(settings['vitte.build.target'].scope, 'resource');
  assert.equal(settings['vitte.project.manifestPath'], undefined);
  assert.equal(settings['vitte.modulePaths'].type, 'array');
  assert.equal(settings['vitte.modulePaths'].scope, 'resource');
  assert.equal(settings['vitte.modulePaths'].default.length, 0);
  const taskDefinition = manifest.contributes.taskDefinitions.find(task => task.type === 'vitte');
  assert.ok(taskDefinition.properties.command.enum.includes('check'));
  assert.equal(taskDefinition.properties.programArgs.type, 'array');
  assert.equal(manifest.contributes.problemMatchers.find(matcher => matcher.name === '$vitte').owner, 'vitte');
  assert.ok(!manifest.files, 'package uses .vscodeignore so VSCE includes runtime dependencies by default');
});

test('bundled server serves editor features, navigation and workspace symbols over stdio LSP', { timeout: 30000 }, async (t) => {
  const { spawn } = require('node:child_process');
  const { CancellationTokenSource, createMessageConnection, StreamMessageReader, StreamMessageWriter } = require('vscode-jsonrpc/node');
  const workspace = fs.realpathSync(fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'vitte-lsp-workspace-')));
  const workspaceUri = require('node:url').pathToFileURL(workspace).toString();
  let delayedConfigurationUri;
  let releaseDelayedConfiguration;
  let configuredCompilerPath;
  let testWorkspaceFolders = [{ uri: workspaceUri, name: 'vitte-lsp-workspace' }];
  fs.writeFileSync(path.join(workspace, 'workspace-indexed.vit'), 'proc workspaceOnly()\n    return\n');
  const serverEnvironment = { ...process.env };
  if (nativeSemanticCompiler) {
    serverEnvironment.PATH = `${path.dirname(nativeSemanticCompiler)}${path.delimiter}${serverEnvironment.PATH ?? ''}`;
  }
  const child = spawn(process.execPath, [path.join(root, 'server/out/src/server.js'), '--stdio'], { cwd: root, env: serverEnvironment, stdio: ['pipe', 'pipe', 'pipe'] });
  const connection = createMessageConnection(new StreamMessageReader(child.stdout), new StreamMessageWriter(child.stdin));
  let shutdownSent = false;
  let exitSent = false;
  connection.onRequest('client/registerCapability', () => undefined);
  connection.onRequest('client/unregisterCapability', () => undefined);
  connection.onRequest('window/workDoneProgress/create', () => undefined);
  connection.onRequest('workspace/configuration', (params) => {
    const items = Array.isArray(params?.items) ? params.items : [];
    if (delayedConfigurationUri && items.some(item => item.scopeUri === delayedConfigurationUri)) {
      return new Promise(resolve => {
        releaseDelayedConfiguration = () => resolve(items.map(item => item.section === 'vitte' && configuredCompilerPath
          ? { compiler: { path: configuredCompilerPath } }
          : {}));
      });
    }
    return items.map(item => item.section === 'vitte' && configuredCompilerPath
      ? { compiler: { path: configuredCompilerPath } }
      : {});
  });
  connection.onRequest('workspace/workspaceFolders', () => testWorkspaceFolders);
  t.after(async () => {
    if (!shutdownSent) {
      try {
        await Promise.race([
          connection.sendRequest('shutdown'),
          new Promise(resolve => setTimeout(resolve, 1500)),
        ]);
      } catch { /* The failed request may already have closed the server. */ }
    }
    if (!exitSent) {
      try { connection.sendNotification('exit'); } catch { /* Shutdown is best effort after an assertion failure. */ }
    }
    connection.dispose();
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise(resolve => child.once('exit', resolve));
      await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 1500))]);
      if (child.exitCode === null && child.signalCode === null) {
        child.kill();
        await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 1000))]);
      }
    }
  });
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  child.stderr.resume();
  connection.listen();
  const initialized = await connection.sendRequest('initialize', {
    processId: process.pid,
    rootUri: workspaceUri,
    workspaceFolders: [{ uri: workspaceUri, name: 'vitte-lsp-workspace' }],
    capabilities: {
      workspace: {
        configuration: true,
        workspaceFolders: true,
        workspaceEdit: { documentChanges: true },
        fileOperations: { willRename: {} },
      },
    },
  });
  assert.ok(initialized.capabilities.completionProvider);
  for (const capability of ['hoverProvider', 'documentSymbolProvider', 'workspaceSymbolProvider', 'definitionProvider', 'referencesProvider', 'renameProvider', 'semanticTokensProvider', 'inlayHintProvider', 'foldingRangeProvider', 'selectionRangeProvider', 'documentLinkProvider', 'callHierarchyProvider']) {
    assert.ok(initialized.capabilities[capability], `missing current-source LSP capability ${capability}`);
  }
  await connection.sendNotification('initialized', {});

  const uri = require('node:url').pathToFileURL(path.join(workspace, 'main.vit')).toString();
  const text = 'proc editorTarget(value: i32) -> i32\n    return value\nproc main()\n    ret';
  await connection.sendNotification('textDocument/didOpen', { textDocument: { uri, languageId: 'vit', version: 1, text } });
  const completions = await connection.sendRequest('textDocument/completion', { textDocument: { uri }, position: { line: 3, character: 7 } });
  assert.ok((Array.isArray(completions) ? completions : completions.items).some(item => item.label === 'return'),
    `incomplete return keyword was not offered: ${JSON.stringify(completions)}`);
  const validText = 'proc editorTarget(value: i32) -> i32\n    return value\nproc main()\n    return';
  await connection.sendNotification('textDocument/didChange', {
    textDocument: { uri, version: 2 },
    contentChanges: [{ text: validText }],
  });
  const tokens = await connection.sendRequest('textDocument/semanticTokens/full', { textDocument: { uri } });
  assert.ok(tokens.data.length > 0);
  const symbols = await connection.sendRequest('textDocument/documentSymbol', { textDocument: { uri } });
  assert.ok(symbols.some(symbol => symbol.name === 'editorTarget'));
  const lenses = await connection.sendRequest('textDocument/codeLens', { textDocument: { uri } });
  assert.ok(lenses.some(lens => lens.command?.title === 'Find references'));
  const workspaceSymbols = await connection.sendRequest('workspace/symbol', { query: 'workspaceOnly' });
  assert.ok(workspaceSymbols.some(symbol => symbol.name === 'workspaceOnly'));

  const navigationUri = require('node:url').pathToFileURL(path.join(workspace, 'navigation.vit')).toString();
  const navigationText = [
    'struct EditorPoint',
    '    x: i32',
    'proc editorUse(point: EditorPoint) -> i32',
    '    return point.x',
    'proc compute(value: i32) -> i32',
    '    return value',
    'proc main()',
    '    const inferred = compute(1)',
  ].join('\n');
  await connection.sendNotification('textDocument/didOpen', { textDocument: { uri: navigationUri, languageId: 'vit', version: 1, text: navigationText } });
  const navDoc = TextDocument.create(navigationUri, 'vit', 1, navigationText);
  const fieldPosition = navDoc.positionAt(navigationText.indexOf('point.x') + 6);
  const fieldDefinition = await connection.sendRequest('textDocument/definition', { textDocument: { uri: navigationUri }, position: fieldPosition });
  assert.deepEqual(fieldDefinition[0].range.start, navDoc.positionAt(navigationText.indexOf('x: i32')));
  const typeDefinition = await connection.sendRequest('textDocument/typeDefinition', { textDocument: { uri: navigationUri }, position: navDoc.positionAt(navigationText.indexOf('point.x') + 1) });
  assert.deepEqual(typeDefinition[0].range.start, navDoc.positionAt(navigationText.indexOf('EditorPoint')));
  const referencePosition = navDoc.positionAt(navigationText.lastIndexOf('compute(1)') + 1);
  const references = await connection.sendRequest('textDocument/references', { textDocument: { uri: navigationUri }, position: referencePosition, context: { includeDeclaration: true } });
  assert.equal(references.length, 2);
  const rename = await connection.sendRequest('textDocument/rename', { textDocument: { uri: navigationUri }, position: referencePosition, newName: 'calculate' });
  assert.ok(rename.documentChanges.some(change => change.edits.length === 2));
  const preparedCalls = await connection.sendRequest('textDocument/prepareCallHierarchy', {
    textDocument: { uri: navigationUri },
    position: referencePosition,
  });
  assert.equal(preparedCalls[0]?.name, 'compute');
  const incomingCalls = await connection.sendRequest('callHierarchy/incomingCalls', { item: preparedCalls[0] });
  assert.equal(incomingCalls[0]?.from.name, 'main');
  const mainCallItem = await connection.sendRequest('textDocument/prepareCallHierarchy', {
    textDocument: { uri: navigationUri },
    position: navDoc.positionAt(navigationText.indexOf('main()') + 1),
  });
  const outgoingCalls = await connection.sendRequest('callHierarchy/outgoingCalls', { item: mainCallItem[0] });
  assert.equal(outgoingCalls[0]?.to.name, 'compute');
  const compilerTypeHints = await connection.sendRequest('textDocument/inlayHint', {
    textDocument: { uri: navigationUri },
    range: { start: { line: 7, character: 0 }, end: { line: 7, character: 100 } },
  });
  if (nativeSemanticCompiler && nativeSemanticQueryAvailable) {
    assert.ok(compilerTypeHints.some(hint => hint.label === ': i32' && hint.position.line === 7));
  } else {
    assert.ok(!compilerTypeHints.some(hint => hint.label === ': i32' && hint.position.line === 7),
      'function-call type hints require a compiler semantic snapshot');
  }

  const importPath = path.join(workspace, 'diskapi.vitl');
  fs.writeFileSync(importPath, 'proc workspaceApi(value: i32) -> i32\n    return value\n');
  const importerPath = path.join(workspace, 'importer.vit');
  const importerUri = require('node:url').pathToFileURL(importerPath).toString();
  const importerText = '#import <diskapi>\nproc useApi()\n    workspaceApi(1)';
  await connection.sendNotification('textDocument/didOpen', { textDocument: { uri: importerUri, languageId: 'vit', version: 1, text: importerText } });
  const links = await connection.sendRequest('textDocument/documentLink', { textDocument: { uri: importerUri } });
  assert.equal(links.length, 1);
  assert.ok(links[0].target.endsWith('/diskapi.vitl'));

  const oldModulePath = path.join(workspace, 'old_module.vit');
  const newModulePath = path.join(workspace, 'new_module.vit');
  fs.writeFileSync(oldModulePath, 'proc oldApi()\n    return\n');
  const renameImporterPath = path.join(workspace, 'rename-importer.vit');
  fs.writeFileSync(renameImporterPath, '#import <old_module>\n# #import <old_module>\nproc main()\n    return\n');
  const renameEdit = await connection.sendRequest('workspace/willRenameFiles', {
    files: [{
      oldUri: require('node:url').pathToFileURL(oldModulePath).toString(),
      newUri: require('node:url').pathToFileURL(newModulePath).toString(),
    }],
  });
  const importEdits = renameEdit.documentChanges.flatMap(change => change.edits);
  assert.equal(importEdits.length, 1, 'file rename updates the current import and leaves hash comments untouched');
  assert.equal(importEdits[0].newText, 'new_module');

  const presentationUri = require('node:url').pathToFileURL(path.join(workspace, 'presentation.vit')).toString();
  const presentationText = 'proc combine(left: i32, right: Bool) -> i32\n    return left\nproc main()\n    const count = 3\n    combine(count, true)';
  await connection.sendNotification('textDocument/didOpen', { textDocument: { uri: presentationUri, languageId: 'vit', version: 1, text: presentationText } });
  const inlayHints = await connection.sendRequest('textDocument/inlayHint', {
    textDocument: { uri: presentationUri },
    range: { start: { line: 0, character: 0 }, end: { line: 4, character: 100 } },
  });
  assert.ok(inlayHints.some(hint => hint.label === ': i32'));
  assert.ok(inlayHints.some(hint => hint.label === 'left:'));
  const folds = await connection.sendRequest('textDocument/foldingRange', { textDocument: { uri: presentationUri } });
  assert.ok(folds.some(range => range.startLine === 0 && range.endLine === 1));
  const selection = await connection.sendRequest('textDocument/selectionRange', {
    textDocument: { uri: presentationUri },
    positions: [TextDocument.create(presentationUri, 'vit', 1, presentationText).positionAt(presentationText.indexOf('return left'))],
  });
  assert.ok(selection[0]?.parent, 'selection ranges include enclosing syntax scopes');

  const stalePath = path.join(workspace, 'stale-configuration.vit');
  const staleUri = require('node:url').pathToFileURL(stalePath).toString();
  const staleText = 'proc delayedTarget() -> i32\n    return 17\nproc main()\n    delayedTarget()';
  await connection.sendNotification('textDocument/didOpen', { textDocument: { uri: staleUri, languageId: 'vit', version: 1, text: staleText } });
  delayedConfigurationUri = staleUri;
  const staleRequest = connection.sendRequest('textDocument/hover', {
    textDocument: { uri: staleUri },
    position: TextDocument.create(staleUri, 'vit', 1, staleText).positionAt(staleText.lastIndexOf('delayedTarget')),
  });
  const waitForHeldConfiguration = async () => {
    const deadline = Date.now() + 2000;
    while (!releaseDelayedConfiguration && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(typeof releaseDelayedConfiguration, 'function', 'hover requested scoped configuration');
  };
  await waitForHeldConfiguration();
  connection.sendNotification('textDocument/didChange', {
    textDocument: { uri: staleUri, version: 2 },
    contentChanges: [{ text: staleText.replace('return 17', 'return 18') }],
  });
  const changedDiskPath = path.join(workspace, 'changed-during-hover.vit');
  fs.writeFileSync(changedDiskPath, 'proc diskChange() {}');
  connection.sendNotification('workspace/didChangeWatchedFiles', {
    changes: [{ uri: require('node:url').pathToFileURL(changedDiskPath).toString(), type: 1 }],
  });
  configuredCompilerPath = process.execPath;
  connection.sendNotification('workspace/didChangeConfiguration', { settings: { vitte: { compiler: { path: configuredCompilerPath } } } });
  const addedWorkspace = path.join(workspace, 'second workspace');
  fs.mkdirSync(addedWorkspace);
  testWorkspaceFolders = [...testWorkspaceFolders, { uri: require('node:url').pathToFileURL(addedWorkspace).toString(), name: 'second workspace' }];
  connection.sendNotification('workspace/didChangeWorkspaceFolders', {
    event: {
      added: [{ uri: require('node:url').pathToFileURL(addedWorkspace).toString(), name: 'second workspace' }],
      removed: [],
    },
  });
  await new Promise(resolve => setTimeout(resolve, 25));
  releaseDelayedConfiguration();
  releaseDelayedConfiguration = undefined;
  assert.equal(await staleRequest, null, 'a hover is discarded after file, settings/toolchain, or workspace revisions change');

  const canceledPath = path.join(workspace, 'canceled-hover.vit');
  const canceledUri = require('node:url').pathToFileURL(canceledPath).toString();
  const canceledText = 'proc canceledTarget() -> i32\n    return 1\nproc main()\n    canceledTarget()';
  await connection.sendNotification('textDocument/didOpen', { textDocument: { uri: canceledUri, languageId: 'vit', version: 1, text: canceledText } });
  delayedConfigurationUri = canceledUri;
  const cancellation = new CancellationTokenSource();
  const canceledRequest = connection.sendRequest('textDocument/hover', {
    textDocument: { uri: canceledUri },
    position: TextDocument.create(canceledUri, 'vit', 1, canceledText).positionAt(canceledText.lastIndexOf('canceledTarget')),
  }, cancellation.token);
  await waitForHeldConfiguration();
  cancellation.cancel();
  const canceledOutcome = await Promise.race([
    canceledRequest.then(value => ({ value }), error => ({ error })),
    new Promise(resolve => setTimeout(() => resolve({ timeout: true }), 2000)),
  ]);
  assert.ok(canceledOutcome.error?.code === -32800 || canceledOutcome.value === null,
    `canceled hover must not return a semantic result: ${JSON.stringify(canceledOutcome)}`);
  cancellation.dispose();
  releaseDelayedConfiguration?.();
  releaseDelayedConfiguration = undefined;
  delayedConfigurationUri = undefined;

  await connection.sendRequest('shutdown');
  shutdownSent = true;
  await connection.sendNotification('exit');
  exitSent = true;
});
