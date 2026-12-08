// Turns an approved proposal plus the user's edits into a concrete list of
// filesystem operations, and validates all of it against the live folder
// before a single mutation happens. Every source is re-checked against its
// inventory fingerprint, every category name is checked as a safe single
// directory, and every destination is chosen so it never overwrites.

import { lstat, readdir } from 'node:fs/promises';
import { parse } from 'node:path';
import { scope, type ScopeRoot } from '../fs/scope.js';
import { categoryNameProblem } from '../fs/categoryName.js';
import { sameFingerprint, fingerprintOf, type Fingerprint } from '../fs/inventory.js';
import type { PlanFile, StoredPlan } from '../plans/store.js';

export const CONFIDENTIAL = 'CONFIDENTIAL';

export type SensitiveAction =
  | { readonly action: 'leave' }
  | { readonly action: 'move'; readonly category: string };

export interface ExecuteRequest {
  readonly renames?: Readonly<Record<string, string>>;
  readonly sensitiveDecisions?: Readonly<Record<string, SensitiveAction>>;
}

export interface CreateOperation {
  readonly opId: string;
  readonly kind: 'create_subdirectory';
  readonly path: string;
}

export interface MoveOperation {
  readonly opId: string;
  readonly kind: 'move_file';
  readonly fileId: string;
  readonly from: string;
  readonly to: string;
  readonly category: string;
  readonly sensitive: boolean;
  readonly fingerprint: Fingerprint;
}

export interface RemoveOperation {
  readonly opId: string;
  readonly kind: 'remove_empty_subdirectory';
  readonly path: string;
}

export type PlannedOperation = CreateOperation | MoveOperation | RemoveOperation;

export interface InPlaceFile {
  readonly path: string;
  readonly category: string;
  readonly sensitive: boolean;
}

export interface ExecutionPlan {
  readonly folder: string;
  readonly categories: readonly string[];
  // Creates then moves, in execution order. Any failure halts the run.
  readonly operations: readonly (CreateOperation | MoveOperation)[];
  // Runs only after every operation succeeded. Never removes a non-empty
  // directory and never one the inventory did not walk.
  readonly cleanup: readonly RemoveOperation[];
  // Files already sitting where the plan would put them.
  readonly inPlace: readonly InPlaceFile[];
}

export type PlanProblemReason =
  | 'unknown-category'
  | 'invalid-category-name'
  | 'unknown-sensitive-file'
  | 'unknown-target-category'
  | 'invalid-decision'
  | 'category-path-blocked'
  | 'stale-plan';

export interface PlanProblem {
  readonly ok: false;
  readonly reason: PlanProblemReason;
  readonly name: string;
  readonly detail?: string;
}

function problem(reason: PlanProblemReason, name: string, detail?: string): PlanProblem {
  return detail === undefined ? { ok: false, reason, name } : { ok: false, reason, name, detail };
}

// Own properties only: a category named "constructor" or "toString" must not
// resolve to something inherited from Object.prototype.
function finalName(renames: Readonly<Record<string, string>>, name: string): string {
  return Object.hasOwn(renames, name) ? renames[name]! : name;
}

function validateRenames(stored: StoredPlan, request: ExecuteRequest): PlanProblem | null {
  const categoryNames = new Set(stored.categories.map((c) => c.name));
  for (const [oldName, newName] of Object.entries(request.renames ?? {})) {
    if (!categoryNames.has(oldName)) return problem('unknown-category', oldName);
    const reason = categoryNameProblem(newName);
    if (reason !== null) return problem('invalid-category-name', String(newName), reason);
  }
  return null;
}

function validateDecisions(stored: StoredPlan, request: ExecuteRequest): PlanProblem | null {
  const sensitiveIds = new Set(stored.sensitiveFiles.map((f) => f.id));
  const renames = request.renames ?? {};
  const targets = new Set(stored.categories.map((c) => finalName(renames, c.name)));
  for (const [id, decision] of Object.entries(request.sensitiveDecisions ?? {})) {
    if (!sensitiveIds.has(id)) return problem('unknown-sensitive-file', id);
    if (decision?.action === 'leave') continue;
    if (decision?.action !== 'move') return problem('invalid-decision', id);
    if (decision.category !== CONFIDENTIAL && !targets.has(decision.category)) {
      return problem('unknown-target-category', String(decision.category));
    }
  }
  return null;
}

// Structural checks that need no filesystem access.
export function validateExecuteRequest(
  stored: StoredPlan,
  request: ExecuteRequest,
): { readonly ok: true } | PlanProblem {
  return validateRenames(stored, request) ?? validateDecisions(stored, request) ?? { ok: true };
}

