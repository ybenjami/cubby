// Single-slot, in-process plan store. One user, one in-flight run, no
// planId plumbing (see SPEC Concern 4). The default singleton lives in
// this module for the server process; tests construct their own via
// createPlanStore().

import type { Fingerprint } from '../fs/inventory.js';

// A file the proposal knows about, identified by a stable id. `path` is its
// original location relative to the organize root; nothing has moved yet.
export interface PlanFile {
  readonly id: string;
  readonly path: string;
  readonly name: string;
  readonly fingerprint: Fingerprint;
}

export interface PlanCategory {
  readonly name: string;
  readonly fileIds: readonly string[];
}

export interface SensitiveFile {
  readonly id: string;
  readonly reason: string;
}

export interface StoredPlan {
  readonly folder: string;
  readonly files: readonly PlanFile[];
  readonly categories: readonly PlanCategory[];
  readonly sensitiveFiles: readonly SensitiveFile[];
  // Subdirectories the inventory walked; the only ones cleanup may remove.
  readonly directories: readonly string[];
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
