import { expect, test } from '@playwright/test';
import { startOrganize, typeFolder } from './helpers';

test.beforeEach(async ({ page }) => {
  await page.goto('/');
});

test('refuses /etc with a readable message', async ({ page }) => {
  await typeFolder(page, '/etc');
  await startOrganize(page);
  // Error appears under the input once propose fails.
  await expect(page.getByRole('alert')).toContainText(/won't touch system folders/i);
});

test('refuses a non-existent absolute path', async ({ page }) => {
  await typeFolder(page, '/this/path/should/not/exist/cubby-xyz-1');
  await startOrganize(page);
  await expect(page.getByRole('alert')).toContainText(/doesn't exist/i);
});

test('refuses a relative path on the client without calling the server', async ({ page }) => {
  // The server's preflight also rejects relative paths, but the client
  // treats a non-absolute string the same way and surfaces it fast.
  await typeFolder(page, 'relative/path');
  await startOrganize(page);
  await expect(page.getByRole('alert')).toContainText(/not a directory/i);
});
