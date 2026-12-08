import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { MockLanguageModelV1 } from 'ai/test';
import { propose, reconcile } from '../src/agent/propose.js';
import {
  cannedModel,
  failingModel,
  makeTempDir,
  oneCategoryModel,
  snapshotTree,
  touch,
} from './support.js';

let tmp: string;

beforeEach(async () => {
  tmp = await makeTempDir('cubby-propose-');
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

describe('propose — refusals', () => {
  it('refuses a non-existent folder', async () => {
    const outcome = await propose({ folder: join(tmp, 'nope'), model: failingModel() });
    expect(outcome).toEqual({ ok: false, reason: 'not-found' });
  });

  it('refuses a folder outside the approved roots', async () => {
    const outcome = await propose({
      folder: tmp,
      model: failingModel(),
      allowedRoots: ['/nowhere'],
    });
    expect(outcome).toEqual({ ok: false, reason: 'outside-allowed-root' });
  });

  it('refuses when over the 500-file cap (501 reports back the count)', async () => {
    for (let i = 0; i < 501; i++) await touch(tmp, `d${i % 7}/f${i}.txt`, `${i}`);
    const outcome = await propose({ folder: tmp, model: failingModel() });
    expect(outcome).toEqual({ ok: false, reason: 'too-many-files', fileCount: 501 });
  });

  it('accepts exactly 500 files', async () => {
    for (let i = 0; i < 500; i++) await touch(tmp, `f${i}.txt`, `${i}`);
    const outcome = await propose({ folder: tmp, model: oneCategoryModel() });
    expect(outcome.ok).toBe(true);
  });
});

describe('propose — read-only', () => {
  async function seedMessyFolder(): Promise<void> {
    await touch(tmp, 'top.txt', 'top');
    await touch(tmp, 'sub/receipt.pdf', 'receipt');
    await touch(tmp, 'deep/er/still/note.md', 'note');
    await touch(tmp, 'deep/er/credentials.json', '{"k":1}');
    await touch(tmp, 'empty-tree/inner/.keep', '');
    await mkdir(join(tmp, 'really-empty'));
  }

  it('makes zero filesystem mutations on success', async () => {
    await seedMessyFolder();
    const before = await snapshotTree(tmp);

    const outcome = await propose({ folder: tmp, model: oneCategoryModel() });

    expect(outcome.ok).toBe(true);
    expect(await snapshotTree(tmp)).toEqual(before);
  });

  it('makes zero filesystem mutations when the model provider fails', async () => {
    await seedMessyFolder();
    const before = await snapshotTree(tmp);

    const outcome = await propose({ folder: tmp, model: failingModel('503 from provider') });

    expect(outcome).toEqual({ ok: false, reason: 'model-failed', message: '503 from provider' });
    expect(await snapshotTree(tmp)).toEqual(before);
  });

  it('makes zero filesystem mutations when the model returns an invalid response', async () => {
    await seedMessyFolder();
    const before = await snapshotTree(tmp);
    const garbage = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doGenerate: async () => ({
        rawCall: { rawPrompt: null, rawSettings: {} },
        finishReason: 'stop',
        usage: { promptTokens: 1, completionTokens: 1 },
        text: '{"categories": "not a list"}',
      }),
    });

    const outcome = await propose({ folder: tmp, model: garbage });

    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.reason).toBe('model-failed');
    expect(await snapshotTree(tmp)).toEqual(before);
  });

  it('makes zero filesystem mutations when the model times out', async () => {
    await seedMessyFolder();
    const before = await snapshotTree(tmp);
    const hanging = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doGenerate: ({ abortSignal }) =>
        new Promise((_resolve, reject) => {
          abortSignal?.addEventListener('abort', () => reject(new Error('aborted: timeout')));
        }),
    });

    const outcome = await propose({ folder: tmp, model: hanging, timeoutMs: 20 });

    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.reason).toBe('model-failed');
    expect(await snapshotTree(tmp)).toEqual(before);
  });

  it('reports what it found without claiming anything moved', async () => {
    await seedMessyFolder();
    const outcome = await propose({ folder: tmp, model: oneCategoryModel() });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.response.inventory).toEqual({
      fileCount: 4,
      nestedFiles: 3,
      folders: 7,
      duplicateNames: 0,
      skipped: 1, // empty-tree/inner/.keep is a hidden, non-sensitive file
    });
    expect(outcome.stored.files.map((f) => f.path).sort()).toEqual([
      'deep/er/credentials.json',
      'deep/er/still/note.md',
      'sub/receipt.pdf',
      'top.txt',
    ]);
  });
});

