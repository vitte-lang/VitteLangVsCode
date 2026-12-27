const assert = require('node:assert/strict');
const { test } = require('node:test');
const { scopedFormatEdit } = require('../out/utils/formattingEdits');

test('scoped formatting only returns edits inside the affected lines', () => {
  const source = 'proc main()\n    println( 1 )\n    return\n\nproc next()\n    return\n';
  const formatted = 'proc main()\n    println(1)\n    return\n\nproc next()\n    return\n';
  const edit = scopedFormatEdit(source, formatted, 1, 1);
  assert.ok(edit);
  assert.equal(source.slice(0, edit.start) + edit.text + source.slice(edit.end), formatted);
  assert.equal(source.slice(0, edit.start).split('\n').length - 1, 1);
});

test('scoped formatting refuses changes outside the requested lines', () => {
  const source = 'proc main()\n    println( 1 )\n    return\n\nproc next()\n    println( 2 )\n';
  const formatted = 'proc main()\n    println(1)\n    return\n\nproc next()\n    println(2)\n';
  assert.equal(scopedFormatEdit(source, formatted, 1, 1), undefined);
  assert.equal(scopedFormatEdit(source, formatted, 1, 2), undefined);
});

test('formatting emits no edit for identical or invalid ranges', () => {
  const source = 'proc main()\n    return\n';
  assert.equal(scopedFormatEdit(source, source, 0, 1), undefined);
  assert.equal(scopedFormatEdit(source, 'proc main()\n    return\n', 2, 1), undefined);
});
