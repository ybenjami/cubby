import type { Request, Response, Router } from 'express';
import { Router as makeRouter } from 'express';
import { runState } from '../plans/runState.js';

export function cancelRouter(): Router {
  const router = makeRouter();

  router.post('/cancel', (_req: Request, res: Response) => {
    const ok = runState.cancel();
    if (!ok) {
      res.status(404).json({ ok: false, reason: 'no-active-run' });
      return;
    }
    res.json({ ok: true });
  });

  return router;
}
