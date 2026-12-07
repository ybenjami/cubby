import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareRoot, type ScopeRoot } from '../src/fs/scope.js';
import { removeEmptyDirectories } from '../src/fs/empty.js';

let tmp: string;
let root: ScopeRoot;

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), 'cubby-empty-'));
  root = await prepareRoot(tmp);
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

it('removes a lone empty directory', async () => {
  await mkdir(join(tmp, 'empty'));
  const result = await removeEmptyDirectories(root);
  expect(result.removed).toEqual(['empty']);
  const listing = await readdir(tmp);
  expect(listing).not.toContain('empty');
});

it('removes nested empties bottom-up', async () => {
  await mkdir(join(tmp, 'a', 'b', 'c'), { recursive: true });
  const removed: string[] = [];
  const result = await removeEmptyDirectories(root, (p) => removed.push(p));
  // Deepest first: c then b then a
  expect(removed).toEqual(['a/b/c', 'a/b', 'a']);
  expect(result.removed).toEqual(['a/b/c', 'a/b', 'a']);
  const listing = await readdir(tmp);
  expect(listing).toEqual([]);
});

it('leaves a directory that still has a file', async () => {
  await mkdir(join(tmp, 'full'));
  await writeFile(join(tmp, 'full', 'keep.txt'), 'x', 'utf8');
  const result = await removeEmptyDirectories(root);
  expect(result.removed).toEqual([]);
  expect(result.skippedNonEmpty).toEqual(['full']);
  const listing = await readdir(tmp);
  expect(listing).toContain('full');
});

it('never recurses into .cubby/, even when it is empty', async () => {
  await mkdir(join(tmp, '.cubby'));
  const result = await removeEmptyDirectories(root);
  expect(result.removed).toEqual([]);
  const listing = await readdir(tmp);
  expect(listing).toContain('.cubby');
});

it('leaves other top-level dot-directories alone', async () => {
  await mkdir(join(tmp, '.git'));
  const result = await removeEmptyDirectories(root);
  expect(result.removed).toEqual([]);
  const listing = await readdir(tmp);
  expect(listing).toContain('.git');
});

it('does not try to remove a symlinked directory', async () => {
  const target = join(tmp, 'target');
  await mkdir(target);
  await symlink(target, join(tmp, 'link-to-target'));
  const result = await removeEmptyDirectories(root);
  // target is removed (empty). The symlink is not treated as a directory.
  expect(result.removed).toEqual(['target']);
  const listing = await readdir(tmp);
  expect(listing).toContain('link-to-target');
});

it('never removes the root itself', async () => {
  // Totally empty root — should still exist afterwards.
  const result = await removeEmptyDirectories(root);
  expect(result.removed).toEqual([]);
  const listing = await readdir(tmp);
  expect(listing).toEqual([]);
});
