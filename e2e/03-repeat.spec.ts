import { expect, test } from '@playwright/test';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  confirmPlan,
  seedFolder,
  startOrganize,
  typeFolder,
  waitForDone,
  waitForReview,
} from './helpers';

let folder: string;

test.beforeEach(async ({ page }) => {
  folder = await seedFolder([{ path: 'first.txt' }, { path: 'second.txt' }]);
  await page.goto('/');
});

test.afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

test('a second organize round reuses the memory file and keeps the same category', async ({
  page,
}) => {
  // Round 1
  await typeFolder(page, folder);
  await startOrganize(page);
  await waitForReview(page);
  await confirmPlan(page);
  await waitForDone(page);

  const memoryPath = join(folder, '.cubby', 'categories.json');
  const first = JSON.parse(await readFile(memoryPath, 'utf8')) as {
    name: string;
    examples: string[];
  }[];
  expect(first.map((c) => c.name)).toEqual(['Files']);

  // Reset to Rest + add a new file, then round 2.
  await page.getByRole('button', { name: 'Organize another folder' }).click();
  await writeFile(join(folder, 'third.txt'), 'added', 'utf8');
  await typeFolder(page, folder);
  await startOrganize(page);
  await waitForReview(page);

  // Still only one category called Files.
  await expect(page.getByLabel(/Category name for Files/)).toHaveValue('Files');

  await confirmPlan(page);
  await waitForDone(page);
  const second = JSON.parse(await readFile(memoryPath, 'utf8')) as {
    name: string;
    examples: string[];
  }[];
  expect(second.map((c) => c.name)).toEqual(['Files']);
});