// Final category → file ids after renames and sensitive decisions. Names that
// differ only by case are merged, because on a case-insensitive filesystem
// they are the same directory.
export function buildFinalCategories(
  stored: StoredPlan,
  request: ExecuteRequest,
): { name: string; fileIds: string[] }[] {
  const byKey = new Map<string, { name: string; fileIds: string[] }>();
  const add = (name: string, ids: readonly string[]): void => {
    const key = name.toLowerCase();
    const bucket = byKey.get(key) ?? { name, fileIds: [] };
    bucket.fileIds.push(...ids);
    byKey.set(key, bucket);
  };
  const renames = request.renames ?? {};
  for (const cat of stored.categories) add(finalName(renames, cat.name), cat.fileIds);
  const sensitiveIds = new Set(stored.sensitiveFiles.map((f) => f.id));
  for (const [id, decision] of Object.entries(request.sensitiveDecisions ?? {})) {
    if (sensitiveIds.has(id) && decision.action === 'move') add(decision.category, [id]);
  }
  return [...byKey.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

interface CategoryDirectory {
  readonly exists: boolean;
  readonly taken: Set<string>;
}

async function inspectCategoryDirectory(
  root: ScopeRoot,
  name: string,
): Promise<CategoryDirectory | PlanProblem> {
  let absolute: string;
  try {
    absolute = await scope(root, name, { missingLeaf: true });
  } catch (error) {
    return problem('category-path-blocked', name, (error as Error).message);
  }
  try {
    const stat = await lstat(absolute);
    if (!stat.isDirectory()) return problem('category-path-blocked', name, 'not a directory');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return { exists: false, taken: new Set() };
    throw error;
  }
  const entries = await readdir(absolute);
  return { exists: true, taken: new Set(entries.map((entry) => entry.toLowerCase())) };
}

async function checkSource(root: ScopeRoot, file: PlanFile): Promise<PlanProblem | null> {
  try {
    const stat = await lstat(await scope(root, file.path));
    if (stat.isFile() && sameFingerprint(fingerprintOf(stat), file.fingerprint)) return null;
    return problem('stale-plan', file.path, 'the file changed since the proposal');
  } catch {
    return problem('stale-plan', file.path, 'the file is gone or unreachable');
  }
}

// `invoice.pdf` → `invoice (2).pdf`, `invoice (3).pdf`, … Comparison is
// case-insensitive so the result is safe on every filesystem.
export function uniqueName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name.toLowerCase())) return name;
  const { name: stem, ext } = parse(name);
  for (let n = 2; ; n++) {
    const candidate = `${stem} (${n})${ext}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

function parentOf(path: string): string {
  const index = path.lastIndexOf('/');
  return index < 0 ? '' : path.slice(0, index);
}

function authorizedCleanup(
  stored: StoredPlan,
  moves: readonly MoveOperation[],
  categories: readonly string[],
  nextId: () => string,
): RemoveOperation[] {
  const walked = new Set(stored.directories);
  const categoryKeys = new Set(categories.map((name) => name.toLowerCase()));
  const candidates = new Set<string>();
  for (const move of moves) {
    for (let dir = parentOf(move.from); dir !== ''; dir = parentOf(dir)) {
      if (walked.has(dir) && !categoryKeys.has(dir.toLowerCase())) candidates.add(dir);
    }
  }
  const depth = (path: string): number => path.split('/').length;
  return [...candidates]
    .sort((a, b) => depth(b) - depth(a) || (a < b ? 1 : a > b ? -1 : 0))
    .map((path) => ({ opId: nextId(), kind: 'remove_empty_subdirectory', path }));
}

interface Builder {
  readonly root: ScopeRoot;
  readonly files: ReadonlyMap<string, PlanFile>;
  readonly sensitiveIds: ReadonlySet<string>;
  readonly nextId: (prefix: string) => string;
  readonly operations: (CreateOperation | MoveOperation)[];
  readonly inPlace: InPlaceFile[];
}

async function planCategory(
  builder: Builder,
  category: { name: string; fileIds: string[] },
): Promise<PlanProblem | null> {
  const directory = await inspectCategoryDirectory(builder.root, category.name);
  if ('ok' in directory) return directory;
  if (!directory.exists) {
    builder.operations.push({
      opId: builder.nextId('create'),
      kind: 'create_subdirectory',
      path: category.name,
    });
  }
  const files = category.fileIds
    .map((id) => builder.files.get(id))
    .filter((file): file is PlanFile => file !== undefined)
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  for (const file of files) {
    const sensitive = builder.sensitiveIds.has(file.id);
    if (file.path.toLowerCase() === `${category.name}/${file.name}`.toLowerCase()) {
      builder.inPlace.push({ path: file.path, category: category.name, sensitive });
      continue;
    }
    const stale = await checkSource(builder.root, file);
    if (stale !== null) return stale;
    const target = uniqueName(file.name, directory.taken);
    directory.taken.add(target.toLowerCase());
    builder.operations.push({
      opId: builder.nextId('move'),
      kind: 'move_file',
      fileId: file.id,
      from: file.path,
      to: `${category.name}/${target}`,
      category: category.name,
      sensitive,
      fingerprint: file.fingerprint,
    });
  }
  return null;
}

export async function buildExecutionPlan(
  stored: StoredPlan,
  request: ExecuteRequest,
  root: ScopeRoot,
): Promise<{ readonly ok: true; readonly plan: ExecutionPlan } | PlanProblem> {
  const structural = validateExecuteRequest(stored, request);
  if (!structural.ok) return structural;

  let counter = 0;
  const builder: Builder = {
    root,
    files: new Map(stored.files.map((file) => [file.id, file])),
    sensitiveIds: new Set(stored.sensitiveFiles.map((f) => f.id)),
    nextId: (prefix) => `${prefix}-${++counter}`,
    operations: [],
    inPlace: [],
  };
  const categories = buildFinalCategories(stored, request);
  for (const category of categories) {
    const issue = categoryNameProblem(category.name);
    if (issue !== null) return problem('invalid-category-name', category.name, issue);
    const failure = await planCategory(builder, category);
    if (failure !== null) return failure;
  }
  const names = categories.map((c) => c.name);
  const moves = builder.operations.filter((op): op is MoveOperation => op.kind === 'move_file');
  return {
    ok: true,
    plan: {
      folder: stored.folder,
      categories: names,
      operations: builder.operations,
      cleanup: authorizedCleanup(stored, moves, names, () => builder.nextId('remove')),
      inPlace: builder.inPlace,
    },
  };
}
