import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareRoot, type ScopeRoot } from '../src/fs/scope.js';
import { readMemory, writeMemory } from '../src/agent/memory.js';

let tmp: string;
let root: ScopeRoot;

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), 'cubby-memory-'));
  root = await prepareRoot(tmp);
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

it('returns null when the memory file is absent', async () => {
  const result = await readMemory(root);
  expect(result).toBeNull();
});

it('round-trips a few categories through write and read', async () => {
  const input = [
    { name: 'Receipts', examples: ['a.pdf', 'b.pdf'] },
    { name: 'Screenshots', examples: ['one.png', 'two.png', 'three.png'] },
  ];
  await writeMemory(root, input);
  const parsed = await readMemory(root);
  expect(parsed).toEqual(input);
});

it('creates the .cubby directory if it does not exist', async () => {
  await writeMemory(root, [{ name: 'Only', examples: [] }]);
  const { stat } = await import('node:fs/promises');
  const info = await stat(join(tmp, '.cubby'));
  expect(info.isDirectory()).toBe(true);
});

it('trims examples to at most 5 on write', async () => {
  const input = [{ name: 'Many', examples: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] }];
  await writeMemory(root, input);
  const parsed = await readMemory(root);
  expect(parsed).toEqual([{ name: 'Many', examples: ['a', 'b', 'c', 'd', 'e'] }]);
});

it('treats a malformed memory file as absent', async () => {
  await mkdir(join(tmp, '.cubby'));
  await writeFile(join(tmp, '.cubby', 'categories.json'), '{not json', 'utf8');
  const result = await readMemory(root);
  expect(result).toBeNull();
});

it('skips entries that are missing name or examples', async () => {
  await mkdir(join(tmp, '.cubby'));
  await writeFile(
    join(tmp, '.cubby', 'categories.json'),
    JSON.stringify([
      { name: 'Good', examples: ['x.pdf'] },
      { name: 'No examples here' }, // missing examples
      { examples: ['y.pdf'] }, // missing name
      { name: '', examples: [] }, // empty name
    ]),
    'utf8',
  );
  const result = await readMemory(root);
  expect(result).toEqual([{ name: 'Good', examples: ['x.pdf'] }]);
});
