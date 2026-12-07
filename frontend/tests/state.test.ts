import { describe, expect, it } from 'vitest';
import { initialState, reducer, displayName, reviewSummary, type UiState } from '../src/state';
import type { ExecuteEvent, ProposedPlan } from '../src/types';

function sampleProposedPlan(): ProposedPlan {
  return {
    preflightLog: { fileCount: 10, flattened: 7, emptyRemoved: 2, collisionsResolved: 1 },
    categories: [
      { name: 'Receipts', fileCount: 3, sampleFiles: ['a.pdf', 'b.pdf', 'c.pdf'] },
      { name: 'Screenshots', fileCount: 4, sampleFiles: ['one.png', 'two.png'] },
    ],
    sensitiveFiles: [
      { name: '.env', reason: 'name match' },
      { name: 'notes.txt', reason: 'contains BEGIN PRIVATE KEY' },
    ],
  };
}

describe('initialState', () => {
  it('starts in rest with the provided folder', () => {
    const s = initialState('/u/alice');
    expect(s).toEqual({ kind: 'rest', folder: '/u/alice' });
  });
});

describe('SET_FOLDER', () => {
  it('updates the folder while in rest', () => {
    const s = reducer(initialState('/a'), { type: 'SET_FOLDER', folder: '/b' });
    expect(s).toEqual({ kind: 'rest', folder: '/b' });
  });
  it('is ignored outside rest', () => {
    const s = reducer({ kind: 'proposing', folder: '/a' }, { type: 'SET_FOLDER', folder: '/b' });
    expect(s).toEqual({ kind: 'proposing', folder: '/a' });
  });
});

describe('propose round-trip', () => {
  it('rest → proposing on START_PROPOSE', () => {
    const s = reducer(initialState('/a'), { type: 'START_PROPOSE' });
    expect(s).toEqual({ kind: 'proposing', folder: '/a' });
  });

  it('proposing → review on PROPOSE_OK with default "leave" decisions', () => {
    const plan = sampleProposedPlan();
    const s = reducer({ kind: 'proposing', folder: '/a' }, { type: 'PROPOSE_OK', plan });
    if (s.kind !== 'review') throw new Error('expected review');
    expect(s.plan).toBe(plan);
    expect(s.renames).toEqual({});
    expect(s.decisions).toEqual({
      '.env': { action: 'leave' },
      'notes.txt': { action: 'leave' },
    });
  });

  it('proposing → rest on PROPOSE_ERR with message', () => {
    const s = reducer(
      { kind: 'proposing', folder: '/a' },
      { type: 'PROPOSE_ERR', message: 'oops' },
    );
    expect(s).toEqual({ kind: 'rest', folder: '/a', error: 'oops' });
  });

  it('ignores PROPOSE_OK outside proposing', () => {
    const plan = sampleProposedPlan();
    const s = reducer(initialState('/a'), { type: 'PROPOSE_OK', plan });
    expect(s).toEqual({ kind: 'rest', folder: '/a' });
  });
});

describe('RENAME', () => {
  const plan = sampleProposedPlan();
  const reviewState: UiState = {
    kind: 'review',
    folder: '/a',
    plan,
    renames: {},
    decisions: { '.env': { action: 'leave' }, 'notes.txt': { action: 'leave' } },
  };

  it('adds a rename', () => {
    const s = reducer(reviewState, { type: 'RENAME', from: 'Receipts', to: 'Bills' });
    if (s.kind !== 'review') throw new Error('expected review');
    expect(s.renames).toEqual({ Receipts: 'Bills' });
  });

  it('clears the rename when the new name equals the original', () => {
    const start: UiState = { ...reviewState, renames: { Receipts: 'Bills' } };
    const s = reducer(start, { type: 'RENAME', from: 'Receipts', to: 'Receipts' });
    if (s.kind !== 'review') throw new Error('expected review');
    expect(s.renames).toEqual({});
  });

  it('clears the rename when the new name is empty', () => {
    const start: UiState = { ...reviewState, renames: { Receipts: 'Bills' } };
    const s = reducer(start, { type: 'RENAME', from: 'Receipts', to: '' });
    if (s.kind !== 'review') throw new Error('expected review');
    expect(s.renames).toEqual({});
  });
});

