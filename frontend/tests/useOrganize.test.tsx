import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { useOrganize } from '../src/useOrganize';
import type { ExecuteEvent, ProposedPlan } from '../src/types';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

const samplePlan: ProposedPlan = {
  preflightLog: { fileCount: 2, flattened: 2, emptyRemoved: 0, collisionsResolved: 0 },
  categories: [{ name: 'Files', fileCount: 2, sampleFiles: ['a', 'b'] }],
  sensitiveFiles: [{ name: '.env', reason: 'name match' }],
};

function sseResponse(events: ExecuteEvent[]): Response {
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');
  return new Response(body, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

function jsonResponse(body: unknown, init: { status?: number } = {}): Response {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { 'Content-Type': 'application/json' },
  });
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
    globalThis.fetch = vi.fn().mockResolvedValue(jsonResponse(samplePlan));
    const { result } = renderHook(() => useOrganize('/a'));
    await act(async () => {
      await result.current.organize();
    });
    expect(result.current.state.kind).toBe('review');
  });

  it('organize renders a human message for each propose error reason', async () => {
    const reasons: Array<{ reason: string; match: RegExp }> = [
      { reason: 'not-a-directory', match: /not a directory/ },
      { reason: 'refused-system-path', match: /system folders/ },
      { reason: 'not-found', match: /doesn't exist/ },
      { reason: 'too-many-files', match: /Too many files/ },
      { reason: 'internal-error', match: /went wrong/ },
    ];
    for (const { reason, match } of reasons) {
      globalThis.fetch = vi
        .fn()
        .mockResolvedValue(jsonResponse({ ok: false, reason, fileCount: 999 }, { status: 400 }));
      const { result } = renderHook(() => useOrganize('/a'));
      await act(async () => {
        await result.current.organize();
      });
      if (result.current.state.kind !== 'rest') throw new Error('expected rest');
      expect(result.current.state.error).toMatch(match);
    }
  });

  it('organize reports a no-model error with the server message', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      jsonResponse(
        { ok: false, reason: 'no-model', message: 'OPENAI_API_KEY is not set' },
        {
          status: 500,
        },
      ),
    );
    const { result } = renderHook(() => useOrganize('/a'));
    await act(async () => {
      await result.current.organize();
    });
    if (result.current.state.kind !== 'rest') throw new Error('expected rest');
    expect(result.current.state.error).toMatch(/OPENAI_API_KEY/);
  });

  it('rename and decide only apply in review', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(jsonResponse(samplePlan));
    const { result } = renderHook(() => useOrganize('/a'));
    await act(async () => {
      await result.current.organize();
    });
    act(() => result.current.rename('Files', 'Bills'));
    act(() => result.current.decide('.env', { action: 'move', category: 'CONFIDENTIAL' }));
    if (result.current.state.kind !== 'review') throw new Error('expected review');
    expect(result.current.state.renames).toEqual({ Files: 'Bills' });
    expect(result.current.state.decisions['.env']).toEqual({
      action: 'move',
      category: 'CONFIDENTIAL',
    });
  });

  it('confirm streams events and ends on run_finished', async () => {
    const proposeResponse = jsonResponse(samplePlan);
    const events: ExecuteEvent[] = [
      {
        type: 'tool_started',
        data: { callId: 'create-1', tool: 'create_subdirectory', arguments: { path: 'Files' } },
      },
      {
        type: 'tool_finished',
        data: { callId: 'create-1', ok: true, durationMs: 1 },
      },
      {
        type: 'run_finished',
        data: { ok: true, moved: 2, folders: 1, sensitiveHandled: 0, durationMs: 50 },
      },
    ];
    globalThis.fetch = vi
      .fn()
      .mockImplementationOnce(() => Promise.resolve(proposeResponse))
      .mockImplementationOnce(() => Promise.resolve(sseResponse(events)));

    const { result } = renderHook(() => useOrganize('/a'));
    await act(async () => {
      await result.current.organize();
    });
    await act(async () => {
      await result.current.confirm();
    });
    expect(result.current.state.kind).toBe('done');
  });

  it('cancelRun marks the state as cancelling and POSTs /api/cancel', async () => {
    const cancelCalls: string[] = [];
    globalThis.fetch = vi.fn().mockImplementation((input: unknown) => {
      cancelCalls.push(String(input));
      return Promise.resolve(new Response('{}', { status: 200 }));
    });
    const { result } = renderHook(() => useOrganize('/a'));
    await act(async () => {
      await result.current.cancelRun();
    });
    expect(cancelCalls).toContain('/api/cancel');
  });

  it('startOver returns to rest', () => {
    const { result } = renderHook(() => useOrganize('/a'));
    act(() => result.current.startOver());
    expect(result.current.state.kind).toBe('rest');
  });

  it('confirm surfaces an EXECUTE_ERR when the stream rejects', async () => {
    const proposeResponse = jsonResponse(samplePlan);
    globalThis.fetch = vi
      .fn()
      .mockImplementationOnce(() => Promise.resolve(proposeResponse))
      .mockImplementationOnce(() => Promise.resolve(new Response('nope', { status: 409 })));

    const { result } = renderHook(() => useOrganize('/a'));
    await act(async () => {
      await result.current.organize();
    });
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
