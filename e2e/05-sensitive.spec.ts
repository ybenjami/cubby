import { expect, test } from '@playwright/test';
import { readdir, rm } from 'node:fs/promises';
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
  folder = await seedFolder([
    { path: 'note.md', contents: 'plain notes' },
    { path: '.env', contents: 'OPENAI_API_KEY=example' },
  ]);
  await page.goto('/');
});

test.afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

test('a sensitive file shows up in the review block and defaults to Leave in place', async ({
  page,
}) => {
  await typeFolder(page, folder);
  await startOrganize(page);
  await waitForReview(page);

  // The sensitive block appears with .env listed.
  await expect(page.getByText('.env', { exact: true })).toBeVisible();
  await expect(page.getByText(/need(s)? your call/)).toBeVisible();

  // The default decision is Leave in place — move defaults do not kick in.
  const group = page.getByRole('radiogroup', { name: /What to do with \.env/ });
  const leaveLabel = group.getByText('Leave in place');
  await expect(leaveLabel).toHaveClass(/on/);

  // Confirming the plan with the default leaves .env at the root.
  await confirmPlan(page);
  await waitForDone(page);
  const entries = await readdir(folder);
  expect(entries).toContain('.env');
  // The non-sensitive file moves into Files/.
  expect(entries).toContain('Files');
});
