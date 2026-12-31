const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const { pathToFileURL } = require('node:url');
const test = require('node:test');
const { parseTestDiscovery, testDescriptorSourcePath } = require('../out/testing/testDiscovery.js');

test('procedure and file cases parse with stable locations and resolve to their source file', () => {
  const root = path.join(os.tmpdir(), 'vitte-test-project');
  const source = path.join(root, 'tests', 'math.vit');
  const uri = pathToFileURL(source).href;
  const discovery = {
    schema: 'vitte.test-discovery',
    schemaVersion: 1,
    complete: true,
    root: pathToFileURL(root).href,
    tests: [
      {
        id: 'tests/math.vit#test_add',
        fileId: 'tests/math.vit',
        name: 'test_add',
        entry: 'test_add',
        uri,
        location: { uri, line: 4, character: 0 },
      },
      {
        id: 'tests/smoke.vit',
        fileId: 'tests/smoke.vit',
        name: 'smoke',
        uri: pathToFileURL(path.join(root, 'tests', 'smoke.vit')).href,
        location: { uri: pathToFileURL(path.join(root, 'tests', 'smoke.vit')).href, line: 0, character: 0 },
      },
    ],
  };

  const parsed = parseTestDiscovery(JSON.stringify(discovery), root);

  assert.equal(parsed?.complete, true);
  assert.equal(parsed?.tests.length, 2);
  assert.equal(parsed?.tests[0].entry, 'test_add');
  assert.equal(parsed?.tests[0].location.line, 4);
  assert.equal(testDescriptorSourcePath(root, parsed.tests[0]), source);
});

test('discovery rejects malformed schemas and paths escaping the project root', () => {
  const root = path.join(os.tmpdir(), 'vitte-test-project');
  const uri = pathToFileURL(path.join(root, 'tests', 'smoke.vit')).href;
  const outsideUri = pathToFileURL(path.join(os.tmpdir(), 'outside.vit')).href;
  const base = {
    schema: 'vitte.test-discovery',
    schemaVersion: 1,
    complete: true,
    root: pathToFileURL(root).href,
    tests: [],
  };
  assert.equal(parseTestDiscovery(JSON.stringify({ ...base, schemaVersion: 2 }), root), undefined);
  assert.equal(parseTestDiscovery('{bad json', root), undefined);

  const parsed = parseTestDiscovery(JSON.stringify({
    ...base,
    tests: [{
      id: 'tests/smoke.vit',
      fileId: '../outside.vit',
      name: 'smoke',
      uri,
      location: { uri, line: 0, character: 0 },
    }],
  }), root);
  assert.ok(parsed);
  assert.equal(testDescriptorSourcePath(root, parsed.tests[0]), undefined);

  const mismatched = parseTestDiscovery(JSON.stringify({
    ...base,
    tests: [{
      id: 'tests/smoke.vit',
      fileId: 'tests/smoke.vit',
      name: 'smoke',
      uri: outsideUri,
      location: { uri: outsideUri, line: 0, character: 0 },
    }],
  }), root);
  assert.ok(mismatched);
  assert.equal(testDescriptorSourcePath(root, mismatched.tests[0]), undefined);
});

test('discovery accepts escaped Unicode paths and canonical case aliases on the host filesystem', (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'vitte-tests-é-'));
  const root = path.join(parent, 'Projet 日本語');
  const source = path.join(root, 'tests', 'café space.vit');
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.writeFileSync(source, 'proc test() {}');
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));

  const uri = pathToFileURL(source).href;
  const response = {
    schema: 'vitte.test-discovery',
    schemaVersion: 1,
    complete: true,
    root: pathToFileURL(root).href,
    tests: [{
      id: 'tests/café space.vit#test',
      fileId: 'tests/café space.vit',
      name: 'test',
      uri,
      location: { uri, line: 0, character: 5 },
    }],
  };
  assert.equal(parseTestDiscovery(JSON.stringify(response), root)?.tests.length, 1);
  assert.equal(testDescriptorSourcePath(root, response.tests[0]), fs.realpathSync.native(source));

  const lowerCaseAlias = root.replace('Projet', 'projet');
  const caseInsensitive = fs.existsSync(lowerCaseAlias);
  if (caseInsensitive) {
    assert.equal(parseTestDiscovery(JSON.stringify({ ...response, root: pathToFileURL(lowerCaseAlias).href }), root)?.complete, true);
  } else {
    assert.equal(parseTestDiscovery(JSON.stringify({ ...response, root: pathToFileURL(lowerCaseAlias).href }), root), undefined);
  }
});

test('descriptor containment accepts an existing physical alias of the workspace root', (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'vitte-test-root-alias-'));
  const root = path.join(parent, 'workspace');
  const source = path.join(root, 'tests', 'alias.vit');
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.writeFileSync(source, 'proc test_alias() {}');
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));

  const physicalRoot = fs.realpathSync.native(root);
  if (physicalRoot === path.resolve(root)) return t.skip('host does not expose a distinct physical path alias');
  const physicalSource = path.join(physicalRoot, 'tests', 'alias.vit');
  const uri = pathToFileURL(physicalSource).href;
  const descriptor = {
    id: 'tests/alias.vit#test_alias',
    fileId: 'tests/alias.vit',
    name: 'test_alias',
    entry: 'test_alias',
    uri,
    location: { uri, line: 0, character: 5 },
  };

  assert.equal(testDescriptorSourcePath(root, descriptor), physicalSource);
});

test('descriptor paths reject symlink escapes and loops while accepting in-root symlinks', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vitte-test-links-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'vitte-test-outside-'));
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  });
  const testsDir = path.join(root, 'tests');
  fs.mkdirSync(testsDir);
  const target = path.join(testsDir, 'real.vit');
  const external = path.join(outside, 'external.vit');
  const inRootLink = path.join(testsDir, 'linked.vit');
  const outsideLink = path.join(testsDir, 'escape.vit');
  const loopLink = path.join(testsDir, 'loop.vit');
  fs.writeFileSync(target, 'proc actual() {}');
  fs.writeFileSync(external, 'proc external() {}');

  const trySymlink = async (targetPath, linkPath) => {
    try { await promisify(fs.symlink)(targetPath, linkPath); return true; }
    catch (error) {
      if (['EPERM', 'EACCES', 'ENOTSUP', 'EOPNOTSUPP'].includes(error.code)) return false;
      throw error;
    }
  };
  if (!await trySymlink(target, inRootLink)
    || !await trySymlink(external, outsideLink)
    || !await trySymlink(loopLink, loopLink)) return t.skip('host does not permit the required symlink fixtures');

  const descriptor = (fileId, sourcePath) => ({
    id: fileId,
    fileId,
    name: path.basename(fileId),
    uri: pathToFileURL(sourcePath).href,
    location: { uri: pathToFileURL(sourcePath).href, line: 0, character: 0 },
  });
  assert.equal(testDescriptorSourcePath(root, descriptor('tests/linked.vit', inRootLink)), fs.realpathSync.native(target));
  assert.equal(testDescriptorSourcePath(root, descriptor('tests/escape.vit', outsideLink)), undefined);
  assert.equal(testDescriptorSourcePath(root, descriptor('tests/loop.vit', loopLink)), undefined);
});
