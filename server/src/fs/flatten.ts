import { readdir } from 'node:fs/promises';
import { join, parse } from 'node:path';
import { moveFile } from './tools.js';
import type { ScopeRoot } from './scope.js';

export type SkipReason =
  | 'top-level-dot-directory'
  | 'top-level-dot-file'
  | 'top-level-system-file'
  | 'symlink'
  | 'non-regular';

export interface FlattenMove {
  readonly from: string;
  readonly to: string;
}

export interface FlattenSkipped {
  readonly path: string;
  readonly reason: SkipReason;
}

export interface FlattenPlan {
  readonly moves: readonly FlattenMove[];
  readonly skipped: readonly FlattenSkipped[];
  readonly collisionsResolved: number;
  // Every regular file we would keep (at root or in subdirs). Used by the
  // preflight 500-file cap before executeFlatten runs.
  readonly totalFiles: number;
}

// The only non-dot top-level entry we treat the same way the SPEC/intent
// treats .DS_Store and friends.
const TOP_LEVEL_SYSTEM_FILES = new Set(['Thumbs.db']);

interface WalkedFile {
  readonly subpath: string;
}

async function walk(
  rootAbsolute: string,
  prefix: string,
  files: WalkedFile[],
  skipped: FlattenSkipped[],
): Promise<void> {
  const absolute = prefix === '' ? rootAbsolute : join(rootAbsolute, prefix);
  const entries = await readdir(absolute, { withFileTypes: true });
  // Stable, locale-independent order so the plan is reproducible.
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  for (const entry of entries) {
    const subpath = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    const atTop = prefix === '';

    if (atTop && entry.name.startsWith('.')) {
      if (entry.isDirectory()) {
        skipped.push({ path: subpath, reason: 'top-level-dot-directory' });
      } else if (entry.isFile()) {
        skipped.push({ path: subpath, reason: 'top-level-dot-file' });
      } else {
        skipped.push({ path: subpath, reason: 'non-regular' });
      }
      continue;
    }

    if (atTop && TOP_LEVEL_SYSTEM_FILES.has(entry.name)) {
      skipped.push({ path: subpath, reason: 'top-level-system-file' });
      continue;
    }

    if (entry.isSymbolicLink()) {
      skipped.push({ path: subpath, reason: 'symlink' });
      continue;
    }

    if (entry.isDirectory()) {
      await walk(rootAbsolute, subpath, files, skipped);
      continue;
    }

    if (entry.isFile()) {
      files.push({ subpath });
      continue;
    }

    skipped.push({ path: subpath, reason: 'non-regular' });
  }
}

export async function planFlatten(root: ScopeRoot): Promise<FlattenPlan> {
  const files: WalkedFile[] = [];
  const skipped: FlattenSkipped[] = [];
  await walk(root.absolute, '', files, skipped);

  // Deterministic order for collision resolution.
  files.sort((a, b) => (a.subpath < b.subpath ? -1 : a.subpath > b.subpath ? 1 : 0));

  const taken = new Set<string>();
  // Pre-seed names already at the root — they stay put and own those names.
  for (const file of files) {
    if (!file.subpath.includes('/')) taken.add(file.subpath);
  }

  const moves: FlattenMove[] = [];
  let collisionsResolved = 0;

  for (const file of files) {
    if (!file.subpath.includes('/')) continue; // already at root, no move
    const base = file.subpath.slice(file.subpath.lastIndexOf('/') + 1);
    let target = base;
    if (taken.has(base)) {
      const { name, ext } = parse(base);
      let n = 2;
      while (taken.has(`${name} (${n})${ext}`)) n++;
      target = `${name} (${n})${ext}`;
      collisionsResolved++;
    }
    taken.add(target);
    moves.push({ from: file.subpath, to: target });
  }

  return { moves, skipped, collisionsResolved, totalFiles: files.length };
}

export async function executeFlatten(
  root: ScopeRoot,
  plan: FlattenPlan,
  onMove?: (move: FlattenMove) => void,
): Promise<void> {
  for (const move of plan.moves) {
    await moveFile(root, move.from, move.to);
    onMove?.(move);
  }
}
