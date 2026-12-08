import { ScopeError, type ScopeRoot } from '../fs/scope.js';
import { isValidCategoryName } from '../fs/categoryName.js';
import {
  ensureMetadataDir,
  metadataPath,
  readSmallFileNoFollow,
  resolveMetadata,
  writeFileAtomic,
} from '../fs/metadata.js';

export interface MemoryCategory {
  readonly name: string;
  readonly examples: readonly string[];
}

const MEMORY_FILE = 'categories.json';
const MAX_EXAMPLES = 5;
const MAX_EXAMPLE_LENGTH = 255;
const MAX_MEMORY_BYTES = 64 * 1024;

function parseMemory(text: string): MemoryCategory[] | null {
  const parsed: unknown = JSON.parse(text);
  if (!Array.isArray(parsed)) return null;
  const categories: MemoryCategory[] = [];
  for (const item of parsed) {
    if (typeof item !== 'object' || item === null) continue;
    const name = (item as { name?: unknown }).name;
    const examples = (item as { examples?: unknown }).examples;
    // The memory file is untrusted input that feeds the prompt; only names
    // that could legally become a category directory survive.
    if (!isValidCategoryName(name)) continue;
    if (!Array.isArray(examples)) continue;
    categories.push({
      name,
      examples: examples
        .filter((x): x is string => typeof x === 'string' && x.length <= MAX_EXAMPLE_LENGTH)
        .slice(0, MAX_EXAMPLES),
    });
  }
  return categories;
}

export async function readMemory(root: ScopeRoot): Promise<MemoryCategory[] | null> {
  try {
    const absolute = await resolveMetadata(root, metadataPath(MEMORY_FILE));
    return parseMemory(await readSmallFileNoFollow(absolute, MAX_MEMORY_BYTES));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // Absent, symlinked, oversized or malformed memory is treated as absent:
    // the user just re-confirms, and nothing is read through a symlink.
    if (code === 'ENOENT' || code === 'ELOOP' || error instanceof ScopeError) return null;
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

export async function writeMemory(
  root: ScopeRoot,
  categories: readonly MemoryCategory[],
): Promise<void> {
  await ensureMetadataDir(root);
  const trimmed = categories.map((category) => ({
    name: category.name,
    examples: category.examples.slice(0, MAX_EXAMPLES),
  }));
  await writeFileAtomic(root, metadataPath(MEMORY_FILE), JSON.stringify(trimmed, null, 2) + '\n');
}
