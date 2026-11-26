const { app, BrowserWindow, ipcMain, screen } = require('electron');
const path = require('node:path');
const { spawn } = require('node:child_process');

let mainWindow = null;
let serverProcess = null;
const monitorWindows = new Map();

const PORT = 3000;

function startEmbeddedNvrServer() {
  const isDev = !app.isPackaged;
  const serverEntry = path.join(__dirname, '..', 'server.ts');

  if (isDev) {
    // In dev mode, expect npm run dev or launch tsx server
    serverProcess = spawn(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['tsx', serverEntry], {
      cwd: path.join(__dirname, '..'),
      env: { ...process.env, PORT: String(PORT), NODE_ENV: 'production' },
      stdio: 'ignore',
      shell: false,
    });
  } else {
    serverProcess = spawn(process.execPath, [serverEntry], {
      cwd: path.join(__dirname, '..'),
      env: { ...process.env, PORT: String(PORT), NODE_ENV: 'production', ELECTRON_RUN_AS_NODE: '1' },
      stdio: 'ignore',
      shell: false,
    });
  }
}

function createMainWindow() {
  const primary = screen.getPrimaryDisplay();
  mainWindow = new BrowserWindow({
    width: Math.min(1600, primary.workAreaSize.width),
    height: Math.min(980, primary.workAreaSize.height),
    minWidth: 1100,
    minHeight: 700,
    backgroundColor: '#0A0D12',
    title: 'Vektor NVR — Центр видеонаблюдения',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadURL(`http://127.0.0.1:${PORT}`);
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// Native multi-monitor support for Windows .exe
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

  win.loadURL(`http://127.0.0.1:${PORT}/?monitor=${encodeURIComponent(screenId)}`);
  win.on('closed', () => {
    monitorWindows.delete(screenId);
  });
  monitorWindows.set(screenId, win);
  return { opened: true, reused: false };
});

app.whenReady().then(() => {
  startEmbeddedNvrServer();
  setTimeout(createMainWindow, 1200);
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
