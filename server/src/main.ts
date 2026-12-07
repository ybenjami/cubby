import express from 'express';
import { proposeRouter } from './routes/propose.js';
import { executeRouter } from './routes/execute.js';
import { cancelRouter } from './routes/cancel.js';

export function createApp(): express.Express {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, phase: 5 });
  });

  app.use('/api', proposeRouter());
  app.use('/api', executeRouter());
  app.use('/api', cancelRouter());

  return app;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.PORT ?? 5174);
  createApp().listen(port, () => {
    console.log(`[cubby] server listening on http://localhost:${port}`);
  });
}
