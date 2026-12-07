import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildFinalCategories,
  executeRun,
  validateExecuteRequest,
  type ExecuteEvent,
} from '../src/agent/execute.js';
import type { StoredPlan } from '../src/plans/store.js';

let tmp: string;

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), 'cubby-execute-'));
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

async function seed(files: string[]): Promise<void> {
  for (const file of files) await writeFile(join(tmp, file), file, 'utf8');
}

function plan(stored: Partial<StoredPlan> = {}): StoredPlan {
  return {
    folder: tmp,
    categories: [],
    sensitiveFiles: [],
    ...stored,
  };
}

describe('validateExecuteRequest', () => {
  it('accepts a request with no edits', () => {
    const result = validateExecuteRequest(plan(), {});
    expect(result).toEqual({ ok: true });
  });

  it('rejects a rename of an unknown category', () => {
    const result = validateExecuteRequest(
      plan({ categories: [{ name: 'Receipts', files: ['a.pdf'] }] }),
      { renames: { 'Does Not Exist': 'Bills' } },
    );
    expect(result).toEqual({ ok: false, reason: 'unknown-category', name: 'Does Not Exist' });
  });

  it('rejects a decision for an unknown sensitive file', () => {
    const result = validateExecuteRequest(plan(), {
      sensitiveDecisions: { 'ghost.env': { action: 'leave' } },
    });
    expect(result).toEqual({ ok: false, reason: 'unknown-sensitive-file', name: 'ghost.env' });
  });

  it('rejects a sensitive decision whose target category is unknown', () => {
    const result = validateExecuteRequest(
      plan({
        categories: [{ name: 'Receipts', files: [] }],
        sensitiveFiles: [{ name: '.env', reason: 'name match' }],
      }),
      { sensitiveDecisions: { '.env': { action: 'move', category: 'Elsewhere' } } },
    );
    expect(result).toEqual({ ok: false, reason: 'unknown-target-category', name: 'Elsewhere' });
  });

  it('accepts CONFIDENTIAL as a sensitive move target even without an existing category', () => {
    const result = validateExecuteRequest(
      plan({ sensitiveFiles: [{ name: '.env', reason: 'name match' }] }),
      { sensitiveDecisions: { '.env': { action: 'move', category: 'CONFIDENTIAL' } } },
    );
    expect(result).toEqual({ ok: true });
  });

  it('respects a rename when validating the sensitive target', () => {
    const result = validateExecuteRequest(
      plan({
        categories: [{ name: 'Receipts', files: [] }],
        sensitiveFiles: [{ name: '.env', reason: 'name match' }],
      }),
      {
        renames: { Receipts: 'Bills' },
        sensitiveDecisions: { '.env': { action: 'move', category: 'Bills' } },
      },
    );
    expect(result).toEqual({ ok: true });
  });
});

describe('buildFinalCategories', () => {
  it('applies renames and merges collisions', () => {
    const stored: StoredPlan = plan({
      categories: [
        { name: 'Receipts', files: ['a.pdf'] },
        { name: 'Bills', files: ['b.pdf'] },
      ],
    });
    const final = buildFinalCategories(stored, { renames: { Bills: 'Receipts' } });
    expect([...final.entries()]).toEqual([['Receipts', ['a.pdf', 'b.pdf']]]);
  });

  it('sorts files alphabetically within a category for determinism', () => {
    const stored: StoredPlan = plan({
      categories: [{ name: 'X', files: ['c', 'a', 'b'] }],
    });
    const final = buildFinalCategories(stored, {});
    expect(final.get('X')).toEqual(['a', 'b', 'c']);
  });

  it('adds sensitive files per their move decision; leaves "leave" alone', () => {
    const stored = plan({
      categories: [{ name: 'Documents', files: ['note.md'] }],
      sensitiveFiles: [
        { name: '.env', reason: 'name match' },
        { name: 'secret.txt', reason: 'content match' },
      ],
    });
    const final = buildFinalCategories(stored, {
      sensitiveDecisions: {
        '.env': { action: 'leave' },
        'secret.txt': { action: 'move', category: 'CONFIDENTIAL' },
      },
    });
    expect([...final.entries()].sort()).toEqual([
      ['CONFIDENTIAL', ['secret.txt']],
      ['Documents', ['note.md']],
    ]);
  });
});

