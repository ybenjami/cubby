import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isSensitiveName } from '../src/sensitive/names.js';
import { looksLikeSecret } from '../src/sensitive/content.js';
import { peekFile, PEEK_BYTES } from '../src/sensitive/peek.js';
import { prepareRoot, type ScopeRoot } from '../src/fs/scope.js';

interface NameCase {
  name: string;
  why: string;
}
interface ContentCase {
  sample: string;
  why: string;
}
interface Cases {
  names: { sensitive: NameCase[]; innocent: NameCase[] };
  contents: { secret: ContentCase[]; innocent: ContentCase[] };
}

const cases: Cases = JSON.parse(
  readFileSync(new URL('../../shared/sensitive-cases.json', import.meta.url), 'utf8'),
);

describe('isSensitiveName (shared cases)', () => {
  for (const c of cases.names.sensitive) {
    it(`flags: ${c.name} — ${c.why}`, () => {
      expect(isSensitiveName(c.name)).toBe(true);
    });
  }
  for (const c of cases.names.innocent) {
    it(`leaves alone: ${c.name} — ${c.why}`, () => {
      expect(isSensitiveName(c.name)).toBe(false);
    });
  }
});

describe('looksLikeSecret (shared cases)', () => {
  for (const c of cases.contents.secret) {
    it(`detects secret: ${c.why}`, () => {
      const result = looksLikeSecret(c.sample);
      expect(result.hit).toBe(true);
    });
  }
  for (const c of cases.contents.innocent) {
    it(`leaves alone: ${c.why}`, () => {
      const result = looksLikeSecret(c.sample);
      expect(result.hit).toBe(false);
    });
  }

  it('labels Anthropic keys as Anthropic, not OpenAI', () => {
    const result = looksLikeSecret('sk-ant-api03-abcdefghijklmnopqrstuvwxyz1234');
    expect(result.hit).toBe(true);
    if (result.hit) expect(result.match).toBe('Anthropic API key');
  });
});

describe('peekFile', () => {
  let tmp: string;
  let root: ScopeRoot;

  beforeEach(async () => {
    tmp = await mkdtemp(join(tmpdir(), 'cubby-peek-'));
    root = await prepareRoot(tmp);
  });

  afterEach(async () => {
    await rm(tmp, { recursive: true, force: true });
  });

  it('reads a small UTF-8 file in full', async () => {
    await writeFile(join(tmp, 'note.txt'), 'hello world', 'utf8');
    const result = await peekFile(root, 'note.txt');
    if ('unreadable' in result) throw new Error('expected a readable result');
    expect(result.text).toBe('hello world');
    expect(result.truncated).toBe(false);
    expect(result.encoding).toBe('utf-8');
  });

  it('truncates past the peek window and reports truncated=true', async () => {
    const big = 'a'.repeat(PEEK_BYTES + 100);
    await writeFile(join(tmp, 'big.txt'), big, 'utf8');
    const result = await peekFile(root, 'big.txt');
    if ('unreadable' in result) throw new Error('expected a readable result');
    expect(result.text.length).toBe(PEEK_BYTES);
    expect(result.truncated).toBe(true);
  });

  it('handles a multibyte UTF-8 character split at the boundary', async () => {
    // A character that is 3 bytes in UTF-8 (e.g. "中"), placed exactly so it
    // straddles the peek window.
    const prefix = 'a'.repeat(PEEK_BYTES - 1);
    const content = prefix + '中'.repeat(50);
    await writeFile(join(tmp, 'multibyte.txt'), content, 'utf8');
    const result = await peekFile(root, 'multibyte.txt');
    if ('unreadable' in result) throw new Error('expected a readable result');
    expect(result.truncated).toBe(true);
    // We should still get valid text — the trailing partial character is dropped.
    expect(result.text.startsWith('a'.repeat(100))).toBe(true);
  });

  it('refuses a sensitive-named file without reading it', async () => {
    await writeFile(join(tmp, '.env'), 'OPENAI_API_KEY=sk-foo', 'utf8');
    const result = await peekFile(root, '.env');
    expect(result).toEqual({ unreadable: true, reason: 'sensitive-name' });
  });

  it('refuses a sensitive-named file with a sensitive filename in a subpath', async () => {
    // Path-level: the final segment must not be sensitive.
    await writeFile(join(tmp, 'credentials.json'), '{}', 'utf8');
    const result = await peekFile(root, 'credentials.json');
    expect(result).toEqual({ unreadable: true, reason: 'sensitive-name' });
  });

  it('returns absent for a file that does not exist', async () => {
    const result = await peekFile(root, 'ghost.txt');
    expect(result).toEqual({ unreadable: true, reason: 'absent' });
  });

  it('refuses a directory', async () => {
    const { mkdir } = await import('node:fs/promises');
    await mkdir(join(tmp, 'folder'));
    const result = await peekFile(root, 'folder');
    expect(result).toEqual({ unreadable: true, reason: 'not-regular' });
  });

  it('refuses a non-UTF-8 file', async () => {
    // 0xC0 0xC1 are invalid UTF-8 lead bytes; a buffer of these never decodes.
    await writeFile(join(tmp, 'binary.bin'), Buffer.from([0xc0, 0xc1, 0xff, 0xfe]));
    const result = await peekFile(root, 'binary.bin');
    expect(result).toEqual({ unreadable: true, reason: 'not-utf-8' });
  });
});
