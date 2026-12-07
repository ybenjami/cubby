import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ScopeRoot } from '../fs/scope.js';

export interface MemoryCategory {
  readonly name: string;
  readonly examples: readonly string[];
}

const MEMORY_DIR = '.cubby';
const MEMORY_FILE = 'categories.json';
const MAX_EXAMPLES = 5;

function memoryPath(root: ScopeRoot): string {
  return join(root.absolute, MEMORY_DIR, MEMORY_FILE);
}

export async function readMemory(root: ScopeRoot): Promise<MemoryCategory[] | null> {
  try {
    const text = await readFile(memoryPath(root), 'utf8');
    const parsed: unknown = JSON.parse(text);
    if (!Array.isArray(parsed)) return null;
    const categories: MemoryCategory[] = [];
    for (const item of parsed) {
      if (typeof item !== 'object' || item === null) continue;
      const name = (item as { name?: unknown }).name;
      const examples = (item as { examples?: unknown }).examples;
      if (typeof name !== 'string' || name.length === 0) continue;
      if (!Array.isArray(examples)) continue;
      categories.push({
        name,
        examples: examples.filter((x): x is string => typeof x === 'string').slice(0, MAX_EXAMPLES),
      });
    }
    return categories;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return null;
    // Malformed file is treated as absent so a corrupted memory never breaks
    // the propose flow — the user just re-confirms.
    return null;
  }
}

export async function writeMemory(
  root: ScopeRoot,
  categories: readonly MemoryCategory[],
): Promise<void> {
  const dir = join(root.absolute, MEMORY_DIR);
  await mkdir(dir, { recursive: true });
  const trimmed = categories.map((category) => ({
    name: category.name,
    examples: category.examples.slice(0, MAX_EXAMPLES),
  }));
  await writeFile(memoryPath(root), JSON.stringify(trimmed, null, 2) + '\n', 'utf8');
}
