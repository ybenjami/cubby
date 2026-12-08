import { expect, test } from '@playwright/test';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  confirmPlan,
  seedFolder,
  snapshotTree,
  startOrganize,
  typeFolder,
  waitForReview,
} from './helpers';

let folder: string;

test.beforeEach(async ({ page }) => {
  folder = await seedFolder([{ path: 'a.txt' }, { path: 'sub/b.txt' }]);
  await page.goto('/');
});

test.afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

test('API calls without the session token are rejected', async ({ page }) => {
  const statuses = await page.evaluate(async () => {
    const post = (path: string) =>
      fetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      }).then((r) => r.status);
    return [await post('/api/propose'), await post('/api/execute'), await post('/api/cancel')];
  });
  expect(statuses).toEqual([401, 401, 401]);
});

test('a folder outside the approved roots is refused', async ({ page }) => {
  await typeFolder(page, process.cwd());
  await startOrganize(page);
  await expect(page.getByRole('alert')).toContainText(/only organizes folders inside/);
});

test('a repository working tree is refused', async ({ page }) => {
  await mkdir(join(folder, '.git'));
  await typeFolder(page, folder);
  await startOrganize(page);
  await expect(page.getByRole('alert')).toContainText(/code repositories/);
});

test('a malicious category name is rejected and nothing moves', async ({ page }) => {
  const before = await snapshotTree(folder);
  await typeFolder(page, folder);
  await startOrganize(page);
  await waitForReview(page);

  await page.getByLabel(/Category name for Files/).fill('../../escape');
  await confirmPlan(page);

  await expect(page.getByRole('alert')).toContainText(/can't be used as a folder name/);
  expect(await snapshotTree(folder)).toEqual(before);
});