describe('propose — sensitive files', () => {
  it('flags nested sensitive files by name before anything could move them', async () => {
    await touch(tmp, 'note.txt', 'ordinary');
    await touch(tmp, '.env', 'OPENAI_API_KEY=sk-foo');
    await touch(tmp, 'sub/credentials.json', '{"secret": true}');
    await touch(tmp, 'sub/deeper/.env.local', 'X=1');
    const before = await snapshotTree(tmp);

    const outcome = await propose({ folder: tmp, model: oneCategoryModel() });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.response.sensitiveFiles.map((f) => f.path).sort()).toEqual([
      '.env',
      'sub/credentials.json',
      'sub/deeper/.env.local',
    ]);
    const sensitiveIds = new Set(outcome.stored.sensitiveFiles.map((f) => f.id));
    for (const category of outcome.stored.categories) {
      for (const id of category.fileIds) expect(sensitiveIds.has(id)).toBe(false);
    }
    expect(await snapshotTree(tmp)).toEqual(before);
  });

  it('catches content-sensitive nested files with the peek', async () => {
    await touch(tmp, 'note.txt', 'ordinary');
    await touch(tmp, 'docs/report.md', '# Report\n-----BEGIN PRIVATE KEY-----\nMIIEvQ...\n');
    const outcome = await propose({ folder: tmp, model: oneCategoryModel() });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const sensitive = outcome.response.sensitiveFiles.find((f) => f.path === 'docs/report.md');
    expect(sensitive?.reason).toMatch(/PEM/);
  });

  it('never shows a sensitive file to the model', async () => {
    await touch(tmp, 'note.txt', 'ordinary');
    await touch(tmp, 'sub/id_rsa', 'key');
    let prompt = '';
    const spy = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doGenerate: async (options) => {
        prompt = JSON.stringify(options.prompt);
        return {
          rawCall: { rawPrompt: null, rawSettings: {} },
          finishReason: 'stop',
          usage: { promptTokens: 1, completionTokens: 1 },
          text: JSON.stringify({ categories: [{ name: 'Notes', files: ['f1'] }] }),
        };
      },
    });
    await propose({ folder: tmp, model: spy });
    expect(prompt).toContain('note.txt');
    expect(prompt).not.toContain('id_rsa');
  });

  it('skips hidden files that are not sensitive', async () => {
    await touch(tmp, 'sub/.bashrc', 'alias x=y');
    await touch(tmp, 'visible.txt');
    const outcome = await propose({ folder: tmp, model: oneCategoryModel() });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.stored.files.map((f) => f.path)).toEqual(['visible.txt']);
  });
});

describe('propose — plan shape', () => {
  it('references files by id and keeps their original paths', async () => {
    await touch(tmp, 'sub/receipt-aug.pdf', 'Walmart receipt');
    await touch(tmp, 'sub/screenshot.png', 'png-bytes');
    await touch(tmp, 'deeper/other/invoice.pdf', 'Invoice 123');
    // Inventory ids follow sorted path order.
    const outcome = await propose({
      folder: tmp,
      model: cannedModel({
        categories: [
          { name: 'Receipts', files: ['f2', 'f1'] },
          { name: 'Screenshots', files: ['f3'] },
        ],
      }),
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.stored.categories).toEqual([
      { name: 'Receipts', fileIds: ['f2', 'f1'] },
      { name: 'Screenshots', fileIds: ['f3'] },
    ]);
    expect(outcome.response.categories[0]?.sampleFiles).toEqual([
      'sub/receipt-aug.pdf',
      'deeper/other/invoice.pdf',
    ]);
  });

  it('counts duplicate filenames from different folders without merging them', async () => {
    await touch(tmp, 'a/invoice.pdf', '1');
    await touch(tmp, 'b/invoice.pdf', '2');
    await touch(tmp, 'c/Invoice.pdf', '3');
    const outcome = await propose({ folder: tmp, model: oneCategoryModel() });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.response.inventory.duplicateNames).toBe(2);
    expect(outcome.stored.files).toHaveLength(3);
  });

  it('empty folder yields an empty plan without calling the model', async () => {
    const outcome = await propose({ folder: tmp, model: failingModel('must not be called') });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.response.categories).toEqual([]);
  });

  it('feeds prior memory to the model and leaves the memory file untouched', async () => {
    await touch(tmp, 'a.txt', '1');
    await touch(
      tmp,
      '.cubby/categories.json',
      JSON.stringify([{ name: 'Letters', examples: ['old.txt'] }]),
    );
    let prompt = '';
    const spy = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doGenerate: async (options) => {
        prompt = JSON.stringify(options.prompt);
        return {
          rawCall: { rawPrompt: null, rawSettings: {} },
          finishReason: 'stop',
          usage: { promptTokens: 1, completionTokens: 1 },
          text: JSON.stringify({ categories: [{ name: 'Letters', files: ['f1'] }] }),
        };
      },
    });
    const outcome = await propose({ folder: tmp, model: spy });
    expect(outcome.ok).toBe(true);
    expect(prompt).toContain('Letters');
    const text = await readFile(join(tmp, '.cubby', 'categories.json'), 'utf8');
    expect(JSON.parse(text)[0].name).toBe('Letters');
  });
});

