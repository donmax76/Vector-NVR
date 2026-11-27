import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type {
  Camera,
  GridLayoutId,
  NvrSystemSettings,
  RecordingSegment,
  ScheduleCellState,
  ScheduleMatrix,
  ScreenWorkspace,
  SecurityEvent,
  SnapshotItem,
} from '../src/types/nvr.ts';

interface PersistedState {
  cameras: Camera[];
  // Passwords stored strictly server-side, never returned in API JSON
  cameraPasswords: Record<string, string>;
  // Unmasked RTSP URLs stored strictly server-side for local FFmpeg spawning
  cameraSecretUrls: Record<string, { main: string; sub: string }>;
  screens: ScreenWorkspace[];
  schedules: Record<string, ScheduleMatrix>;
  recordings: RecordingSegment[];
  events: SecurityEvent[];
  snapshots: SnapshotItem[];
  settings: NvrSystemSettings;
  migrations?: {
    directRtspMainV1?: boolean;
  };
}

const DATA_DIR = process.env.VEKTOR_DATA_DIR
  ? path.resolve(process.env.VEKTOR_DATA_DIR)
  : path.resolve(process.cwd(), 'data');
const STATE_FILE = path.join(DATA_DIR, 'nvr-state.json');
export const SNAPSHOTS_DIR = path.join(DATA_DIR, 'snapshots');

export function createDefaultSchedule(mode: ScheduleCellState = 1): ScheduleMatrix {
  return Array.from({ length: 7 }, () =>
    Array.from({ length: 24 }, (_, hour) => {
      if (mode === 1) {
        return hour >= 7 && hour <= 21 ? 1 : 2;
      }
      return mode;
    })
  );
}

export function pickOptimalGridLayout(cameraCount: number): GridLayoutId {
  if (cameraCount <= 1) return '1';
  if (cameraCount <= 4) return '4';
  if (cameraCount <= 6) return '6';
  if (cameraCount <= 8) return '8';
  if (cameraCount <= 9) return '9';
  if (cameraCount <= 12) return '12';
  return '16';
}

function createInitialState(): PersistedState {
  const screens: ScreenWorkspace[] = [
    {
      id: 'screen-1',
      name: 'Экран 1 · Основной',
      layout: '4',
      monitorIndex: 0,
      slots: [null, null, null, null],
    },
    {
      id: 'screen-2',
      name: 'Экран 2 · Доп. монитор',
      layout: '4',
      monitorIndex: 1,
      slots: [null, null, null, null],
    },
  ];

  const settings: NvrSystemSettings = {
    serverName: 'VEKTOR-NVR-WIN01',
    storagePathWindows: 'D:\\VektorNVR\\Archive',
    maxStorageGb: 2000,
    usedStorageGb: 0,
    cyclicOverwrite: true,
    retentionDays: 30,
    autoStartWindows: true,
    hardwareAcceleration: 'd3d11va',
    multiMonitorAutoLaunch: true,
    ffmpegPath: 'C:\\Program Files\\VektorNVR\\bin\\ffmpeg.exe',
    defaultUsername: 'admin',
    scanSubnetDefault: '192.168.1.0/24',
    scanAllInterfaces: true,
  };

  return {
    cameras: [],
    cameraPasswords: {},
    cameraSecretUrls: {},
    screens,
    schedules: {},
    recordings: [],
    events: [],
    snapshots: [],
    settings,
  };
}

class NvrStore {
  private state: PersistedState;

  constructor() {
    this.ensureDirs();
    this.state = this.load();
  }

  private ensureDirs() {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    if (!fs.existsSync(SNAPSHOTS_DIR)) {
      fs.mkdirSync(SNAPSHOTS_DIR, { recursive: true });
    }
  }

