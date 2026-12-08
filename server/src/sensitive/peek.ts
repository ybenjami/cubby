import { constants, lstat, open } from 'node:fs/promises';
import { scope, type ScopeRoot } from '../fs/scope.js';
import { isSensitiveName } from './names.js';

export const PEEK_BYTES = 4 * 1024;

export type PeekResult =
  | {
      readonly text: string;
      readonly encoding: 'utf-8';
      readonly truncated: boolean;
    }
  | {
      readonly unreadable: true;
      readonly reason: 'sensitive-name' | 'not-regular' | 'not-utf-8' | 'absent';
    };

function basename(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? path : path.slice(i + 1);
}

export async function peekFile(root: ScopeRoot, path: string): Promise<PeekResult> {
  // The refusal for sensitive names is enforced here, not at the call site,
  // so a careless caller cannot accidentally read a credential file.
  if (isSensitiveName(basename(path))) {
    return { unreadable: true, reason: 'sensitive-name' };
  }

  let absolute: string;
  try {
    absolute = await scope(root, path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return { unreadable: true, reason: 'absent' };
    throw error;
  }

  const stat = await lstat(absolute);
  if (!stat.isFile()) return { unreadable: true, reason: 'not-regular' };

  // O_NOFOLLOW closes the gap between the scope check and the open: a leaf
  // swapped for a symlink in between is refused rather than followed.
  const handle = await open(absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  let bytes: Buffer;
  try {
    const buffer = Buffer.alloc(PEEK_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, PEEK_BYTES, 0);
    bytes = buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
  const truncated = stat.size > bytes.length;

  // Strict UTF-8. If the file is larger than the peek window, a multibyte
  // character may have been cut; trim 1-3 trailing bytes and retry before
  // giving up.
  const tryDecode = (slice: Buffer): string | null => {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(slice);
    } catch {
      return null;
    }
  };

  let text = tryDecode(bytes);
  if (text === null && truncated) {
    for (let drop = 1; drop <= 3 && text === null; drop++) {
      text = tryDecode(bytes.subarray(0, bytes.length - drop));
    }
  }
  if (text === null) return { unreadable: true, reason: 'not-utf-8' };
  return { text, encoding: 'utf-8', truncated };
}
