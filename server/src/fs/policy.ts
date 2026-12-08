// Which directory entries Cubby treats as off-limits. One module so the
// inventory, the scope check and the execution plan all agree.

export const CUBBY_DIR = '.cubby';

// Reserved segments are refused by `scope()` unless a caller explicitly opts
// in (only Cubby's own metadata code does). `.git` is reserved so that no
// tool can ever write into repository metadata, at any depth.
const RESERVED_SEGMENTS = new Set([CUBBY_DIR, '.git']);

const SYSTEM_FILES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini', 'icon\r']);

export function isReservedSegment(name: string): boolean {
  return RESERVED_SEGMENTS.has(name.toLowerCase());
}

export function isHidden(name: string): boolean {
  return name.startsWith('.');
}

export function isSystemFile(name: string): boolean {
  return SYSTEM_FILES.has(name.toLowerCase());
}

// A directory holding `.git` is a repository working tree. Moving files out
// of it would silently change the repository, so its whole subtree is left
// alone.
export function marksRepository(entryNames: readonly string[]): boolean {
  return entryNames.some((name) => name.toLowerCase() === '.git');
}
