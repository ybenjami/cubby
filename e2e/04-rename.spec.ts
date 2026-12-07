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
  folder = await seedFolder([{ path: 'a.txt' }, { path: 'b.txt' }]);
  await page.goto('/');
});

test.afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

test('renaming a category at review creates a differently-named folder on disk', async ({
  page,
}) => {
  await typeFolder(page, folder);
  await startOrganize(page);
  await waitForReview(page);

  const nameInput = page.getByLabel(/Category name for Files/);
  await nameInput.fill('Keeps');

  // The summary updates once the rename is committed; the primary button
  // keeps its file-count label (no rename-based rewording in v1).
  await confirmPlan(page);
  await waitForDone(page);

  // The Keeps/ subdirectory exists; Files/ does not.
  const entries = await readdir(folder);
  expect(entries).toContain('Keeps');
  expect(entries).not.toContain('Files');
  const inside = await readdir(join(folder, 'Keeps'));
  expect(inside.sort()).toEqual(['a.txt', 'b.txt']);
});
