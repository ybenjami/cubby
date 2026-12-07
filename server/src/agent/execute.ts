import { prepareRoot } from '../fs/scope.js';
import { createSubdirectory, moveFile } from '../fs/tools.js';
import { writeMemory, type MemoryCategory } from './memory.js';
import type { StoredPlan } from '../plans/store.js';

export type SensitiveAction =
  | { readonly action: 'leave' }
  | { readonly action: 'move'; readonly category: string };

export interface ExecuteRequest {
  readonly renames?: Readonly<Record<string, string>>;
  readonly sensitiveDecisions?: Readonly<Record<string, SensitiveAction>>;
}

export type ExecuteEvent =
  | { readonly type: 'tool_started'; readonly data: ToolStarted }
  | { readonly type: 'tool_finished'; readonly data: ToolFinished }
  | { readonly type: 'run_finished'; readonly data: RunFinished };

export interface ToolStarted {
  readonly callId: string;
  readonly tool: 'create_subdirectory' | 'move_file';
  readonly arguments: Readonly<Record<string, unknown>>;
}

export interface ToolFinished {
  readonly callId: string;
  readonly ok: boolean;
  readonly durationMs: number;
  readonly result?: unknown;
  readonly error?: string;
}

export interface RunFinished {
  readonly ok: boolean;
  readonly moved: number;
  readonly folders: number;
  readonly sensitiveHandled: number;
  readonly durationMs: number;
  readonly reason?: 'cancelled' | 'tool-error';
}

export interface ValidationError {
  readonly ok: false;
  readonly reason: 'unknown-category' | 'unknown-sensitive-file' | 'unknown-target-category';
  readonly name: string;
}

export function validateExecuteRequest(
  stored: StoredPlan,
  request: ExecuteRequest,
): { readonly ok: true } | ValidationError {
  const categoryNames = new Set(stored.categories.map((c) => c.name));
  const sensitiveNames = new Set(stored.sensitiveFiles.map((f) => f.name));

  for (const [oldName, newName] of Object.entries(request.renames ?? {})) {
    if (!categoryNames.has(oldName)) {
      return { ok: false, reason: 'unknown-category', name: oldName };
    }
    if (typeof newName !== 'string' || newName.length === 0) {
      return { ok: false, reason: 'unknown-category', name: oldName };
    }
  }

  const renameMap = new Map(Object.entries(request.renames ?? {}));
  const renamedCategoryNames = new Set(
    stored.categories.map((c) => renameMap.get(c.name) ?? c.name),
  );

  for (const [file, decision] of Object.entries(request.sensitiveDecisions ?? {})) {
    if (!sensitiveNames.has(file)) {
      return { ok: false, reason: 'unknown-sensitive-file', name: file };
    }
    if (decision.action === 'move') {
      const target = decision.category;
      // CONFIDENTIAL is accepted as a special-but-ordinary category name.
      if (target !== 'CONFIDENTIAL' && !renamedCategoryNames.has(target)) {
        return { ok: false, reason: 'unknown-target-category', name: target };
      }
    }
  }

  return { ok: true };
}

export function buildFinalCategories(
  stored: StoredPlan,
  request: ExecuteRequest,
): Map<string, string[]> {
  const final = new Map<string, string[]>();
  const renames = request.renames ?? {};
  const decisions = request.sensitiveDecisions ?? {};

  for (const cat of stored.categories) {
    const finalName = renames[cat.name] ?? cat.name;
    const bucket = final.get(finalName) ?? [];
    bucket.push(...cat.files);
    final.set(finalName, bucket);
  }

  const sensitiveNames = new Set(stored.sensitiveFiles.map((f) => f.name));
  for (const [file, decision] of Object.entries(decisions)) {
    if (!sensitiveNames.has(file)) continue;
    if (decision.action === 'leave') continue;
    const target = decision.category;
    const bucket = final.get(target) ?? [];
    bucket.push(file);
    final.set(target, bucket);
  }

  // Sort files within each category for determinism.
  for (const [name, files] of final) {
    final.set(name, [...files].sort());
  }
  return final;
}

