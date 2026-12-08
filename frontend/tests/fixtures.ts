// Shared test data shaped like the server's responses. Not a test file.

import type { InventorySummary, RunFinished, SensitiveFile, ToolFinished } from '../src/types';

export function inventory(overrides: Partial<InventorySummary> = {}): InventorySummary {
  return { fileCount: 2, nestedFiles: 0, folders: 0, duplicateNames: 0, skipped: 0, ...overrides };
}

export function runFinished(overrides: Partial<RunFinished> = {}): RunFinished {
  return {
    ok: true,
    status: 'completed',
    moved: 0,
    alreadyInPlace: 0,
    folders: 0,
    foldersRemoved: 0,
    sensitiveHandled: 0,
    durationMs: 0,
    memorySaved: true,
    ...overrides,
  };
}

export function toolFinished(callId: string, overrides: Partial<ToolFinished> = {}): ToolFinished {
  return { callId, ok: true, status: 'ok', durationMs: 1, ...overrides };
}

export const envFile: SensitiveFile = {
  id: 'f1',
  name: '.env',
  path: '.env',
  reason: 'name match',
};
export const notesFile: SensitiveFile = {
  id: 'f2',
  name: 'notes.txt',
  path: 'docs/notes.txt',
  reason: 'contains BEGIN PRIVATE KEY',
};

// Routes fetch() by URL so the session handshake and the API call can be
// stubbed independently. Each route returns a fresh Response per call.
export function routedFetch(
  routes: Record<string, () => Response | Promise<Response>>,
): (input: unknown) => Promise<Response> {
  return async (input: unknown) => {
    const url = String(input);
    const route = routes[url];
    if (!route) throw new Error(`unexpected fetch ${url}`);
    return route();
  };
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export const sessionRoute = { '/api/session': () => json({ token: 'tok' }) };
