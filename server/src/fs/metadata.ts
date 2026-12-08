// Safe access to Cubby's own metadata directory, `<root>/.cubby/`. Memory and
// the execution journal both live here. Every path is resolved through
// `scope()` (which refuses symlink crossings) and every leaf is opened with
// O_NOFOLLOW, so a planted symlink cannot redirect a read or write outside
// the organize root.

import { randomBytes } from 'node:crypto';
import { constants, lstat, mkdir, open, rename, unlink } from 'node:fs/promises';
import { scope, ScopeError, type ScopeRoot } from './scope.js';
import { CUBBY_DIR } from './policy.js';

// O_NOFOLLOW does not exist on Windows; there the scope walk is the guard.
const NOFOLLOW = constants.O_NOFOLLOW ?? 0;

export function metadataPath(...segments: string[]): string {
  return [CUBBY_DIR, ...segments].join('/');
}

export async function resolveMetadata(
  root: ScopeRoot,
  relative: string,
  options: { readonly missingLeaf?: boolean } = {},
): Promise<string> {
  return scope(root, relative, { allowReserved: true, missingLeaf: options.missingLeaf });
}

// Creates `.cubby/<segments…>` as real directories, refusing any symlink or
// non-directory in the way. Returns the absolute path of the innermost one.
export async function ensureMetadataDir(root: ScopeRoot, ...segments: string[]): Promise<string> {
  let relative = CUBBY_DIR;
  let absolute = '';
  for (const segment of ['', ...segments]) {
    if (segment !== '') relative = `${relative}/${segment}`;
    absolute = await resolveMetadata(root, relative, { missingLeaf: true });
    try {
      await mkdir(absolute);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    const stat = await lstat(absolute);
    if (!stat.isDirectory()) throw new ScopeError(`${relative} is not a directory`);
  }
  return absolute;
}

export async function readSmallFileNoFollow(absolute: string, maxBytes: number): Promise<string> {
  const handle = await open(absolute, constants.O_RDONLY | NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new ScopeError('metadata entry is not a regular file');
    if (stat.size > maxBytes) throw new ScopeError('metadata file is too large');
    const buffer = Buffer.alloc(stat.size);
    const { bytesRead } = await handle.read(buffer, 0, stat.size, 0);
    return buffer.subarray(0, bytesRead).toString('utf8');
  } finally {
    await handle.close();
  }
}

// Writes via an exclusive, no-follow temp file and an atomic rename, so the
// target is either the old content or the new content, never a half-written
// file and never a file reached through a symlink.
export async function writeFileAtomic(
  root: ScopeRoot,
  relative: string,
  content: string,
): Promise<void> {
  const target = await resolveMetadata(root, relative, { missingLeaf: true });
  const temp = `${target}.${randomBytes(6).toString('hex')}.tmp`;
  const handle = await open(
    temp,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NOFOLLOW,
    0o600,
  );
  try {
    await handle.writeFile(content, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await rename(temp, target);
  } catch (error) {
    await unlink(temp).catch(() => undefined);
    throw error;
  }
}

export interface AppendOnlyFile {
  append(line: string): Promise<void>;
  close(): Promise<void>;
}

// Creates a new file (never reusing an existing one) and fsyncs after every
// append so each record survives a crash or a killed process.
export async function createAppendOnlyFile(absolute: string): Promise<AppendOnlyFile> {
  const handle = await open(
    absolute,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_APPEND | NOFOLLOW,
    0o600,
  );
  return {
    async append(line) {
      await handle.write(line);
      await handle.sync();
    },
    async close() {
      await handle.close();
    },
  };
}
