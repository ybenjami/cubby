import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SESSION_HEADER,
  cancel,
  defaultFolder,
  executeStream,
  forgetSession,
  propose,
} from '../src/api';
import type { ExecuteEvent } from '../src/types';
import { inventory, json, routedFetch, runFinished, sessionRoute } from './fixtures';

const originalFetch = globalThis.fetch;

beforeEach(() => {
  forgetSession();
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

async function drain(stream: AsyncGenerator<ExecuteEvent>): Promise<ExecuteEvent[]> {
  const out: ExecuteEvent[] = [];
  for await (const event of stream) out.push(event);
  return out;
}

describe('session handling', () => {
  it('sends the session token on every mutating call and fetches it only once', async () => {
    const fetchMock = vi.fn(
      routedFetch({
        ...sessionRoute,
        '/api/propose': () => json({ inventory: inventory(), categories: [], sensitiveFiles: [] }),
        '/api/cancel': () => json({ ok: true }),
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await propose('/a');
    await cancel();

    const calls = fetchMock.mock.calls.map((call) => String(call[0]));
    expect(calls.filter((url) => url === '/api/session')).toHaveLength(1);
    for (const call of fetchMock.mock.calls.slice(1)) {
      const init = (call as unknown[])[1] as RequestInit;
      expect((init.headers as Record<string, string>)[SESSION_HEADER]).toBe('tok');
    }
  });

  it('refreshes the token once after a 401 (server restarted)', async () => {
    let tokens = 0;
    let proposals = 0;
    globalThis.fetch = vi.fn(
      routedFetch({
        '/api/session': () => json({ token: `tok-${++tokens}` }),
        '/api/propose': () =>
          ++proposals === 1
            ? json({ ok: false, reason: 'unauthorized' }, 401)
            : json({ inventory: inventory(), categories: [], sensitiveFiles: [] }),
      }),
    ) as unknown as typeof fetch;

    const result = await propose('/a');

    expect('inventory' in result).toBe(true);
    expect(tokens).toBe(2);
  });

  it('reports a propose failure when the session cannot be obtained', async () => {
    globalThis.fetch = vi.fn(
      routedFetch({ '/api/session': () => json({ ok: false }, 403) }),
    ) as unknown as typeof fetch;
    const result = await propose('/a');
    expect(result).toMatchObject({ ok: false, reason: 'internal-error' });
  });

  it('rejects a session response without a token', async () => {
    globalThis.fetch = vi.fn(
      routedFetch({ '/api/session': () => json({}) }),
    ) as unknown as typeof fetch;
    const result = await propose('/a');
    expect(result).toMatchObject({ ok: false, message: 'session returned no token' });
  });
});

describe('propose', () => {
  it('returns the parsed plan on 200', async () => {
    const plan = {
      inventory: inventory({ fileCount: 3 }),
      categories: [{ name: 'Files', fileCount: 3, sampleFiles: ['a', 'b', 'c'] }],
      sensitiveFiles: [],
    };
    globalThis.fetch = vi.fn(
      routedFetch({ ...sessionRoute, '/api/propose': () => json(plan) }),
    ) as unknown as typeof fetch;
    expect(await propose('/a')).toEqual(plan);
  });

  it('returns the failure body on non-2xx', async () => {
    const failure = { ok: false, reason: 'not-found' };
    globalThis.fetch = vi.fn(
      routedFetch({ ...sessionRoute, '/api/propose': () => json(failure, 400) }),
    ) as unknown as typeof fetch;
    expect(await propose('/missing')).toEqual(failure);
  });

  it('falls back to internal-error when the failure body is unparseable', async () => {
    globalThis.fetch = vi.fn(
      routedFetch({
        ...sessionRoute,
        '/api/propose': () => new Response('<html>oops</html>', { status: 500 }),
      }),
    ) as unknown as typeof fetch;
    expect(await propose('/a')).toEqual({ ok: false, reason: 'internal-error' });
  });
});

describe('executeStream', () => {
  function sseResponse(events: ExecuteEvent[]): Response {
    const body =
      events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: trailing';
    return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  }

  it('yields each decoded SSE event in order', async () => {
    const events: ExecuteEvent[] = [
      {
        type: 'tool_started',
        data: { callId: 'create-1', tool: 'create_subdirectory', arguments: { path: 'X' } },
      },
      { type: 'run_finished', data: runFinished({ folders: 1, durationMs: 10 }) },
    ];
    globalThis.fetch = vi.fn(
      routedFetch({ ...sessionRoute, '/api/execute': () => sseResponse(events) }),
    ) as unknown as typeof fetch;
    expect(await drain(executeStream({ renames: {}, sensitiveDecisions: {} }))).toEqual(events);
  });

  const failures: [string, () => Response, RegExp][] = [
    ['a bare status', () => new Response('nope', { status: 409 }), /409/],
    [
      'a stale plan',
      () => json({ reason: 'stale-plan', name: 'a.txt' }, 409),
      /changed since.*a\.txt.*Nothing was moved/,
    ],
    [
      'an unsafe name',
      () => json({ reason: 'invalid-category-name', name: '../x' }, 400),
      /"\.\.\/x" can't be used/,
    ],
    ['another reason', () => json({ reason: 'no-pending-plan' }, 409), /409 \(no-pending-plan\)/],
  ];
  for (const [label, makeResponse, message] of failures) {
    it(`throws a readable error for ${label}`, async () => {
      globalThis.fetch = vi.fn(
        routedFetch({ ...sessionRoute, '/api/execute': makeResponse }),
      ) as unknown as typeof fetch;
      let thrown: unknown;
      try {
        await drain(executeStream({ renames: {}, sensitiveDecisions: {} }));
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(Error);
      expect((thrown as Error).message).toMatch(message);
    });
  }

  it('returns silently when there is no body', async () => {
    globalThis.fetch = vi.fn(
      routedFetch({ ...sessionRoute, '/api/execute': () => new Response(null, { status: 200 }) }),
    ) as unknown as typeof fetch;
    expect(await drain(executeStream({ renames: {}, sensitiveDecisions: {} }))).toEqual([]);
  });
});

describe('cancel', () => {
  it('returns true on 200', async () => {
    globalThis.fetch = vi.fn(
      routedFetch({ ...sessionRoute, '/api/cancel': () => json({}) }),
    ) as unknown as typeof fetch;
    expect(await cancel()).toBe(true);
  });

  it('returns false on 404', async () => {
    globalThis.fetch = vi.fn(
      routedFetch({ ...sessionRoute, '/api/cancel': () => json({}, 404) }),
    ) as unknown as typeof fetch;
    expect(await cancel()).toBe(false);
  });
});

describe('defaultFolder', () => {
  it('returns a hint path', () => {
    expect(defaultFolder()).toBe('/Users/you/Downloads');
  });
});
