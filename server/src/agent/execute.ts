// Deterministic executor for an approved, pre-validated ExecutionPlan. No
// model is involved. Each operation is journaled before and after it runs;
// any failure or partial outcome halts the run and is reported exactly as it
// happened. Memory is written only after every move succeeded.

import { lstat } from 'node:fs/promises';
import { scope, type ScopeRoot } from '../fs/scope.js';
import {
  createSubdirectory,
  moveFile,
  nodeMoveOps,
  removeEmptySubdirectory,
  type MoveOps,
} from '../fs/tools.js';
import { fingerprintOf, sameFingerprint } from '../fs/inventory.js';
import { assertNever } from '../util/assertNever.js';
import { writeMemory as defaultWriteMemory, type MemoryCategory } from './memory.js';
import {
  openJournal as defaultOpenJournal,
  type Journal,
  type JournalOperation,
  type JournalRecord,
  type OperationStatus,
  type RecoveryItem,
} from './journal.js';
import type {
  CreateOperation,
  ExecutionPlan,
  MoveOperation,
  PlannedOperation,
  RemoveOperation,
} from './executionPlan.js';

export type ExecuteEvent =
  | { readonly type: 'tool_started'; readonly data: ToolStarted }
  | { readonly type: 'tool_finished'; readonly data: ToolFinished }
  | { readonly type: 'run_finished'; readonly data: RunFinished };

export interface ToolStarted {
  readonly callId: string;
  readonly tool: PlannedOperation['kind'];
  readonly arguments: Readonly<Record<string, unknown>>;
}

export interface ToolFinished {
  readonly callId: string;
  // True only for a fully completed operation; a partial outcome is never ok.
  readonly ok: boolean;
  readonly status: OperationStatus;
  readonly durationMs: number;
  readonly result?: unknown;
  readonly error?: string;
}

export type RunStatus = 'completed' | 'cancelled' | 'failed' | 'partial';
export type RunFailureReason =
  | 'cancelled'
  | 'tool-error'
  | 'partial-move'
  | 'journal-unavailable'
  | 'internal-error';

export interface RunFinished {
  readonly ok: boolean;
  readonly status: RunStatus;
  readonly reason?: RunFailureReason;
  readonly moved: number;
  readonly alreadyInPlace: number;
  readonly folders: number;
  readonly foldersRemoved: number;
  readonly sensitiveHandled: number;
  readonly durationMs: number;
  readonly memorySaved: boolean;
  readonly warning?: string;
  readonly journal?: string;
  readonly failure?: {
    readonly from?: string;
    readonly to?: string;
    readonly path?: string;
    readonly error: string;
  };
  readonly recovery?: readonly RecoveryItem[];
}

export interface ExecuteDeps {
  readonly moveOps?: MoveOps;
  readonly writeMemory?: (root: ScopeRoot, categories: readonly MemoryCategory[]) => Promise<void>;
  readonly openJournal?: (root: ScopeRoot, now: () => number) => Promise<Journal>;
}

export interface ExecuteArgs {
  readonly plan: ExecutionPlan;
  readonly root: ScopeRoot;
  readonly signal: AbortSignal;
  readonly emit: (event: ExecuteEvent) => void;
  readonly now?: () => number;
  readonly deps?: ExecuteDeps;
}

interface OperationResult {
  readonly status: OperationStatus;
  readonly detail?: string;
  readonly result?: unknown;
}

type Halt = Exclude<RunFailureReason, 'internal-error'>;

