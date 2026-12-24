import http from 'http';
import fs from 'node:fs';
import path from 'path';
import express from 'express';
import dotenv from 'dotenv';
import {
  getDefaultDatasetPath,
  medicineReferenceIndex,
} from './server/medicineIndex.ts';
import { createApp } from './server/app.ts';

dotenv.config();

const PORT = Number(process.env.PORT) || 3000;
const { app, finalizeErrorHandlers } = createApp();

// Static SPA serving in production; Vite middleware mounting in development
async function startServer() {
  const server = http.createServer(app);

  const distDir = path.resolve(process.cwd(), 'dist');
  const runningSourceTs =
    typeof process.argv[1] === 'string' && process.argv[1].endsWith('server.ts');
  const isProduction =
    process.env.NODE_ENV === 'production' ||
    (!runningSourceTs && fs.existsSync(path.join(distDir, 'index.html')));

  if (isProduction) {
    app.use(express.static(distDir, { index: false }));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) {
        next();
        return;
      }
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
        watch: null,
      },
      appType: 'spa',
    });

    // Ensure /@vite/client never opens a WebSocket in HMR-disabled preview environments
    app.get('/@vite/client', async (req, res, next) => {
      try {
        const result = await vite.transformRequest('/@vite/client');
        if (result && result.code) {
          const patched = result.code
            .replace(
              'transport.connect(createHMRHandler(handleMessage));',
              '/* HMR WebSocket disabled */'
            )
            .replace(
              'else throw new SendBeforeConnectError("send was called before connect");',
              'else return;'
            )
            .replace(
              'else throw new SendBeforeConnectError("invoke was called before connect");',
              'else return;'
            );
          res.type('application/javascript').send(patched);
          return;
        }
      } catch {
        // Fallback to standard middleware
      }
      next();
    });

    app.use(vite.middlewares);
  }

  // Must remain the final Express middleware
  finalizeErrorHandlers();

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Medical Zen server running at http://0.0.0.0:${PORT}`);
    medicineReferenceIndex
      .loadFromGzipCsv(getDefaultDatasetPath())
      .then(() => {
        const stats = medicineReferenceIndex.getStats();
        console.log(`Loaded ${stats.totalCount.toLocaleString()} Indian medicines into reference index.`);
      })
      .catch(() => {
        console.error('Failed to preload 250k medicine index.');
      });
  });
}

startServer();
