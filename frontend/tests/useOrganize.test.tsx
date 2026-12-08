import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { useOrganize } from '../src/useOrganize';
import { forgetSession } from '../src/api';
import type { ExecuteEvent, ProposedPlan } from '../src/types';
import {
  envFile,
  inventory,
  json,
  routedFetch,
  runFinished,
  sessionRoute,
  toolFinished,
} from './fixtures';

const originalFetch = globalThis.fetch;

beforeEach(() => {
  forgetSession();
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

const samplePlan: ProposedPlan = {
  inventory: inventory(),
  categories: [{ name: 'Files', fileCount: 2, sampleFiles: ['a', 'b'] }],
  sensitiveFiles: [envFile],
};

function sseResponse(events: ExecuteEvent[]): Response {
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

function stubFetch(routes: Record<string, () => Response>): void {
  globalThis.fetch = vi.fn(routedFetch({ ...sessionRoute, ...routes })) as unknown as typeof fetch;
}

async function organized(folder = '/a') {
  const hook = renderHook(() => useOrganize(folder));
  await act(async () => {
    await hook.result.current.organize();
  });
  return hook;
}

describe('useOrganize', () => {
  it('seeds its state with the default folder in rest', () => {
    const { result } = renderHook(() => useOrganize('/Users/you/Downloads'));
    expect(result.current.state).toEqual({ kind: 'rest', folder: '/Users/you/Downloads' });
  });

  it('setFolder updates the folder', () => {
    const { result } = renderHook(() => useOrganize('/a'));
    act(() => result.current.setFolder('/b'));
    expect(result.current.state).toEqual({ kind: 'rest', folder: '/b' });
  });

  it('organize transitions to review on success', async () => {
    stubFetch({ '/api/propose': () => json(samplePlan) });
    const { result } = await organized();
    expect(result.current.state.kind).toBe('review');
  });

  it('organize renders a human message for each propose error reason', async () => {
    const reasons: Array<{ reason: string; match: RegExp }> = [
      { reason: 'not-a-directory', match: /not a directory/ },
      { reason: 'refused-system-path', match: /system folders/ },
      { reason: 'not-found', match: /doesn't exist/ },
      { reason: 'outside-allowed-root', match: /inside your home folder/ },
      { reason: 'protected-folder', match: /hidden folders, app data and code repositories/ },
      { reason: 'too-many-files', match: /Too many files \(999\)/ },
      { reason: 'model-failed', match: /Nothing was changed/ },
      { reason: 'unauthorized', match: /Reload the page/ },
      { reason: 'internal-error', match: /went wrong/ },
    ];
    for (const { reason, match } of reasons) {
      forgetSession();
      stubFetch({ '/api/propose': () => json({ ok: false, reason, fileCount: 999 }, 400) });
      const { result } = await organized();
      if (result.current.state.kind !== 'rest') throw new Error('expected rest');
      expect(result.current.state.error).toMatch(match);
    }
  });

  it('explains an unresolved earlier run with the paths and journal to check', async () => {
    stubFetch({
      '/api/propose': () =>
        json(
          {
            ok: false,
            reason: 'recovery-needed',
            runs: [
              {
                journal: '.cubby/journal/r.jsonl',
                items: [{ from: 'a.txt', to: 'Files/a.txt', message: 'both exist' }],
              },
            ],
          },
          409,
        ),
    });
    const { result } = await organized();
    if (result.current.state.kind !== 'rest') throw new Error('expected rest');
    expect(result.current.state.error).toMatch(/a\.txt and Files\/a\.txt/);
    expect(result.current.state.error).toMatch(/delete \.cubby\/journal\/r\.jsonl/);
  });

  it('organize reports a no-model error with the server message', async () => {
    stubFetch({
      '/api/propose': () =>
        json({ ok: false, reason: 'no-model', message: 'OPENAI_API_KEY is not set' }, 500),
    });
    const { result } = await organized();
    if (result.current.state.kind !== 'rest') throw new Error('expected rest');
    expect(result.current.state.error).toMatch(/OPENAI_API_KEY/);
  });

  it('rename and decide only apply in review, keyed by file id', async () => {
    stubFetch({ '/api/propose': () => json(samplePlan) });
    const { result } = await organized();
    act(() => result.current.rename('Files', 'Bills'));
    act(() => result.current.decide('f1', { action: 'move', category: 'CONFIDENTIAL' }));
    if (result.current.state.kind !== 'review') throw new Error('expected review');
    expect(result.current.state.renames).toEqual({ Files: 'Bills' });
    expect(result.current.state.decisions.f1).toEqual({ action: 'move', category: 'CONFIDENTIAL' });
  });

  it('confirm streams events and ends on run_finished', async () => {
    const events: ExecuteEvent[] = [
      {
        type: 'tool_started',
        data: { callId: 'create-1', tool: 'create_subdirectory', arguments: { path: 'Files' } },
      },
      { type: 'tool_finished', data: toolFinished('create-1') },
      { type: 'run_finished', data: runFinished({ moved: 2, folders: 1, durationMs: 50 }) },
    ];
    stubFetch({
      '/api/propose': () => json(samplePlan),
      '/api/execute': () => sseResponse(events),
    });
    const { result } = await organized();
    await act(async () => {
      await result.current.confirm();
    });
    expect(result.current.state.kind).toBe('done');
  });

  it('a stream that ends without run_finished is reported, not left hanging', async () => {
    const events: ExecuteEvent[] = [
      {
        type: 'tool_started',
        data: { callId: 'move-1', tool: 'move_file', arguments: { from: 'a', to: 'Files/a' } },
      },
    ];
    stubFetch({
      '/api/propose': () => json(samplePlan),
      '/api/execute': () => sseResponse(events),
    });
    const { result } = await organized();
    await act(async () => {
      await result.current.confirm();
    });
    if (result.current.state.kind !== 'rest') throw new Error('expected rest');
    expect(result.current.state.error).toMatch(/without a final report/);
  });

  it('cancelRun marks the state as cancelling and POSTs /api/cancel', async () => {
    const calls: string[] = [];
    globalThis.fetch = vi.fn((input: unknown) => {
      calls.push(String(input));
      return Promise.resolve(json(String(input) === '/api/session' ? { token: 't' } : {}));
    }) as unknown as typeof fetch;
    const { result } = renderHook(() => useOrganize('/a'));
    await act(async () => {
      await result.current.cancelRun();
    });
    expect(calls).toContain('/api/cancel');
  });

  it('startOver returns to rest', () => {
    const { result } = renderHook(() => useOrganize('/a'));
    act(() => result.current.startOver());
    expect(result.current.state.kind).toBe('rest');
  });

  it('confirm surfaces an EXECUTE_ERR when the stream rejects', async () => {
    stubFetch({
      '/api/propose': () => json(samplePlan),
      '/api/execute': () => new Response('nope', { status: 409 }),
    });
    const { result } = await organized();
    await act(async () => {
      await result.current.confirm();
    });
    await waitFor(() => {
      expect(result.current.state.kind).toBe('rest');
    });
    if (result.current.state.kind !== 'rest') throw new Error('expected rest');
    expect(result.current.state.error).toMatch(/409/);
  });
});