interface Run {
  readonly args: ExecuteArgs;
  readonly now: () => number;
  readonly moveOps: MoveOps;
  journal: Journal | null;
  moved: number;
  sensitiveHandled: number;
  foldersRemoved: number;
  readonly folders: Set<string>;
  readonly landed: Map<string, string[]>;
  readonly recovery: RecoveryItem[];
  failure?: RunFinished['failure'];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function runCreate(run: Run, op: CreateOperation): Promise<OperationResult> {
  try {
    await createSubdirectory(run.args.root, op.path);
    run.folders.add(op.path);
    return { status: 'ok', result: { created: op.path } };
  } catch (error) {
    return { status: 'failed', detail: errorMessage(error) };
  }
}

// Last check before the mutation: the source must still be the exact file
// the user approved, reached without crossing a symlink.
async function sourceUnchanged(run: Run, op: MoveOperation): Promise<boolean> {
  try {
    const stat = await lstat(await scope(run.args.root, op.from));
    return stat.isFile() && sameFingerprint(fingerprintOf(stat), op.fingerprint);
  } catch {
    return false;
  }
}

async function runMove(run: Run, op: MoveOperation): Promise<OperationResult> {
  if (!(await sourceUnchanged(run, op))) {
    return { status: 'failed', detail: 'the source file changed or vanished since approval' };
  }
  const outcome = await moveFile(run.args.root, { from: op.from, to: op.to }, run.moveOps);
  switch (outcome.status) {
    case 'moved':
      run.moved += 1;
      if (op.sensitive) run.sensitiveHandled += 1;
      run.folders.add(op.category);
      recordLanded(run, op.category, op.to, op.sensitive);
      return { status: 'ok', result: { moved: { from: op.from, to: op.to } } };
    case 'partial':
      run.recovery.push({ from: op.from, to: op.to, message: outcome.message });
      return { status: 'partial', detail: outcome.message };
    case 'failed':
      return { status: 'failed', detail: outcome.error };
    default:
      return assertNever(outcome);
  }
}

async function runRemove(run: Run, op: RemoveOperation): Promise<OperationResult> {
  try {
    await removeEmptySubdirectory(run.args.root, op.path);
    run.foldersRemoved += 1;
    return { status: 'ok', result: { removed: op.path } };
  } catch (error) {
    // A directory that still holds anything is simply kept.
    return { status: 'skipped', detail: errorMessage(error) };
  }
}

function runOperation(run: Run, op: PlannedOperation): Promise<OperationResult> {
  switch (op.kind) {
    case 'create_subdirectory':
      return runCreate(run, op);
    case 'move_file':
      return runMove(run, op);
    case 'remove_empty_subdirectory':
      return runRemove(run, op);
    default:
      return assertNever(op);
  }
}

function recordLanded(run: Run, category: string, to: string, sensitive: boolean): void {
  const bucket = run.landed.get(category) ?? [];
  if (!sensitive) bucket.push(to.slice(to.lastIndexOf('/') + 1));
  run.landed.set(category, bucket);
}

function argumentsOf(op: PlannedOperation): { from?: string; to?: string; path?: string } {
  return op.kind === 'move_file' ? { from: op.from, to: op.to } : { path: op.path };
}

function journalOperation(op: PlannedOperation): JournalOperation {
  return op.kind === 'move_file'
    ? { opId: op.opId, kind: op.kind, from: op.from, to: op.to }
    : { opId: op.opId, kind: op.kind, path: op.path };
}

function haltFor(status: OperationStatus): Halt | null {
  switch (status) {
    case 'ok':
    case 'skipped':
      return null;
    case 'partial':
      return 'partial-move';
    case 'failed':
      return 'tool-error';
    default:
      return assertNever(status);
  }
}

async function tryWrite(journal: Journal, record: JournalRecord): Promise<boolean> {
  try {
    await journal.write(record);
    return true;
  } catch {
    return false;
  }
}

async function performAndReport(run: Run, op: PlannedOperation): Promise<OperationResult> {
  const started = run.now();
  run.args.emit({
    type: 'tool_started',
    data: { callId: op.opId, tool: op.kind, arguments: argumentsOf(op) },
  });
  const result = await runOperation(run, op);
  run.args.emit({
    type: 'tool_finished',
    data: {
      callId: op.opId,
      ok: result.status === 'ok',
      status: result.status,
      durationMs: run.now() - started,
      result: result.result,
      error: result.status === 'ok' ? undefined : result.detail,
    },
  });
  return result;
}

// One operation: intent is durable before the mutation, the outcome after.
// If the outcome cannot be recorded the run halts; the journal then shows
// the operation as interrupted, which blocks a blind retry.
async function step(run: Run, op: PlannedOperation): Promise<Halt | null> {
  const { journal } = run;
  if (run.args.signal.aborted) return 'cancelled';
  if (journal === null || !(await tryWrite(journal, { type: 'intent', opId: op.opId }))) {
    return 'journal-unavailable';
  }
  const result = await performAndReport(run, op);
  const halt = haltFor(result.status);
  if (halt !== null) run.failure = { ...argumentsOf(op), error: result.detail ?? '' };
  const recorded = await tryWrite(journal, {
    type: 'outcome',
    opId: op.opId,
    status: result.status,
    detail: result.detail,
  });
  return halt ?? (recorded ? null : 'journal-unavailable');
}

async function saveMemory(run: Run): Promise<{ saved: boolean; error?: string }> {
  const writeMemory = run.args.deps?.writeMemory ?? defaultWriteMemory;
  const categories: MemoryCategory[] = run.args.plan.categories
    .filter((name) => run.landed.has(name))
    .map((name) => ({ name, examples: (run.landed.get(name) ?? []).slice(0, 5) }));
  try {
    await writeMemory(run.args.root, categories);
    return { saved: true };
  } catch (error) {
    return { saved: false, error: errorMessage(error) };
  }
}

function seedInPlace(run: Run): void {
  for (const file of run.args.plan.inPlace) {
    run.folders.add(file.category);
    recordLanded(run, file.category, file.path, file.sensitive);
  }
}

function summarize(
  run: Run,
  startedAt: number,
  outcome: {
    status: RunStatus;
    reason?: RunFailureReason;
    memory?: { saved: boolean; error?: string };
  },
): RunFinished {
  const memory = outcome.memory ?? { saved: false };
  return {
    ok: outcome.status === 'completed',
    status: outcome.status,
    reason: outcome.reason,
    moved: run.moved,
    alreadyInPlace: run.args.plan.inPlace.length,
    folders: run.folders.size,
    foldersRemoved: run.foldersRemoved,
    sensitiveHandled: run.sensitiveHandled,
    durationMs: run.now() - startedAt,
    memorySaved: memory.saved,
    warning:
      memory.error === undefined
        ? undefined
        : `Categories were not saved for next time: ${memory.error}`,
    journal: run.journal?.relativePath,
    failure: run.failure,
    recovery: run.recovery.length > 0 ? run.recovery : undefined,
  };
}

function statusFor(halt: Halt): RunStatus {
  if (halt === 'cancelled') return 'cancelled';
  return halt === 'partial-move' ? 'partial' : 'failed';
}

async function runPlan(run: Run, startedAt: number): Promise<RunFinished> {
  for (const op of run.args.plan.operations) {
    const halt = await step(run, op);
    if (halt !== null) return summarize(run, startedAt, { status: statusFor(halt), reason: halt });
  }
  for (const op of run.args.plan.cleanup) {
    if (run.args.signal.aborted) break;
    const halt = await step(run, op);
    if (halt === 'journal-unavailable') {
      return summarize(run, startedAt, { status: 'failed', reason: halt });
    }
  }
  seedInPlace(run);
  const memory = await saveMemory(run);
  if (run.journal !== null) {
    await tryWrite(run.journal, { type: 'memory', saved: memory.saved, error: memory.error });
  }
  return summarize(run, startedAt, { status: 'completed', memory });
}

async function finishJournal(run: Run, result: RunFinished): Promise<void> {
  try {
    await run.journal?.write({ type: 'run_finished', status: result.status, moved: result.moved });
    await run.journal?.close();
  } catch {
    // The per-operation records are already durable; a missing final record
    // only means the run reads as unfinished, which is the safe side.
  }
}

export async function executeRun(args: ExecuteArgs): Promise<RunFinished> {
  const now = args.now ?? (() => Date.now());
  const startedAt = now();
  const run: Run = {
    args,
    now,
    moveOps: args.deps?.moveOps ?? nodeMoveOps,
    journal: null,
    moved: 0,
    sensitiveHandled: 0,
    foldersRemoved: 0,
    folders: new Set(),
    landed: new Map(),
    recovery: [],
  };
  if (args.signal.aborted)
    return summarize(run, startedAt, { status: 'cancelled', reason: 'cancelled' });

  try {
    run.journal = await (args.deps?.openJournal ?? defaultOpenJournal)(args.root, now);
    await run.journal.write({
      type: 'run_started',
      runId: run.journal.runId,
      folder: args.plan.folder,
      operations: [...args.plan.operations, ...args.plan.cleanup].map(journalOperation),
    });
  } catch (error) {
    // Without a durable journal nothing is allowed to move.
    run.failure = { error: `could not write the execution journal: ${errorMessage(error)}` };
    return summarize(run, startedAt, { status: 'failed', reason: 'journal-unavailable' });
  }

  let result: RunFinished;
  try {
    result = await runPlan(run, startedAt);
  } catch (error) {
    run.failure = { error: errorMessage(error) };
    result = summarize(run, startedAt, { status: 'failed', reason: 'internal-error' });
  }
  await finishJournal(run, result);
  return result;
}
