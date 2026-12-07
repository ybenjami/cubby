// Single-slot, in-process plan store. One user, one in-flight run, no
// planId plumbing (see SPEC Concern 4). The default singleton lives in
// this module for the server process; tests construct their own via
// createPlanStore().

export interface PlanCategory {
  readonly name: string;
  readonly files: readonly string[];
}

export interface SensitiveFile {
  readonly name: string;
  readonly reason: string;
}

export interface StoredPlan {
  readonly folder: string;
  readonly categories: readonly PlanCategory[];
  readonly sensitiveFiles: readonly SensitiveFile[];
}

export interface PlanStore {
  set(plan: StoredPlan): void;
  get(): StoredPlan | null;
  clear(): void;
}

export function createPlanStore(): PlanStore {
  let current: StoredPlan | null = null;
  return {
    set(plan) {
      current = plan;
    },
    get() {
      return current;
    },
    clear() {
      current = null;
    },
  };
}

export const planStore: PlanStore = createPlanStore();
