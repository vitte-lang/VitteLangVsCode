const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');

const extensionRoot = path.resolve(__dirname, '..');
const nativeCompilerTestsEnabled = process.env.VITTE_NATIVE_COMPILER_TESTS !== '0';
const compilerRoot = (() => {
  const configured = process.env.VITTE_SOURCE_ROOT;
  const candidates = configured
    ? [path.resolve(extensionRoot, configured)]
    : [path.resolve(extensionRoot, 'vitte-source'), path.resolve(extensionRoot, '../vitte')];
  return candidates.find(candidate => fs.existsSync(path.join(candidate, 'syntax/grammar.ebnf')));
})();
const localFormatter = nativeCompilerTestsEnabled
  ? process.env.VITTE_FMT_PATH ?? (compilerRoot && path.join(compilerRoot, '.bin/vitte-fmt'))
  : undefined;
const pathFormatter = nativeCompilerTestsEnabled && spawnSync('vitte-fmt', ['--version'], { encoding: 'utf8', shell: false }).status === 0
  ? 'vitte-fmt'
  : undefined;
const formatter = localFormatter && fs.existsSync(localFormatter) ? localFormatter : pathFormatter;
const compiler = nativeCompilerTestsEnabled && compilerRoot && path.join(compilerRoot, '.bin/vittec');
const driver = nativeCompilerTestsEnabled && compilerRoot && path.join(compilerRoot, 'scripts/vitte');

function runFormatter(source) {
  return spawnSync(formatter, ['--stdin', '--path', path.join(extensionRoot, 'test.vit')], {
    cwd: extensionRoot,
    input: source,
    encoding: 'utf8',
    timeout: 15_000,
    shell: false,
  });
}

test('native formatter is idempotent and accepts packaged snippets', { skip: formatter ? false : 'vitte-fmt is not installed' }, () => {
  const snippets = JSON.parse(fs.readFileSync(path.join(extensionRoot, 'snippets/vitte.json'), 'utf8'));
  for (const [name, snippet] of Object.entries(snippets)) {
    const body = snippet.body.join('\n');
    const expanded = body
      .replace(/\$\{\d+:([^}]+)\}/g, '$1')
      .replace(/\$\{\d+\}/g, 'value')
      .replace(/\$0/g, 'println("ok")');
    let source = /^#import|^proc |^extern proc |^struct |^const |^mut /m.test(expanded)
      ? expanded
      : `proc snippet_test()\n    ${expanded.replace(/\n/g, '\n    ')}`;
    if (name === 'Else-if branch') source = 'proc snippet_test()\n    if false\n        println("no")\n' + expanded.split('\n').map(line => `    ${line}`).join('\n');
    const formatted = runFormatter(source);
    assert.equal(formatted.status, 0, `${snippet.description}: ${formatted.stderr}`);
    const formattedAgain = runFormatter(formatted.stdout);
    assert.equal(formattedAgain.status, 0, `${snippet.description}: second formatting pass failed`);
    assert.equal(formattedAgain.stdout, formatted.stdout, `${snippet.description}: formatting is not idempotent`);
  }
});

test('native formatter rejects old brace blocks, slash comments and let bindings', { skip: formatter ? false : 'vitte-fmt is not installed' }, () => {
  for (const source of ['proc main() {}\n', '// old comment\n', 'proc main()\n    let value = 1\n']) {
    const result = runFormatter(source);
    assert.notEqual(result.status, 0, `the compiler formatter accepted obsolete source: ${source}`);
  }
});

test('TextMate grammar and snippets exclude obsolete syntax and unsupported literal forms', () => {
  const grammar = JSON.parse(fs.readFileSync(path.join(extensionRoot, 'syntaxes/vitte.tmLanguage.json'), 'utf8'));
  const activeKeywordRule = grammar.patterns.find(pattern => pattern.name === 'keyword.control.vitte');
  assert.ok(activeKeywordRule);
  assert.doesNotMatch(activeKeywordRule.match, /\b(?:give|fn|form|pick|match|use)\b/);
  assert.equal(grammar.patterns.some(pattern => pattern.name?.includes('comment.block')), false);
  assert.match(JSON.stringify(grammar.patterns), /0\[bB\]/);
  assert.match(JSON.stringify(grammar.patterns), /0\[oO\]/);
  assert.match(JSON.stringify(grammar.patterns), /0\[xX\]/);
});

test('compiler check diagnostics use the current structured JSON CLI contract', { skip: compiler && driver && fs.existsSync(compiler) ? false : 'native compiler binaries are not built' }, () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'vitte-diagnostics-'));
  try {
    const source = path.join(directory, 'main.vit');
    fs.writeFileSync(source, 'proc main()\n    const value: i32 = 1\n    println(value)\n');
    const result = spawnSync(driver, ['--diagnostic-format=json', '--color=never', 'check', source], {
      cwd: directory,
      encoding: 'utf8',
      timeout: 15_000,
      shell: false,
      env: { ...process.env, VITTEC: compiler },
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(result.stdout.trim(), '', 'successful checks return no diagnostic payload');

    fs.writeFileSync(source, 'proc main()\n    missing_name()\n');
    const invalid = spawnSync(driver, ['--diagnostic-format=json', '--color=never', 'check', source], {
      cwd: directory,
      encoding: 'utf8',
      timeout: 15_000,
      shell: false,
      env: { ...process.env, VITTEC: compiler },
    });
    assert.notEqual(invalid.status, 0, 'unknown names must be rejected by the compiler');
    const payload = JSON.parse(invalid.stdout || invalid.stderr);
    assert.ok(Array.isArray(payload.diagnostics));
    assert.ok(payload.diagnostics.some(item => item.code && /unknown/i.test(item.message ?? '')));
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
