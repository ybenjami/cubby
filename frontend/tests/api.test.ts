import { afterEach, describe, expect, it, vi } from 'vitest';
import { cancel, defaultFolder, executeStream, propose } from '../src/api';
import type { ExecuteEvent } from '../src/types';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

function jsonResponse(body: unknown, init: { status?: number } = {}): Response {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('propose', () => {
  it('returns the parsed plan on 200', async () => {
    const plan = {
      preflightLog: { fileCount: 3, flattened: 3, emptyRemoved: 0, collisionsResolved: 0 },
      categories: [{ name: 'Files', fileCount: 3, sampleFiles: ['a', 'b', 'c'] }],
      sensitiveFiles: [],
    };
    globalThis.fetch = vi.fn().mockResolvedValue(jsonResponse(plan));
    const result = await propose('/a');
    expect(result).toEqual(plan);
  });

  it('returns the failure body on non-2xx', async () => {
    const failure = { ok: false, reason: 'not-found' };
    globalThis.fetch = vi.fn().mockResolvedValue(jsonResponse(failure, { status: 400 }));
    const result = await propose('/missing');
    expect(result).toEqual(failure);
  });

  it('falls back to internal-error when the failure body is unparseable', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response('<html>oops</html>', {
        status: 500,
        headers: { 'Content-Type': 'text/html' },
      }),
    );
    const result = await propose('/a');
    expect(result).toEqual({ ok: false, reason: 'internal-error' });
  });
});

describe('executeStream', () => {
  function sseResponse(events: ExecuteEvent[]): Response {
    const body =
      events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: trailing';
    return new Response(body, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    });
  }

  it('yields each decoded SSE event in order', async () => {
    const events: ExecuteEvent[] = [
      {
        type: 'tool_started',
        data: { callId: 'create-1', tool: 'create_subdirectory', arguments: { path: 'X' } },
      },
      {
        type: 'run_finished',
        data: { ok: true, moved: 0, folders: 1, sensitiveHandled: 0, durationMs: 10 },
      },
    ];
    globalThis.fetch = vi.fn().mockResolvedValue(sseResponse(events));
    const received: ExecuteEvent[] = [];
    for await (const event of executeStream({ renames: {}, sensitiveDecisions: {} })) {
      received.push(event);
    }
    expect(received).toEqual(events);
  });

  it('throws when the response is non-2xx', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response('nope', { status: 409 }));
    const consume = async (): Promise<void> => {
      const iterator = executeStream({ renames: {}, sensitiveDecisions: {} })[
        Symbol.asyncIterator
      ]();
      await iterator.next();
    };
    let thrown: unknown;
    try {
      await consume();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toMatch(/409/);
  });

  it('returns silently when there is no body', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    const received: ExecuteEvent[] = [];
    for await (const event of executeStream({ renames: {}, sensitiveDecisions: {} })) {
      received.push(event);
    }
    expect(received).toEqual([]);
  });
});

describe('cancel', () => {
  it('returns true on 200', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    expect(await cancel()).toBe(true);
  });

  it('returns false on 404', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response('{}', { status: 404 }));
    expect(await cancel()).toBe(false);
  });
});

describe('defaultFolder', () => {
  it('returns a hint path', () => {
    expect(defaultFolder()).toBe('/Users/you/Downloads');
  });
});
