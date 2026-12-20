const { app, BrowserWindow, ipcMain, screen, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const net = require('node:net');

let mainWindow = null;
let embeddedServer = null;
let activePort = 3000;
const monitorWindows = new Map();

function writeDesktopLog(dataDir, message) {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    const line = `[${new Date().toISOString()}] ${message}\n`;
    fs.appendFileSync(path.join(dataDir, 'desktop.log'), line, 'utf8');
  } catch {
    // ignore log failures
  }
}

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

function resolveFirstExisting(candidates) {
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[0];
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildErrorDataUrl(title, details) {
  const html = `<!doctype html>
<html lang="ru">
<head>
  <meta charset="UTF-8" />
  <title>Vektor NVR — Ошибка запуска</title>
  <style>
    body { margin: 0; background: #0A0D12; color: #E6ECF5; font-family: "Segoe UI", system-ui, sans-serif; display: flex; align-items: center; justify-content: center; min-height: 100vh; padding: 24px; box-sizing: border-box; }
    .card { max-width: 680px; width: 100%; background: #11161F; border: 1px solid #222C3D; border-radius: 10px; padding: 24px; }
    h1 { margin: 0 0 10px; font-size: 18px; color: #FFFFFF; }
    p { margin: 0 0 14px; font-size: 13px; color: #94A3B8; line-height: 1.5; }
    pre { margin: 0 0 16px; background: #0A0D12; border: 1px solid #222C3D; border-radius: 6px; padding: 12px; font-size: 12px; color: #FCA5A5; overflow-x: auto; white-space: pre-wrap; word-break: break-word; }
    button { background: #2563EB; color: #FFFFFF; border: 0; border-radius: 6px; padding: 9px 16px; font-size: 13px; font-weight: 600; cursor: pointer; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${escapeHtml(title)}</h1>
    <p>Локальный сервер интерфейса Vektor NVR не смог загрузиться. Проверьте детали ниже и попробуйте перезапустить окно:</p>
    <pre>${escapeHtml(details)}</pre>
    <button onclick="location.reload()">Повторить</button>
  </div>
</body>
</html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

async function startInProcessNvrServer(port, dataDir) {
  const resourcesPath = process.resourcesPath || '';

  // Prefer real filesystem paths unpacked via extraResources (outside app.asar)
  const distDir = resolveFirstExisting([
    path.join(resourcesPath, 'app-dist'),
    path.join(__dirname, '..', 'dist'),
  ]);

  const serverBundlePath = resolveFirstExisting([
    path.join(resourcesPath, 'app-server', 'server.cjs'),
    path.join(__dirname, '..', 'dist-server', 'server.cjs'),
  ]);

  const bundledFfmpeg = path.join(resourcesPath, 'bin', 'ffmpeg.exe');

  process.env.NODE_ENV = 'production';
  process.env.PORT = String(port);
  process.env.VEKTOR_BIND_HOST = '127.0.0.1';
  process.env.VEKTOR_DATA_DIR = dataDir;
  process.env.VEKTOR_DIST_DIR = distDir;
  process.env.VEKTOR_APP_VERSION = app.getVersion();
  process.env.VEKTOR_ELECTRON = '1';
  if (fs.existsSync(bundledFfmpeg)) {
    process.env.VEKTOR_FFMPEG_PATH = bundledFfmpeg;
  }

  writeDesktopLog(
    dataDir,
    `Starting Vektor NVR v${app.getVersion()} | port=${port} | distDir=${distDir} (exists=${fs.existsSync(
      path.join(distDir, 'index.html')
    )}) | serverBundle=${serverBundlePath} (exists=${fs.existsSync(serverBundlePath)})`
  );

  if (!fs.existsSync(serverBundlePath)) {
    throw new Error(`Не найден серверный модуль: ${serverBundlePath}`);
  }
  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    throw new Error(`Не найдены файлы интерфейса: ${path.join(distDir, 'index.html')}`);
  }

  const serverModule = require(serverBundlePath);
  if (typeof serverModule.startNvrServer !== 'function') {
    throw new Error('Серверный модуль не экспортирует startNvrServer()');
  }

  const running = await serverModule.startNvrServer({
    port,
    host: '127.0.0.1',
    distDir,
  });

  embeddedServer = running.server;
  activePort = running.port;
  writeDesktopLog(dataDir, `Server listening on http://127.0.0.1:${activePort}`);
  return running;
}

function attachWindowDiagnostics(win, dataDir) {
  win.webContents.on('before-input-event', (_event, input) => {
    if (
      input.type === 'keyDown' &&
      (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i'))
    ) {
      win.webContents.toggleDevTools();
    }
  });

  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    if (errorCode === -3) return; // aborted navigation
    writeDesktopLog(dataDir, `did-fail-load: code=${errorCode} desc=${errorDescription} url=${validatedURL}`);
    win.loadURL(
      buildErrorDataUrl(
        'Ошибка загрузки интерфейса Vektor NVR',
        `Код: ${errorCode}\nОписание: ${errorDescription}\nURL: ${validatedURL}`
      )
    );
  });

  win.webContents.on('render-process-gone', (_event, details) => {
    writeDesktopLog(dataDir, `render-process-gone: reason=${details.reason} exitCode=${details.exitCode}`);
  });

  win.on('enter-full-screen', () => {
    if (!win.isDestroyed()) {
      win.webContents.send('nvr:fullscreen-changed', true);
    }
  });

  win.on('leave-full-screen', () => {
    if (!win.isDestroyed()) {
      win.webContents.send('nvr:fullscreen-changed', false);
    }
  });
}

