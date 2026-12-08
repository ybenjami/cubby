// Vercel AI SDK tool wrappers around the scoped FS callbacks. Named with
// the snake_case identifiers from SPEC §Agent tool contract. The execute
// callbacks enforce scope and refuse sensitive-named files at this layer,
// not at the caller — so a careless agent cannot read a credential file.
//
// No model is given these tools today: propose uses generateObject over a
// pre-computed inventory and execution is deterministic server code. They
// are the only filesystem surface a future model-driven step may receive.

import { tool, type Tool } from 'ai';
import { z } from 'zod';
import type { ScopeRoot } from '../fs/scope.js';
import {
  createSubdirectory,
  listDirectory,
  moveFile,
  readFile,
  removeEmptySubdirectory,
} from '../fs/tools.js';
import { isSensitiveName } from '../sensitive/names.js';

function basename(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? path : path.slice(i + 1);
}

export interface AgentToolsOptions {
  // Called before each tool executes. Useful for Phase 5's SSE stream.
  readonly onCall?: (name: string, args: unknown) => void;
}

export function buildAgentTools(
  root: ScopeRoot,
  options: AgentToolsOptions = {},
): Record<string, Tool> {
  const announce = (name: string, args: unknown): void => {
    options.onCall?.(name, args);
  };

  return {
    list_directory: tool({
      description:
        'List the entries inside one directory within the organize folder. Use "." for the root.',
      parameters: z.object({
        path: z.string().describe('relative path inside the organize folder, or "." for the root'),
      }),
      execute: async ({ path }) => {
        announce('list_directory', { path });
        return await listDirectory(root, path);
      },
    }),

    read_file: tool({
      description:
        'Read a small UTF-8 file inside the organize folder. Returns up to 4 KiB. Refuses files whose name suggests a credential.',
      parameters: z.object({
        path: z.string(),
      }),
      execute: async ({ path }) => {
        announce('read_file', { path });
        if (isSensitiveName(basename(path))) {
          throw new Error('refusing to read a file whose name looks sensitive');
        }
        return await readFile(root, path);
      },
    }),

    create_subdirectory: tool({
      description:
        'Create a new subdirectory inside the organize folder. Fails if one already exists at that path.',
      parameters: z.object({
        path: z.string(),
      }),
      execute: async ({ path }) => {
        announce('create_subdirectory', { path });
        return await createSubdirectory(root, path);
      },
    }),

    remove_empty_subdirectory: tool({
      description:
        'Remove an empty subdirectory. Fails if the directory contains anything or is the root itself.',
      parameters: z.object({
        path: z.string(),
      }),
      execute: async ({ path }) => {
        announce('remove_empty_subdirectory', { path });
        return await removeEmptySubdirectory(root, path);
      },
    }),

    move_file: tool({
      description:
        'Move one regular file to a new relative path. Never overwrites. Returns status "moved", "failed", or "partial" (both paths exist; do not retry).',
      parameters: z.object({
        from: z.string(),
        to: z.string(),
      }),
      execute: async ({ from, to }) => {
        announce('move_file', { from, to });
        return await moveFile(root, { from, to });
      },
    }),
  };
}
