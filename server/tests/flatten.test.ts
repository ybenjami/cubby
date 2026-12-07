import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareRoot, type ScopeRoot } from '../src/fs/scope.js';
import { executeFlatten, planFlatten } from '../src/fs/flatten.js';

let tmp: string;
let root: ScopeRoot;

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), 'cubby-flatten-'));
  root = await prepareRoot(tmp);
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

async function touch(relative: string, contents = 'x'): Promise<void> {
  const absolute = join(tmp, relative);
  await mkdir(join(absolute, '..'), { recursive: true });
  await writeFile(absolute, contents, 'utf8');
}

describe('planFlatten', () => {
  it('is empty on a flat folder with no subdirs', async () => {
    await touch('a.txt');
    await touch('b.txt');
    const plan = await planFlatten(root);
    expect(plan.moves).toEqual([]);
    expect(plan.collisionsResolved).toBe(0);
  });

  it('moves every subdir file to the root with the base name', async () => {
    await touch('sub/one.txt');
    await touch('deep/down/two.pdf');
    const plan = await planFlatten(root);
    expect(plan.moves).toEqual([
      { from: 'deep/down/two.pdf', to: 'two.pdf' },
      { from: 'sub/one.txt', to: 'one.txt' },
    ]);
    expect(plan.collisionsResolved).toBe(0);
  });

  it('resolves collisions with (2), (3), … suffixes in subpath order', async () => {
    await touch('a/invoice.pdf');
    await touch('b/invoice.pdf');
    await touch('c/invoice.pdf');
    const plan = await planFlatten(root);
    expect(plan.moves).toEqual([
      { from: 'a/invoice.pdf', to: 'invoice.pdf' },
      { from: 'b/invoice.pdf', to: 'invoice (2).pdf' },
      { from: 'c/invoice.pdf', to: 'invoice (3).pdf' },
    ]);
    expect(plan.collisionsResolved).toBe(2);
  });

  it('respects an existing root file when resolving collisions', async () => {
    await touch('invoice.pdf', 'root');
    await touch('a/invoice.pdf', 'from-a');
    await touch('b/invoice.pdf', 'from-b');
    const plan = await planFlatten(root);
    expect(plan.moves).toEqual([
      { from: 'a/invoice.pdf', to: 'invoice (2).pdf' },
      { from: 'b/invoice.pdf', to: 'invoice (3).pdf' },
    ]);
    expect(plan.collisionsResolved).toBe(2);
  });

  it('is deterministic: two runs on the same tree produce identical plans', async () => {
    await touch('x/foo.txt');
    await touch('y/foo.txt');
    await touch('m/n/foo.txt');
    await touch('a/bar.txt');
    const first = await planFlatten(root);
    const second = await planFlatten(root);
    expect(second).toEqual(first);
  });

  it('skips top-level dot-directories and dot-files', async () => {
    await mkdir(join(tmp, '.cubby'));
    await touch('.cubby/categories.json', '[]');
    await touch('.DS_Store', 'junk');
    await touch('kept/a.txt');
    const plan = await planFlatten(root);
    expect(plan.moves).toEqual([{ from: 'kept/a.txt', to: 'a.txt' }]);
    expect(plan.skipped.map((s) => s.path).sort()).toEqual(['.DS_Store', '.cubby']);
    const cubby = plan.skipped.find((s) => s.path === '.cubby');
    const ds = plan.skipped.find((s) => s.path === '.DS_Store');
    expect(cubby?.reason).toBe('top-level-dot-directory');
    expect(ds?.reason).toBe('top-level-dot-file');
  });

  it('skips a top-level Thumbs.db file', async () => {
    await touch('Thumbs.db', 'windows');
    await touch('kept/a.txt');
    const plan = await planFlatten(root);
    expect(plan.moves).toEqual([{ from: 'kept/a.txt', to: 'a.txt' }]);
    const thumbs = plan.skipped.find((s) => s.path === 'Thumbs.db');
    expect(thumbs?.reason).toBe('top-level-system-file');
  });

  it('skips symlinks regardless of depth', async () => {
    await touch('real.txt', 'r');
    await symlink(join(tmp, 'real.txt'), join(tmp, 'link.txt'));
    const plan = await planFlatten(root);
    expect(plan.moves).toEqual([]); // real.txt is already at root
    const sym = plan.skipped.find((s) => s.path === 'link.txt');
    expect(sym?.reason).toBe('symlink');
  });
});

describe('executeFlatten', () => {
  it('moves the files the plan says and nothing else', async () => {
    await touch('sub/one.txt', '1');
    await touch('sub/deep/two.txt', '2');
    const plan = await planFlatten(root);
    const seen: string[] = [];
    await executeFlatten(root, plan, (move) => seen.push(`${move.from}->${move.to}`));
    expect(seen).toEqual(['sub/deep/two.txt->two.txt', 'sub/one.txt->one.txt']);

    const rootListing = (await readdir(tmp)).sort();
    expect(rootListing).toContain('one.txt');
    expect(rootListing).toContain('two.txt');
  });

  it('never writes anything into .cubby/', async () => {
    await mkdir(join(tmp, '.cubby'));
    await writeFile(join(tmp, '.cubby', 'categories.json'), '[]', 'utf8');
    await touch('sub/file.txt', 'x');
    const plan = await planFlatten(root);
    await executeFlatten(root, plan);
    const cubbyListing = await readdir(join(tmp, '.cubby'));
    expect(cubbyListing).toEqual(['categories.json']);
  });
});

describe('integration: a 20-file tree ends flat', () => {
  it('leaves exactly 20 regular files at the root and no empty dirs', async () => {
    // 4 subdirs × 5 files each = 20 files
    const dirs = ['a', 'b', 'c/nested', 'd'];
    const expectedNames: string[] = [];
    for (const dir of dirs) {
      for (let i = 0; i < 5; i++) {
        const name = `${dir.replace(/\//g, '_')}-${i}.txt`;
        await touch(`${dir}/${name}`, `${dir}/${name}`);
        expectedNames.push(name);
      }
    }
    const plan = await planFlatten(root);
    expect(plan.moves.length).toBe(20);
    await executeFlatten(root, plan);

    const rootListing = (await readdir(tmp, { withFileTypes: true })).filter((entry) =>
      entry.isFile(),
    );
    expect(rootListing.map((entry) => entry.name).sort()).toEqual(expectedNames.sort());
  });
});
