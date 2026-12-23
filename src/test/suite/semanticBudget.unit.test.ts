import * as assert from "node:assert/strict";
import type { ServerMetricEntry } from "../../types/metrics";
import { collectSemanticBudgetBreaches, MIN_SEMANTIC_BUDGET_SAMPLES } from "../../utils/semanticBudget";

const budgets = {
  completion: 900,
  hover: 600,
  rename: 1200,
  references: 1200,
};

function metric(overrides: Partial<ServerMetricEntry>): ServerMetricEntry {
  return {
    name: "hover",
    count: 1,
    averageMs: 10266.1,
    maxMs: 10266.1,
    lastMs: 10266.1,
    lastAt: Date.now(),
    lastUri: "file:///workspace/main.vit",
    lastCount: null,
    p95Ms: 10266.1,
    ...overrides,
  };
}

suite("Semantic budget alerts (unit)", () => {
  test("does not treat a single cold hover as a reliable p95 breach", () => {
    assert.deepEqual(collectSemanticBudgetBreaches([metric({})], budgets), []);
  });

  test("reports a sustained hover p95 breach with its sample count", () => {
    const result = collectSemanticBudgetBreaches([
      metric({ count: MIN_SEMANTIC_BUDGET_SAMPLES }),
    ], budgets);

    assert.deepEqual(result, ["hover 10266.1>600 (p95, n=20)"]);
  });

  test("does not report metrics within the configured budget", () => {
    assert.deepEqual(collectSemanticBudgetBreaches([
      metric({ count: MIN_SEMANTIC_BUDGET_SAMPLES, p95Ms: 25, averageMs: 20 }),
    ], budgets), []);
  });
});
