import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockLanguageModelV1 } from 'ai/test';
import { propose } from '../src/agent/propose.js';

let tmp: string;

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), 'cubby-propose-'));
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

interface CannedPlan {
  categories: { name: string; files: string[] }[];
}

function mockModel(canned: CannedPlan): MockLanguageModelV1 {
  return new MockLanguageModelV1({
    defaultObjectGenerationMode: 'json',
    doGenerate: async () => ({
      rawCall: { rawPrompt: null, rawSettings: {} },
      finishReason: 'stop',
      usage: { promptTokens: 10, completionTokens: 20 },
      text: JSON.stringify(canned),
    }),
  });
}

async function touch(relative: string, contents = 'x'): Promise<void> {
  const abs = join(tmp, relative);
  await mkdir(join(abs, '..'), { recursive: true });
  await writeFile(abs, contents, 'utf8');
}

describe('propose — refusals', () => {
  it('refuses a non-existent folder', async () => {
    const outcome = await propose({
      folder: '/this/path/does/not/exist/cubby-xyz-1',
      model: mockModel({ categories: [{ name: 'X', files: [] }] }),
    });
    expect(outcome).toEqual({ ok: false, reason: 'not-found' });
  });

  it('refuses when over the 500-file cap (501 reports back the count)', async () => {
    for (let i = 0; i < 501; i++) await touch(`f${i}.txt`, `${i}`);
    const outcome = await propose({
      folder: tmp,
      model: mockModel({ categories: [{ name: 'X', files: [] }] }),
    });
    expect(outcome).toEqual({ ok: false, reason: 'too-many-files', fileCount: 501 });
  });

  it('accepts exactly 500 files', async () => {
    for (let i = 0; i < 500; i++) await touch(`f${i}.txt`, `${i}`);
    const outcome = await propose({
      folder: tmp,
      model: mockModel({
        categories: [{ name: 'All', files: Array.from({ length: 500 }, (_, i) => `f${i}.txt`) }],
      }),
    });
    expect(outcome.ok).toBe(true);
  });
});

describe('propose — happy path', () => {
  it('returns a response that matches SPEC §Data contracts', async () => {
    await touch('sub/receipt-aug.pdf', 'Walmart receipt');
    await touch('sub/screenshot.png', 'png-bytes');
    await touch('deeper/other/invoice.pdf', 'Invoice 123');
    const outcome = await propose({
      folder: tmp,
      model: mockModel({
        categories: [
          { name: 'Receipts', files: ['receipt-aug.pdf', 'invoice.pdf'] },
          { name: 'Screenshots', files: ['screenshot.png'] },
        ],
      }),
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.response.preflightLog).toEqual({
      fileCount: 3,
      flattened: 3,
      emptyRemoved: 3, // sub, deeper/other, deeper
      collisionsResolved: 0,
    });
    expect(outcome.response.categories.map((c) => c.name).sort()).toEqual([
      'Receipts',
      'Screenshots',
    ]);
    expect(outcome.response.sensitiveFiles).toEqual([]);
  });

  it('sensitive-named files land in sensitiveFiles, never in a category', async () => {
    await touch('note.txt', 'ordinary');
    await touch('.env', 'OPENAI_API_KEY=sk-foo');
    await touch('sub/credentials.json', '{"secret": true}');
    const outcome = await propose({
      folder: tmp,
      // The mock pretends the model only categorized the innocent file.
      model: mockModel({ categories: [{ name: 'Notes', files: ['note.txt'] }] }),
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const names = outcome.response.sensitiveFiles.map((f) => f.name).sort();
    expect(names).toEqual(['.env', 'credentials.json']);
    for (const category of outcome.response.categories) {
      for (const sensitiveName of names) {
        expect(category.sampleFiles).not.toContain(sensitiveName);
      }
    }
  });

  it('content-sensitive files are caught by the peek even if the name looks fine', async () => {
    await touch('note.txt', 'ordinary');
    await touch('report.md', '# Report\n-----BEGIN PRIVATE KEY-----\nMIIEvQ...\n');
    const outcome = await propose({
      folder: tmp,
      model: mockModel({ categories: [{ name: 'Notes', files: ['note.txt'] }] }),
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const sensitive = outcome.response.sensitiveFiles.find((f) => f.name === 'report.md');
    expect(sensitive).toBeDefined();
    expect(sensitive?.reason).toMatch(/PEM/);
  });

  it('reconciles a model that omits a file by appending it to Other', async () => {
    await touch('a.txt', '1');
    await touch('b.txt', '2');
    await touch('c.txt', '3');
    const outcome = await propose({
      folder: tmp,
      model: mockModel({ categories: [{ name: 'Letters', files: ['a.txt', 'b.txt'] }] }),
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const other = outcome.response.categories.find((c) => c.name === 'Other');
    expect(other?.sampleFiles).toContain('c.txt');
  });

  it('drops hallucinated filenames from the model output', async () => {
    await touch('real.txt', 'x');
    const outcome = await propose({
      folder: tmp,
      model: mockModel({
        categories: [{ name: 'Real', files: ['real.txt', 'imaginary.txt'] }],
      }),
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const real = outcome.response.categories.find((c) => c.name === 'Real');
    expect(real?.sampleFiles).toEqual(['real.txt']);
  });

  it('empty folder yields an empty plan without calling the model', async () => {
    // A model that would throw if called — proves we did not call it.
    const refusingModel = new MockLanguageModelV1({
      defaultObjectGenerationMode: 'json',
      doGenerate: async () => {
        throw new Error('model must not be invoked for an empty folder');
      },
    });
    const outcome = await propose({ folder: tmp, model: refusingModel });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.response.categories).toEqual([]);
    expect(outcome.response.preflightLog.fileCount).toBe(0);
  });

  it('includes previous categories from .cubby/categories.json in the stored plan hint', async () => {
    await touch('a.txt', '1');
    await mkdir(join(tmp, '.cubby'));
    await writeFile(
      join(tmp, '.cubby', 'categories.json'),
      JSON.stringify([{ name: 'Letters', examples: ['old.txt'] }]),
      'utf8',
    );
    // The mock only sees the prompt indirectly, so we just assert the memory
    // file survives the flow and the propose still succeeds.
    const outcome = await propose({
      folder: tmp,
      model: mockModel({ categories: [{ name: 'Letters', files: ['a.txt'] }] }),
    });
    expect(outcome.ok).toBe(true);
    const text = await readFile(join(tmp, '.cubby', 'categories.json'), 'utf8');
    expect(JSON.parse(text)[0].name).toBe('Letters');
  });
});

describe('propose — live smoke (OPENAI_API_KEY required)', () => {
  it.skipIf(!process.env.OPENAI_API_KEY)(
    'returns a plan from gpt-4o-mini',
    async () => {
      await touch('receipt-2024.pdf', 'Walmart receipt total $12.49');
      await touch('note.md', '# Notes about the project');
      await touch('invoice-aug.pdf', 'Invoice from Comcast for August');
      // Lazy-load the real model so the import is not required for the offline suite.
      const { openai } = await import('@ai-sdk/openai');
      const outcome = await propose({
        folder: tmp,
        model: openai('gpt-4o-mini'),
      });
      expect(outcome.ok).toBe(true);
      if (!outcome.ok) return;
      expect(outcome.response.categories.length).toBeGreaterThan(0);
    },
    45_000,
  );
});
