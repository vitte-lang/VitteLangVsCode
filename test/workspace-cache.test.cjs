const assert = require('node:assert/strict');
const { test } = require('node:test');
const { WeightedLruCache } = require('../server/out/src/weightedLruCache');
const { StablePriorityQueue } = require('../server/out/src/stablePriorityQueue');

test('request priority queue preserves FIFO order within a priority and supports cancellation removal', () => {
  const queue = new StablePriorityQueue();
  const background = { name: 'workspace scan' };
  const firstInteractive = { name: 'completion' };
  const secondInteractive = { name: 'signature help' };
  const highPriority = { name: 'hover' };
  const cancelled = { name: 'stale hover' };
  queue.enqueue(background, 0);
  queue.enqueue(firstInteractive, 90);
  queue.enqueue(secondInteractive, 90);
  queue.enqueue(cancelled, 90);
  queue.enqueue(highPriority, 100);

  assert.equal(queue.remove(cancelled), true);
  assert.equal(queue.dequeue(), highPriority);
  assert.equal(queue.dequeue(), firstInteractive);
  assert.equal(queue.dequeue(), secondInteractive);
  assert.equal(queue.dequeue(), background);
  assert.equal(queue.size, 0);
});

test('weighted LRU cache evicts least recently used values to stay within memory budget', () => {
  const cache = new WeightedLruCache({ maxWeight: 7, maxEntries: 3, weightOf: (value) => value.length });
  cache.set('a', 'aaa');
  cache.set('b', 'bbb');
  assert.equal(cache.get('a'), 'aaa');
  cache.set('c', 'cccc');

  assert.equal(cache.get('b'), undefined);
  assert.equal(cache.get('a'), 'aaa');
  assert.equal(cache.get('c'), 'cccc');
  assert.equal(cache.weight, 7);
  assert.deepEqual(cache.stats, { hits: 3, misses: 1, evictions: 1, entries: 2, weight: 7 });
});

test('weighted LRU cache rejects oversized entries and keeps accounting correct after targeted invalidation', () => {
  const cache = new WeightedLruCache({ maxWeight: 6, maxEntries: 4, weightOf: (value) => value.length });
  cache.set('root-a\0file-a', 'abc');
  cache.set('root-b\0file-a', 'de');
  cache.set('root-a\0file-b', '1234567');

  assert.equal(cache.size, 2);
  assert.equal(cache.weight, 5);
  assert.equal(cache.deleteWhere((key) => key.endsWith('\0file-a')), 2);
  assert.equal(cache.size, 0);
  assert.equal(cache.weight, 0);
});
