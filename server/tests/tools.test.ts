import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  symlink,
  writeFile,
  readFile as fsReadFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareRoot } from '../src/fs/scope.js';
import {
  createSubdirectory,
  listDirectory,
  moveFile,
  nodeMoveOps,
  readFile,
  removeEmptySubdirectory,
  type MoveOps,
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

describe('moveFile — outcomes', () => {
  it('moves a file and leaves no trace at the source', async () => {
    await writeFile(join(tmp, 'a.txt'), 'hello', 'utf8');
    const result = await moveFile(root, { from: 'a.txt', to: 'b.txt' });
    expect(result).toEqual({ status: 'moved', from: 'a.txt', to: 'b.txt' });
    expect(await fsReadFile(join(tmp, 'b.txt'), 'utf8')).toBe('hello');
    await expect(lstat(join(tmp, 'a.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('fails without touching either file when the destination exists', async () => {
    await writeFile(join(tmp, 'src.txt'), 'one');
    await writeFile(join(tmp, 'dst.txt'), 'two');
    const result = await moveFile(root, { from: 'src.txt', to: 'dst.txt' });
    expect(result).toMatchObject({ status: 'failed', error: 'destination already exists' });
    expect(await fsReadFile(join(tmp, 'src.txt'), 'utf8')).toBe('one');
    expect(await fsReadFile(join(tmp, 'dst.txt'), 'utf8')).toBe('two');
  });

  it('moves from a nested directory into an existing subdirectory', async () => {
    await mkdir(join(tmp, 'deep', 'er'), { recursive: true });
    await writeFile(join(tmp, 'deep', 'er', 'note.md'), 'content');
    await mkdir(join(tmp, 'archive'));
    const result = await moveFile(root, { from: 'deep/er/note.md', to: 'archive/note.md' });
    expect(result.status).toBe('moved');
    expect(await fsReadFile(join(tmp, 'archive', 'note.md'), 'utf8')).toBe('content');
  });

  it('fails on a non-regular source', async () => {
    await mkdir(join(tmp, 'dir-source'));
    const result = await moveFile(root, { from: 'dir-source', to: 'moved' });
    expect(result).toMatchObject({ status: 'failed', error: 'source is not a regular file' });
  });
});

describe('moveFile — scope enforcement', () => {
  const escapes: [string, string][] = [
    ['absolute source', '/etc/hosts'],
    ['traversal source', '../outside.txt'],
    ['reserved .cubby segment', '.cubby/categories.json'],
    ['reserved .git segment', 'repo/.git/config'],
  ];
  for (const [label, from] of escapes) {
    it(`fails for ${label}`, async () => {
      const result = await moveFile(root, { from, to: 'x.txt' });
      expect(result.status).toBe('failed');
    });
  }

  it('fails for an absolute or escaping destination', async () => {
    await writeFile(join(tmp, 'a.txt'), 'a');
    for (const to of ['/tmp/evil.txt', '../evil.txt', '.cubby/evil.txt']) {
      expect((await moveFile(root, { from: 'a.txt', to })).status).toBe('failed');
    }
    expect(await fsReadFile(join(tmp, 'a.txt'), 'utf8')).toBe('a');
  });

  it('fails when the destination path crosses a symlink', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'cubby-outside-'));
    try {
      await writeFile(join(tmp, 'a.txt'), 'a');
      await symlink(outside, join(tmp, 'Linked'));
      const result = await moveFile(root, { from: 'a.txt', to: 'Linked/a.txt' });
      expect(result.status).toBe('failed');
      expect(await readdir(outside)).toEqual([]);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
});

describe('moveFile — fault injection', () => {
  const failWith = (code: string) => async (): Promise<void> => {
    throw Object.assign(new Error(`simulated ${code}`), { code });
  };

  it('reports partial when the destination was created but the source could not be removed', async () => {
    await writeFile(join(tmp, 'a.txt'), 'a');
    const ops: MoveOps = { ...nodeMoveOps, unlink: failWith('EPERM') };
    const result = await moveFile(root, { from: 'a.txt', to: 'b.txt' }, ops);
    expect(result.status).toBe('partial');
    if (result.status === 'partial') expect(result.message).toMatch(/Both paths exist/);
    expect(await fsReadFile(join(tmp, 'a.txt'), 'utf8')).toBe('a');
    expect(await fsReadFile(join(tmp, 'b.txt'), 'utf8')).toBe('a');
  });

  it('reports failed and creates nothing when link fails', async () => {
    await writeFile(join(tmp, 'a.txt'), 'a');
    const ops: MoveOps = { ...nodeMoveOps, link: failWith('EACCES') };
    const result = await moveFile(root, { from: 'a.txt', to: 'b.txt' }, ops);
    expect(result.status).toBe('failed');
    await expect(lstat(join(tmp, 'b.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('falls back to an exclusive copy across devices', async () => {
    await writeFile(join(tmp, 'a.txt'), 'a');
    const ops: MoveOps = { ...nodeMoveOps, link: failWith('EXDEV') };
    const result = await moveFile(root, { from: 'a.txt', to: 'b.txt' }, ops);
    expect(result.status).toBe('moved');
    expect(await fsReadFile(join(tmp, 'b.txt'), 'utf8')).toBe('a');
  });

  it('reports partial when a cross-device copy fails after creating the destination', async () => {
    await writeFile(join(tmp, 'a.txt'), 'a');
    const ops: MoveOps = {
      ...nodeMoveOps,
      link: failWith('EXDEV'),
      copyFile: async (_source, destination) => {
        await writeFile(destination, 'half');
        throw Object.assign(new Error('simulated ENOSPC'), { code: 'ENOSPC' });
      },
    };
    const result = await moveFile(root, { from: 'a.txt', to: 'b.txt' }, ops);
    expect(result.status).toBe('partial');
    expect(await fsReadFile(join(tmp, 'a.txt'), 'utf8')).toBe('a');
  });

  it('reports failed when a cross-device copy fails before creating anything', async () => {
    await writeFile(join(tmp, 'a.txt'), 'a');
    const ops: MoveOps = { ...nodeMoveOps, link: failWith('EXDEV'), copyFile: failWith('EIO') };
    const result = await moveFile(root, { from: 'a.txt', to: 'b.txt' }, ops);
    expect(result.status).toBe('failed');
  });

  it('reports failed when a cross-device copy finds the destination taken', async () => {
    await writeFile(join(tmp, 'a.txt'), 'a');
    const ops: MoveOps = { ...nodeMoveOps, link: failWith('EXDEV'), copyFile: failWith('EEXIST') };
    const result = await moveFile(root, { from: 'a.txt', to: 'b.txt' }, ops);
    expect(result).toMatchObject({ status: 'failed', error: 'destination already exists' });
  });
});
