import { calculateMonth } from './domain';
import type { MonthSummary, PlanItem, Snapshot } from './types';

/** Calculates a separate what-if view; optional items never enter the real snapshot. */
export function calculateScenarioMonth(snapshot: Snapshot, month: string, selectedItems: PlanItem[]): MonthSummary {
  const activeItems = selectedItems.filter(item => !item.archived_at);
  return calculateMonth({
    ...snapshot,
    entries: [...snapshot.entries, ...activeItems],
  }, month);
}
