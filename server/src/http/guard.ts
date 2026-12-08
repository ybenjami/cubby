// Lightweight protection for a single-user app bound to loopback. The threats
// are other web pages in the user's browser (cross-site requests, DNS
// rebinding) and other machines on the network — not other processes run by
// the same user, which can already touch the user's files.
//
// - Host must name a loopback address, which defeats DNS rebinding.
// - A present Origin must be one of the app's own origins, and a
//   `Sec-Fetch-Site: cross-site` request is refused outright.
// - Every route that touches the filesystem needs the per-process session
//   token in a custom header. Browsers will not send a custom header
//   cross-origin without a CORS preflight, which this server never grants,
//   and the token itself is only readable by a same-origin page.

import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

export const SESSION_HEADER = 'x-cubby-session';

const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]']);

export function newSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

export function defaultAllowedOrigins(port: number): string[] {
  const configured = process.env.CUBBY_ALLOWED_ORIGINS;
  if (configured) return configured.split(',').map((origin) => origin.trim());
  return [
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    `http://localhost:${port}`,
    `http://127.0.0.1:${port}`,
  ];
}

function hostnameOf(host: string): string {
  if (host.startsWith('[')) return host.slice(0, host.indexOf(']') + 1).toLowerCase();
  const colon = host.indexOf(':');
  return (colon < 0 ? host : host.slice(0, colon)).toLowerCase();
}

function refuse(res: Response, status: number, reason: string): void {
  res.status(status).json({ ok: false, reason });
}

export function requireLoopbackHost(): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const host = req.headers.host ?? '';
    if (!LOOPBACK_HOSTNAMES.has(hostnameOf(host))) return refuse(res, 403, 'invalid-host');
    next();
  };
}

export function requireTrustedOrigin(allowedOrigins: readonly string[]): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.headers['sec-fetch-site'] === 'cross-site') return refuse(res, 403, 'invalid-origin');
    const origin = req.headers.origin;
    if (origin !== undefined && !allowedOrigins.includes(origin)) {
      return refuse(res, 403, 'invalid-origin');
    }
    next();
  };
}

function tokensMatch(presented: string, expected: string): boolean {
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function requireSession(token: string): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const presented = req.headers[SESSION_HEADER];
    if (typeof presented !== 'string' || !tokensMatch(presented, token)) {
      return refuse(res, 401, 'unauthorized');
    }
    next();
  };
}