  private load(): PersistedState {
    try {
      if (fs.existsSync(STATE_FILE)) {
        const raw = fs.readFileSync(STATE_FILE, 'utf8');
        const parsed = JSON.parse(raw) as Partial<PersistedState>;
        const defaults = createInitialState();

        // Purge any legacy simulated/demo cameras from previous versions
        const rawCameras = Array.isArray(parsed.cameras) ? parsed.cameras : [];
        let realCameras = rawCameras.filter(
          (c) => (c as unknown as { protocol?: string }).protocol !== 'SIMULATED'
        );
        const realCameraIds = new Set(realCameras.map((c) => c.id));
        const hadLegacySimulated = realCameras.length !== rawCameras.length;

        // One-time upgrade: move existing multi-channel DVR cameras to Main H.264 stream (101-801) + direct RTSP
        const needsDirectRtspMainMigration = !parsed.migrations?.directRtspMainV1;
        if (needsDirectRtspMainMigration && realCameras.length > 0) {
          realCameras = realCameras.map((c) =>
            c.deviceKind === 'dvr'
              ? {
                  ...c,
                  streamQuality: 'main',
                  streamTransport: c.streamTransport === 'isapi_http' ? 'auto' : (c.streamTransport || 'auto'),
                }
              : c
          );
        }

        const screens = (parsed.screens && parsed.screens.length > 0 ? parsed.screens : defaults.screens).map(
          (scr) => ({
            ...scr,
            slots: scr.slots.map((id) => (id && realCameraIds.has(id) ? id : null)),
          })
        );

        const cleaned: PersistedState = {
          ...defaults,
          ...parsed,
          cameras: realCameras,
          screens: hadLegacySimulated && realCameras.length === 0 ? defaults.screens : screens,
          schedules: Object.fromEntries(
            Object.entries(parsed.schedules || {}).filter(([camId]) => realCameraIds.has(camId))
          ),
          recordings: (parsed.recordings || []).filter((r) => realCameraIds.has(r.cameraId)),
          events: (parsed.events || []).filter((e) => realCameraIds.has(e.cameraId)),
          snapshots: (parsed.snapshots || []).filter((s) => realCameraIds.has(s.cameraId)),
          cameraPasswords: parsed.cameraPasswords || {},
          cameraSecretUrls: parsed.cameraSecretUrls || {},
          migrations: {
            ...(parsed.migrations || {}),
            directRtspMainV1: true,
          },
          settings: {
            serverName: parsed.settings?.serverName || defaults.settings.serverName,
            storagePathWindows: parsed.settings?.storagePathWindows || defaults.settings.storagePathWindows,
            maxStorageGb: parsed.settings?.maxStorageGb ?? defaults.settings.maxStorageGb,
            usedStorageGb: realCameras.length === 0 ? 0 : (parsed.settings?.usedStorageGb ?? 0),
            cyclicOverwrite: parsed.settings?.cyclicOverwrite ?? defaults.settings.cyclicOverwrite,
            retentionDays: parsed.settings?.retentionDays ?? defaults.settings.retentionDays,
            autoStartWindows: parsed.settings?.autoStartWindows ?? defaults.settings.autoStartWindows,
            hardwareAcceleration: parsed.settings?.hardwareAcceleration || defaults.settings.hardwareAcceleration,
            multiMonitorAutoLaunch: parsed.settings?.multiMonitorAutoLaunch ?? defaults.settings.multiMonitorAutoLaunch,
            ffmpegPath: parsed.settings?.ffmpegPath || defaults.settings.ffmpegPath,
            defaultUsername: parsed.settings?.defaultUsername || defaults.settings.defaultUsername,
            scanSubnetDefault: parsed.settings?.scanSubnetDefault || defaults.settings.scanSubnetDefault,
            scanAllInterfaces: parsed.settings?.scanAllInterfaces ?? defaults.settings.scanAllInterfaces,
          },
        };

        if (hadLegacySimulated || needsDirectRtspMainMigration) {
          this.save(cleaned);
        }
        return cleaned;
      }
    } catch {
      // fallback to clean initial state
    }
    const seed = createInitialState();
    this.save(seed);
    return seed;
  }

  private save(nextState?: PersistedState) {
    if (nextState) this.state = nextState;
    try {
      fs.writeFileSync(STATE_FILE, JSON.stringify(this.state, null, 2), 'utf8');
    } catch {
      // ignore read-only FS errors in restricted containers
    }
  }

  getPublicState() {
    return {
      cameras: this.state.cameras,
      screens: this.state.screens,
      schedules: this.state.schedules,
      recordings: this.state.recordings,
      events: this.state.events,
      snapshots: this.state.snapshots,
      settings: this.state.settings,
    };
  }

  getCameraById(id: string): Camera | undefined {
    return this.state.cameras.find((c) => c.id === id);
  }

