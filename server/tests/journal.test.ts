import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFile, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { prepareRoot, type ScopeRoot } from '../src/fs/scope.js';
import { ambiguousItems, findAmbiguousRuns, openJournal } from '../src/agent/journal.js';
import { makeTempDir, touch } from './support.js';

let tmp: string;
let root: ScopeRoot;

beforeEach(async () => {
  tmp = await makeTempDir('cubby-journal-');
  root = await prepareRoot(tmp);
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

const started = {
  type: 'run_started' as const,
  runId: 'r',
  folder: '/x',
  operations: [
    { opId: 'move-1', kind: 'move_file' as const, from: 'a.txt', to: 'Files/a.txt' },
    { opId: 'move-2', kind: 'move_file' as const, from: 'b.txt', to: 'Files/b.txt' },
  ],
};

describe('ambiguousItems', () => {
  it('reports nothing for a clean run', () => {
    expect(
      ambiguousItems([
        started,
        { type: 'intent', opId: 'move-1' },
        { type: 'outcome', opId: 'move-1', status: 'ok' },
      ]),
    ).toEqual([]);
  });

  it('reports a failed operation as unambiguous', () => {
    expect(
      ambiguousItems([
        started,
        { type: 'intent', opId: 'move-1' },
        { type: 'outcome', opId: 'move-1', status: 'failed', detail: 'EIO' },
      ]),
    ).toEqual([]);
  });

  it('reports an intent without an outcome as interrupted', () => {
    expect(ambiguousItems([started, { type: 'intent', opId: 'move-2' }])).toEqual([
      expect.objectContaining({
        from: 'b.txt',
        to: 'Files/b.txt',
        message: expect.stringMatching(/stopped/),
      }),
    ]);
  });
});

describe('journal persistence', () => {
  it('writes records that are on disk as soon as write() resolves', async () => {
    const journal = await openJournal(root, () => 0);
    await journal.write(started);
    await journal.write({ type: 'intent', opId: 'move-1' });
    // Read without closing: each append is fsynced.
    const text = await readFile(join(tmp, journal.relativePath), 'utf8');
    expect(text.trim().split('\n')).toHaveLength(2);
    expect(journal.relativePath).toMatch(
      /^\.cubby\/journal\/1970-01-01T00-00-00-000Z-[0-9a-f]{6}\.jsonl$/,
    );
    await journal.close();
  });

  it('survives the writing process being killed mid-run', async () => {
    // A child process journals an intent and then dies without writing the
    // outcome, exactly like a crash in the middle of a move.
    const script = `
      import { prepareRoot } from './src/fs/scope.ts';
      import { openJournal } from './src/agent/journal.ts';
      const root = await prepareRoot(process.argv[1]);
      const journal = await openJournal(root, () => Date.now());
      await journal.write(${JSON.stringify(started)});
      await journal.write({ type: 'intent', opId: 'move-1' });
      process.kill(process.pid, 'SIGKILL');
    `;
    const child = spawnSync(
      process.execPath,
      ['--import', 'tsx', '--input-type=module', '-e', script, tmp],
      {
        cwd: join(import.meta.dirname, '..'),
        encoding: 'utf8',
      },
    );
    expect(child.signal).toBe('SIGKILL');

    const runs = await findAmbiguousRuns(root);

    expect(runs).toHaveLength(1);
    expect(runs[0]?.items).toEqual([expect.objectContaining({ from: 'a.txt', to: 'Files/a.txt' })]);
  });

  it('treats a torn final line as an interrupted operation', async () => {
    await touch(
      tmp,
      '.cubby/journal/torn.jsonl',
      `${JSON.stringify(started)}\n${JSON.stringify({ type: 'intent', opId: 'move-1' })}\n{"type":"outc`,
    );
    const runs = await findAmbiguousRuns(root);
    expect(runs[0]?.items).toHaveLength(1);
  });

  it('refuses to open a journal through a symlinked journal directory', async () => {
    const outside = await makeTempDir('cubby-outside-');
    try {
      await touch(tmp, '.cubby/keep', '');
      await symlink(outside, join(tmp, '.cubby', 'journal'));
      await expect(openJournal(root, () => 0)).rejects.toThrow();
      await expect(findAmbiguousRuns(root)).rejects.toThrow();
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('reports no runs when there is no journal directory', async () => {
    expect(await findAmbiguousRuns(root)).toEqual([]);
  });
});
