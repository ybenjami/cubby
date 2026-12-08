import { lstat, readdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, relative, resolve, sep } from 'node:path';
import { CUBBY_DIR, isHidden, marksRepository } from '../fs/policy.js';

export type PreflightError =
  | 'not-a-directory'
  | 'refused-system-path'
  | 'not-found'
  | 'outside-allowed-root'
  | 'protected-folder';

export type PreflightResult =
  | { readonly ok: true; readonly resolved: string }
  | { readonly ok: false; readonly reason: PreflightError };

export interface PreflightOptions {
  // Absolute directories the organize target must sit strictly inside.
  readonly allowedRoots?: readonly string[];
}

// Application data folders directly under the home directory. Organizing
// them would break installed apps, so they are refused like hidden folders.
const PROTECTED_HOME_CHILDREN = new Set(['library', 'appdata', 'applications']);

// Defense in depth on top of the allowlist: these are refused no matter what
// CUBBY_ALLOWED_ROOTS says. Both the typed input (pre-realpath) and the
// resolved target are checked, so macOS symlinks like /etc -> /private/etc
// are caught in either form. See SPEC Concern 7.
function refusedExactPaths(): readonly string[] {
  return [
    '/',
    '/etc',
    '/private/etc',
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
    homedir(),
  ];
}

const SYSTEM_PREFIXES = [
  '/System/',
  '/bin/',
  '/sbin/',
  '/usr/',
  '/private/etc/',
  'C:\\Windows\\',
  'C:\\Program Files\\',
  'C:\\Program Files (x86)\\',
];

function stripTrailingSeparator(absolute: string): string {
  return absolute.endsWith(sep) && absolute !== sep ? absolute.slice(0, -1) : absolute;
}

function isRefused(absolute: string): boolean {
  const normalized = stripTrailingSeparator(absolute);
  if (refusedExactPaths().includes(normalized)) return true;
  return SYSTEM_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

// CUBBY_ALLOWED_ROOTS is a PATH-style list (`:` on Unix, `;` on Windows).
// Unset means the user's home directory.
export function configuredAllowedRoots(): readonly string[] {
  const configured = process.env.CUBBY_ALLOWED_ROOTS;
  if (!configured) return [homedir()];
  return configured.split(delimiter).filter((entry) => entry.length > 0 && isAbsolute(entry));
}

async function canonicalRoots(roots: readonly string[]): Promise<string[]> {
  const canonical: string[] = [];
  for (const root of roots) {
    try {
      canonical.push(stripTrailingSeparator(await realpath(root)));
    } catch {
      // A configured root that does not exist simply admits nothing.
    }
  }
  return canonical;
}

// Returns the path segments below the allowed root that contains `target`,
// or null if `target` is not strictly inside any root.
function segmentsBelowRoot(
  target: string,
  roots: readonly string[],
): { root: string; segments: string[] } | null {
  for (const root of roots) {
    const rel = relative(root, target);
    if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) continue;
    return { root, segments: rel.split(sep) };
  }
  return null;
}

async function isProtectedTarget(
  target: string,
  inside: { root: string; segments: string[] },
): Promise<boolean> {
  if (inside.segments.some(isHidden)) return true;
  const first = inside.segments[0]?.toLowerCase() ?? '';
  const underHome = inside.root === stripTrailingSeparator(await realpath(homedir()));
  if (underHome && PROTECTED_HOME_CHILDREN.has(first)) return true;
  const entries = await readdir(target, { withFileTypes: true });
  // A repository working tree is never reorganized.
  if (marksRepository(entries.map((entry) => entry.name))) return true;
  // Cubby's metadata must be a real directory; a planted symlink or file
  // there could redirect the memory or journal writes.
  const metadata = entries.find((entry) => entry.name === CUBBY_DIR);
  return metadata !== undefined && !metadata.isDirectory();
}

async function resolveExisting(input: string): Promise<string | PreflightError> {
  try {
    return stripTrailingSeparator(await realpath(input));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'not-found';
    throw error;
  }
}

export async function preflightPath(
  folder: unknown,
  options: PreflightOptions = {},
): Promise<PreflightResult> {
  if (typeof folder !== 'string' || folder.length === 0 || !isAbsolute(folder)) {
    return { ok: false, reason: 'not-a-directory' };
  }
  const normalizedInput = resolve(folder);
  if (isRefused(normalizedInput)) return { ok: false, reason: 'refused-system-path' };

  const resolved = await resolveExisting(normalizedInput);
  if (resolved === 'not-found') return { ok: false, reason: 'not-found' };
  if (isRefused(resolved)) return { ok: false, reason: 'refused-system-path' };
  if (!(await lstat(resolved)).isDirectory()) return { ok: false, reason: 'not-a-directory' };

  const roots = await canonicalRoots(options.allowedRoots ?? configuredAllowedRoots());
  const inside = segmentsBelowRoot(resolved, roots);
  if (inside === null) return { ok: false, reason: 'outside-allowed-root' };
  if (await isProtectedTarget(resolved, inside)) return { ok: false, reason: 'protected-folder' };

  return { ok: true, resolved };
}
