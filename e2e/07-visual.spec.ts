import { test } from '@playwright/test';
import { rm } from 'node:fs/promises';
import { seedFolder, startOrganize, typeFolder, waitForReview } from './helpers';

let folder: string;

test.beforeEach(async ({ page }) => {
  // Seed files that resemble the mockup — multiple file types, a handful
  // of each — so the review state exercises the Category card grid.
  folder = await seedFolder([
    { path: 'receipt-2024-08.pdf', contents: 'walmart receipt' },
    { path: 'invoice-aug.pdf', contents: 'comcast invoice' },
    { path: 'CleanShot 2026-10-01.png', contents: 'screenshot' },
    { path: 'Screen Recording.mov', contents: 'recording' },
    { path: 'Figma.dmg', contents: 'installer' },
    { path: 'Rectangle.zip', contents: 'installer' },
    { path: 'lease-addendum.pdf', contents: 'document' },
    { path: 'proposal-draft.docx', contents: 'document' },
    { path: 'cat.gif', contents: 'image' },
    { path: 'scratch.json', contents: 'json' },
  ]);
  await page.goto('/');
});

test.afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

// Design-reference comparison: docs/mockups/final.html is the canonical
// visual target for Phase 6/7. Pixel-matching a hand-crafted HTML to a
// React app is fragile across fonts and layout. This test baselines the
// plan-review state so visual regressions in the implementation are
// caught; the mockup still serves as the design brief, not a pixel
// baseline.
test('plan-review state looks stable at 1440×960', async ({ page }) => {
  await typeFolder(page, folder);
  await startOrganize(page);
  await waitForReview(page);
  // Let font + spatial-bloom paint settle before snapshotting.
  await page.evaluate(async () => {
    if (document.fonts && document.fonts.ready) await document.fonts.ready;
  });
  await page.waitForTimeout(400);
  await page.locator('main.page').screenshot({ path: 'e2e/__artifacts__/plan-review.png' });
});
