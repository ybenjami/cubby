import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { access, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createApp, LISTEN_HOST } from '../src/main.js';
import { SESSION_HEADER } from '../src/http/guard.js';
import { planStore } from '../src/plans/store.js';
import { runState } from '../src/plans/runState.js';
import type { ExecuteEvent } from '../src/agent/execute.js';
import { makeTempDir, snapshotTree, touch } from './support.js';

const TOKEN = 'route-token';
let server: Server;
let baseUrl: string;
let tmp: string;

beforeEach(async () => {
  process.env.CUBBY_MODEL = 'fixture';
  server = createApp({ sessionToken: TOKEN }).listen(0, LISTEN_HOST);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  tmp = await makeTempDir('cubby-exec-route-');
  planStore.clear();
  runState.end();
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(tmp, { recursive: true, force: true });
  planStore.clear();
  runState.end();
  delete process.env.CUBBY_MODEL;
});

function post(path: string, body: unknown = {}): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', [SESSION_HEADER]: TOKEN },
    body: JSON.stringify(body),
  });
}

async function proposeFolder(): Promise<{ sensitiveFiles: { id: string; path: string }[] }> {
  const response = await post('/api/propose', { folder: tmp });
  expect(response.status).toBe(200);
  return (await response.json()) as { sensitiveFiles: { id: string; path: string }[] };
}

async function readEvents(
  response: Response,
  onEvent?: (event: ExecuteEvent) => Promise<void>,
): Promise<ExecuteEvent[]> {
  if (!response.body) throw new Error('response has no body');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const events: ExecuteEvent[] = [];
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx = buffer.indexOf('\n\n');
    while (idx !== -1) {
      const line = buffer
        .slice(0, idx)
        .split('\n')
        .find((l) => l.startsWith('data: '));
      buffer = buffer.slice(idx + 2);
      if (line) {
        const event = JSON.parse(line.slice(6)) as ExecuteEvent;
        events.push(event);
        await onEvent?.(event);
      }
      idx = buffer.indexOf('\n\n');
    }
  }
  return events;
}

describe('POST /api/execute — refusals', () => {
  it('returns 409 when no plan has been proposed', async () => {
    const response = await post('/api/execute');
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ reason: 'no-pending-plan' });
  });

  it('returns 409 when a run is already in flight', async () => {
    await touch(tmp, 'a.txt');
    await proposeFolder();
    runState.begin(tmp);
    const response = await post('/api/execute');
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ reason: 'run-in-flight' });
  });

  it('returns 400 and mutates nothing for a malicious category rename', async () => {
    await touch(tmp, 'sub/a.txt');
    await proposeFolder();
    const before = await snapshotTree(tmp);
    const response = await post('/api/execute', { renames: { Files: '../../escape' } });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ reason: 'invalid-category-name' });
    expect(await snapshotTree(tmp)).toEqual(before);
  });

  it('returns 409 stale-plan when a file changed between proposal and approval', async () => {
    await touch(tmp, 'a.txt');
    await proposeFolder();
    await writeFile(join(tmp, 'a.txt'), 'changed contents');
    const response = await post('/api/execute');
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ reason: 'stale-plan', name: 'a.txt' });
  });
});

describe('POST /api/cancel — no active run', () => {
  it('returns 404 when there is nothing to cancel', async () => {
    const response = await post('/api/cancel');
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ reason: 'no-active-run' });
  });
});

describe('POST /api/execute — via SSE', () => {
  it('organizes a nested folder end to end and consumes the plan', async () => {
    await touch(tmp, 'a.txt');
    await touch(tmp, 'deep/er/b.txt');
    await touch(tmp, 'other/a.txt', 'duplicate name');
    await proposeFolder();

    const response = await post('/api/execute');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(/text\/event-stream/);
    const events = await readEvents(response);

    const final = events.at(-1);
    expect(final).toMatchObject({
      type: 'run_finished',
      data: { ok: true, status: 'completed', moved: 3, folders: 1, foldersRemoved: 3 },
    });
    expect((await readdir(join(tmp, 'Files'))).sort()).toEqual(['a (2).txt', 'a.txt', 'b.txt']);
    expect((await readdir(tmp)).sort()).toEqual(['.cubby', 'Files']);
    const memory = JSON.parse(await readFile(join(tmp, '.cubby', 'categories.json'), 'utf8'));
    expect(memory[0].name).toBe('Files');
    expect(planStore.get()).toBeNull();
    expect(runState.isActive()).toBe(false);

    const again = await post('/api/execute');
    expect(again.status).toBe(409);
  });

  it('leaves nested sensitive files in place by default', async () => {
    await touch(tmp, 'note.txt');
    await touch(tmp, 'keys/id_rsa', 'PRIVATE');
    const plan = await proposeFolder();
    expect(plan.sensitiveFiles.map((f) => f.path)).toEqual(['keys/id_rsa']);

    await readEvents(await post('/api/execute'));

    expect(await readFile(join(tmp, 'keys', 'id_rsa'), 'utf8')).toBe('PRIVATE');
  });

  it('responds to POST /api/cancel mid-run and ends with status cancelled', async () => {
    for (let i = 0; i < 20; i++) await touch(tmp, `f${String(i).padStart(2, '0')}.txt`);
    await proposeFolder();

    let cancelStatus = 0;
    const events = await readEvents(await post('/api/execute'), async (event) => {
      if (
        cancelStatus === 0 &&
        event.type === 'tool_finished' &&
        event.data.callId.startsWith('move')
      ) {
        cancelStatus = (await post('/api/cancel')).status;
      }
    });

    expect(cancelStatus).toBe(200);
    const final = events.at(-1);
    expect(final?.type).toBe('run_finished');
    if (final?.type !== 'run_finished') return;
    expect(final.data).toMatchObject({ ok: false, status: 'cancelled', reason: 'cancelled' });
    expect(final.data.moved).toBeGreaterThanOrEqual(1);
    expect(final.data.moved).toBeLessThan(20);
    expect((await readdir(join(tmp, 'Files'))).length).toBe(final.data.moved);
    await expect(access(join(tmp, '.cubby', 'categories.json'))).rejects.toThrow();
    expect(final.data.journal).toMatch(/^\.cubby\/journal\//);
  }, 15_000);
});
