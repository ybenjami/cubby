import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile, readFile as fsReadFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareRoot } from '../src/fs/scope.js';
import {
  createSubdirectory,
  listDirectory,
  moveFile,
  readFile,
  removeEmptySubdirectory,
} from '../src/fs/tools.js';

let tmp: string;
let root: Awaited<ReturnType<typeof prepareRoot>>;

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), 'cubby-tools-'));
  root = await prepareRoot(tmp);
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

describe('listDirectory', () => {
  it('lists entries at the root with their directory flag', async () => {
    await writeFile(join(tmp, 'a.txt'), 'x');
    await mkdir(join(tmp, 'sub'));
    const entries = await listDirectory(root, '.');
    const names = entries.map((entry) => `${entry.name}:${entry.isDirectory}`).sort();
    expect(names).toEqual(['a.txt:false', 'sub:true']);
  });
});

describe('readFile', () => {
  it('returns UTF-8 text', async () => {
    await writeFile(join(tmp, 'note.txt'), 'hello cubby', 'utf8');
    const result = await readFile(root, 'note.txt');
    expect(result.text).toBe('hello cubby');
  });

  it('refuses files larger than 4 KiB', async () => {
    await writeFile(join(tmp, 'big.txt'), 'x'.repeat(4097));
    await expect(readFile(root, 'big.txt')).rejects.toThrow(/larger than 4 KiB/);
  });

  it('refuses non-UTF-8 content', async () => {
    await writeFile(join(tmp, 'binary.bin'), Buffer.from([0xff, 0xfe, 0xfd]));
    await expect(readFile(root, 'binary.bin')).rejects.toThrow(/not valid UTF-8/);
  });

  it('refuses a directory', async () => {
    await mkdir(join(tmp, 'folder'));
    await expect(readFile(root, 'folder')).rejects.toThrow(/not a regular file/);
  });
});

describe('createSubdirectory', () => {
  it('creates a new subdirectory', async () => {
    const result = await createSubdirectory(root, 'new-dir');
    expect(result.created).toBe('new-dir');
    const entries = await listDirectory(root, '.');
    expect(entries.some((entry) => entry.name === 'new-dir' && entry.isDirectory)).toBe(true);
  });

  it('refuses to overwrite an existing entry', async () => {
    await mkdir(join(tmp, 'existing'));
    await expect(createSubdirectory(root, 'existing')).rejects.toThrow();
  });
});

describe('removeEmptySubdirectory', () => {
  it('removes an empty subdirectory', async () => {
    await mkdir(join(tmp, 'empty'));
    const result = await removeEmptySubdirectory(root, 'empty');
    expect(result.removed).toBe('empty');
    const entries = await listDirectory(root, '.');
    expect(entries.find((entry) => entry.name === 'empty')).toBeUndefined();
  });

  it('refuses a non-empty subdirectory', async () => {
    await mkdir(join(tmp, 'full'));
    await writeFile(join(tmp, 'full', 'x.txt'), 'x');
    await expect(removeEmptySubdirectory(root, 'full')).rejects.toThrow();
  });

  it('refuses the root itself', async () => {
    await expect(removeEmptySubdirectory(root, '.')).rejects.toThrow(/root/);
  });
});

describe('moveFile', () => {
  it('moves a file and leaves no trace at the source', async () => {
    await writeFile(join(tmp, 'a.txt'), 'hello', 'utf8');
    const result = await moveFile(root, 'a.txt', 'b.txt');
    expect(result).toEqual({ moved: { from: 'a.txt', to: 'b.txt' } });
    const text = await fsReadFile(join(tmp, 'b.txt'), 'utf8');
    expect(text).toBe('hello');
    await expect(fsReadFile(join(tmp, 'a.txt'), 'utf8')).rejects.toSatisfy((error: unknown) => {
      return (error as NodeJS.ErrnoException).code === 'ENOENT';
    });
  });

  it('refuses to overwrite an existing destination', async () => {
    await writeFile(join(tmp, 'src.txt'), 'one');
    await writeFile(join(tmp, 'dst.txt'), 'two');
    await expect(moveFile(root, 'src.txt', 'dst.txt')).rejects.toThrow(/already exists/);
    // Both files untouched.
    expect(await fsReadFile(join(tmp, 'src.txt'), 'utf8')).toBe('one');
    expect(await fsReadFile(join(tmp, 'dst.txt'), 'utf8')).toBe('two');
  });

  it('moves into an existing subdirectory', async () => {
    await writeFile(join(tmp, 'note.md'), 'content');
    await mkdir(join(tmp, 'archive'));
    const result = await moveFile(root, 'note.md', 'archive/note.md');
    expect(result).toEqual({ moved: { from: 'note.md', to: 'archive/note.md' } });
    const text = await fsReadFile(join(tmp, 'archive', 'note.md'), 'utf8');
    expect(text).toBe('content');
  });

  it('refuses a non-regular source', async () => {
    await mkdir(join(tmp, 'dir-source'));
    await expect(moveFile(root, 'dir-source', 'moved')).rejects.toThrow(/not a regular file/);
  });
});
