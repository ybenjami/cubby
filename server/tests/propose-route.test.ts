import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createApp, LISTEN_HOST } from '../src/main.js';
import { SESSION_HEADER } from '../src/http/guard.js';
import { planStore } from '../src/plans/store.js';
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
  tmp = await makeTempDir('cubby-propose-route-');
  planStore.clear();
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(tmp, { recursive: true, force: true });
  planStore.clear();
  delete process.env.CUBBY_MODEL;
});

function propose(body: unknown): Promise<Response> {
  return fetch(`${baseUrl}/api/propose`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', [SESSION_HEADER]: TOKEN },
    body: JSON.stringify(body),
  });
}

describe('POST /api/propose', () => {
  it('rejects a non-string folder with 400 not-a-directory', async () => {
    const response = await propose({ folder: 123 });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ reason: 'not-a-directory' });
  });

  it('returns 500 no-model when neither CUBBY_MODEL=fixture nor OPENAI_API_KEY is set', async () => {
    delete process.env.CUBBY_MODEL;
    const savedKey = process.env.OPENAI_API_KEY;
    delete process.env.OPENAI_API_KEY;
    try {
      const response = await propose({ folder: tmp });
      expect(response.status).toBe(500);
      const body = (await response.json()) as { reason: string; message: string };
      expect(body.reason).toBe('no-model');
      expect(body.message).toMatch(/OPENAI_API_KEY/);
    } finally {
      if (savedKey !== undefined) process.env.OPENAI_API_KEY = savedKey;
    }
  });

  it('returns 400 with the propose reason when the folder does not exist', async () => {
    const response = await propose({ folder: join(tmp, 'nope') });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ reason: 'not-found' });
  });

  it('returns 400 outside-allowed-root for a folder outside the approved roots', async () => {
    // The test runner only approves the OS temp directory.
    const response = await propose({ folder: process.cwd() });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ reason: 'outside-allowed-root' });
  });

  it('stores the plan and returns the response without touching the folder', async () => {
    await touch(tmp, 'a.txt');
    await touch(tmp, 'nested/b.txt');
    const before = await snapshotTree(tmp);

    const response = await propose({ folder: tmp });

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      categories: unknown[];
      inventory: { nestedFiles: number };
    };
    expect(body.categories.length).toBeGreaterThan(0);
    expect(body.inventory.nestedFiles).toBe(1);
    expect(planStore.get()).not.toBeNull();
    expect(await snapshotTree(tmp)).toEqual(before);
  });

  it('discards the previous plan when a new proposal fails', async () => {
    await touch(tmp, 'a.txt');
    await propose({ folder: tmp });
    expect(planStore.get()).not.toBeNull();
    await propose({ folder: join(tmp, 'nope') });
    expect(planStore.get()).toBeNull();
  });

  it('returns 409 recovery-needed while a partial run is unresolved', async () => {
    await touch(tmp, 'a.txt');
    await touch(
      tmp,
      '.cubby/journal/r.jsonl',
      [
        JSON.stringify({ type: 'run_started', runId: 'r', folder: tmp, operations: [] }),
        JSON.stringify({ type: 'intent', opId: 'move-1' }),
      ].join('\n'),
    );
    const response = await propose({ folder: tmp });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ reason: 'recovery-needed' });
  });
});