function createMainWindow(port, dataDir, startupError = null) {
  const primary = screen.getPrimaryDisplay();
  const version = app.getVersion();
  mainWindow = new BrowserWindow({
    width: Math.min(1600, primary.workAreaSize.width),
    height: Math.min(980, primary.workAreaSize.height),
    minWidth: 1024,
    minHeight: 640,
    backgroundColor: '#0A0D12',
    title: `Vektor NVR v${version} — Центр видеонаблюдения`,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  attachWindowDiagnostics(mainWindow, dataDir);

  if (startupError) {
    mainWindow.loadURL(
      buildErrorDataUrl('Ошибка запуска локального сервера Vektor NVR', startupError)
    );
  } else {
    mainWindow.loadURL(`http://127.0.0.1:${port}`);
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

ipcMain.handle('nvr:get-version', () => app.getVersion());

ipcMain.handle('nvr:set-fullscreen', (event, flag) => {
  const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
  if (!win || win.isDestroyed()) return false;
  const target = Boolean(flag);
  win.setFullScreen(target);
  return win.isFullScreen();
});

ipcMain.handle('nvr:get-fullscreen', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
  if (!win || win.isDestroyed()) return false;
  return win.isFullScreen();
});

ipcMain.handle('nvr:open-log-folder', () => {
  const dataDir = path.join(app.getPath('userData'), 'nvr-data');
  const logFile = path.join(dataDir, 'vektor-nvr.log');
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    if (fs.existsSync(logFile)) {
      shell.showItemInFolder(logFile);
    } else {
      void shell.openPath(dataDir);
    }
    return { ok: true, path: logFile };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
});

ipcMain.handle('nvr:open-archive-folder', () => {
  const archiveDir = path.join(app.getPath('userData'), 'nvr-data', 'archive');
  try {
    fs.mkdirSync(archiveDir, { recursive: true });
    void shell.openPath(archiveDir);
    return { ok: true, path: archiveDir };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
});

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

  win.on('enter-full-screen', () => {
    if (!win.isDestroyed()) win.webContents.send('nvr:fullscreen-changed', true);
  });
  win.on('leave-full-screen', () => {
    if (!win.isDestroyed()) win.webContents.send('nvr:fullscreen-changed', false);
  });
  win.loadURL(`http://127.0.0.1:${activePort}/?monitor=${encodeURIComponent(screenId)}`);
  win.on('closed', () => {
    monitorWindows.delete(screenId);
  });
  monitorWindows.set(screenId, win);
  return { opened: true, reused: false };
});

app.whenReady().then(async () => {
  const dataDir = path.join(app.getPath('userData'), 'nvr-data');
  activePort = await findAvailablePort(3000);
  try {
    await startInProcessNvrServer(activePort, dataDir);
    createMainWindow(activePort, dataDir);
  } catch (err) {
    const msg = err && err.stack ? err.stack : String(err);
    writeDesktopLog(dataDir, `FATAL startup error: ${msg}`);
    createMainWindow(activePort, dataDir, msg);
  }
});

app.on('before-quit', () => {
  if (embeddedServer) {
    try {
      embeddedServer.close();
    } catch {
      // ignore
    }
    embeddedServer = null;
  }
});

app.on('window-all-closed', () => {
  if (embeddedServer) {
    try {
      embeddedServer.close();
    } catch {
      // ignore
    }
    embeddedServer = null;
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
