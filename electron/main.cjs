const { app, BrowserWindow, ipcMain, screen } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const { spawn } = require('node:child_process');

let mainWindow = null;
let serverProcess = null;
let activePort = 3000;
const monitorWindows = new Map();

function findAvailablePort(preferredPort) {
  return new Promise((resolve) => {
    const tester = net.createServer();
    tester.once('error', () => {
      const fallback = net.createServer();
      fallback.listen(0, '127.0.0.1', () => {
        const addr = fallback.address();
        const port = typeof addr === 'object' && addr ? addr.port : 3000;
        fallback.close(() => resolve(port));
      });
    });
    tester.once('listening', () => {
      tester.close(() => resolve(preferredPort));
    });
    tester.listen(preferredPort, '127.0.0.1');
  });
}

function waitForServer(port, timeoutMs = 15000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const req = http.get(`http://127.0.0.1:${port}/api/health`, (res) => {
        res.resume();
        if (res.statusCode === 200) {
          resolve();
        } else if (Date.now() - started > timeoutMs) {
          reject(new Error(`Server returned HTTP ${res.statusCode}`));
        } else {
          setTimeout(attempt, 250);
        }
      });
      req.on('error', () => {
        if (Date.now() - started > timeoutMs) {
          reject(new Error('Embedded NVR server startup timeout'));
        } else {
          setTimeout(attempt, 250);
        }
      });
      req.setTimeout(1000, () => {
        req.destroy();
      });
    };
    attempt();
  });
}

function startEmbeddedNvrServer(port) {
  const dataDir = path.join(app.getPath('userData'), 'nvr-data');
  const distDir = path.join(__dirname, '..', 'dist');
  const bundledFfmpeg = path.join(process.resourcesPath || '', 'bin', 'ffmpeg.exe');
  const bundledServer = path.join(__dirname, '..', 'dist-server', 'server.cjs');

  const env = {
    ...process.env,
    NODE_ENV: 'production',
    PORT: String(port),
    VEKTOR_BIND_HOST: '127.0.0.1',
    VEKTOR_DATA_DIR: dataDir,
    VEKTOR_DIST_DIR: distDir,
    VEKTOR_APP_VERSION: app.getVersion(),
    VEKTOR_ELECTRON: '1',
    ELECTRON_RUN_AS_NODE: '1',
  };

  if (fs.existsSync(bundledFfmpeg)) {
    env.VEKTOR_FFMPEG_PATH = bundledFfmpeg;
  }

  if (fs.existsSync(bundledServer)) {
    serverProcess = spawn(process.execPath, [bundledServer], {
      env,
      stdio: 'ignore',
      shell: false,
    });
  } else {
    // Development fallback
    const devEntry = path.join(__dirname, '..', 'server.ts');
    serverProcess = spawn(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['tsx', devEntry], {
      cwd: path.join(__dirname, '..'),
      env,
      stdio: 'ignore',
      shell: false,
    });
  }
}

function createMainWindow(port) {
  const primary = screen.getPrimaryDisplay();
  const version = app.getVersion();
  mainWindow = new BrowserWindow({
    width: Math.min(1600, primary.workAreaSize.width),
    height: Math.min(980, primary.workAreaSize.height),
    minWidth: 1100,
    minHeight: 700,
    backgroundColor: '#0A0D12',
    title: `Vektor NVR v${version} — Центр видеонаблюдения`,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadURL(`http://127.0.0.1:${port}`);
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

ipcMain.handle('nvr:get-version', () => app.getVersion());

ipcMain.handle('nvr:get-displays', () => {
  return screen.getAllDisplays().map((d, idx) => ({
    index: idx,
    id: d.id,
    label: d.label || `Монитор ${idx + 1}`,
    width: d.workAreaSize.width,
    height: d.workAreaSize.height,
    primary: d.id === screen.getPrimaryDisplay().id,
  }));
});

ipcMain.handle('nvr:open-monitor-window', (_event, payload) => {
  const { screenId, monitorIndex = 1, title = 'Vektor NVR — Дополнительный экран' } = payload || {};
  const displays = screen.getAllDisplays();
  const targetDisplay = displays[monitorIndex] || displays[displays.length - 1] || screen.getPrimaryDisplay();

  if (monitorWindows.has(screenId)) {
    const existing = monitorWindows.get(screenId);
    if (!existing.isDestroyed()) {
      existing.focus();
      return { opened: true, reused: true };
    }
  }

  const win = new BrowserWindow({
    x: targetDisplay.bounds.x + 24,
    y: targetDisplay.bounds.y + 24,
    width: Math.min(1440, targetDisplay.workAreaSize.width - 48),
    height: Math.min(900, targetDisplay.workAreaSize.height - 48),
    backgroundColor: '#0A0D12',
    title,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  win.loadURL(`http://127.0.0.1:${activePort}/?monitor=${encodeURIComponent(screenId)}`);
  win.on('closed', () => {
    monitorWindows.delete(screenId);
  });
  monitorWindows.set(screenId, win);
  return { opened: true, reused: false };
});

app.whenReady().then(async () => {
  activePort = await findAvailablePort(3000);
  startEmbeddedNvrServer(activePort);
  try {
    await waitForServer(activePort, 15000);
  } catch {
    // proceed to open window even if slow; UI shows retry button
  }
  createMainWindow(activePort);
});

app.on('window-all-closed', () => {
  if (serverProcess) {
    try {
      serverProcess.kill();
    } catch {
      // ignore
    }
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
