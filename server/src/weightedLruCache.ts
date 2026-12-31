export interface WeightedLruCacheOptions<K, V> {
  maxWeight: number;
  maxEntries: number;
  weightOf: (this: void, value: V, key: K) => number;
}

/** A bounded LRU cache whose eviction policy accounts for value size. */
export class WeightedLruCache<K, V> {
  private readonly entries = new Map<K, { value: V; weight: number }>();
  private totalWeight = 0;
  private readonly maxWeight: number;
  private readonly maxEntries: number;
  private readonly weightOf: (value: V, key: K) => number;
  private hitCount = 0;
  private missCount = 0;
  private evictionCount = 0;

  constructor(options: WeightedLruCacheOptions<K, V>) {
    this.maxWeight = Math.max(0, Math.floor(options.maxWeight));
    this.maxEntries = Math.max(0, Math.floor(options.maxEntries));
    this.weightOf = options.weightOf;
  }

  get size(): number {
    return this.entries.size;
  }

  get weight(): number {
    return this.totalWeight;
  }

  get stats(): { hits: number; misses: number; evictions: number; entries: number; weight: number } {
    return {
      hits: this.hitCount,
      misses: this.missCount,
      evictions: this.evictionCount,
      entries: this.entries.size,
      weight: this.totalWeight,
    };
  }

  get(key: K): V | undefined {
    const entry = this.entries.get(key);
    if (!entry) {
      this.missCount += 1;
      return undefined;
    }
    this.hitCount += 1;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  set(key: K, value: V): void {
    this.delete(key);
    const weight = this.weightOf(value, key);
    if (!Number.isFinite(weight) || weight < 0 || weight > this.maxWeight || this.maxEntries === 0) return;
    this.entries.set(key, { value, weight });
    this.totalWeight += weight;
    this.evictToBudget();
  }

  delete(key: K): boolean {
    const entry = this.entries.get(key);
    if (!entry) return false;
    this.entries.delete(key);
    this.totalWeight = Math.max(0, this.totalWeight - entry.weight);
    return true;
  }

  deleteWhere(predicate: (key: K, value: V) => boolean): number {
    let removed = 0;
    for (const [key, entry] of this.entries) {
      if (predicate(key, entry.value) && this.delete(key)) removed += 1;
    }
    return removed;
  }

  clear(): void {
    this.entries.clear();
    this.totalWeight = 0;
  }

  resetStats(): void {
    this.hitCount = 0;
    this.missCount = 0;
    this.evictionCount = 0;
  }

  private evictToBudget(): void {
    while (this.entries.size > this.maxEntries || this.totalWeight > this.maxWeight) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      this.evictionCount += 1;
      this.delete(oldest.value);
    }
  }
}
