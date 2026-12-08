import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { access, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { prepareRoot, type ScopeRoot } from '../src/fs/scope.js';
import { nodeMoveOps, type MoveOps } from '../src/fs/tools.js';
import { propose } from '../src/agent/propose.js';
import {
  buildExecutionPlan,
  type ExecuteRequest,
  type ExecutionPlan,
} from '../src/agent/executionPlan.js';
import { executeRun, type ExecuteDeps, type ExecuteEvent } from '../src/agent/execute.js';
import { findAmbiguousRuns, type JournalRecord } from '../src/agent/journal.js';
import { cannedModel, makeTempDir, oneCategoryModel, snapshotTree, touch } from './support.js';

let tmp: string;
let root: ScopeRoot;

beforeEach(async () => {
  tmp = await makeTempDir('cubby-execute-');
  root = await prepareRoot(tmp);
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

async function approve(
  request: ExecuteRequest = {},
  model = oneCategoryModel(),
): Promise<ExecutionPlan> {
  const outcome = await propose({ folder: tmp, model });
  if (!outcome.ok) throw new Error(`propose failed: ${outcome.reason}`);
  const built = await buildExecutionPlan(outcome.stored, request, root);
  if (!built.ok) throw new Error(`plan failed: ${built.reason}`);
  return built.plan;
}

async function run(
  plan: ExecutionPlan,
  options: { deps?: ExecuteDeps; signal?: AbortSignal; onEvent?: (e: ExecuteEvent) => void } = {},
) {
  const events: ExecuteEvent[] = [];
  const result = await executeRun({
    plan,
    root,
    signal: options.signal ?? new AbortController().signal,
    emit: (event) => {
      events.push(event);
      options.onEvent?.(event);
    },
    deps: options.deps,
  });
  return { result, events };
}

async function journalRecords(relative: string | undefined): Promise<JournalRecord[]> {
  if (relative === undefined) throw new Error('no journal');
  const text = await readFile(join(tmp, relative), 'utf8');
  return text
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as JournalRecord);
}

function finishedEvents(events: ExecuteEvent[]) {
  return events.flatMap((e) => (e.type === 'tool_finished' ? [e.data] : []));
}

const failingOnce = (target: string, code = 'EPERM'): MoveOps => ({
  ...nodeMoveOps,
  unlink: async (path) => {
    if (path.endsWith(target)) throw Object.assign(new Error(`simulated ${code}`), { code });
    await nodeMoveOps.unlink(path);
  },
});

describe('executeRun — success', () => {
  it('organizes a nested folder end to end and removes only the emptied folders', async () => {
    await touch(tmp, 'top.txt');
    await touch(tmp, 'sub/deep/report.pdf');
    await touch(tmp, 'keep/.hidden-config', 'stays');
    await touch(tmp, 'keep/visible.txt');

    const { result } = await run(await approve());

    expect(result).toMatchObject({
      ok: true,
      status: 'completed',
      moved: 3,
      folders: 1,
      foldersRemoved: 2,
      memorySaved: true,
    });
    expect((await readdir(join(tmp, 'Files'))).sort()).toEqual([
      'report.pdf',
      'top.txt',
      'visible.txt',
    ]);
    expect((await readdir(tmp)).sort()).toEqual(['.cubby', 'Files', 'keep']);
    expect(await readFile(join(tmp, 'keep', '.hidden-config'), 'utf8')).toBe('stays');
  });

  it('preserves duplicate filenames from different folders', async () => {
    await touch(tmp, 'a/invoice.pdf', 'first');
    await touch(tmp, 'b/invoice.pdf', 'second');

    const { result } = await run(await approve());

    expect(result.moved).toBe(2);
    expect(await readFile(join(tmp, 'Files', 'invoice.pdf'), 'utf8')).toBe('first');
    expect(await readFile(join(tmp, 'Files', 'invoice (2).pdf'), 'utf8')).toBe('second');
  });

  it('leaves sensitive files exactly where they are without explicit authorization', async () => {
    await touch(tmp, 'note.txt');
    await touch(tmp, 'deep/nested/.env', 'SECRET=1');
    await touch(tmp, 'deep/credentials.json', '{}');

    const { result } = await run(await approve());

    expect(result.sensitiveHandled).toBe(0);
    expect(await readFile(join(tmp, 'deep', 'nested', '.env'), 'utf8')).toBe('SECRET=1');
    expect(await readFile(join(tmp, 'deep', 'credentials.json'), 'utf8')).toBe('{}');
  });

  it('moves a sensitive file only when the user approves it, and keeps it out of memory', async () => {
    await touch(tmp, 'note.txt');
    await touch(tmp, 'deep/.env', 'SECRET=1');
    const outcome = await propose({ folder: tmp, model: oneCategoryModel() });
    if (!outcome.ok) throw new Error('propose failed');
    const envId = outcome.stored.sensitiveFiles[0]!.id;
    const built = await buildExecutionPlan(
      outcome.stored,
      { sensitiveDecisions: { [envId]: { action: 'move', category: 'CONFIDENTIAL' } } },
      root,
    );
    if (!built.ok) throw new Error('plan failed');

    const { result } = await run(built.plan);

    expect(result.sensitiveHandled).toBe(1);
    expect(await readdir(join(tmp, 'CONFIDENTIAL'))).toEqual(['.env']);
    const memory = JSON.parse(await readFile(join(tmp, '.cubby', 'categories.json'), 'utf8'));
    for (const category of memory) expect(category.examples).not.toContain('.env');
  });

  it('applies renames and writes memory with the final names', async () => {
    await touch(tmp, 'x.pdf');
    const { result } = await run(
      await approve(
        { renames: { Receipts: 'Bills' } },
        cannedModel({ categories: [{ name: 'Receipts', files: ['f1'] }] }),
      ),
    );
    expect(result.ok).toBe(true);
    expect(await readdir(join(tmp, 'Bills'))).toEqual(['x.pdf']);
    const memory = JSON.parse(await readFile(join(tmp, '.cubby', 'categories.json'), 'utf8'));
    expect(memory).toEqual([{ name: 'Bills', examples: ['x.pdf'] }]);
  });

  it('counts files already in their category without moving them', async () => {
    await touch(tmp, 'Files/old.txt');
    await touch(tmp, 'new.txt');
    const { result, events } = await run(await approve());
    expect(result).toMatchObject({ moved: 1, alreadyInPlace: 1 });
    expect(events.filter((e) => e.type === 'tool_started')).toHaveLength(1);
  });

  it('journals every approved operation with its outcome', async () => {
    await touch(tmp, 'a/x.txt');
    const { result } = await run(await approve());
    const records = await journalRecords(result.journal);
    expect(records.map((r) => r.type)).toEqual([
      'run_started',
      'intent',
      'outcome',
      'intent',
      'outcome',
      'intent',
      'outcome',
      'memory',
      'run_finished',
    ]);
    expect(records.at(-1)).toMatchObject({ status: 'completed', moved: 1 });
    expect(await findAmbiguousRuns(root)).toEqual([]);
  });
});

describe('executeRun — partial completion', () => {
  it('never reports a destination-created/source-retained move as a success', async () => {
    await touch(tmp, 'a.txt');
    await touch(tmp, 'b.txt');
    await touch(tmp, 'c.txt');

    const { result, events } = await run(await approve(), {
      deps: { moveOps: failingOnce('b.txt') },
    });

    expect(result).toMatchObject({
      ok: false,
      status: 'partial',
      reason: 'partial-move',
      moved: 1,
      memorySaved: false,
      failure: { from: 'b.txt', to: 'Files/b.txt' },
    });
    expect(result.recovery).toEqual([
      expect.objectContaining({ from: 'b.txt', to: 'Files/b.txt' }),
    ]);
    const finished = finishedEvents(events);
    const partial = finished.find((f) => f.status === 'partial');
    expect(partial).toMatchObject({ ok: false, status: 'partial' });
    expect(finished.filter((f) => f.ok)).toHaveLength(2); // create + a.txt
    // Execution halted: c.txt was never touched.
    expect(await readFile(join(tmp, 'c.txt'), 'utf8')).toBe('c.txt');
    // Both copies of b.txt exist; nothing was overwritten or deleted.
    expect(await readFile(join(tmp, 'b.txt'), 'utf8')).toBe('b.txt');
    expect(await readFile(join(tmp, 'Files', 'b.txt'), 'utf8')).toBe('b.txt');
    await expect(access(join(tmp, '.cubby', 'categories.json'))).rejects.toThrow();
  });

  it('persists the partial outcome so the next proposal is blocked with recovery details', async () => {
    await touch(tmp, 'a.txt');
    const { result } = await run(await approve(), { deps: { moveOps: failingOnce('a.txt') } });

    const runs = await findAmbiguousRuns(root);
    expect(runs).toEqual([
      {
        journal: result.journal,
        items: [expect.objectContaining({ from: 'a.txt', to: 'Files/a.txt' })],
      },
    ]);
    const again = await propose({ folder: tmp, model: oneCategoryModel() });
    expect(again).toMatchObject({ ok: false, reason: 'recovery-needed' });
  });

  it('halts on a failed move and reports exactly what completed', async () => {
    await touch(tmp, 'a.txt');
    await touch(tmp, 'b.txt');
    const ops: MoveOps = {
      ...nodeMoveOps,
      link: async (source, destination) => {
        if (source.endsWith('b.txt'))
          throw Object.assign(new Error('simulated EIO'), { code: 'EIO' });
        await nodeMoveOps.link(source, destination);
      },
    };
    const { result } = await run(await approve(), { deps: { moveOps: ops } });
    expect(result).toMatchObject({ ok: false, status: 'failed', reason: 'tool-error', moved: 1 });
    expect(await readFile(join(tmp, 'b.txt'), 'utf8')).toBe('b.txt');
    expect(await findAmbiguousRuns(root)).toEqual([]);
  });

  it('halts without mutating when a source changed after approval', async () => {
    await touch(tmp, 'a.txt');
    const plan = await approve();
    await writeFile(join(tmp, 'a.txt'), 'edited after approval');
    const { result } = await run(plan);
    expect(result).toMatchObject({ ok: false, status: 'failed', moved: 0 });
    expect(await readFile(join(tmp, 'a.txt'), 'utf8')).toBe('edited after approval');
  });
});

describe('executeRun — cancellation', () => {
  it('halts after the current operation and records it accurately', async () => {
    for (const name of ['a.txt', 'b.txt', 'c.txt', 'd.txt']) await touch(tmp, name);
    const controller = new AbortController();
    let moves = 0;

    const { result } = await run(await approve(), {
      signal: controller.signal,
      onEvent: (e) => {
        if (e.type === 'tool_finished' && e.data.callId.startsWith('move') && ++moves === 2) {
          controller.abort();
        }
      },
    });

    expect(result).toMatchObject({ ok: false, status: 'cancelled', reason: 'cancelled', moved: 2 });
    expect((await readdir(join(tmp, 'Files'))).sort()).toEqual(['a.txt', 'b.txt']);
    const records = await journalRecords(result.journal);
    expect(records.filter((r) => r.type === 'outcome' && r.status === 'ok')).toHaveLength(3);
    expect(records.at(-1)).toMatchObject({ type: 'run_finished', status: 'cancelled', moved: 2 });
    await expect(access(join(tmp, '.cubby', 'categories.json'))).rejects.toThrow();
  });

  it('touches nothing when cancelled before it starts', async () => {
    await touch(tmp, 'a.txt');
    const plan = await approve();
    const before = await snapshotTree(tmp);
    const controller = new AbortController();
    controller.abort();
    const { result } = await run(plan, { signal: controller.signal });
    expect(result).toMatchObject({ status: 'cancelled', moved: 0 });
    expect(await snapshotTree(tmp)).toEqual(before);
  });
});

describe('executeRun — journal and memory failures', () => {
  it('moves nothing when the journal cannot be opened', async () => {
    await touch(tmp, 'a/b.txt');
    const plan = await approve();
    const before = await snapshotTree(tmp);
    const { result } = await run(plan, {
      deps: {
        openJournal: async () => {
          throw new Error('disk full');
        },
      },
    });
    expect(result).toMatchObject({
      ok: false,
      status: 'failed',
      reason: 'journal-unavailable',
      moved: 0,
    });
    expect(await snapshotTree(tmp)).toEqual(before);
  });

  it('a memory-write failure keeps the completed moves accurately reported', async () => {
    await touch(tmp, 'a.txt');
    await touch(tmp, 'sub/b.txt');
    const { result } = await run(await approve(), {
      deps: {
        writeMemory: async () => {
          throw new Error('read-only filesystem');
        },
      },
    });
    expect(result).toMatchObject({
      ok: true,
      status: 'completed',
      moved: 2,
      memorySaved: false,
    });
    expect(result.warning).toMatch(/read-only filesystem/);
    expect((await readdir(join(tmp, 'Files'))).sort()).toEqual(['a.txt', 'b.txt']);
    const records = await journalRecords(result.journal);
    expect(records).toContainEqual(expect.objectContaining({ type: 'memory', saved: false }));
  });

  it('halts when an operation intent cannot be journaled', async () => {
    await touch(tmp, 'a.txt');
    let writes = 0;
    const { result } = await run(await approve(), {
      deps: {
        openJournal: async () => ({
          runId: 'r',
          relativePath: '.cubby/journal/r.jsonl',
          write: async () => {
            if (++writes > 1) throw new Error('disk full');
          },
          close: async () => undefined,
        }),
      },
    });
    expect(result).toMatchObject({ status: 'failed', reason: 'journal-unavailable', moved: 0 });
    expect(await readFile(join(tmp, 'a.txt'), 'utf8')).toBe('a.txt');
  });
});
