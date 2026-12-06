// Types for the tests that import scripts/mutation/plugins.mjs, as far as they read it.

export interface PlanReporter {
  onDryRunCompleted(event: unknown): void;
  onMutationTestingPlanReady(event: unknown): void;
}

export function planReporter(out: string | undefined, stop: () => void): PlanReporter;
export const strykerPlugins: unknown[];
