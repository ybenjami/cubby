// Pure state machine for Cubby's one-screen flow. Kept separate from the
// hook so the reducer can be tested directly as a plain function.

import type { ExecuteEvent, ProposedPlan, RunFinished, SensitiveAction } from './types';

export type UiState =
  | { kind: 'rest'; folder: string; error?: string }
  | { kind: 'proposing'; folder: string }
  | {
      kind: 'review';
      folder: string;
      plan: ProposedPlan;
      renames: Record<string, string>;
      decisions: Record<string, SensitiveAction>;
    }
  | {
      kind: 'executing';
      folder: string;
      plan: ProposedPlan;
      renames: Record<string, string>;
      decisions: Record<string, SensitiveAction>;
      events: ExecuteEvent[];
      cancelling: boolean;
    }
  | {
      kind: 'done';
      folder: string;
      summary: RunFinished;
      events: ExecuteEvent[];
    };

export type Action =
  | { type: 'SET_FOLDER'; folder: string }
  | { type: 'START_PROPOSE' }
  | { type: 'PROPOSE_OK'; plan: ProposedPlan }
  | { type: 'PROPOSE_ERR'; message: string }
  | { type: 'RENAME'; from: string; to: string }
  | { type: 'DECIDE'; fileId: string; decision: SensitiveAction }
  | { type: 'START_EXECUTE' }
  | { type: 'EVENT'; event: ExecuteEvent }
  | { type: 'MARK_CANCELLING' }
  | { type: 'EXECUTE_ERR'; message: string }
  | { type: 'START_OVER' };

export function initialState(folder: string): UiState {
  return { kind: 'rest', folder };
}

function defaultDecisionsFor(plan: ProposedPlan): Record<string, SensitiveAction> {
  const decisions: Record<string, SensitiveAction> = {};
  for (const file of plan.sensitiveFiles) decisions[file.id] = { action: 'leave' };
  return decisions;
}

// Each handler knows which state kind it expects and returns the current
// state unchanged if the machine is in a different one. Keeping one handler
// per action keeps the dispatcher below trivial.
type Handler<A extends Action> = (state: UiState, action: A) => UiState;

const handlers: { [K in Action['type']]: Handler<Extract<Action, { type: K }>> } = {
  SET_FOLDER: (state, action) =>
    state.kind === 'rest' ? { kind: 'rest', folder: action.folder } : state,

  START_PROPOSE: (state) =>
    state.kind === 'rest' ? { kind: 'proposing', folder: state.folder } : state,

  PROPOSE_OK: (state, action) =>
    state.kind === 'proposing'
      ? {
          kind: 'review',
          folder: state.folder,
          plan: action.plan,
          renames: {},
          decisions: defaultDecisionsFor(action.plan),
        }
      : state,

  PROPOSE_ERR: (state, action) =>
    state.kind === 'proposing'
      ? { kind: 'rest', folder: state.folder, error: action.message }
      : state,

  RENAME: (state, action) => (state.kind === 'review' ? applyRename(state, action) : state),

  DECIDE: (state, action) =>
    state.kind === 'review'
      ? { ...state, decisions: { ...state.decisions, [action.fileId]: action.decision } }
      : state,

  START_EXECUTE: (state) => (state.kind === 'review' ? startExecute(state) : state),

  EVENT: (state, action) => (state.kind === 'executing' ? applyEvent(state, action.event) : state),

  MARK_CANCELLING: (state) => (state.kind === 'executing' ? { ...state, cancelling: true } : state),

  EXECUTE_ERR: (state, action) =>
    state.kind === 'executing'
      ? { kind: 'rest', folder: state.folder, error: action.message }
      : state,

  START_OVER: (state) => ({ kind: 'rest', folder: 'folder' in state ? state.folder : '' }),
};

function applyRename(
  state: UiState & { kind: 'review' },
  action: Extract<Action, { type: 'RENAME' }>,
): UiState {
  const renames = { ...state.renames };
  if (action.to === action.from || action.to.length === 0) delete renames[action.from];
  else renames[action.from] = action.to;
  return { ...state, renames };
}

function applyEvent(state: UiState & { kind: 'executing' }, event: ExecuteEvent): UiState {
  const events = [...state.events, event];
  if (event.type === 'run_finished') {
    return { kind: 'done', folder: state.folder, summary: event.data, events };
  }
  return { ...state, events };
}

function startExecute(state: UiState & { kind: 'review' }): UiState {
  return {
    kind: 'executing',
    folder: state.folder,
    plan: state.plan,
    renames: state.renames,
    decisions: state.decisions,
    events: [],
    cancelling: false,
  };
}

export function reducer(state: UiState, action: Action): UiState {
  const handler = handlers[action.type] as Handler<Action>;
  return handler(state, action);
}

// Derive the final display name for a category under the current renames.
export function displayName(renames: Record<string, string>, original: string): string {
  return Object.hasOwn(renames, original) ? renames[original]! : original;
}

// Derive the summary line shown in the plan-review bottombar.
export function reviewSummary(state: UiState & { kind: 'review' }): {
  files: number;
  categories: number;
} {
  let files = 0;
  for (const cat of state.plan.categories) files += cat.fileCount;
  let sensitiveMoves = 0;
  for (const file of state.plan.sensitiveFiles) {
    const d = state.decisions[file.id];
    if (d && d.action === 'move') sensitiveMoves += 1;
  }
  files += sensitiveMoves;
  const categoryNames = new Set(
    state.plan.categories.map((c) => displayName(state.renames, c.name)),
  );
  for (const file of state.plan.sensitiveFiles) {
    const d = state.decisions[file.id];
    if (d && d.action === 'move') categoryNames.add(d.category);
  }
  return { files, categories: categoryNames.size };
}
