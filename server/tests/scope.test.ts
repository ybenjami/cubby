import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm, symlink, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { prepareRoot, scope, ScopeError } from '../src/fs/scope.js';

interface Case {
  name: string;
  path: string;
}
interface Cases {
  reject: Case[];
  accept: Case[];
}

const cases: Cases = JSON.parse(
  readFileSync(new URL('../../shared/scope-cases.json', import.meta.url), 'utf8'),
);

describe('scope', () => {
  let tmp: string;
  let root: Awaited<ReturnType<typeof prepareRoot>>;

  beforeEach(async () => {
    tmp = await mkdtemp(join(tmpdir(), 'cubby-scope-'));
    root = await prepareRoot(tmp);
  });

  afterEach(async () => {
    await rm(tmp, { recursive: true, force: true });
  });

  describe('shared scope-cases.json', () => {
    for (const c of cases.reject) {
      it(`rejects: ${c.name}`, async () => {
        await expect(scope(root, c.path)).rejects.toBeInstanceOf(ScopeError);
      });
    }

    for (const c of cases.accept) {
      it(`accepts: ${c.name}`, async () => {
        // Accept cases prove the structural validation passes. Intermediate
        // parents in the shared cases may not exist in a fresh tmp root, so
        // pre-create whatever the path implies before resolving the leaf.
        const segments = c.path.split('/').filter((s) => s !== '' && s !== '.');
        for (let i = 0; i < segments.length - 1; i++) {
          await mkdir(join(tmp, ...segments.slice(0, i + 1)), { recursive: true });
        }
        await expect(scope(root, c.path, { missingLeaf: true })).resolves.toBeTypeOf('string');
      });
    }
  });

  it('rejects a symlink crossing on an existing symlink', async () => {
    const target = join(tmp, 'elsewhere');
    await mkdir(target);
    await symlink(target, join(tmp, 'link'));
    await expect(scope(root, 'link/foo')).rejects.toBeInstanceOf(ScopeError);
  });

  it('resolves . to the root', async () => {
    const out = await scope(root, '.');
    expect(out).toBe(root.absolute);
  });

  it('resolves an existing file path', async () => {
    await writeFile(join(tmp, 'exists.txt'), 'hello', 'utf8');
    const out = await scope(root, 'exists.txt');
    expect(out).toBe(join(root.absolute, 'exists.txt'));
  });

  it('allows a missing leaf only with the flag', async () => {
    await expect(scope(root, 'ghost.txt')).rejects.toSatisfy((error: unknown) => {
      const e = error as NodeJS.ErrnoException;
      return e.code === 'ENOENT';
    });
    await expect(scope(root, 'ghost.txt', { missingLeaf: true })).resolves.toBe(
      join(root.absolute, 'ghost.txt'),
    );
  });
});

describe('prepareRoot', () => {
  it('rejects a non-directory', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'cubby-root-'));
    const file = join(tmp, 'not-a-dir');
    await writeFile(file, 'x');
    try {
      await expect(prepareRoot(file)).rejects.toBeInstanceOf(ScopeError);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });
});

describe('scope — reserved and protected segments', () => {
  let tmp: string;
  let root: Awaited<ReturnType<typeof prepareRoot>>;

  beforeEach(async () => {
    tmp = await mkdtemp(join(tmpdir(), 'cubby-scope-reserved-'));
    root = await prepareRoot(tmp);
  });

  afterEach(async () => {
    await rm(tmp, { recursive: true, force: true });
  });

  for (const path of ['.cubby', '.cubby/categories.json', 'a/.git/config', '.CUBBY/x', '.Git']) {
    it(`rejects ${path} by default`, async () => {
      await expect(scope(root, path, { missingLeaf: true })).rejects.toBeInstanceOf(ScopeError);
    });
  }

  it('admits .cubby only when the caller opts in', async () => {
    await mkdir(join(tmp, '.cubby'));
    await expect(
      scope(root, '.cubby/categories.json', { missingLeaf: true, allowReserved: true }),
    ).resolves.toBe(join(root.absolute, '.cubby', 'categories.json'));
  });

  it('rejects a symlinked leaf even when it points inside the root', async () => {
    await writeFile(join(tmp, 'real.txt'), 'x');
    await symlink(join(tmp, 'real.txt'), join(tmp, 'alias.txt'));
    await expect(scope(root, 'alias.txt')).rejects.toBeInstanceOf(ScopeError);
  });
});
