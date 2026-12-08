import { expect, test } from '@playwright/test';
import { readFile, readdir, rm } from 'node:fs/promises';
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
  folder = await seedFolder([
    { path: 'one/invoice.pdf', contents: 'first' },
    { path: 'two/invoice.pdf', contents: 'second' },
    { path: 'keys/deploy/id_rsa', contents: 'PRIVATE KEY' },
    { path: 'keys/deploy/readme.txt', contents: 'notes' },
    { path: 'project/.git/HEAD', contents: 'ref: refs/heads/main' },
    { path: 'project/src/index.ts', contents: 'export {}' },
  ]);
  await page.goto('/');
});

test.afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

test('duplicates are preserved, nested sensitive files and repositories stay put', async ({
  page,
}) => {
  await typeFolder(page, folder);
  await startOrganize(page);
  await waitForReview(page);

  // The nested key is flagged with its real location and defaults to Leave.
  const group = page.getByRole('radiogroup', { name: 'What to do with keys/deploy/id_rsa' });
  await expect(group.getByText('Leave in place')).toHaveClass(/on/);

  await confirmPlan(page);
  await waitForDone(page);
  await expect(page.getByRole('heading', { level: 1 })).toContainText(
    /Moved 3 files into 1 folders/,
  );

  // Both invoices survive under distinct names; nothing was overwritten.
  expect(await readFile(join(folder, 'Files', 'invoice.pdf'), 'utf8')).toBe('first');
  expect(await readFile(join(folder, 'Files', 'invoice (2).pdf'), 'utf8')).toBe('second');
  // The key never moved; its folder is kept because it is not empty.
  expect(await readFile(join(folder, 'keys', 'deploy', 'id_rsa'), 'utf8')).toBe('PRIVATE KEY');
  // The nested repository was not touched.
  expect((await readdir(join(folder, 'project'))).sort()).toEqual(['.git', 'src']);
  // Emptied folders are gone; the rest remain.
  expect((await readdir(folder)).sort()).toEqual(['.cubby', 'Files', 'keys', 'project']);
});