describe('DECIDE', () => {
  const plan = sampleProposedPlan();
  const reviewState: UiState = {
    kind: 'review',
    folder: '/a',
    plan,
    renames: {},
    decisions: { '.env': { action: 'leave' }, 'notes.txt': { action: 'leave' } },
  };

  it('updates the decision for one file', () => {
    const s = reducer(reviewState, {
      type: 'DECIDE',
      file: '.env',
      decision: { action: 'move', category: 'CONFIDENTIAL' },
    });
    if (s.kind !== 'review') throw new Error('expected review');
    expect(s.decisions['.env']).toEqual({ action: 'move', category: 'CONFIDENTIAL' });
    expect(s.decisions['notes.txt']).toEqual({ action: 'leave' });
  });
});

describe('execute flow', () => {
  const plan = sampleProposedPlan();
  const reviewState: UiState = {
    kind: 'review',
    folder: '/a',
    plan,
    renames: { Receipts: 'Bills' },
    decisions: { '.env': { action: 'leave' }, 'notes.txt': { action: 'leave' } },
  };

  it('review → executing on START_EXECUTE carries plan + renames + decisions', () => {
    const s = reducer(reviewState, { type: 'START_EXECUTE' });
    if (s.kind !== 'executing') throw new Error('expected executing');
    expect(s.plan).toBe(plan);
    expect(s.renames).toEqual({ Receipts: 'Bills' });
    expect(s.events).toEqual([]);
    expect(s.cancelling).toBe(false);
  });

  it('appends tool events and finishes on run_finished', () => {
    const executing = reducer(reviewState, { type: 'START_EXECUTE' });
    const started: ExecuteEvent = {
      type: 'tool_started',
      data: { callId: 'create-1', tool: 'create_subdirectory', arguments: { path: 'Bills' } },
    };
    const finished: ExecuteEvent = {
      type: 'tool_finished',
      data: { callId: 'create-1', ok: true, durationMs: 1 },
    };
    const run: ExecuteEvent = {
      type: 'run_finished',
      data: { ok: true, moved: 7, folders: 2, sensitiveHandled: 0, durationMs: 42 },
    };
    const afterStarted = reducer(executing, { type: 'EVENT', event: started });
    const afterFinished = reducer(afterStarted, { type: 'EVENT', event: finished });
    const afterRun = reducer(afterFinished, { type: 'EVENT', event: run });
    if (afterRun.kind !== 'done') throw new Error('expected done');
    expect(afterRun.summary).toEqual(run.data);
    expect(afterRun.events).toHaveLength(3);
  });

  it('MARK_CANCELLING sets the flag only in executing', () => {
    const executing = reducer(reviewState, { type: 'START_EXECUTE' });
    const cancelled = reducer(executing, { type: 'MARK_CANCELLING' });
    if (cancelled.kind !== 'executing') throw new Error('expected executing');
    expect(cancelled.cancelling).toBe(true);
    const ignored = reducer(reviewState, { type: 'MARK_CANCELLING' });
    expect(ignored).toBe(reviewState);
  });

  it('EXECUTE_ERR drops back to rest with the error message', () => {
    const executing = reducer(reviewState, { type: 'START_EXECUTE' });
    const s = reducer(executing, { type: 'EXECUTE_ERR', message: 'disconnect' });
    expect(s).toEqual({ kind: 'rest', folder: '/a', error: 'disconnect' });
  });
});

describe('START_OVER', () => {
  it('returns to rest from any folder-bearing state', () => {
    const states: UiState[] = [
      { kind: 'rest', folder: '/a' },
      { kind: 'proposing', folder: '/a' },
      {
        kind: 'done',
        folder: '/a',
        summary: { ok: true, moved: 1, folders: 1, sensitiveHandled: 0, durationMs: 1 },
        events: [],
      },
    ];
    for (const s of states) {
      const after = reducer(s, { type: 'START_OVER' });
      expect(after).toEqual({ kind: 'rest', folder: '/a' });
    }
  });
});

describe('helpers', () => {
  it('displayName falls back to the original when no rename exists', () => {
    expect(displayName({}, 'Receipts')).toBe('Receipts');
    expect(displayName({ Receipts: 'Bills' }, 'Receipts')).toBe('Bills');
  });

  it('reviewSummary counts files and categories including sensitive moves', () => {
    const plan = sampleProposedPlan();
    const state = {
      kind: 'review' as const,
      folder: '/a',
      plan,
      renames: {},
      decisions: {
        '.env': { action: 'leave' as const },
        'notes.txt': { action: 'move' as const, category: 'CONFIDENTIAL' },
      },
    };
    const summary = reviewSummary(state);
    // 3 + 4 cat files + 1 sensitive-moved-to-CONFIDENTIAL = 8
    expect(summary.files).toBe(8);
    // Receipts, Screenshots, CONFIDENTIAL = 3
    expect(summary.categories).toBe(3);
  });
});
