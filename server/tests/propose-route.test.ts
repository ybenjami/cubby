import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createApp } from '../src/main.js';
import { planStore } from '../src/plans/store.js';

let server: Server;
let baseUrl: string;
let tmp: string;

beforeEach(async () => {
  process.env.CUBBY_MODEL = 'fixture';
  const app = createApp();
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const address = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
  tmp = await mkdtemp(join(tmpdir(), 'cubby-propose-route-'));
  planStore.clear();
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(tmp, { recursive: true, force: true });
  planStore.clear();
  delete process.env.CUBBY_MODEL;
});

describe('POST /api/propose', () => {
  it('rejects a non-string folder with 400 not-a-directory', async () => {
    const response = await fetch(`${baseUrl}/api/propose`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ folder: 123 }),
    });
    expect(response.status).toBe(400);
    const body = (await response.json()) as { reason: string };
    expect(body.reason).toBe('not-a-directory');
  });

  it('returns 500 no-model when neither CUBBY_MODEL=fixture nor OPENAI_API_KEY is set', async () => {
    delete process.env.CUBBY_MODEL;
    delete process.env.OPENAI_API_KEY;
    const response = await fetch(`${baseUrl}/api/propose`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ folder: tmp }),
    });
    expect(response.status).toBe(500);
    const body = (await response.json()) as { reason: string; message: string };
    expect(body.reason).toBe('no-model');
    expect(body.message).toMatch(/OPENAI_API_KEY/);
  });

  it('returns 400 with the propose reason when the folder does not exist', async () => {
    const response = await fetch(`${baseUrl}/api/propose`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ folder: join(tmp, 'nope') }),
    });
    expect(response.status).toBe(400);
    const body = (await response.json()) as { reason: string };
    expect(['not-found', 'not-a-directory']).toContain(body.reason);
  });

  it('stores the plan and returns the response on success', async () => {
    await writeFile(join(tmp, 'a.txt'), 'a', 'utf8');
    await writeFile(join(tmp, 'b.txt'), 'b', 'utf8');
    const response = await fetch(`${baseUrl}/api/propose`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ folder: tmp }),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { categories: unknown[] };
    expect(body.categories.length).toBeGreaterThan(0);
    expect(planStore.get()).not.toBeNull();
  });

  it('GET /api/health is wired up and reports ok', async () => {
    const response = await fetch(`${baseUrl}/api/health`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { ok: boolean };
    expect(body.ok).toBe(true);
  });
});
