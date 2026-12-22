import express from 'express';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { registerNvrApi, APP_VERSION } from './api.ts';

// Standalone zero-Vite production server bundled via esbuild into dist-server/server.cjs.
// Runs in-process inside Electron (Setup & Portable .exe) or directly via `node dist-server/server.cjs`.

export interface StartNvrServerOptions {
  port?: number;
  host?: string;
  distDir?: string;
}

export interface RunningNvrServer {
  server: http.Server;
  port: number;
  host: string;
  distDir: string;
}

export function startNvrServer(options: StartNvrServerOptions = {}): Promise<RunningNvrServer> {
  const app = express();
  const streamHub = registerNvrApi(app);

  const distDir = path.resolve(
    options.distDir ||
      process.env.VEKTOR_DIST_DIR ||
      path.resolve(process.cwd(), 'dist')
  );

  app.use(
    express.static(distDir, {
      index: 'index.html',
      setHeaders(res, filePath) {
        if (filePath.endsWith('.js') || filePath.endsWith('.mjs')) {
          res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        } else if (filePath.endsWith('.css')) {
          res.setHeader('Content-Type', 'text/css; charset=utf-8');
        } else if (filePath.endsWith('.html')) {
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
        } else if (filePath.endsWith('.svg')) {
          res.setHeader('Content-Type', 'image/svg+xml');
        }
      },
    })
  );

  // Never fall back to index.html for missing API or static asset requests
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found' });
  });

  app.use('/assets', (_req, res) => {
    res.status(404).type('text/plain').send('Static asset not found');
  });

  app.get('*', (_req, res) => {
    const indexPath = path.join(distDir, 'index.html');
    if (!fs.existsSync(indexPath)) {
      res
        .status(500)
        .type('text/plain')
        .send(`Vektor NVR UI bundle not found at: ${indexPath}`);
      return;
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.sendFile(indexPath);
  });

  const rawPort =
    options.port !== undefined
      ? Number(options.port)
      : process.env.PORT !== undefined
      ? Number(process.env.PORT)
      : 3000;
  const port = Number.isInteger(rawPort) && rawPort >= 0 && rawPort <= 65535 ? rawPort : 3000;
  const host = options.host || process.env.VEKTOR_BIND_HOST || '0.0.0.0';

  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    streamHub.attach(server);
    let closed = false;
    const shutdownAll = () => {
      if (closed) return;
      closed = true;
      streamHub.closeAll();
    };
    server.on('close', shutdownAll);
    server.once('error', (err) => reject(err));
    server.listen(port, host, () => {
      const addr = server.address();
      const boundPort = typeof addr === 'object' && addr ? addr.port : port;
      console.log(`Vektor NVR v${APP_VERSION} backend listening on http://${host}:${boundPort}`);
      resolve({ server, port: boundPort, host, distDir });
    });
  });
}

// Auto-start when invoked directly via `node dist-server/server.cjs`
if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  startNvrServer()
    .then(({ server }) => {
      const handleSignal = () => {
        server.close(() => process.exit(0));
        setTimeout(() => process.exit(0), 2500).unref();
      };
      process.once('SIGINT', handleSignal);
      process.once('SIGTERM', handleSignal);
    })
    .catch((err) => {
      console.error('Failed to start Vektor NVR server:', err);
      process.exit(1);
    });
}
