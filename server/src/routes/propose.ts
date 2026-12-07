import type { Request, Response, Router } from 'express';
import { Router as makeRouter } from 'express';
import { propose } from '../agent/propose.js';
import { getProductionModel } from '../agent/model.js';
import { planStore } from '../plans/store.js';

export function proposeRouter(): Router {
  const router = makeRouter();
  router.post('/propose', async (req: Request, res: Response) => {
    const folder: unknown = (req.body ?? {}).folder;
    if (typeof folder !== 'string') {
      res.status(400).json({ ok: false, reason: 'not-a-directory' });
      return;
    }

    let model;
    try {
      model = getProductionModel();
    } catch (error) {
      res.status(500).json({
        ok: false,
        reason: 'no-model',
        message: error instanceof Error ? error.message : String(error),
      });
      return;
    }

    let outcome;
    try {
      outcome = await propose({ folder, model });
    } catch (error) {
      console.error('[/api/propose] error:', error);
      res.status(500).json({
        ok: false,
        reason: 'internal-error',
        message: error instanceof Error ? error.message : String(error),
      });
      return;
    }

    if (!outcome.ok) {
      const body: Record<string, unknown> = { ok: false, reason: outcome.reason };
      if (outcome.fileCount !== undefined) body.fileCount = outcome.fileCount;
      res.status(400).json(body);
      return;
    }

    planStore.set(outcome.stored);
    res.json(outcome.response);
  });
  return router;
}
