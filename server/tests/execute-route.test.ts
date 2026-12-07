import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createApp } from '../src/main.js';
import { planStore } from '../src/plans/store.js';
import { runState } from '../src/plans/runState.js';
import type { StoredPlan } from '../src/plans/store.js';
import type { ExecuteEvent } from '../src/agent/execute.js';

let server: Server;
let baseUrl: string;
let tmp: string;

beforeEach(async () => {
  const app = createApp();
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const address = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
  tmp = await mkdtemp(join(tmpdir(), 'cubby-exec-route-'));
  planStore.clear();
  runState.end();
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(tmp, { recursive: true, force: true });
  planStore.clear();
  runState.end();
});

async function seed(files: string[]): Promise<void> {
  for (const file of files) await writeFile(join(tmp, file), file, 'utf8');
}

async function readEvents(response: Response): Promise<ExecuteEvent[]> {
  if (!response.body) throw new Error('response has no body');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const events: ExecuteEvent[] = [];
  let buffer = '';
  // The server closes the stream after `run_finished`, so draining to end
  // is sufficient here.
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx = buffer.indexOf('\n\n');
    while (idx !== -1) {
      const chunk = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const line = chunk.split('\n').find((l) => l.startsWith('data: '));
      if (line) events.push(JSON.parse(line.slice(6)) as ExecuteEvent);
      idx = buffer.indexOf('\n\n');
    }
  }
  return events;
}

describe('POST /api/execute — refusals', () => {
  it('returns 409 when no plan has been proposed', async () => {
    const response = await fetch(`${baseUrl}/api/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(response.status).toBe(409);
    const body = (await response.json()) as { reason: string };
    expect(body.reason).toBe('no-pending-plan');
  });

  it('returns 409 when a run is already in flight', async () => {
    await seed(['a.txt', 'b.txt']);
    const stored: StoredPlan = {
      folder: tmp,
      categories: [{ name: 'Files', files: ['a.txt', 'b.txt'] }],
      sensitiveFiles: [],
    };
    planStore.set(stored);
    runState.begin(stored.folder); // pretend a run is active

    const response = await fetch(`${baseUrl}/api/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(response.status).toBe(409);
    const body = (await response.json()) as { reason: string };
    expect(body.reason).toBe('run-in-flight');
    runState.end();
  });
});

describe('POST /api/cancel — no active run', () => {
  it('returns 404 when there is nothing to cancel', async () => {
    const response = await fetch(`${baseUrl}/api/cancel`, { method: 'POST' });
    expect(response.status).toBe(404);
    const body = (await response.json()) as { reason: string };
    expect(body.reason).toBe('no-active-run');
  });
});

describe('POST /api/execute — happy path via SSE', () => {
  it('streams tool events in order and ends with run_finished { ok: true }', async () => {
    await seed(['a.txt', 'b.txt']);
    const stored: StoredPlan = {
      folder: tmp,
      categories: [{ name: 'Files', files: ['a.txt', 'b.txt'] }],
      sensitiveFiles: [],
    };
    planStore.set(stored);

    const response = await fetch(`${baseUrl}/api/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: '{}',
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(/text\/event-stream/);

    const events = await readEvents(response);
    expect(events[0]?.type).toBe('tool_started');
    expect(events[events.length - 1]?.type).toBe('run_finished');
    const final = events[events.length - 1];
    if (final?.type === 'run_finished') {
      expect(final.data.ok).toBe(true);
      expect(final.data.moved).toBe(2);
      expect(final.data.folders).toBe(1);
    }

    // Files are in place.
    expect(await readdir(join(tmp, 'Files'))).toEqual(expect.arrayContaining(['a.txt', 'b.txt']));
    // Memory file is written.
    const memory = JSON.parse(await readFile(join(tmp, '.cubby', 'categories.json'), 'utf8'));
    expect(memory[0].name).toBe('Files');
    // Plan store cleared.
    expect(planStore.get()).toBeNull();
    // Run state cleared.
    expect(runState.isActive()).toBe(false);
  }, 15_000);

  it('responds to POST /api/cancel mid-run and ends with reason=cancelled', async () => {
    const files = Array.from({ length: 20 }, (_, i) => `f${i.toString().padStart(2, '0')}.txt`);
    await seed(files);
    planStore.set({
      folder: tmp,
      categories: [{ name: 'Many', files }],
      sensitiveFiles: [],
    });

    const response = await fetch(`${baseUrl}/api/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(response.status).toBe(200);
    if (!response.body) throw new Error('no body');

    // Read events as they arrive; send cancel as soon as we see the first
    // tool_finished, so the loop is definitely in flight.
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const events: ExecuteEvent[] = [];
    let buffer = '';
    let cancelResponse: Response | null = null;

    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx = buffer.indexOf('\n\n');
      while (idx !== -1) {
        const chunk = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        const line = chunk.split('\n').find((l) => l.startsWith('data: '));
        if (!line) {
          idx = buffer.indexOf('\n\n');
          continue;
        }
        const event = JSON.parse(line.slice(6)) as ExecuteEvent;
        events.push(event);
        if (
          cancelResponse === null &&
          event.type === 'tool_finished' &&
          event.data.callId.startsWith('move')
        ) {
          cancelResponse = await fetch(`${baseUrl}/api/cancel`, { method: 'POST' });
        }
        idx = buffer.indexOf('\n\n');
      }
    }

    expect(cancelResponse).not.toBeNull();
    expect(cancelResponse?.status).toBe(200);

    const final = events[events.length - 1];
    expect(final?.type).toBe('run_finished');
    if (final?.type === 'run_finished') {
      expect(final.data.ok).toBe(false);
      expect(final.data.reason).toBe('cancelled');
      expect(final.data.moved).toBeGreaterThanOrEqual(1);
      expect(final.data.moved).toBeLessThan(files.length);
    }

    const { access } = await import('node:fs/promises');
    await expect(access(join(tmp, '.cubby', 'categories.json'))).rejects.toThrow();
  }, 15_000);
});
