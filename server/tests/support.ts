// Shared fixtures for the server tests. Not a test file itself.

import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, readdir, readlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { MockLanguageModelV1 } from 'ai/test';

export async function makeTempDir(prefix: string): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix));
}

export async function touch(root: string, relative: string, contents = relative): Promise<void> {
  const absolute = join(root, relative);
  await mkdir(dirname(absolute), { recursive: true });
  await writeFile(absolute, contents, 'utf8');
}

// Every entry under `root` with its type, size, mtime, inode and content
// hash. Two equal snapshots mean nothing was created, removed, moved or
// written in between.
export async function snapshotTree(root: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (dir: string, prefix: string): Promise<void> => {
    for (const name of (await readdir(dir)).sort()) {
      const absolute = join(dir, name);
      const path = prefix === '' ? name : `${prefix}/${name}`;
      const stat = await lstat(absolute);
      if (stat.isSymbolicLink()) {
        out[path] = `link:${await readlink(absolute)}`;
      } else if (stat.isDirectory()) {
        out[path] = `dir:${stat.ino}:${stat.mtimeMs}`;
        await walk(absolute, path);
      } else {
        const hash = createHash('sha256')
          .update(await readFile(absolute))
          .digest('hex');
        out[path] = `file:${stat.ino}:${stat.size}:${stat.mtimeMs}:${hash}`;
      }
    }
  };
  await walk(root, '');
  return out;
}

export interface CannedPlan {
  categories: { name: string; files: string[] }[];
}

export function cannedModel(canned: CannedPlan): MockLanguageModelV1 {
  return new MockLanguageModelV1({
    defaultObjectGenerationMode: 'json',
    doGenerate: async () => ({
      rawCall: { rawPrompt: null, rawSettings: {} },
      finishReason: 'stop',
      usage: { promptTokens: 10, completionTokens: 20 },
      text: JSON.stringify(canned),
    }),
  });
}

// Puts every file id it is shown into one category, like the fixture model.
export function oneCategoryModel(name = 'Files'): MockLanguageModelV1 {
  return new MockLanguageModelV1({
    defaultObjectGenerationMode: 'json',
    doGenerate: async ({ prompt }) => {
      const text = JSON.stringify(prompt);
      const ids = [...text.matchAll(/- (f\d+) /g)].map((m) => m[1]!);
      return {
        rawCall: { rawPrompt: null, rawSettings: {} },
        finishReason: 'stop',
        usage: { promptTokens: 10, completionTokens: 20 },
        text: JSON.stringify({ categories: [{ name, files: ids }] }),
      };
    },
  });
}

export function failingModel(message = 'provider unavailable'): MockLanguageModelV1 {
  return new MockLanguageModelV1({
    defaultObjectGenerationMode: 'json',
    doGenerate: async () => {
      throw new Error(message);
    },
  });
}
