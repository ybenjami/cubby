import type { Request, Response, Router } from 'express';
import { Router as makeRouter } from 'express';
import {
  executeRun,
  validateExecuteRequest,
  type ExecuteEvent,
  type ExecuteRequest,
} from '../agent/execute.js';
import { planStore } from '../plans/store.js';
import { runState } from '../plans/runState.js';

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

    const request = (req.body ?? {}) as ExecuteRequest;
    const validation = validateExecuteRequest(stored, request);
    if (!validation.ok) {
      res.status(400).json(validation);
      return;
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    const emit = (event: ExecuteEvent): void => {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    };

    const controller = runState.begin(stored.folder);
    // If the client disconnects (closes the EventSource), abort the loop.
    // Use `res.on('close')` rather than `req.on('close')`: Node fires the
    // request's close as soon as the request body is fully read, which for
    // a tiny POST happens before the SSE loop even starts and would abort
    // the run on the first tick.
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    try {
      const result = await executeRun({
        stored,
        request,
        signal: controller.signal,
        emit,
      });
      emit({ type: 'run_finished', data: result });
    } catch (error) {
      // Rare: a throw not caught inside the loop (e.g. failed memory write).
      console.error('[/api/execute] error:', error);
      emit({
        type: 'run_finished',
        data: {
          ok: false,
          reason: 'tool-error',
          moved: 0,
          folders: 0,
          sensitiveHandled: 0,
          durationMs: 0,
        },
      });
    } finally {
      runState.end();
      planStore.clear();
      res.end();
    }
  });

  return router;
}
