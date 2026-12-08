import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { lstat, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { prepareRoot, type ScopeRoot } from '../src/fs/scope.js';
import { readMemory, writeMemory } from '../src/agent/memory.js';
import { makeTempDir } from './support.js';

let tmp: string;
let root: ScopeRoot;

beforeEach(async () => {
  tmp = await makeTempDir('cubby-memory-');
  root = await prepareRoot(tmp);
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

describe('memory — round trip', () => {
  it('returns null when the memory file is absent', async () => {
    expect(await readMemory(root)).toBeNull();
  });

  it('round-trips a few categories through write and read', async () => {
    const input = [
      { name: 'Receipts', examples: ['a.pdf', 'b.pdf'] },
      { name: 'Screenshots', examples: ['one.png', 'two.png', 'three.png'] },
    ];
    await writeMemory(root, input);
    expect(await readMemory(root)).toEqual(input);
  });

  it('creates the .cubby directory if it does not exist', async () => {
    await writeMemory(root, [{ name: 'Only', examples: [] }]);
    expect((await lstat(join(tmp, '.cubby'))).isDirectory()).toBe(true);
  });

  it('trims examples to at most 5 on write', async () => {
    await writeMemory(root, [{ name: 'Many', examples: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] }]);
    expect(await readMemory(root)).toEqual([{ name: 'Many', examples: ['a', 'b', 'c', 'd', 'e'] }]);
  });

  it('leaves no temp file behind', async () => {
    await writeMemory(root, [{ name: 'Only', examples: [] }]);
    expect(await readdir(join(tmp, '.cubby'))).toEqual(['categories.json']);
  });
});

describe('memory — untrusted content', () => {
  it('treats a malformed memory file as absent', async () => {
    await mkdir(join(tmp, '.cubby'));
    await writeFile(join(tmp, '.cubby', 'categories.json'), '{not json', 'utf8');
    expect(await readMemory(root)).toBeNull();
  });

  it('drops entries without a name, without examples, or with an unsafe name', async () => {
    await mkdir(join(tmp, '.cubby'));
    await writeFile(
      join(tmp, '.cubby', 'categories.json'),
      JSON.stringify([
        { name: 'Good', examples: ['x.pdf'] },
        { name: 'No examples here' },
        { examples: ['y.pdf'] },
        { name: '', examples: [] },
        { name: '../../escape', examples: [] },
        { name: '.cubby', examples: [] },
      ]),
      'utf8',
    );
    expect(await readMemory(root)).toEqual([{ name: 'Good', examples: ['x.pdf'] }]);
  });
});

describe('memory — symlink attacks', () => {
  let outside: string;

  beforeEach(async () => {
    outside = await makeTempDir('cubby-outside-');
  });

  afterEach(async () => {
    await rm(outside, { recursive: true, force: true });
  });

  it('does not read through a symlinked .cubby directory', async () => {
    await writeFile(
      join(outside, 'categories.json'),
      JSON.stringify([{ name: 'Leak', examples: [] }]),
    );
    await symlink(outside, join(tmp, '.cubby'));
    expect(await readMemory(root)).toBeNull();
  });

  it('refuses to write through a symlinked .cubby directory', async () => {
    await symlink(outside, join(tmp, '.cubby'));
    await expect(writeMemory(root, [{ name: 'X', examples: [] }])).rejects.toThrow();
    expect(await readdir(outside)).toEqual([]);
  });

  it('does not read through a symlinked categories.json', async () => {
    await writeFile(join(outside, 'target.json'), JSON.stringify([{ name: 'Leak', examples: [] }]));
    await mkdir(join(tmp, '.cubby'));
    await symlink(join(outside, 'target.json'), join(tmp, '.cubby', 'categories.json'));
    expect(await readMemory(root)).toBeNull();
  });

  it('refuses to write through a symlinked categories.json and leaves its target alone', async () => {
    await writeFile(join(outside, 'target.json'), 'untouched');
    await mkdir(join(tmp, '.cubby'));
    await symlink(join(outside, 'target.json'), join(tmp, '.cubby', 'categories.json'));

    await expect(writeMemory(root, [{ name: 'Evil', examples: [] }])).rejects.toThrow(
      /symbolic link/,
    );

    expect(await readFile(join(outside, 'target.json'), 'utf8')).toBe('untouched');
    expect(await readdir(join(tmp, '.cubby'))).toEqual(['categories.json']);
  });
});
