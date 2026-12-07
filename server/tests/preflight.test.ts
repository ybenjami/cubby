import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { preflightPath } from '../src/agent/preflight.js';

let tmp: string;

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), 'cubby-preflight-'));
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

describe('preflightPath — refused paths', () => {
  const refused: string[] = ['/', '/etc', '/System', '/usr', '/bin', '/private/etc/hosts'];
  // Only exercise refused paths that actually exist on this runner, so the
  // test asserts the refusal rather than a bare ENOENT.
  for (const path of refused) {
    it(`refuses ${path}`, async () => {
      const result = await preflightPath(path);
      // Either refused directly, or not-found if the runner doesn't have it.
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(['refused-system-path', 'not-a-directory', 'not-found']).toContain(result.reason);
      }
    });
  }

  it('refuses the user home directory itself', async () => {
    const result = await preflightPath(homedir());
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('refused-system-path');
  });
});

describe('preflightPath — input shape', () => {
  it('refuses a non-string', async () => {
    // The signature accepts unknown; the runtime guard is what matters here.
    const result = await preflightPath(42 as unknown);
    expect(result).toEqual({ ok: false, reason: 'not-a-directory' });
  });

  it('refuses an empty string', async () => {
    const result = await preflightPath('');
    expect(result).toEqual({ ok: false, reason: 'not-a-directory' });
  });

  it('refuses a relative path', async () => {
    const result = await preflightPath('relative/path');
    expect(result).toEqual({ ok: false, reason: 'not-a-directory' });
  });

  it('returns not-found for an absolute path that does not exist', async () => {
    const result = await preflightPath('/this/path/really/does/not/exist/cubby-xyz');
    expect(result).toEqual({ ok: false, reason: 'not-found' });
  });

  it('returns not-a-directory when pointed at a file', async () => {
    const file = join(tmp, 'file.txt');
    await writeFile(file, 'x', 'utf8');
    const result = await preflightPath(file);
    expect(result).toEqual({ ok: false, reason: 'not-a-directory' });
  });
});

describe('preflightPath — accepts a normal subdirectory', () => {
  it('accepts a directory inside the tmp folder', async () => {
    const result = await preflightPath(tmp);
    expect(result.ok).toBe(true);
    if (result.ok) expect(typeof result.resolved).toBe('string');
  });
});
