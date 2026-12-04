import { calculateCondition, type ConditionName } from "./conditions";

interface OverallCalc {
  condition: ConditionName;
  latest: number;
  baseline: number;
  percentChange: number;
  /** How many prior weeks went into the baseline average. */
  baselineWeeks: number;
}

/**
 * Compute the lifetime "overall" condition for a stat: how is the most
 * recent week doing compared to the all-time historical average?
 *
 * Baseline = mean of every prior week's total (the latest week is excluded so
 * it doesn't dilute its own baseline). Current = the latest week's total.
 * Returns null when there's only one week of data — nothing to compare against.
 */
export function computeOverall(
  weekTotals: { week_start: string; total: number }[],
  goodDirection: "up" | "down",
): OverallCalc | null {
  const sorted = [...weekTotals].sort((a, b) =>
    a.week_start.localeCompare(b.week_start),
  );
  if (sorted.length < 2) return null;

  const latest = sorted[sorted.length - 1].total;
  const history = sorted.slice(0, -1);
  const baseline =
    history.reduce((sum, x) => sum + x.total, 0) / history.length;
  const result = calculateCondition(latest, baseline, goodDirection);

  return {
    condition: result.condition,
    latest,
    baseline,
    percentChange: result.percentChange,
    baselineWeeks: history.length,
  };
}

