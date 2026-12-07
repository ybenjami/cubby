// Single-slot active-run tracker. Only one execute loop is in flight at a
// time (SPEC §Architecture: one user, one run). /api/execute asks `isActive`
// before starting and `end` on completion; /api/cancel trips the active
// controller's signal.

export interface ActiveRun {
  readonly folder: string;
  readonly abortController: AbortController;
}

export interface RunState {
  isActive(): boolean;
  current(): ActiveRun | null;
  begin(folder: string): AbortController;
  cancel(): boolean;
  end(): void;
}

export function createRunState(): RunState {
  let active: ActiveRun | null = null;
  return {
    isActive() {
      return active !== null;
    },
    current() {
      return active;
    },
    begin(folder) {
      if (active !== null) throw new Error('a run is already in flight');
      const controller = new AbortController();
      active = { folder, abortController: controller };
      return controller;
    },
    cancel() {
      if (active === null) return false;
      active.abortController.abort();
      return true;
    },
    end() {
      active = null;
    },
  };
}

export const runState: RunState = createRunState();
