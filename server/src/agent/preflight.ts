import { lstat, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, resolve, sep } from 'node:path';

export type PreflightError = 'not-a-directory' | 'refused-system-path' | 'not-found';

export type PreflightResult =
  | { readonly ok: true; readonly resolved: string }
  | { readonly ok: false; readonly reason: PreflightError };

// Paths we refuse to treat as an organize target. Both the user-typed input
// (pre-realpath) and the resolved target (post-realpath) are checked against
// this list, so macOS symlinks like /etc -> /private/etc are caught no matter
// which form arrives. See SPEC Concern 7.
function refusedExactPaths(): readonly string[] {
  const home = homedir();
  return [
    '/',
    '/etc',
    '/private/etc', // macOS: /etc resolves here
    '/System',
    '/Library',
    '/bin',
    '/sbin',
    '/usr',
    '/var',
    '/private',
    'C:\\',
    'C:\\Windows',
    'C:\\Program Files',
    'C:\\Program Files (x86)',
    home,
  ];
}

function hasSystemPrefix(absolute: string): boolean {
  const prefixes = [
    '/System/',
    '/bin/',
    '/sbin/',
    '/usr/',
    '/private/etc/',
    'C:\\Windows\\',
    'C:\\Program Files\\',
    'C:\\Program Files (x86)\\',
  ];
  for (const prefix of prefixes) {
    if (absolute.startsWith(prefix)) return true;
  }
  return false;
}

function stripTrailingSeparator(absolute: string): string {
  return absolute.endsWith(sep) && absolute !== sep ? absolute.slice(0, -1) : absolute;
}

function isRefused(absolute: string): boolean {
  const normalized = stripTrailingSeparator(absolute);
  for (const refused of refusedExactPaths()) {
    if (normalized === refused) return true;
  }
  return hasSystemPrefix(normalized);
}

export async function preflightPath(folder: unknown): Promise<PreflightResult> {
  if (typeof folder !== 'string' || folder.length === 0 || !isAbsolute(folder)) {
    return { ok: false, reason: 'not-a-directory' };
  }

  const normalizedInput = resolve(folder);

  // Pre-realpath check catches the typed-in form (e.g. `/etc` on macOS before
  // its symlink is followed) so we refuse the intent, not just the result.
  if (isRefused(normalizedInput)) return { ok: false, reason: 'refused-system-path' };

  let resolvedPath: string;
  try {
    resolvedPath = await realpath(normalizedInput);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return { ok: false, reason: 'not-found' };
    throw error;
  }

  // Post-realpath check catches symlinks that end up inside a refused tree.
  if (isRefused(resolvedPath)) return { ok: false, reason: 'refused-system-path' };

  const stat = await lstat(resolvedPath);
  if (!stat.isDirectory()) return { ok: false, reason: 'not-a-directory' };

  return { ok: true, resolved: stripTrailingSeparator(resolvedPath) };
}