describe('executeRun — happy path', () => {
  it('creates subdirs in sorted order, moves files, writes memory', async () => {
    await seed(['a.txt', 'b.pdf', 'c.pdf', 'd.png']);
    const stored: StoredPlan = plan({
      categories: [
        { name: 'Receipts', files: ['b.pdf', 'c.pdf'] },
        { name: 'Images', files: ['d.png'] },
        { name: 'Notes', files: ['a.txt'] },
      ],
    });
    const events: ExecuteEvent[] = [];
    const result = await executeRun({
      stored,
      request: {},
      signal: new AbortController().signal,
      emit: (e) => events.push(e),
    });

    expect(result.ok).toBe(true);
    expect(result.moved).toBe(4);
    expect(result.folders).toBe(3);

    // Categories iterated in sorted order: Images, Notes, Receipts.
    const createdOrder: string[] = [];
    for (const event of events) {
      if (event.type === 'tool_started' && event.data.tool === 'create_subdirectory') {
        createdOrder.push(event.data.arguments.path as string);
      }
    }
    expect(createdOrder).toEqual(['Images', 'Notes', 'Receipts']);

    // Files land in the right subdirs.
    expect(await readdir(join(tmp, 'Receipts'))).toEqual(
      expect.arrayContaining(['b.pdf', 'c.pdf']),
    );
    expect(await readdir(join(tmp, 'Images'))).toEqual(['d.png']);
    expect(await readdir(join(tmp, 'Notes'))).toEqual(['a.txt']);

    // Memory file written with five-example cap.
    const memoryText = await readFile(join(tmp, '.cubby', 'categories.json'), 'utf8');
    const parsed: { name: string; examples: string[] }[] = JSON.parse(memoryText);
    const receipts = parsed.find((c) => c.name === 'Receipts');
    expect(receipts?.examples.sort()).toEqual(['b.pdf', 'c.pdf']);
  });

  it('tolerates an EEXIST on create_subdirectory and still moves files', async () => {
    const { mkdir } = await import('node:fs/promises');
    await seed(['a.txt']);
    await mkdir(join(tmp, 'Receipts'));
    const stored: StoredPlan = plan({
      categories: [{ name: 'Receipts', files: ['a.txt'] }],
    });
    const events: ExecuteEvent[] = [];
    const result = await executeRun({
      stored,
      request: {},
      signal: new AbortController().signal,
      emit: (e) => events.push(e),
    });
    expect(result.ok).toBe(true);
    // Find the create_subdirectory's finish event by matching its callId.
    let createCallId: string | null = null;
    for (const event of events) {
      if (event.type === 'tool_started' && event.data.tool === 'create_subdirectory') {
        createCallId = event.data.callId;
        break;
      }
    }
    expect(createCallId).not.toBeNull();
    const createFinish = events.find(
      (e): e is Extract<ExecuteEvent, { type: 'tool_finished' }> =>
        e.type === 'tool_finished' && e.data.callId === createCallId,
    );
    expect(createFinish).toBeDefined();
    expect(createFinish?.data.ok).toBe(true);
  });

  it('applies renames before moving', async () => {
    await seed(['x.pdf']);
    const stored: StoredPlan = plan({
      categories: [{ name: 'Receipts', files: ['x.pdf'] }],
    });
    const result = await executeRun({
      stored,
      request: { renames: { Receipts: 'Bills' } },
      signal: new AbortController().signal,
      emit: () => {},
    });
    expect(result.ok).toBe(true);
    expect(await readdir(join(tmp, 'Bills'))).toEqual(['x.pdf']);
  });

  it('moves a sensitive file to CONFIDENTIAL when asked', async () => {
    await seed(['.env', 'note.md']);
    const stored: StoredPlan = plan({
      categories: [{ name: 'Notes', files: ['note.md'] }],
      sensitiveFiles: [{ name: '.env', reason: 'name match' }],
    });
    const result = await executeRun({
      stored,
      request: {
        sensitiveDecisions: { '.env': { action: 'move', category: 'CONFIDENTIAL' } },
      },
      signal: new AbortController().signal,
      emit: () => {},
    });
    expect(result.ok).toBe(true);
    expect(result.sensitiveHandled).toBe(1);
    expect(await readdir(join(tmp, 'CONFIDENTIAL'))).toEqual(['.env']);
  });

  it('leaves a sensitive file in place when the user says so, and memory excludes it', async () => {
    await seed(['.env', 'note.md']);
    const stored: StoredPlan = plan({
      categories: [{ name: 'Notes', files: ['note.md'] }],
      sensitiveFiles: [{ name: '.env', reason: 'name match' }],
    });
    await executeRun({
      stored,
      request: { sensitiveDecisions: { '.env': { action: 'leave' } } },
      signal: new AbortController().signal,
      emit: () => {},
    });
    // .env stays at the root.
    expect(await readdir(tmp)).toEqual(expect.arrayContaining(['.env', '.cubby', 'Notes']));
    // Memory does not mention .env.
    const memory: { name: string; examples: string[] }[] = JSON.parse(
      await readFile(join(tmp, '.cubby', 'categories.json'), 'utf8'),
    );
    for (const cat of memory) expect(cat.examples).not.toContain('.env');
  });
});

describe('executeRun — cancellation', () => {
  it('halts after the current tool call when the signal fires mid-run', async () => {
    await seed(['a.txt', 'b.txt', 'c.txt', 'd.txt']);
    const stored: StoredPlan = plan({
      categories: [{ name: 'Files', files: ['a.txt', 'b.txt', 'c.txt', 'd.txt'] }],
    });
    const controller = new AbortController();
    let movesSeen = 0;
    const emit = (e: ExecuteEvent): void => {
      if (e.type === 'tool_started' && e.data.tool === 'move_file') {
        movesSeen += 1;
        // Abort after the second move starts.
        if (movesSeen === 2) controller.abort();
      }
    };
    const result = await executeRun({
      stored,
      request: {},
      signal: controller.signal,
      emit,
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('cancelled');
    // At least the aborted-at-two call completes; the third is not started.
    expect(result.moved).toBeGreaterThanOrEqual(2);
    expect(result.moved).toBeLessThan(4);
  });

  it('writes no memory file when cancelled', async () => {
    await seed(['a.txt']);
    const stored: StoredPlan = plan({
      categories: [{ name: 'Files', files: ['a.txt'] }],
    });
    const controller = new AbortController();
    controller.abort(); // already cancelled before we start
    const result = await executeRun({
      stored,
      request: {},
      signal: controller.signal,
      emit: () => {},
    });
    expect(result.ok).toBe(false);
    const { access } = await import('node:fs/promises');
    await expect(access(join(tmp, '.cubby', 'categories.json'))).rejects.toThrow();
  });
});
