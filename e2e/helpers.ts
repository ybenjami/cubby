import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Page } from '@playwright/test';

export async function seedFolder(files: { path: string; contents?: string }[]): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'cubby-e2e-'));
  for (const file of files) {
    const absolute = join(folder, file.path);
    await mkdir(dirname(absolute), { recursive: true });
    await writeFile(absolute, file.contents ?? file.path, 'utf8');
  }
  return folder;
}

export async function typeFolder(page: Page, folder: string): Promise<void> {
  const input = page.getByRole('textbox', { name: 'folder path' });
  await input.fill(folder);
}

export async function startOrganize(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Organize' }).click();
}

export async function waitForReview(page: Page): Promise<void> {
  await page.getByRole('heading', { name: "Here's your plan." }).waitFor();
}

export async function confirmPlan(page: Page): Promise<void> {
  await page.getByRole('button', { name: /^Confirm and move/ }).click();
}

export async function waitForDone(page: Page): Promise<void> {
  await page
    .getByRole('heading', { name: /^(Moved|Cancelled|Something stopped|Stopped)/ })
    .waitFor({ timeout: 20_000 });
}

// Every entry under `root` with its type, inode, mtime and content hash.
// Equal snapshots mean nothing was created, removed, moved or written.
export async function snapshotTree(root: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (dir: string, prefix: string): Promise<void> => {
    for (const name of (await readdir(dir)).sort()) {
      const absolute = join(dir, name);
      const path = prefix === '' ? name : `${prefix}/${name}`;
      const stat = await lstat(absolute);
      if (stat.isDirectory()) {
        out[path] = `dir:${stat.ino}:${stat.mtimeMs}`;
        await walk(absolute, path);
      } else {
        const hash = createHash('sha256')
          .update(await readFile(absolute))
          .digest('hex');
        out[path] = `file:${stat.ino}:${stat.mtimeMs}:${hash}`;
      }
    }
  };
  await walk(root, '');
  return out;
}
