import { expect, test } from '@playwright/test';
import { rm } from 'node:fs/promises';
import { seedFolder, snapshotTree, startOrganize, typeFolder, waitForReview } from './helpers';

let folder: string;

test.beforeEach(async ({ page }) => {
  folder = await seedFolder([
    { path: 'top.txt' },
    { path: 'one/invoice.pdf', contents: 'first' },
    { path: 'two/invoice.pdf', contents: 'second' },
    { path: 'deep/nested/credentials.json', contents: '{"k":1}' },
    { path: 'deep/nested/notes.md' },
  ]);
  await page.goto('/');
});

test.afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

test('generating and then rejecting a proposal leaves the folder byte-for-byte unchanged', async ({
  page,
}) => {
  const before = await snapshotTree(folder);

  await typeFolder(page, folder);
  await startOrganize(page);
  await waitForReview(page);

  // The review describes the folder as it is, not as if it had been flattened.
  await expect(page.getByText(/Nothing has moved yet/)).toBeVisible();
  await expect(page.getByText('deep/nested/credentials.json')).toBeVisible();
  expect(await snapshotTree(folder)).toEqual(before);

  await page.getByRole('button', { name: 'Start over' }).click();
  await expect(page.getByRole('heading', { name: /Pick a folder/ })).toBeVisible();
  expect(await snapshotTree(folder)).toEqual(before);
});

test('abandoning a proposal by reloading the page leaves the folder unchanged', async ({
  page,
}) => {
  const before = await snapshotTree(folder);

  await typeFolder(page, folder);
  await startOrganize(page);
  await waitForReview(page);
  await page.reload();

  await expect(page.getByRole('heading', { name: /Pick a folder/ })).toBeVisible();
  expect(await snapshotTree(folder)).toEqual(before);
});