  getSecretRtspUrl(cameraId: string, quality: 'main' | 'sub' = 'main'): string | null {
    const entry = this.state.cameraSecretUrls[cameraId];
    if (!entry) return null;
    return quality === 'sub' ? entry.sub : entry.main;
  }

  getCameraPassword(cameraId: string): string {
    return this.state.cameraPasswords[cameraId] || '';
  }

  private autoPlaceOnPrimaryScreen(camIds: string[], expandGrid = false) {
    const firstScreen = this.state.screens[0];
    if (!firstScreen) return;

    if (expandGrid) {
      const existingFilled = firstScreen.slots.filter((s): s is string => Boolean(s));
      const combined = Array.from(new Set([...existingFilled, ...camIds]));
      const nextLayout = pickOptimalGridLayout(combined.length);
      const slotCount = Number(nextLayout);
      firstScreen.layout = nextLayout;
      firstScreen.slots = Array.from({ length: slotCount }, (_, i) => combined[i] ?? null);
      return;
    }

    for (const camId of camIds) {
      if (firstScreen.slots.includes(camId)) continue;
      const emptyIdx = firstScreen.slots.findIndex((s) => s === null);
      if (emptyIdx >= 0) {
        firstScreen.slots[emptyIdx] = camId;
      } else {
        const nextLayout = pickOptimalGridLayout(firstScreen.slots.length + 1);
        const slotCount = Number(nextLayout);
        firstScreen.layout = nextLayout;
        const expanded = Array.from({ length: slotCount }, (_, i) => firstScreen.slots[i] ?? null);
        const target = expanded.findIndex((s) => s === null);
        if (target >= 0) expanded[target] = camId;
        firstScreen.slots = expanded;
      }
    }
  }

  addCamera(
    cam: Camera,
    secretPassword?: string,
    secretUrls?: { main: string; sub: string }
  ): Camera {
    this.state.cameras.push(cam);
    if (secretPassword !== undefined) {
      this.state.cameraPasswords[cam.id] = secretPassword;
    }
    if (secretUrls) {
      this.state.cameraSecretUrls[cam.id] = secretUrls;
    }
    this.state.schedules[cam.id] = createDefaultSchedule(cam.recordingMode === 'motion' ? 2 : 1);
    this.autoPlaceOnPrimaryScreen([cam.id], false);

    this.addEvent({
      cameraId: cam.id,
      cameraName: cam.name,
      type: 'connection',
      severity: 'info',
      message: `Подключена реальная камера ${cam.brandLabel} (${cam.ip}) · ${cam.connectionType}`,
    });

    this.save();
    return cam;
  }

  addDvrChannels(
    channels: Camera[],
    secretPassword: string,
    secretUrlsById: Record<string, { main: string; sub: string }>,
    dvrLabel: string
  ): Camera[] {
    const addedIds: string[] = [];
    for (const ch of channels) {
      this.state.cameras.push(ch);
      this.state.cameraPasswords[ch.id] = secretPassword;
      if (secretUrlsById[ch.id]) {
        this.state.cameraSecretUrls[ch.id] = secretUrlsById[ch.id];
      }
      this.state.schedules[ch.id] = createDefaultSchedule(1);
      addedIds.push(ch.id);
    }

    // Automatically adjust Screen 1 grid to fit all DVR channels (4, 8, 16)
    this.autoPlaceOnPrimaryScreen(addedIds, true);

    if (channels[0]) {
      this.addEvent({
        cameraId: channels[0].id,
        cameraName: dvrLabel,
        type: 'connection',
        severity: 'info',
        message: `Подключён DVR/NVR ${dvrLabel} (${channels[0].ip}) — разложено каналов в сетку: ${channels.length}`,
      });
    }

    this.save();
    return channels;
  }

  updateCamera(
    id: string,
    patch: Partial<Camera>,
    secretPassword?: string,
    secretUrls?: { main: string; sub: string }
  ): Camera | null {
    const idx = this.state.cameras.findIndex((c) => c.id === id);
    if (idx === -1) return null;
    const updated: Camera = {
      ...this.state.cameras[idx],
      ...patch,
      id,
      hasPassword: secretPassword ? true : this.state.cameras[idx].hasPassword,
    };
    this.state.cameras[idx] = updated;
    if (secretPassword !== undefined && secretPassword.length > 0) {
      this.state.cameraPasswords[id] = secretPassword;
    }
    if (secretUrls) {
      this.state.cameraSecretUrls[id] = secretUrls;
    }
    this.save();
    return updated;
  }

