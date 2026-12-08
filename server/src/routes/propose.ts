import type { Request, Response, Router } from 'express';
import { Router as makeRouter } from 'express';
import { propose, type ProposeOutcome } from '../agent/propose.js';
import { getProductionModel } from '../agent/model.js';
import { planStore } from '../plans/store.js';

function statusFor(outcome: Exclude<ProposeOutcome, { ok: true }>): number {
  if (outcome.reason === 'recovery-needed') return 409;
  if (outcome.reason === 'model-failed') return 502;
  return 400;
}

export function proposeRouter(): Router {
  const router = makeRouter();
  router.post('/propose', async (req: Request, res: Response) => {
    // A new proposal always discards the previous one, even if it fails.
    planStore.clear();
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

    let outcome: ProposeOutcome;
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
      res.status(statusFor(outcome)).json(outcome);
      return;
    }

    planStore.set(outcome.stored);
    res.json(outcome.response);
  });
  return router;
}
