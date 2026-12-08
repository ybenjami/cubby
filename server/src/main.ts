import type { Server } from 'node:http';
import express from 'express';
import { proposeRouter } from './routes/propose.js';
import { executeRouter } from './routes/execute.js';
import { cancelRouter } from './routes/cancel.js';
import {
  defaultAllowedOrigins,
  newSessionToken,
  requireLoopbackHost,
  requireSession,
  requireTrustedOrigin,
} from './http/guard.js';

// Loopback only. Cubby is a single-user local app and must never be
// reachable from another machine.
export const LISTEN_HOST = '127.0.0.1';
const DEFAULT_PORT = 5174;

export interface AppOptions {
  readonly sessionToken?: string;
  readonly allowedOrigins?: readonly string[];
}

export function createApp(options: AppOptions = {}): express.Express {
  const port = Number(process.env.PORT ?? DEFAULT_PORT);
  const token = options.sessionToken ?? newSessionToken();
  const trustedOrigin = requireTrustedOrigin(options.allowedOrigins ?? defaultAllowedOrigins(port));
  const session = requireSession(token);

  const app = express();
  app.disable('x-powered-by');
  app.use('/api', requireLoopbackHost());
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.get('/api/session', trustedOrigin, (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ token });
  });

  // Everything below touches the filesystem or the model.
  app.use('/api', trustedOrigin, session);
  app.use('/api', proposeRouter());
  app.use('/api', executeRouter());
  app.use('/api', cancelRouter());

  return app;
}

export function startServer(port: number, options: AppOptions = {}): Server {
  return createApp(options).listen(port, LISTEN_HOST, () => {
    console.log(`[cubby] server listening on http://${LISTEN_HOST}:${port}`);
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  startServer(Number(process.env.PORT ?? DEFAULT_PORT));
}
