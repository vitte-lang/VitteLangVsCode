import type { ServerMetricEntry } from "../types/metrics";

export type SemanticBudgetName = "completion" | "hover" | "rename" | "references";

export type SemanticBudgetLimits = Record<SemanticBudgetName, number>;

export const MIN_SEMANTIC_BUDGET_SAMPLES = 20;

export function collectSemanticBudgetBreaches(
  metrics: readonly ServerMetricEntry[],
  budgets: SemanticBudgetLimits,
): string[] {
  const metricsByName = new Map(metrics.map((metric) => [metric.name, metric]));
  const breaches: string[] = [];

  for (const name of ["completion", "hover", "rename", "references"] as const) {
    const metric = metricsByName.get(name);
    if (!metric || metric.count < MIN_SEMANTIC_BUDGET_SAMPLES) continue;

    const p95 = metric.p95Ms ?? metric.averageMs;
    if (p95 > budgets[name]) {
      breaches.push(`${name} ${p95.toFixed(1)}>${budgets[name]} (p95, n=${metric.count})`);
    }
  }

  return breaches;
}
