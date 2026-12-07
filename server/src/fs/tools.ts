import {
  constants,
  link,
  lstat,
  mkdir,
  readFile as fsReadFile,
  readdir,
  rmdir,
  unlink,
} from 'node:fs/promises';
import { copyFile } from 'node:fs/promises';
import { scope, type ScopeRoot } from './scope.js';

const MAX_READ_BYTES = 4 * 1024;

export interface DirectoryEntry {
  readonly name: string;
  readonly isDirectory: boolean;
}

export interface ReadFileResult {
  readonly text: string;
}

export interface CreateResult {
  readonly created: string;
}

export interface RemoveResult {
  readonly removed: string;
}

export type MoveResult =
  | { readonly moved: { readonly from: string; readonly to: string } }
  | {
      readonly completed: false;
      readonly destinationCreated: true;
      readonly sourceRetained: true;
      readonly message: string;
    };

export async function listDirectory(root: ScopeRoot, path: string): Promise<DirectoryEntry[]> {
  const absolute = await scope(root, path);
  const entries = await readdir(absolute, { withFileTypes: true });
  return entries
    .filter((entry) => !entry.isSymbolicLink())
    .map((entry) => ({ name: entry.name, isDirectory: entry.isDirectory() }));
}

export async function readFile(root: ScopeRoot, path: string): Promise<ReadFileResult> {
  const absolute = await scope(root, path);
  const stat = await lstat(absolute);
  if (!stat.isFile()) throw new Error('path is not a regular file');
  if (stat.size > MAX_READ_BYTES) throw new Error('file is larger than 4 KiB');
  const buffer = await fsReadFile(absolute);
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    throw new Error('file is not valid UTF-8');
  }
  return { text };
}

export async function createSubdirectory(root: ScopeRoot, path: string): Promise<CreateResult> {
  const absolute = await scope(root, path, { missingLeaf: true });
  await mkdir(absolute);
  return { created: path };
}

export async function removeEmptySubdirectory(
  root: ScopeRoot,
  path: string,
): Promise<RemoveResult> {
  const absolute = await scope(root, path);
  if (absolute === root.absolute) throw new Error('cannot remove the root directory');
  await rmdir(absolute);
  return { removed: path };
}

export async function moveFile(root: ScopeRoot, from: string, to: string): Promise<MoveResult> {
  const source = await scope(root, from);
  const destination = await scope(root, to, { missingLeaf: true });
  const stat = await lstat(source);
  if (!stat.isFile()) throw new Error('source is not a regular file');

  try {
    await link(source, destination);
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    if (err.code === 'EEXIST') throw new Error('destination already exists');
    if (err.code !== 'EXDEV') throw error;
    // Cross-device move: fall back to an exclusive copy.
    await copyFile(source, destination, constants.COPYFILE_EXCL);
  }

  try {
    await unlink(source);
  } catch {
    return {
      completed: false,
      destinationCreated: true,
      sourceRetained: true,
      message: 'Both paths may exist. Inspect them before any retry.',
    };
  }

  return { moved: { from, to } };
}
