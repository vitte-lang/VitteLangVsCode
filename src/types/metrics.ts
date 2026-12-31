export interface ServerMetricEntry {
  name: string;
  count: number;
  averageMs: number;
  maxMs: number;
  lastMs: number;
  lastAt: number;
  lastUri: string;
  lastCount: number | null;
  p50Ms?: number;
  p95Ms?: number;
  p99Ms?: number;
  errorCount?: number;
  lastError?: string | null;
}

export interface ServerCacheMetrics {
  workspaceSource: {
    hits: number;
    misses: number;
    evictions: number;
    entries: number;
    weight: number;
    maxWeight: number;
    hitRate: number;
  };
  compilerSemantic: {
    snapshots: { hits: number; misses: number; evictions: number; entries: number; weight: number; maxWeight: number };
    queries: { hits: number; misses: number; evictions: number; entries: number; weight: number; maxWeight: number };
    processStarts: { snapshots: number; queries: number; supportProbes: number };
  };
}
