import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isReservedSegment } from './policy.js';

export class ScopeError extends Error {
  readonly code = 'SCOPE_REJECTED';
  constructor(message: string) {
    super(message);
    this.name = 'ScopeError';
  }
}

export interface ScopeRoot {
  readonly absolute: string;
}

export async function prepareRoot(directory: string): Promise<ScopeRoot> {
  const absolute = await realpath(directory);
  const stat = await lstat(absolute);
  if (!stat.isDirectory()) throw new ScopeError('root is not a directory');
  return { absolute };
}

interface ScopeOptions {
  readonly missingLeaf?: boolean;
  // Only Cubby's own metadata code (memory, journal) may reach `.cubby/`.
  readonly allowReserved?: boolean;
}

function validateInput(input: unknown, allowReserved: boolean): string {
  if (typeof input !== 'string' || input.length === 0) {
    throw new ScopeError('path must be a non-empty string');
  }
  if (input.includes('\0')) throw new ScopeError('path contains a null byte');
  if (isAbsolute(input)) throw new ScopeError('path must be relative');
  if (/^[A-Za-z]:/.test(input)) throw new ScopeError('drive letters are not allowed');
  if (input.includes('\\')) throw new ScopeError('backslashes are not allowed');
  for (const part of input.split('/')) {
    if (part === '..') throw new ScopeError('parent segments are not allowed');
    if (part === '') throw new ScopeError('empty segments are not allowed');
    if (!allowReserved && isReservedSegment(part)) {
      throw new ScopeError('path touches a reserved directory');
    }
  }
  return input;
}

async function checkWalkStep(
  current: string,
  isLeaf: boolean,
  missingLeaf: boolean,
): Promise<'ok' | 'missing-leaf'> {
  try {
    const stat = await lstat(current);
    if (stat.isSymbolicLink()) throw new ScopeError('path crosses a symbolic link');
    if (!isLeaf && !stat.isDirectory()) {
      throw new ScopeError('intermediate path segment is not a directory');
    }
    return 'ok';
  } catch (error) {
    const e = error as NodeJS.ErrnoException;
    if (e.code === 'ENOENT' && missingLeaf && isLeaf) return 'missing-leaf';
    throw error;
  }
}

export async function scope(
  root: ScopeRoot,
  input: unknown,
  options: ScopeOptions = {},
): Promise<string> {
  const valid = validateInput(input, options.allowReserved === true);
  const absolute = resolve(root.absolute, valid);
  const rel = relative(root.absolute, absolute);
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new ScopeError('resolved path is outside the root');
  }

  const walkParts = rel.length === 0 ? [] : rel.split(sep);
  let current = root.absolute;
  for (let i = 0; i < walkParts.length; i++) {
    current = join(current, walkParts[i]!);
    const isLeaf = i === walkParts.length - 1;
    const result = await checkWalkStep(current, isLeaf, options.missingLeaf === true);
    if (result === 'missing-leaf') return absolute;
  }
  return absolute;
}
