// Thin API client. Propose is a one-shot JSON POST; execute returns an SSE
// stream read via fetch (EventSource can only GET, and /api/execute is a POST
// with a body).

import type { ExecuteEvent, ProposeError, ProposedPlan, SensitiveAction } from './types';

export interface ProposeFailure {
  ok: false;
  reason: ProposeError;
  fileCount?: number;
  message?: string;
}

export async function propose(folder: string): Promise<ProposedPlan | ProposeFailure> {
  const response = await fetch('/api/propose', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ folder }),
  });
  if (!response.ok) {
    try {
      const body = (await response.json()) as ProposeFailure;
      return body;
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

// Opens a POST to /api/execute and yields each SSE event as it arrives.
// Throws if the response is non-2xx.
export async function* executeStream(
  request: ExecuteRequest,
  signal?: AbortSignal,
): AsyncGenerator<ExecuteEvent> {
  const response = await fetch('/api/execute', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify(request),
    signal,
  });
  if (!response.ok) {
    throw new Error(`execute returned ${response.status}`);
  }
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
  const response = await fetch('/api/cancel', { method: 'POST' });
  return response.ok;
}

export function defaultFolder(): string {
  // ~/Downloads isn't resolvable from the browser. Leave it to the user; use
  // a hint rather than an empty field.
  return '/Users/you/Downloads';
}
