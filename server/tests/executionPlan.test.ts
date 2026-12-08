import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { prepareRoot, type ScopeRoot } from '../src/fs/scope.js';
import {
  buildExecutionPlan,
  buildFinalCategories,
  uniqueName,
  validateExecuteRequest,
  type ExecuteRequest,
} from '../src/agent/executionPlan.js';
import { propose } from '../src/agent/propose.js';
import type { StoredPlan } from '../src/plans/store.js';
import { cannedModel, makeTempDir, oneCategoryModel, snapshotTree, touch } from './support.js';

let tmp: string;
let root: ScopeRoot;

beforeEach(async () => {
  tmp = await makeTempDir('cubby-exec-plan-');
  root = await prepareRoot(tmp);
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

function stored(partial: Partial<StoredPlan> = {}): StoredPlan {
  return {
    folder: tmp,
    files: [],
    categories: [],
    sensitiveFiles: [],
    directories: [],
    ...partial,
  };
}

async function proposed(model = oneCategoryModel()): Promise<StoredPlan> {
  const outcome = await propose({ folder: tmp, model });
  if (!outcome.ok) throw new Error(`propose failed: ${outcome.reason}`);
  return outcome.stored;
}

async function plan(request: ExecuteRequest = {}, model = oneCategoryModel()) {
  const built = await buildExecutionPlan(await proposed(model), request, root);
  if (!built.ok) throw new Error(`plan failed: ${built.reason}`);
  return built.plan;
}

describe('validateExecuteRequest', () => {
  const withCategory = stored({
    categories: [{ name: 'Receipts', fileIds: ['f1'] }],
    sensitiveFiles: [{ id: 'f2', reason: 'name match' }],
  });

  it('accepts a request with no edits', () => {
    expect(validateExecuteRequest(withCategory, {})).toEqual({ ok: true });
  });

  it('rejects a rename of an unknown category', () => {
    expect(validateExecuteRequest(withCategory, { renames: { Nope: 'Bills' } })).toEqual({
      ok: false,
      reason: 'unknown-category',
      name: 'Nope',
    });
  });

  for (const evil of ['../escape', '.cubby', 'a/b', '..', '', 'CON', '.git']) {
    it(`rejects the malicious rename target ${JSON.stringify(evil)}`, () => {
      const result = validateExecuteRequest(withCategory, { renames: { Receipts: evil } });
      expect(result).toMatchObject({ ok: false, reason: 'invalid-category-name' });
    });
  }

  it('rejects a decision for an unknown sensitive file', () => {
    expect(
      validateExecuteRequest(withCategory, { sensitiveDecisions: { f9: { action: 'leave' } } }),
    ).toEqual({ ok: false, reason: 'unknown-sensitive-file', name: 'f9' });
  });

  it('rejects a decision with an unknown action', () => {
    const request = {
      sensitiveDecisions: { f2: { action: 'delete' } },
    } as unknown as ExecuteRequest;
    expect(validateExecuteRequest(withCategory, request)).toMatchObject({
      reason: 'invalid-decision',
    });
  });

  it('rejects a sensitive move to a category that is not in the plan', () => {
    expect(
      validateExecuteRequest(withCategory, {
        sensitiveDecisions: { f2: { action: 'move', category: '../../tmp' } },
      }),
    ).toMatchObject({ ok: false, reason: 'unknown-target-category' });
  });

  it('accepts CONFIDENTIAL and renamed categories as sensitive targets', () => {
    expect(
      validateExecuteRequest(withCategory, {
        sensitiveDecisions: { f2: { action: 'move', category: 'CONFIDENTIAL' } },
      }),
    ).toEqual({ ok: true });
    expect(
      validateExecuteRequest(withCategory, {
        renames: { Receipts: 'Bills' },
        sensitiveDecisions: { f2: { action: 'move', category: 'Bills' } },
      }),
    ).toEqual({ ok: true });
  });
});

describe('buildFinalCategories', () => {
  it('applies renames, merges exact and case-only collisions, and adds sensitive moves', () => {
    const final = buildFinalCategories(
      stored({
        categories: [
          { name: 'Receipts', fileIds: ['f1'] },
          { name: 'Bills', fileIds: ['f2'] },
          { name: 'receipts', fileIds: ['f3'] },
        ],
        sensitiveFiles: [
          { id: 'f4', reason: 'name match' },
          { id: 'f5', reason: 'name match' },
        ],
      }),
      {
        renames: { Bills: 'Receipts' },
        sensitiveDecisions: {
          f4: { action: 'move', category: 'CONFIDENTIAL' },
          f5: { action: 'leave' },
        },
      },
    );
    expect(final).toEqual([
      { name: 'CONFIDENTIAL', fileIds: ['f4'] },
      { name: 'Receipts', fileIds: ['f1', 'f2', 'f3'] },
    ]);
  });
});

describe('uniqueName', () => {
  it('appends (2), (3), … before the extension, case-insensitively', () => {
    expect(uniqueName('a.pdf', new Set())).toBe('a.pdf');
    expect(uniqueName('a.pdf', new Set(['a.pdf']))).toBe('a (2).pdf');
    expect(uniqueName('A.PDF', new Set(['a.pdf', 'a (2).pdf']))).toBe('A (3).PDF');
  });
});

describe('buildExecutionPlan', () => {
  it('moves nested files straight to their category without an intermediate flatten', async () => {
    await touch(tmp, 'sub/deep/report.pdf');
    await touch(tmp, 'top.txt');
    const result = await plan();
    expect(
      result.operations.map((op) => [
        op.kind,
        'from' in op ? op.from : op.path,
        'to' in op ? op.to : '',
      ]),
    ).toEqual([
      ['create_subdirectory', 'Files', ''],
      ['move_file', 'sub/deep/report.pdf', 'Files/report.pdf'],
      ['move_file', 'top.txt', 'Files/top.txt'],
    ]);
  });

  it('gives duplicate filenames distinct, deterministic destinations', async () => {
    await touch(tmp, 'a/invoice.pdf', '1');
    await touch(tmp, 'b/invoice.pdf', '2');
    await touch(tmp, 'c/INVOICE.pdf', '3');
    const destinations = (await plan()).operations.flatMap((op) =>
      op.kind === 'move_file' ? [op.to] : [],
    );
    expect(destinations).toEqual([
      'Files/invoice.pdf',
      'Files/invoice (2).pdf',
      'Files/INVOICE (3).pdf',
    ]);
  });

  it('never targets a name already present in an existing category folder', async () => {
    await touch(tmp, 'Files/report.pdf', 'already filed');
    await touch(tmp, 'new/report.pdf', 'new');
    const result = await plan();
    const moves = result.operations.filter((op) => op.kind === 'move_file');
    expect(moves).toEqual([
      expect.objectContaining({ from: 'new/report.pdf', to: 'Files/report (2).pdf' }),
    ]);
    expect(result.inPlace).toEqual([
      { path: 'Files/report.pdf', category: 'Files', sensitive: false },
    ]);
    expect(result.operations.some((op) => op.kind === 'create_subdirectory')).toBe(false);
  });

  it('authorizes cleanup only for walked folders that held moved files, deepest first', async () => {
    await touch(tmp, 'a/b/c/x.txt');
    await touch(tmp, 'a/keep/y.txt');
    await mkdir(join(tmp, 'untouched-empty'));
    const result = await plan();
    expect(result.cleanup.map((op) => op.path)).toEqual(['a/b/c', 'a/keep', 'a/b', 'a']);
  });

  it('does not authorize removing the category folder itself', async () => {
    await touch(tmp, 'Files/sub/x.txt');
    const result = await plan();
    expect(result.cleanup.map((op) => op.path)).toEqual(['Files/sub']);
  });

  it('leaves sensitive files out unless the user moves them', async () => {
    await touch(tmp, 'note.txt');
    await touch(tmp, 'sub/.env', 'X=1');
    const left = await plan();
    expect(left.operations.some((op) => op.kind === 'move_file' && op.from === 'sub/.env')).toBe(
      false,
    );
  });

  it('is read-only', async () => {
    await touch(tmp, 'sub/a.txt');
    const storedPlan = await proposed();
    const before = await snapshotTree(tmp);
    await buildExecutionPlan(storedPlan, {}, root);
    expect(await snapshotTree(tmp)).toEqual(before);
  });

  it('refuses a plan whose source changed after the proposal', async () => {
    await touch(tmp, 'sub/a.txt', 'v1');
    const storedPlan = await proposed();
    await writeFile(join(tmp, 'sub', 'a.txt'), 'version two');
    const built = await buildExecutionPlan(storedPlan, {}, root);
    expect(built).toMatchObject({ ok: false, reason: 'stale-plan', name: 'sub/a.txt' });
  });

  it('refuses a plan whose source was replaced by a symlink', async () => {
    await touch(tmp, 'a.txt');
    const storedPlan = await proposed();
    await rm(join(tmp, 'a.txt'));
    await symlink('/etc/hosts', join(tmp, 'a.txt'));
    const built = await buildExecutionPlan(storedPlan, {}, root);
    expect(built).toMatchObject({ ok: false, reason: 'stale-plan' });
  });

  it('refuses when the category path is a file', async () => {
    await touch(tmp, 'a.txt');
    await touch(tmp, 'Files', 'i am a file');
    const built = await buildExecutionPlan(await proposed(), {}, root);
    expect(built).toMatchObject({ ok: false, reason: 'category-path-blocked', name: 'Files' });
  });

  it('refuses when the category folder is a symlink out of the root', async () => {
    const outside = await makeTempDir('cubby-outside-');
    try {
      await touch(tmp, 'a.txt');
      const storedPlan = await proposed(
        cannedModel({ categories: [{ name: 'Docs', files: ['f1'] }] }),
      );
      await symlink(outside, join(tmp, 'Docs'));
      const built = await buildExecutionPlan(storedPlan, {}, root);
      expect(built).toMatchObject({ ok: false, reason: 'category-path-blocked', name: 'Docs' });
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('rejects a malicious rename before looking at the filesystem', async () => {
    await touch(tmp, 'a.txt');
    const built = await buildExecutionPlan(
      await proposed(),
      { renames: { Files: '../../escape' } },
      root,
    );
    expect(built).toMatchObject({ ok: false, reason: 'invalid-category-name' });
  });

  it('ignores ids that are not in the plan', async () => {
    const built = await buildExecutionPlan(
      stored({ categories: [{ name: 'Files', fileIds: ['ghost'] }] }),
      {},
      root,
    );
    expect(built).toMatchObject({
      ok: true,
      plan: { operations: [{ kind: 'create_subdirectory' }] },
    });
  });
});

describe('buildExecutionPlan — prototype-named categories', () => {
  it('treats categories named like Object.prototype members as ordinary names', async () => {
    await touch(tmp, 'a.txt');
    await touch(tmp, 'b.txt');
    const storedPlan = await proposed(
      cannedModel({
        categories: [
          { name: 'constructor', files: ['f1'] },
          { name: 'toString', files: ['f2'] },
        ],
      }),
    );
    const built = await buildExecutionPlan(storedPlan, {}, root);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.plan.categories).toEqual(['constructor', 'toString']);
  });
});
