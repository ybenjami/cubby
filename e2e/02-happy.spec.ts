import { expect, test } from '@playwright/test';
import { readdir, rm } from 'node:fs/promises';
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
  folder = await seedFolder([{ path: 'a.txt' }, { path: 'sub/b.pdf' }, { path: 'deep/down/c.md' }]);
  await page.goto('/');
});

test.afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

test('seed → organize → review → confirm → done flattens and groups', async ({ page }) => {
  await typeFolder(page, folder);
  await startOrganize(page);
  await waitForReview(page);

  // The fixture groups everything into one "Files" category.
  await expect(page.getByRole('heading', { name: /^Cubbies/ })).toBeVisible();
  await expect(page.getByLabel(/Category name for Files/)).toHaveValue('Files');

  await confirmPlan(page);
  await waitForDone(page);
  await expect(page.getByRole('heading')).toContainText(/Moved 3 files into 1 folders/);

  // Files are inside the Files/ subdirectory.
  const inside = await readdir(join(folder, 'Files'));
  expect(inside.sort()).toEqual(['a.txt', 'b.pdf', 'c.md']);
});
