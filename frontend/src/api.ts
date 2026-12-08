// Thin API client. Propose is a one-shot JSON POST; execute returns an SSE
// stream read via fetch (EventSource can only GET, and /api/execute is a POST
// with a body). Every call that can touch the filesystem carries the
// server's per-process session token.

import type {
  ExecuteEvent,
  ProposeError,
  ProposedPlan,
  RecoveryItem,
  SensitiveAction,
} from './types';

export const SESSION_HEADER = 'X-Cubby-Session';

let sessionToken: string | null = null;

export function forgetSession(): void {
  sessionToken = null;
}

async function session(): Promise<string> {
  if (sessionToken !== null) return sessionToken;
  const response = await fetch('/api/session');
  if (!response.ok) throw new Error(`session returned ${response.status}`);
  const body = (await response.json()) as { token?: unknown };
  if (typeof body.token !== 'string') throw new Error('session returned no token');
  sessionToken = body.token;
  return sessionToken;
}

// A restarted server has a new token; retry once with a fresh one.
async function authorizedFetch(url: string, init: RequestInit): Promise<Response> {
  const send = async (): Promise<Response> =>
    fetch(url, {
      ...init,
      headers: { ...(init.headers as Record<string, string>), [SESSION_HEADER]: await session() },
    });
  const response = await send();
  if (response.status !== 401) return response;
  forgetSession();
  return send();
}

export interface ProposeFailure {
  ok: false;
  reason: ProposeError;
  fileCount?: number;
  message?: string;
  runs?: { journal: string; items: RecoveryItem[] }[];
}

export async function propose(folder: string): Promise<ProposedPlan | ProposeFailure> {
  let response: Response;
  try {
    response = await authorizedFetch('/api/propose', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ folder }),
    });
  } catch (error) {
    return { ok: false, reason: 'internal-error', message: (error as Error).message };
  }
  if (!response.ok) {
    try {
      return (await response.json()) as ProposeFailure;
    } catch {
      return { ok: false, reason: 'internal-error' };
    }
  }
  return (await response.json()) as ProposedPlan;
}

export interface ExecuteRequest {
  renames: Record<string, string>;
  sensitiveDecisions: Record<string, SensitiveAction>;
}

async function failureMessage(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { reason?: string; name?: string };
    if (body.reason === 'stale-plan') {
      return `The folder changed since the plan was made${body.name ? ` (${body.name})` : ''}. Nothing was moved. Start over to make a fresh plan.`;
    }
    if (body.reason === 'invalid-category-name') {
      return `"${body.name ?? ''}" can't be used as a folder name. Nothing was moved.`;
    }
    if (body.reason) return `execute returned ${response.status} (${body.reason})`;
  } catch {
    // fall through
  }
  return `execute returned ${response.status}`;
}

// Opens a POST to /api/execute and yields each SSE event as it arrives.
// Throws if the response is non-2xx.
export async function* executeStream(
  request: ExecuteRequest,
  signal?: AbortSignal,
): AsyncGenerator<ExecuteEvent> {
  const response = await authorizedFetch('/api/execute', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify(request),
    signal,
  });
  if (!response.ok) throw new Error(await failureMessage(response));
  if (!response.body) return;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx = buffer.indexOf('\n\n');
    while (idx !== -1) {
      const chunk = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const line = chunk.split('\n').find((l) => l.startsWith('data: '));
      if (line) yield JSON.parse(line.slice(6)) as ExecuteEvent;
      idx = buffer.indexOf('\n\n');
    }
  }
}

export async function cancel(): Promise<boolean> {
  const response = await authorizedFetch('/api/cancel', { method: 'POST' });
  return response.ok;
}

export function defaultFolder(): string {
  // ~/Downloads isn't resolvable from the browser. Leave it to the user; use
  // a hint rather than an empty field.
  return '/Users/you/Downloads';
}
