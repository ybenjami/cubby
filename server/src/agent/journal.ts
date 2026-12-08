// Durable, append-only record of one execution run, kept at
// `<root>/.cubby/journal/<runId>.jsonl`. The approved operations are written
// before anything moves; each operation's intent is written before its
// mutation and its outcome after. Every line is fsynced, so after a crash
// the journal shows exactly which operations finished, which were partial
// and which may have been interrupted mid-way.

import { randomBytes } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import {
  createAppendOnlyFile,
  ensureMetadataDir,
  metadataPath,
  readSmallFileNoFollow,
  resolveMetadata,
  type AppendOnlyFile,
} from '../fs/metadata.js';
import type { ScopeRoot } from '../fs/scope.js';

const JOURNAL_DIR = 'journal';
const MAX_JOURNAL_BYTES = 8 * 1024 * 1024;

export type OperationKind = 'create_subdirectory' | 'move_file' | 'remove_empty_subdirectory';
export type OperationStatus = 'ok' | 'partial' | 'failed' | 'skipped';

export interface JournalOperation {
  readonly opId: string;
  readonly kind: OperationKind;
  readonly from?: string;
  readonly to?: string;
  readonly path?: string;
}

export type JournalRecord =
  | {
      readonly type: 'run_started';
      readonly runId: string;
      readonly folder: string;
      readonly operations: readonly JournalOperation[];
    }
  | { readonly type: 'intent'; readonly opId: string }
  | {
      readonly type: 'outcome';
      readonly opId: string;
      readonly status: OperationStatus;
      readonly detail?: string;
    }
  | { readonly type: 'memory'; readonly saved: boolean; readonly error?: string }
  | { readonly type: 'run_finished'; readonly status: string; readonly moved: number };

export interface Journal {
  readonly runId: string;
  readonly relativePath: string;
  write(record: JournalRecord): Promise<void>;
  close(): Promise<void>;
}

export interface RecoveryItem {
  readonly from?: string;
  readonly to?: string;
  readonly path?: string;
  readonly message: string;
}

export interface AmbiguousRun {
  readonly journal: string;
  readonly items: readonly RecoveryItem[];
}

function newRunId(now: number): string {
  const stamp = new Date(now).toISOString().replace(/[:.]/g, '-');
  return `${stamp}-${randomBytes(3).toString('hex')}`;
}

export async function openJournal(root: ScopeRoot, now: () => number): Promise<Journal> {
  const directory = await ensureMetadataDir(root, JOURNAL_DIR);
  const runId = newRunId(now());
  const relativePath = metadataPath(JOURNAL_DIR, `${runId}.jsonl`);
  const file: AppendOnlyFile = await createAppendOnlyFile(`${directory}/${runId}.jsonl`);
  return {
    runId,
    relativePath,
    async write(record) {
      await file.append(JSON.stringify({ at: new Date(now()).toISOString(), ...record }) + '\n');
    },
    close: () => file.close(),
  };
}

function parseRecords(text: string): JournalRecord[] {
  const records: JournalRecord[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    try {
      records.push(JSON.parse(line) as JournalRecord);
    } catch {
      // A torn final line from a crash is ignored; the missing outcome it
      // would have carried is then reported as an interrupted operation.
    }
  }
  return records;
}

const INTERRUPTED =
  'Cubby stopped while this operation was in progress. Check both paths before organizing again.';

export function ambiguousItems(records: readonly JournalRecord[]): RecoveryItem[] {
  const operations = new Map<string, JournalOperation>();
  const intents: string[] = [];
  const outcomes = new Map<string, Extract<JournalRecord, { type: 'outcome' }>>();
  for (const record of records) {
    if (record.type === 'run_started')
      for (const op of record.operations) operations.set(op.opId, op);
    else if (record.type === 'intent') intents.push(record.opId);
    else if (record.type === 'outcome') outcomes.set(record.opId, record);
  }
  const items: RecoveryItem[] = [];
  for (const opId of intents) {
    const op = operations.get(opId);
    const outcome = outcomes.get(opId);
    const where = { from: op?.from, to: op?.to, path: op?.path };
    if (outcome === undefined) items.push({ ...where, message: INTERRUPTED });
    else if (outcome.status === 'partial') items.push({ ...where, message: outcome.detail ?? '' });
  }
  return items;
}

// Runs whose journal shows a partial or interrupted operation. Organizing the
// folder again before someone has looked at them could compound the problem,
// so propose refuses while any exist.
export async function findAmbiguousRuns(root: ScopeRoot): Promise<AmbiguousRun[]> {
  let directory: string;
  try {
    directory = await resolveMetadata(root, metadataPath(JOURNAL_DIR));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const names = (await readdir(directory)).filter((name) => name.endsWith('.jsonl')).sort();
  const runs: AmbiguousRun[] = [];
  for (const name of names) {
    const journal = metadataPath(JOURNAL_DIR, name);
    const absolute = await resolveMetadata(root, journal);
    const items = ambiguousItems(
      parseRecords(await readSmallFileNoFollow(absolute, MAX_JOURNAL_BYTES)),
    );
    if (items.length > 0) runs.push({ journal, items });
  }
  return runs;
}
