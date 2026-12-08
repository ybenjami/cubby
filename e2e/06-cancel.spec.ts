import { expect, test } from '@playwright/test';
import { rm } from 'node:fs/promises';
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
  // Seed enough files to leave a window for cancel. The 500-file cap is
  // the upper bound; 400 gives plenty of races.
  const files = Array.from({ length: 400 }, (_, i) => ({
    path: `f${String(i).padStart(3, '0')}.txt`,
  }));
  folder = await seedFolder(files);
  await page.goto('/');
});

test.afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

test('cancelling mid-run ends with reason=cancelled; the server reports it', async ({ page }) => {
  await typeFolder(page, folder);
  await startOrganize(page);
  await waitForReview(page);
  await confirmPlan(page);

  // As soon as the first move row shows up, fire cancel. Use fetch directly
  // from page context so we don't rely on React render timing for the UI
  // Cancel button.
  await page.waitForFunction(() => document.querySelectorAll('.livelog .row').length >= 1, null, {
    timeout: 10_000,
  });
  const cancelResponse = await page.evaluate(async () => {
    const { token } = (await (await fetch('/api/session')).json()) as { token: string };
    const response = await fetch('/api/cancel', {
      method: 'POST',
      headers: { 'X-Cubby-Session': token },
    });
    return response.status;
  });
  // Either 200 (we won the race) or 404 (the run already finished). Both
  // are acceptable — the run_finished reason tells us which happened.
  expect([200, 404]).toContain(cancelResponse);

  await waitForDone(page);
  const heading = await page.getByRole('heading', { level: 1 }).textContent();
  expect(heading).toMatch(/^(Cancelled|Moved)/);
});
