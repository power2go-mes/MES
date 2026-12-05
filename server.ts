import 'dotenv/config';
import express from 'express';
import { createServer as createHttpServer } from 'node:http';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { createApiApp } from './server/app.ts';
import { startAppDataCleanup } from './server/maintenance.ts';

async function startServer() {
  await startAppDataCleanup();
  const app = createApiApp();
  const PORT = Number(process.env.PORT || 3000);
  const server = createHttpServer(app);

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: { server } },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const listen = (port: number) => {
    server.once('listening', () => {
      console.log(`Power2Go MES listening on http://localhost:${port}`);
    });

    server.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EADDRINUSE' && !process.env.PORT) {
        console.warn(`Port ${port} is in use; trying ${port + 1}.`);
        server.removeAllListeners('listening');
        listen(port + 1);
        return;
      }

      throw error;
    });
    server.listen(port, '0.0.0.0');
  };

  listen(PORT);
}

startServer();
