import express from 'express';
import path from 'node:path';
import { registerNvrApi, APP_VERSION } from './api.ts';

// Standalone zero-Vite production server bundled via esbuild into dist-server/server.cjs
// Runs natively inside the packaged Windows Electron .exe (Setup & Portable)

const app = express();
registerNvrApi(app);

const distPath = process.env.VEKTOR_DIST_DIR
  ? path.resolve(process.env.VEKTOR_DIST_DIR)
  : path.resolve(process.cwd(), 'dist');

app.use(express.static(distPath));
app.get('*', (_req, res) => {
  res.sendFile(path.join(distPath, 'index.html'));
});

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.VEKTOR_BIND_HOST || '127.0.0.1';

app.listen(PORT, HOST, () => {
  console.log(`Vektor NVR v${APP_VERSION} backend listening on http://${HOST}:${PORT}`);
});
