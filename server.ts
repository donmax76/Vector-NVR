import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer as createViteServer } from 'vite';
import { registerNvrApi } from './server/api.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  const streamHub = registerNvrApi(app);

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = process.env.VEKTOR_DIST_DIR || path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const PORT = Number(process.env.PORT) || 3000;
  const server = http.createServer(app);
  streamHub.attach(server);
  server.on('close', () => streamHub.closeAll());
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Vektor NVR server running on http://localhost:${PORT}`);
  });

  const handleSignal = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2500).unref();
  };
  process.once('SIGINT', handleSignal);
  process.once('SIGTERM', handleSignal);
}

startServer();
