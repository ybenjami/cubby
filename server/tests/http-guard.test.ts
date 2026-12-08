import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { rm } from 'node:fs/promises';
import { createApp, LISTEN_HOST, startServer } from '../src/main.js';
import { defaultAllowedOrigins, SESSION_HEADER } from '../src/http/guard.js';
import { planStore } from '../src/plans/store.js';
import { makeTempDir, snapshotTree, touch } from './support.js';

const TOKEN = 'test-session-token';
let server: Server;
let baseUrl: string;

beforeEach(async () => {
  server = createApp({ sessionToken: TOKEN }).listen(0, LISTEN_HOST);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  planStore.clear();
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  planStore.clear();
});

// fetch() refuses to set Host, so raw requests go through node:http.
function rawPost(path: string, headers: Record<string, string>): Promise<number> {
  const { port } = server.address() as AddressInfo;
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method: 'POST', headers }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('error', reject);
    req.end('{}');
  });
}

describe('network binding', () => {
  it('binds to loopback only by default', async () => {
    const started = startServer(0);
    await new Promise<void>((resolve) => started.once('listening', () => resolve()));
    try {
      expect((started.address() as AddressInfo).address).toBe('127.0.0.1');
    } finally {
      await new Promise<void>((resolve) => started.close(() => resolve()));
    }
  });
});

describe('session authorization', () => {
  for (const path of ['/api/propose', '/api/execute', '/api/cancel']) {
    it(`rejects ${path} without a session token`, async () => {
      const response = await fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ ok: false, reason: 'unauthorized' });
    });

    it(`rejects ${path} with a wrong session token`, async () => {
      const response = await fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', [SESSION_HEADER]: 'guess' },
        body: '{}',
      });
      expect(response.status).toBe(401);
    });
  }

  it('an unauthorized execute cannot mutate a folder with a pending plan', async () => {
    const tmp = await makeTempDir('cubby-guard-');
    try {
      await touch(tmp, 'a.txt');
      planStore.set({
        folder: tmp,
        files: [],
        categories: [{ name: 'Files', fileIds: [] }],
        sensitiveFiles: [],
        directories: [],
      });
      const before = await snapshotTree(tmp);
      const response = await fetch(`${baseUrl}/api/execute`, { method: 'POST', body: '{}' });
      expect(response.status).toBe(401);
      expect(await snapshotTree(tmp)).toEqual(before);
      expect(planStore.get()).not.toBeNull();
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it('hands the token to a same-origin page', async () => {
    const response = await fetch(`${baseUrl}/api/session`, {
      headers: { Origin: 'http://localhost:5173' },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ token: TOKEN });
  });

  it('does not answer CORS, so a cross-origin page cannot read the token', async () => {
    const response = await fetch(`${baseUrl}/api/session`, {
      headers: { Origin: 'https://evil.example' },
    });
    expect(response.status).toBe(403);
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('origin and host checks', () => {
  it('rejects an unexpected Origin even with a valid token', async () => {
    const response = await fetch(`${baseUrl}/api/cancel`, {
      method: 'POST',
      headers: { [SESSION_HEADER]: TOKEN, Origin: 'https://evil.example' },
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ ok: false, reason: 'invalid-origin' });
  });

  it('rejects a cross-site fetch', async () => {
    const response = await fetch(`${baseUrl}/api/cancel`, {
      method: 'POST',
      headers: { [SESSION_HEADER]: TOKEN, 'Sec-Fetch-Site': 'cross-site' },
    });
    expect(response.status).toBe(403);
  });

  it('accepts the app origin with a valid token', async () => {
    const response = await fetch(`${baseUrl}/api/cancel`, {
      method: 'POST',
      headers: { [SESSION_HEADER]: TOKEN, Origin: 'http://127.0.0.1:5173' },
    });
    expect(response.status).toBe(404); // authorized; there is just no run
  });

  it('rejects a non-loopback Host header (DNS rebinding)', async () => {
    expect(
      await rawPost('/api/cancel', { Host: 'evil.example:5174', [SESSION_HEADER]: TOKEN }),
    ).toBe(403);
    expect(await rawPost('/api/cancel', { Host: 'localhost:5174', [SESSION_HEADER]: TOKEN })).toBe(
      404,
    );
    expect(await rawPost('/api/cancel', { Host: '[::1]:5174', [SESSION_HEADER]: TOKEN })).toBe(404);
  });

  it('derives the default allowed origins from the port unless configured', () => {
    const saved = process.env.CUBBY_ALLOWED_ORIGINS;
    try {
      delete process.env.CUBBY_ALLOWED_ORIGINS;
      expect(defaultAllowedOrigins(9000)).toContain('http://127.0.0.1:9000');
      process.env.CUBBY_ALLOWED_ORIGINS = 'http://a.test, http://b.test';
      expect(defaultAllowedOrigins(9000)).toEqual(['http://a.test', 'http://b.test']);
    } finally {
      if (saved === undefined) delete process.env.CUBBY_ALLOWED_ORIGINS;
      else process.env.CUBBY_ALLOWED_ORIGINS = saved;
    }
  });

  it('keeps /api/health open', async () => {
    const response = await fetch(`${baseUrl}/api/health`);
    expect(response.status).toBe(200);
  });
});
