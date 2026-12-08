import {
  constants,
  copyFile,
  link,
  lstat,
  mkdir,
  readFile as fsReadFile,
  readdir,
  rmdir,
  unlink,
} from 'node:fs/promises';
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

// Moves are non-overwriting: `link` (or an exclusive copy across devices)
// creates the destination only if nothing is there, then the source is
// unlinked. The outcome is a discriminated union so every caller has to
// decide what a partial move means for it; nothing is thrown for a
// filesystem failure.
export type MoveOutcome =
  | { readonly status: 'moved'; readonly from: string; readonly to: string }
  | {
      readonly status: 'partial';
      readonly from: string;
      readonly to: string;
      readonly message: string;
    }
  | {
      readonly status: 'failed';
      readonly from: string;
      readonly to: string;
      readonly error: string;
    };

export interface MoveRequest {
  readonly from: string;
  readonly to: string;
}

// The filesystem calls a move makes, injectable so tests can simulate a
// failure at each step deterministically.
export interface MoveOps {
  readonly link: (source: string, destination: string) => Promise<void>;
  readonly unlink: (path: string) => Promise<void>;
  readonly copyFile: (source: string, destination: string, mode: number) => Promise<void>;
}

export const nodeMoveOps: MoveOps = { link, unlink, copyFile };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function exists(absolute: string): Promise<boolean> {
  try {
    await lstat(absolute);
    return true;
  } catch {
    return false;
  }
}

// Returns null once the destination holds the file, or the outcome to report
// if it does not.
async function placeDestination(
  source: string,
  destination: string,
  ops: MoveOps,
): Promise<{ readonly status: 'failed' | 'partial'; readonly detail: string } | null> {
  try {
    await ops.link(source, destination);
    return null;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EEXIST') return { status: 'failed', detail: 'destination already exists' };
    if (code !== 'EXDEV') return { status: 'failed', detail: errorMessage(error) };
  }
  try {
    await ops.copyFile(source, destination, constants.COPYFILE_EXCL);
    return null;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EEXIST') return { status: 'failed', detail: 'destination already exists' };
    if (await exists(destination)) {
      return {
        status: 'partial',
        detail: `Copy failed after the destination was created (${errorMessage(error)}). The destination may be incomplete; the source is intact.`,
      };
    }
    return { status: 'failed', detail: errorMessage(error) };
  }
}

export async function moveFile(
  root: ScopeRoot,
  request: MoveRequest,
  ops: MoveOps = nodeMoveOps,
): Promise<MoveOutcome> {
  const { from, to } = request;
  let source: string;
  let destination: string;
  try {
    source = await scope(root, from);
    destination = await scope(root, to, { missingLeaf: true });
    const stat = await lstat(source);
    if (!stat.isFile())
      return { status: 'failed', from, to, error: 'source is not a regular file' };
  } catch (error) {
    return { status: 'failed', from, to, error: errorMessage(error) };
  }

  const placed = await placeDestination(source, destination, ops);
  if (placed?.status === 'failed') return { status: 'failed', from, to, error: placed.detail };
  if (placed?.status === 'partial') return { status: 'partial', from, to, message: placed.detail };

  try {
    await ops.unlink(source);
  } catch (error) {
    return {
      status: 'partial',
      from,
      to,
      message: `The destination was created but the source could not be removed (${errorMessage(error)}). Both paths exist; inspect them before any retry.`,
    };
  }
  return { status: 'moved', from, to };
}
