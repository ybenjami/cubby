import type { Request, Response, Router } from 'express';
import { Router as makeRouter } from 'express';
import { executeRun, type ExecuteEvent } from '../agent/execute.js';
import { buildExecutionPlan, type ExecuteRequest } from '../agent/executionPlan.js';
import { preflightPath } from '../agent/preflight.js';
import { prepareRoot, type ScopeRoot } from '../fs/scope.js';
import { planStore, type StoredPlan } from '../plans/store.js';
import { runState } from '../plans/runState.js';

// The folder must still pass preflight and still resolve to the same
// canonical path it had at proposal time; otherwise the plan is stale.
async function revalidateRoot(stored: StoredPlan): Promise<ScopeRoot | null> {
  const check = await preflightPath(stored.folder);
  if (!check.ok || check.resolved !== stored.folder) return null;
  const root = await prepareRoot(check.resolved);
  return root.absolute === stored.folder ? root : null;
}

function openEventStream(res: Response): (event: ExecuteEvent) => void {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  return (event) => {
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  };
}

export function executeRouter(): Router {
  const router = makeRouter();

  router.post('/execute', async (req: Request, res: Response) => {
    const stored = planStore.get();
    if (stored === null) {
      res.status(409).json({ ok: false, reason: 'no-pending-plan' });
      return;
    }
    if (runState.isActive()) {
      res.status(409).json({ ok: false, reason: 'run-in-flight' });
      return;
    }

    // Claim the run slot before any await so two requests cannot both pass
    // the check above and execute the same plan.
    const controller = runState.begin(stored.folder);
    let streaming = false;
    try {
      const root = await revalidateRoot(stored);
      if (root === null) {
        res.status(409).json({ ok: false, reason: 'stale-plan', name: stored.folder });
        return;
      }
      const built = await buildExecutionPlan(stored, (req.body ?? {}) as ExecuteRequest, root);
      if (!built.ok) {
        res.status(built.reason === 'stale-plan' ? 409 : 400).json(built);
        return;
      }

      // The approved plan is consumed: it can be executed at most once.
      planStore.clear();
      const emit = openEventStream(res);
      streaming = true;
      // Abort on client disconnect. `res.on('close')`, not `req.on('close')`:
      // Node fires the request's close as soon as the body is read.
      res.on('close', () => {
        if (!res.writableEnded) controller.abort();
      });
      const result = await executeRun({ plan: built.plan, root, signal: controller.signal, emit });
      emit({ type: 'run_finished', data: result });
    } catch (error) {
      // executeRun never throws; this covers planning. Before the stream
      // opens nothing has been mutated, so a plain 500 is accurate.
      console.error('[/api/execute] error:', error);
      if (!streaming) res.status(500).json({ ok: false, reason: 'internal-error' });
    } finally {
      runState.end();
      if (streaming) res.end();
    }
  });

  return router;
}