interface ExecuteArgs {
  readonly stored: StoredPlan;
  readonly request: ExecuteRequest;
  readonly signal: AbortSignal;
  readonly emit: (event: ExecuteEvent) => void;
  readonly now?: () => number;
}

function nextId(prefix: string, counter: { n: number }): string {
  counter.n += 1;
  return `${prefix}-${counter.n}`;
}

export async function executeRun(args: ExecuteArgs): Promise<RunFinished> {
  const now = args.now ?? (() => Date.now());
  const startedAt = now();
  const counter = { n: 0 };
  let moved = 0;
  let sensitiveHandled = 0;
  const createdFolders = new Set<string>();
  const examples = new Map<string, string[]>();
  const sensitiveNames = new Set(args.stored.sensitiveFiles.map((f) => f.name));

  const finish = (
    patch: Omit<RunFinished, 'durationMs' | 'moved' | 'folders' | 'sensitiveHandled'>,
  ): RunFinished => ({
    ...patch,
    moved,
    folders: createdFolders.size,
    sensitiveHandled,
    durationMs: now() - startedAt,
  });

  if (args.signal.aborted) return finish({ ok: false, reason: 'cancelled' });

  const root = await prepareRoot(args.stored.folder);
  const finalCategories = buildFinalCategories(args.stored, args.request);
  const orderedCategories = [...finalCategories.entries()].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );

  for (const [category, files] of orderedCategories) {
    if (args.signal.aborted) return finish({ ok: false, reason: 'cancelled' });

    const createCallId = nextId('create', counter);
    const createStarted = now();
    args.emit({
      type: 'tool_started',
      data: {
        callId: createCallId,
        tool: 'create_subdirectory',
        arguments: { path: category },
      },
    });
    try {
      await createSubdirectory(root, category);
      createdFolders.add(category);
      args.emit({
        type: 'tool_finished',
        data: {
          callId: createCallId,
          ok: true,
          durationMs: now() - createStarted,
          result: { created: category },
        },
      });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') {
        // A category subdir can already exist from a prior partial run; treat
        // it as success and continue to move files into it.
        createdFolders.add(category);
        args.emit({
          type: 'tool_finished',
          data: {
            callId: createCallId,
            ok: true,
            durationMs: now() - createStarted,
            result: { created: category, note: 'already-existed' },
          },
        });
      } else {
        args.emit({
          type: 'tool_finished',
          data: {
            callId: createCallId,
            ok: false,
            durationMs: now() - createStarted,
            error: error instanceof Error ? error.message : String(error),
          },
        });
        return finish({ ok: false, reason: 'tool-error' });
      }
    }

    for (const file of files) {
      if (args.signal.aborted) return finish({ ok: false, reason: 'cancelled' });

      const moveCallId = nextId('move', counter);
      const moveStarted = now();
      const to = `${category}/${file}`;
      args.emit({
        type: 'tool_started',
        data: {
          callId: moveCallId,
          tool: 'move_file',
          arguments: { from: file, to },
        },
      });
      try {
        await moveFile(root, file, to);
        moved += 1;
        if (sensitiveNames.has(file)) sensitiveHandled += 1;
        const bucket = examples.get(category) ?? [];
        if (bucket.length < 5) bucket.push(file);
        examples.set(category, bucket);
        args.emit({
          type: 'tool_finished',
          data: {
            callId: moveCallId,
            ok: true,
            durationMs: now() - moveStarted,
            result: { moved: { from: file, to } },
          },
        });
      } catch (error) {
        args.emit({
          type: 'tool_finished',
          data: {
            callId: moveCallId,
            ok: false,
            durationMs: now() - moveStarted,
            error: error instanceof Error ? error.message : String(error),
          },
        });
        return finish({ ok: false, reason: 'tool-error' });
      }
    }
  }

  // Memory write — categories that received at least one file, five examples
  // each. Sensitive files left in place don't contribute to the memory.
  const memoryCategories: MemoryCategory[] = [...examples.entries()].map(([name, bucket]) => ({
    name,
    examples: bucket.filter((f) => !sensitiveNames.has(f)).slice(0, 5),
  }));
  await writeMemory(root, memoryCategories);

  return finish({ ok: true });
}
