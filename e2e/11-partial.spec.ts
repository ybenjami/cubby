import { expect, test } from '@playwright/test';
import { chmod, readFile, readdir, rm } from 'node:fs/promises';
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

// A read-only source folder is a real, deterministic way to get a partial
// move: link() into Files/ succeeds, but unlink() from the source fails.
test.skip(process.getuid?.() === 0, 'root ignores directory permissions');

test.beforeEach(async ({ page }) => {
  folder = await seedFolder([
    { path: 'a-first.txt', contents: 'first' },
    { path: 'locked/b-stuck.txt', contents: 'stuck' },
    { path: 'z-last.txt', contents: 'last' },
  ]);
  await page.goto('/');
});

test.afterEach(async () => {
  await chmod(join(folder, 'locked'), 0o755).catch(() => undefined);
  await rm(folder, { recursive: true, force: true });
});

test('a partial move is reported as partial, halts the run and blocks a blind retry', async ({
  page,
}) => {
  await typeFolder(page, folder);
  await startOrganize(page);
  await waitForReview(page);
  await chmod(join(folder, 'locked'), 0o555);

  await confirmPlan(page);
  await waitForDone(page);

  await expect(page.getByRole('heading', { level: 1 })).toContainText(/only partly moved/);
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('locked/b-stuck.txt');
  await expect(alert).toContainText('and Files/b-stuck.txt');
  await expect(alert).toContainText(/\.cubby\/journal\//);

  // Both copies exist, nothing was overwritten, and the run stopped there.
  expect(await readFile(join(folder, 'locked', 'b-stuck.txt'), 'utf8')).toBe('stuck');
  expect(await readFile(join(folder, 'Files', 'b-stuck.txt'), 'utf8')).toBe('stuck');
  expect(await readFile(join(folder, 'z-last.txt'), 'utf8')).toBe('last');
  expect((await readdir(join(folder, '.cubby'))).sort()).toEqual(['journal']);

  // Organizing again is refused until someone has looked at the journal.
  await page.getByRole('button', { name: 'Organize another folder' }).click();
  await typeFolder(page, folder);
  await startOrganize(page);
  await expect(page.getByRole('alert')).toContainText(/uncertain state/);
  await expect(page.getByRole('alert')).toContainText('locked/b-stuck.txt and Files/b-stuck.txt');
});
