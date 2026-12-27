const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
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