  deleteCamera(id: string): boolean {
    const before = this.state.cameras.length;
    this.state.cameras = this.state.cameras.filter((c) => c.id !== id);
    if (this.state.cameras.length === before) return false;
    delete this.state.cameraPasswords[id];
    delete this.state.cameraSecretUrls[id];
    delete this.state.schedules[id];
    this.state.recordings = this.state.recordings.filter((r) => r.cameraId !== id);
    for (const scr of this.state.screens) {
      scr.slots = scr.slots.map((s) => (s === id ? null : s));
    }
    this.save();
    return true;
  }

  updateScreens(screens: ScreenWorkspace[]): ScreenWorkspace[] {
    this.state.screens = screens;
    this.save();
    return this.state.screens;
  }

  updateSchedule(cameraId: string, matrix: ScheduleMatrix): ScheduleMatrix {
    this.state.schedules[cameraId] = matrix;
    this.save();
    return matrix;
  }

  addEvent(input: {
    cameraId: string;
    cameraName: string;
    type: SecurityEvent['type'];
    severity: SecurityEvent['severity'];
    message: string;
    thumbnailUrl?: string;
  }): SecurityEvent {
    const now = new Date();
    const evt: SecurityEvent = {
      id: `evt-${crypto.randomUUID().slice(0, 8)}`,
      cameraId: input.cameraId,
      cameraName: input.cameraName,
      timestamp: now.toISOString(),
      type: input.type,
      severity: input.severity,
      message: input.message,
      minuteOfDay: now.getHours() * 60 + now.getMinutes(),
      thumbnailUrl: input.thumbnailUrl,
      acknowledged: false,
    };
    this.state.events.unshift(evt);
    if (this.state.events.length > 150) {
      this.state.events = this.state.events.slice(0, 150);
    }

    if (input.type === 'motion' || input.type === 'alarm') {
      const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      const start = Math.max(0, evt.minuteOfDay - 2);
      const end = Math.min(1440, evt.minuteOfDay + 4);
      this.state.recordings.push({
        id: `rec-evt-${evt.id}`,
        cameraId: input.cameraId,
        date: today,
        startMinute: start,
        endMinute: end,
        type: input.type === 'alarm' ? 'alarm' : 'motion',
        sizeMb: 28,
      });
    }

    this.save();
    return evt;
  }

  acknowledgeEvent(id: string): boolean {
    const evt = this.state.events.find((e) => e.id === id);
    if (!evt) return false;
    evt.acknowledged = true;
    this.save();
    return true;
  }

  clearEvents(): void {
    this.state.events = [];
    this.save();
  }

  saveSnapshot(input: {
    cameraId: string;
    cameraName: string;
    dataUrl: string;
    resolution: string;
  }): SnapshotItem {
    const id = `snap-${crypto.randomUUID().slice(0, 8)}`;
    const timestamp = new Date().toISOString();
    const safeFile = `${id}.png`;
    const filePath = path.resolve(SNAPSHOTS_DIR, safeFile);

    if (filePath.startsWith(SNAPSHOTS_DIR + path.sep)) {
      const base64Data = input.dataUrl.replace(/^data:image\/(png|jpeg);base64,/, '');
      try {
        fs.writeFileSync(filePath, Buffer.from(base64Data, 'base64'));
      } catch {
        // ignore FS error
      }
    }

    const item: SnapshotItem = {
      id,
      cameraId: input.cameraId,
      cameraName: input.cameraName,
      timestamp,
      filename: safeFile,
      dataUrl: input.dataUrl,
      resolution: input.resolution,
    };
    this.state.snapshots.unshift(item);
    if (this.state.snapshots.length > 40) {
      this.state.snapshots = this.state.snapshots.slice(0, 40);
    }

    this.addEvent({
      cameraId: input.cameraId,
      cameraName: input.cameraName,
      type: 'snapshot',
      severity: 'info',
      message: `Сделан снимок кадра (${input.resolution})`,
      thumbnailUrl: input.dataUrl,
    });

    this.save();
    return item;
  }

  updateSettings(patch: Partial<NvrSystemSettings>): NvrSystemSettings {
    this.state.settings = {
      ...this.state.settings,
      ...patch,
    };
    this.save();
    return this.state.settings;
  }
}

export const nvrStore = new NvrStore();