describe('reconcile', () => {
  it('appends files the model omitted to Other', () => {
    expect(reconcile([{ name: 'Letters', files: ['f1'] }], ['f1', 'f2'])).toEqual([
      { name: 'Letters', fileIds: ['f1'] },
      { name: 'Other', fileIds: ['f2'] },
    ]);
  });

  it('drops hallucinated and repeated ids', () => {
    expect(
      reconcile(
        [
          { name: 'A', files: ['f1', 'f9', 'f1'] },
          { name: 'B', files: ['f1', 'f2'] },
        ],
        ['f1', 'f2'],
      ),
    ).toEqual([
      { name: 'A', fileIds: ['f1'] },
      { name: 'B', fileIds: ['f2'] },
    ]);
  });

  it('sends files from a malicious category name to Other', () => {
    expect(
      reconcile(
        [
          { name: '../../etc', files: ['f1'] },
          { name: '.cubby', files: ['f2'] },
          { name: 'a/b', files: ['f3'] },
        ],
        ['f1', 'f2', 'f3'],
      ),
    ).toEqual([{ name: 'Other', fileIds: ['f1', 'f2', 'f3'] }]);
  });

  it('merges names that differ only by case', () => {
    expect(
      reconcile(
        [
          { name: 'Docs', files: ['f1'] },
          { name: 'docs', files: ['f2'] },
        ],
        ['f1', 'f2'],
      ),
    ).toEqual([{ name: 'Docs', fileIds: ['f1', 'f2'] }]);
  });
});

describe('propose — live smoke (OPENAI_API_KEY required)', () => {
  it.skipIf(!process.env.OPENAI_API_KEY)(
    'returns a plan from gpt-4o-mini',
    async () => {
      await touch(tmp, 'receipt-2024.pdf', 'Walmart receipt total $12.49');
      await touch(tmp, 'notes/note.md', '# Notes about the project');
      await touch(tmp, 'invoice-aug.pdf', 'Invoice from Comcast for August');
      const before = await snapshotTree(tmp);
      const { openai } = await import('@ai-sdk/openai');
      const outcome = await propose({ folder: tmp, model: openai('gpt-4o-mini') });
      expect(outcome.ok).toBe(true);
      if (!outcome.ok) return;
      expect(outcome.response.categories.length).toBeGreaterThan(0);
      expect(await snapshotTree(tmp)).toEqual(before);
    },
    45_000,
  );
});

describe('propose — recovery gate', () => {
  it('refuses while an earlier run left a partial move', async () => {
    await touch(tmp, 'a.txt');
    await touch(
      tmp,
      '.cubby/journal/run.jsonl',
      [
        JSON.stringify({
          type: 'run_started',
          runId: 'r',
          folder: tmp,
          operations: [{ opId: 'move-1', kind: 'move_file', from: 'a.txt', to: 'Files/a.txt' }],
        }),
        JSON.stringify({ type: 'intent', opId: 'move-1' }),
        JSON.stringify({
          type: 'outcome',
          opId: 'move-1',
          status: 'partial',
          detail: 'both exist',
        }),
      ].join('\n'),
    );
    const before = await snapshotTree(tmp);

    const outcome = await propose({ folder: tmp, model: failingModel() });

    expect(outcome).toEqual({
      ok: false,
      reason: 'recovery-needed',
      runs: [
        {
          journal: '.cubby/journal/run.jsonl',
          items: [{ from: 'a.txt', to: 'Files/a.txt', message: 'both exist' }],
        },
      ],
    });
    expect(await snapshotTree(tmp)).toEqual(before);
  });

  it('writes nothing when abandoned: a second proposal sees the same tree', async () => {
    await touch(tmp, 'x/y.txt');
    const before = await snapshotTree(tmp);
    await propose({ folder: tmp, model: oneCategoryModel() });
    await propose({ folder: tmp, model: oneCategoryModel() });
    expect(await snapshotTree(tmp)).toEqual(before);
    await expect(readFile(join(tmp, '.cubby', 'categories.json'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });
});
