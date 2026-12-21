const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  isCompatibleServerInfo,
  SUPPORTED_BUNDLED_SERVER_VERSION,
} = require('../out/utils/serverCompatibility');

test('bundled TypeScript server keeps its 2.3 compatibility line', () => {
  assert.equal(SUPPORTED_BUNDLED_SERVER_VERSION, '2.3.0');
  assert.equal(isCompatibleServerInfo({ name: 'vitte-server', version: '2.3.17' }, 'bundled'), true);
  assert.equal(isCompatibleServerInfo({ name: 'vitte-server', version: '2.4.0' }, 'bundled'), false);
  assert.equal(isCompatibleServerInfo({ name: 'vitte-server', version: '2.3.2' }, 'custom-module'), true);
});

test('an explicitly selected native vitte-lsp reports the compiler release version', () => {
  assert.equal(isCompatibleServerInfo({ name: 'vitte-lsp', version: '1.0_12.2026' }, 'external-executable'), true);
  assert.equal(isCompatibleServerInfo({ name: 'vitte-lsp', version: '1.0.0-rc.1' }, 'external-executable'), true);
});

test('native version handling does not relax validation for other servers or launch modes', () => {
  assert.equal(isCompatibleServerInfo({ name: 'other-server', version: '1.0_12.2026' }, 'external-executable'), false);
  assert.equal(isCompatibleServerInfo({ name: 'vitte-lsp', version: '1.0_12.2026' }, 'bundled'), false);
  assert.equal(isCompatibleServerInfo({ name: 'vitte-lsp' }, 'external-executable'), false);
  assert.equal(isCompatibleServerInfo(undefined, 'external-executable'), false);
});
