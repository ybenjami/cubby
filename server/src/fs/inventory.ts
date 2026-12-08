// Read-only walk of the organize folder. Produces a virtual inventory — every
// candidate file with its original relative path, a stable id and a stat
// fingerprint — without touching the filesystem. The proposal is built from
// this; nothing moves until the user approves an execution plan.

import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { ScopeRoot } from './scope.js';
import { isHidden, isReservedSegment, isSystemFile, marksRepository } from './policy.js';

// Inventory and execution compare this to detect a file that changed or was
// replaced between proposal and execution.
export interface Fingerprint {
  readonly dev: number;
  readonly ino: number;
  readonly size: number;
  readonly mtimeMs: number;
}

export interface InventoryFile {
  readonly id: string;
  readonly path: string;
  readonly name: string;
  readonly hidden: boolean;
  readonly fingerprint: Fingerprint;
}

export type SkipReason =
  | 'hidden-directory'
  | 'reserved'
  | 'repository'
  | 'system-file'
  | 'symlink'
  | 'non-regular'
  | 'too-deep';

export interface InventorySkip {
  readonly path: string;
  readonly reason: SkipReason;
}

export interface Inventory {
  readonly files: readonly InventoryFile[];
  readonly skipped: readonly InventorySkip[];
  // Every non-protected subdirectory walked. Only these can ever be removed
  // after execution, and only if the approved plan emptied them.
  readonly directories: readonly string[];
}

const MAX_DEPTH = 32;

interface Accumulator {
  files: Omit<InventoryFile, 'id'>[];
  skipped: InventorySkip[];
  directories: string[];
}

export function fingerprintOf(stat: {
  dev: number;
  ino: number;
  size: number;
  mtimeMs: number;
}): Fingerprint {
  return { dev: stat.dev, ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs };
}

export function sameFingerprint(a: Fingerprint, b: Fingerprint): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs;
}

function byName(a: { name: string }, b: { name: string }): number {
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

function childPath(prefix: string, name: string): string {
  return prefix === '' ? name : `${prefix}/${name}`;
}

async function visitDirectory(
  root: ScopeRoot,
  path: string,
  depth: number,
  acc: Accumulator,
): Promise<void> {
  const name = path.slice(path.lastIndexOf('/') + 1);
  if (isReservedSegment(name)) return void acc.skipped.push({ path, reason: 'reserved' });
  if (isHidden(name)) return void acc.skipped.push({ path, reason: 'hidden-directory' });
  if (depth > MAX_DEPTH) return void acc.skipped.push({ path, reason: 'too-deep' });
  // Re-check right before descending: readdir follows a symlink, so a
  // directory swapped for one after the parent listing must not be entered.
  const absolute = join(root.absolute, path);
  const stat = await lstat(absolute);
  if (!stat.isDirectory()) return void acc.skipped.push({ path, reason: 'symlink' });
  if (marksRepository(await readdir(absolute))) {
    return void acc.skipped.push({ path, reason: 'repository' });
  }
  acc.directories.push(path);
  await walk(root, path, depth, acc);
}

async function visitFile(root: ScopeRoot, path: string, acc: Accumulator): Promise<void> {
  const name = path.slice(path.lastIndexOf('/') + 1);
  if (isSystemFile(name)) return void acc.skipped.push({ path, reason: 'system-file' });
  const stat = await lstat(join(root.absolute, path));
  if (!stat.isFile()) return void acc.skipped.push({ path, reason: 'non-regular' });
  acc.files.push({ path, name, hidden: isHidden(name), fingerprint: fingerprintOf(stat) });
}

async function walk(root: ScopeRoot, prefix: string, depth: number, acc: Accumulator) {
  const absolute = prefix === '' ? root.absolute : join(root.absolute, prefix);
  const entries = await readdir(absolute, { withFileTypes: true });
  entries.sort(byName);
  for (const entry of entries) {
    const path = childPath(prefix, entry.name);
    if (entry.isSymbolicLink()) acc.skipped.push({ path, reason: 'symlink' });
    else if (entry.isDirectory()) await visitDirectory(root, path, depth + 1, acc);
    else if (entry.isFile()) await visitFile(root, path, acc);
    else acc.skipped.push({ path, reason: 'non-regular' });
  }
}

export async function scanInventory(root: ScopeRoot): Promise<Inventory> {
  const acc: Accumulator = { files: [], skipped: [], directories: [] };
  await walk(root, '', 0, acc);
  // Code-point order of the original relative path makes ids and duplicate
  // naming reproducible across runs on the same tree.
  const sorted = [...acc.files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const files = sorted.map((file, index) => ({ id: `f${index + 1}`, ...file }));
  return { files, skipped: acc.skipped, directories: acc.directories };
}
