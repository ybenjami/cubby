import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { prepareRoot, type ScopeRoot } from '../src/fs/scope.js';
import { scanInventory } from '../src/fs/inventory.js';
import { makeTempDir, snapshotTree, touch } from './support.js';

let tmp: string;
let root: ScopeRoot;

beforeEach(async () => {
  tmp = await makeTempDir('cubby-inventory-');
  root = await prepareRoot(tmp);
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

describe('scanInventory', () => {
  it('lists nested files with their original paths and stable ids, sorted by path', async () => {
    await touch(tmp, 'b.txt');
    await touch(tmp, 'a/z.txt');
    await touch(tmp, 'a/deep/y.txt');

    const inventory = await scanInventory(root);

    expect(inventory.files.map((f) => [f.id, f.path, f.name])).toEqual([
      ['f1', 'a/deep/y.txt', 'y.txt'],
      ['f2', 'a/z.txt', 'z.txt'],
      ['f3', 'b.txt', 'b.txt'],
    ]);
    expect([...inventory.directories].sort()).toEqual(['a', 'a/deep']);
  });

  it('is read-only', async () => {
    await touch(tmp, 'a/b/c.txt');
    await touch(tmp, 'top.txt');
    const before = await snapshotTree(tmp);

    await scanInventory(root);

    expect(await snapshotTree(tmp)).toEqual(before);
  });

  it('produces the same ids on a second scan of the same tree', async () => {
    await touch(tmp, 'x/1.txt');
    await touch(tmp, 'y/1.txt');
    const first = await scanInventory(root);
    const second = await scanInventory(root);
    expect(second.files.map((f) => [f.id, f.path])).toEqual(first.files.map((f) => [f.id, f.path]));
  });

  it('keeps duplicate filenames in different folders as distinct files', async () => {
    await touch(tmp, 'one/invoice.pdf', 'first');
    await touch(tmp, 'two/invoice.pdf', 'second');
    const inventory = await scanInventory(root);
    expect(inventory.files.map((f) => f.path)).toEqual(['one/invoice.pdf', 'two/invoice.pdf']);
  });

  it('skips hidden directories at any depth, including .cubby and .git', async () => {
    await touch(tmp, '.cubby/categories.json');
    await touch(tmp, '.git/HEAD');
    await touch(tmp, 'sub/.cache/blob');
    await touch(tmp, 'sub/kept.txt');

    const inventory = await scanInventory(root);

    expect(inventory.files.map((f) => f.path)).toEqual(['sub/kept.txt']);
    expect(inventory.skipped).toEqual(
      expect.arrayContaining([
        { path: '.cubby', reason: 'reserved' },
        { path: '.git', reason: 'reserved' },
        { path: 'sub/.cache', reason: 'hidden-directory' },
      ]),
    );
  });

  it('flags dot-files as hidden instead of dropping them, so sensitive ones can be surfaced', async () => {
    await touch(tmp, 'sub/.env');
    const inventory = await scanInventory(root);
    expect(inventory.files).toEqual([expect.objectContaining({ path: 'sub/.env', hidden: true })]);
  });

  it('skips OS system files', async () => {
    await touch(tmp, '.DS_Store');
    await touch(tmp, 'sub/Thumbs.db');
    const inventory = await scanInventory(root);
    expect(inventory.files).toEqual([]);
    expect(inventory.skipped.map((s) => s.reason)).toEqual(['system-file', 'system-file']);
  });

  it('leaves a nested repository working tree alone entirely', async () => {
    await touch(tmp, 'project/.git/HEAD');
    await touch(tmp, 'project/src/index.ts');
    await touch(tmp, 'loose.txt');

    const inventory = await scanInventory(root);

    expect(inventory.files.map((f) => f.path)).toEqual(['loose.txt']);
    expect(inventory.directories).not.toContain('project');
    expect(inventory.skipped).toContainEqual({ path: 'project', reason: 'repository' });
  });

  it('never follows symlinks to files or directories', async () => {
    const outside = await makeTempDir('cubby-outside-');
    try {
      await touch(outside, 'secret.txt');
      await symlink(outside, join(tmp, 'linked-dir'));
      await symlink(join(outside, 'secret.txt'), join(tmp, 'linked-file.txt'));
      await mkdir(join(tmp, 'empty'));

      const inventory = await scanInventory(root);

      expect(inventory.files).toEqual([]);
      expect(inventory.skipped).toEqual(
        expect.arrayContaining([
          { path: 'linked-dir', reason: 'symlink' },
          { path: 'linked-file.txt', reason: 'symlink' },
        ]),
      );
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
});
