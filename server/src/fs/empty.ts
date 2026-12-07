import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { removeEmptySubdirectory } from './tools.js';
import type { ScopeRoot } from './scope.js';

export interface EmptyRemovalResult {
  readonly removed: readonly string[];
  readonly skippedNonEmpty: readonly string[];
}

async function walk(
  root: ScopeRoot,
  prefix: string,
  removed: string[],
  skippedNonEmpty: string[],
  onRemove?: (path: string) => void,
): Promise<void> {
  const absolute = prefix === '' ? root.absolute : join(root.absolute, prefix);
  const entries = await readdir(absolute, { withFileTypes: true });
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  for (const entry of entries) {
    // Top-level dot-entries are off-limits (SPEC F4 and intent guard rail 6).
    // Thumbs.db is a file, so it blocks empty-removal naturally.
    if (prefix === '' && entry.name.startsWith('.')) continue;

    if (entry.isSymbolicLink()) continue;

    if (entry.isDirectory()) {
      const sub = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
      await walk(root, sub, removed, skippedNonEmpty, onRemove);
    }
  }

  if (prefix === '') return; // never remove the root

  const remaining = await readdir(absolute);
  if (remaining.length === 0) {
    await removeEmptySubdirectory(root, prefix);
    removed.push(prefix);
    onRemove?.(prefix);
  } else {
    skippedNonEmpty.push(prefix);
  }
}

export async function removeEmptyDirectories(
  root: ScopeRoot,
  onRemove?: (path: string) => void,
): Promise<EmptyRemovalResult> {
  const removed: string[] = [];
  const skippedNonEmpty: string[] = [];
  await walk(root, '', removed, skippedNonEmpty, onRemove);
  return { removed, skippedNonEmpty };
}
