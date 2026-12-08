import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { configuredAllowedRoots, preflightPath } from '../src/agent/preflight.js';

// `allowed` is the approved root; `tmp` is a folder inside it.
let allowed: string;
let tmp: string;

beforeEach(async () => {
  allowed = await mkdtemp(join(tmpdir(), 'cubby-preflight-root-'));
  tmp = join(allowed, 'Downloads');
  await mkdir(tmp);
});

afterEach(async () => {
  await rm(allowed, { recursive: true, force: true });
});

const within = (folder: unknown) => preflightPath(folder, { allowedRoots: [allowed] });

describe('preflightPath — refused system paths', () => {
  const refused: string[] = ['/', '/etc', '/System', '/usr', '/bin', '/private/etc/hosts'];
  for (const path of refused) {
    it(`refuses ${path}`, async () => {
      const result = await preflightPath(path, { allowedRoots: ['/'] });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(['refused-system-path', 'not-a-directory', 'not-found']).toContain(result.reason);
      }
    });
  }

  it('refuses the user home directory itself', async () => {
    const result = await preflightPath(homedir());
    expect(result).toEqual({ ok: false, reason: 'refused-system-path' });
  });
});

describe('preflightPath — input shape', () => {
  it('refuses a non-string', async () => {
    expect(await within(42)).toEqual({ ok: false, reason: 'not-a-directory' });
  });

  it('refuses an empty string', async () => {
    expect(await within('')).toEqual({ ok: false, reason: 'not-a-directory' });
  });

  it('refuses a relative path', async () => {
    expect(await within('relative/path')).toEqual({ ok: false, reason: 'not-a-directory' });
  });

  it('returns not-found for an absolute path that does not exist', async () => {
    expect(await within(join(tmp, 'nope'))).toEqual({ ok: false, reason: 'not-found' });
  });

  it('returns not-a-directory when pointed at a file', async () => {
    const file = join(tmp, 'file.txt');
    await writeFile(file, 'x', 'utf8');
    expect(await within(file)).toEqual({ ok: false, reason: 'not-a-directory' });
  });
});

describe('preflightPath — approved-root allowlist', () => {
  it('accepts a directory strictly inside an approved root', async () => {
    const result = await within(tmp);
    expect(result).toEqual({ ok: true, resolved: await realpath(tmp) });
  });

  it('refuses the approved root itself', async () => {
    expect(await within(allowed)).toEqual({ ok: false, reason: 'outside-allowed-root' });
  });

  it('refuses a directory outside every approved root', async () => {
    const elsewhere = await mkdtemp(join(tmpdir(), 'cubby-elsewhere-'));
    try {
      expect(await within(elsewhere)).toEqual({ ok: false, reason: 'outside-allowed-root' });
    } finally {
      await rm(elsewhere, { recursive: true, force: true });
    }
  });

  it('refuses a traversal that resolves outside the approved root', async () => {
    const escape = join(tmp, '..', '..');
    const result = await within(escape);
    expect(result.ok).toBe(false);
  });

  it('refuses a symlink inside the root that points outside it', async () => {
    const elsewhere = await mkdtemp(join(tmpdir(), 'cubby-elsewhere-'));
    try {
      await symlink(elsewhere, join(tmp, 'escape'));
      expect(await within(join(tmp, 'escape'))).toEqual({
        ok: false,
        reason: 'outside-allowed-root',
      });
    } finally {
      await rm(elsewhere, { recursive: true, force: true });
    }
  });

  it('defaults to CUBBY_ALLOWED_ROOTS, then to the home directory', () => {
    const saved = process.env.CUBBY_ALLOWED_ROOTS;
    try {
      process.env.CUBBY_ALLOWED_ROOTS = ['/a', 'relative', '/b'].join(delimiter);
      expect(configuredAllowedRoots()).toEqual(['/a', '/b']);
      delete process.env.CUBBY_ALLOWED_ROOTS;
      expect(configuredAllowedRoots()).toEqual([homedir()]);
    } finally {
      process.env.CUBBY_ALLOWED_ROOTS = saved;
    }
  });
});

describe('preflightPath — protected folders', () => {
  it('refuses a folder below a hidden directory', async () => {
    const hidden = join(allowed, '.ssh', 'keys');
    await mkdir(hidden, { recursive: true });
    expect(await within(hidden)).toEqual({ ok: false, reason: 'protected-folder' });
  });

  it('refuses a repository working tree', async () => {
    await mkdir(join(tmp, '.git'));
    expect(await within(tmp)).toEqual({ ok: false, reason: 'protected-folder' });
  });

  it('refuses a folder whose .cubby is a symlink', async () => {
    const elsewhere = await mkdtemp(join(tmpdir(), 'cubby-elsewhere-'));
    try {
      await symlink(elsewhere, join(tmp, '.cubby'));
      expect(await within(tmp)).toEqual({ ok: false, reason: 'protected-folder' });
    } finally {
      await rm(elsewhere, { recursive: true, force: true });
    }
  });

  it('refuses application data folders directly under the home directory', async () => {
    const result = await preflightPath(join(homedir(), 'Library'), { allowedRoots: [homedir()] });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(['protected-folder', 'not-found']).toContain(result.reason);
  });
});
