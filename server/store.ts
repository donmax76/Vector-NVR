import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { isAllowedFfmpegBinaryPath } from './security.ts';
import type {
  Camera,
  GridLayoutId,
  NvrSystemSettings,
  RecordingSegment,
  RetentionMode,
  SavedClip,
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
  clips: SavedClip[];
  events: SecurityEvent[];
  snapshots: SnapshotItem[];
  settings: NvrSystemSettings;
  lampaRemoteKeySalt?: string;
  lampaRemoteKeyHash?: string;
  migrations?: {
    directRtspMainV1?: boolean;
    disableAutoRecordV1?: boolean;
    dedupeScreenSlotsV1?: boolean;
  };
}

export const DATA_DIR = process.env.VEKTOR_DATA_DIR
  ? path.resolve(process.env.VEKTOR_DATA_DIR)
  : path.resolve(process.cwd(), 'data');
const STATE_FILE = path.join(DATA_DIR, 'nvr-state.json');
export const SNAPSHOTS_DIR = path.join(DATA_DIR, 'snapshots');
export const ARCHIVE_DIR = path.join(DATA_DIR, 'archive');
export const CLIPS_DIR = path.join(DATA_DIR, 'clips');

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

export function sanitizeScreenSlots(
  rawSlots: (string | null)[] | undefined,
  layout: GridLayoutId,
  cameras: Camera[]
): { slots: (string | null)[]; repaired: boolean } {
  const validIds = new Set(cameras.map((c) => c.id));
  const slotCount = Math.max(1, Number(layout) || 4);
  const src = Array.isArray(rawSlots) ? rawSlots : [];

  const seen = new Set<string>();
  let hadDuplicates = false;
  let hadInvalid = false;

  const deduped: (string | null)[] = Array.from({ length: slotCount }, (_, idx) => {
    const id = src[idx] ?? null;
    if (!id) return null;
    if (!validIds.has(id)) {
      hadInvalid = true;
      return null;
    }
    if (seen.has(id)) {
      hadDuplicates = true;
      return null;
    }
    seen.add(id);
    return id;
  });

  // If duplicates were found, compact kept unique cameras first and fill remaining slots in natural order (Channel 1..8)
  if (hadDuplicates) {
    const keptUnique = deduped.filter((id): id is string => id !== null);
    const unused = cameras.map((c) => c.id).filter((id) => !seen.has(id));
    const ordered = [...keptUnique, ...unused];
    for (let i = 0; i < deduped.length; i++) {
      deduped[i] = ordered[i] ?? null;
    }
  }

  const repaired = hadDuplicates || hadInvalid || src.length !== slotCount;
  return { slots: deduped, repaired };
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
    storagePathWindows: ARCHIVE_DIR,
    maxStorageGb: 50,
    usedStorageGb: 0,
    cyclicOverwrite: true,
    retentionDays: 1,
    retentionMode: 'time',
    retentionMinutes: 5,
    maxStorageMb: 51200,
    segmentDurationSec: 15,
    recordingQuality: 'main',
    autoStartWindows: true,
    hardwareAcceleration: 'd3d11va',
    multiMonitorAutoLaunch: true,
    ffmpegPath: 'C:\\Program Files\\VektorNVR\\bin\\ffmpeg.exe',
    defaultUsername: 'admin',
    scanSubnetDefault: '192.168.1.0/24',
    scanAllInterfaces: true,
    lampaRemoteEnabled: false,
    lampaRemoteRequireKeyOnLan: false,
    lampaRemotePublicUrl: '',
    lampaDefaultProcessing: 'hd169',
  };

  return {
    cameras: [],
    cameraPasswords: {},
    cameraSecretUrls: {},
    screens,
    schedules: {},
    recordings: [],
    clips: [],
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
    for (const dir of [DATA_DIR, SNAPSHOTS_DIR, ARCHIVE_DIR, CLIPS_DIR]) {
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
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

        // One-time upgrade: disable automatic background PC recording on existing cameras
        // so Hikvision DVRs never suffer 2x RTSP connection overload (users can still click REC manually).
        const needsDisableAutoRecordMigration = !parsed.migrations?.disableAutoRecordV1;
        if (needsDisableAutoRecordMigration && realCameras.length > 0) {
          realCameras = realCameras.map((c) => ({
            ...c,
            isRecording: false,
            recordingMode: 'off',
          }));
        }

        const needsDedupeSlotsMigration = !parsed.migrations?.dedupeScreenSlotsV1;
        let anyScreenRepaired = false;
        const screens = (parsed.screens && parsed.screens.length > 0 ? parsed.screens : defaults.screens).map(
          (scr) => {
            const { slots, repaired } = sanitizeScreenSlots(scr.slots, scr.layout, realCameras);
            if (repaired) anyScreenRepaired = true;
            return {
              ...scr,
              slots,
            };
          }
        );

        const rawMode = parsed.settings?.retentionMode;
        const retentionMode: RetentionMode =
          rawMode === 'time' || rawMode === 'storage' || rawMode === 'both'
            ? rawMode
            : defaults.settings.retentionMode;
        const maxStorageMb =
          typeof parsed.settings?.maxStorageMb === 'number' && parsed.settings.maxStorageMb >= 50
            ? Math.round(parsed.settings.maxStorageMb)
            : Math.max(50, Math.round((parsed.settings?.maxStorageGb ?? defaults.settings.maxStorageGb) * 1024));
        const retentionMinutes =
          typeof parsed.settings?.retentionMinutes === 'number' && parsed.settings.retentionMinutes >= 1
            ? Math.round(parsed.settings.retentionMinutes)
            : defaults.settings.retentionMinutes;

        // Only keep real recordings backed by actual files on disk (discard legacy fake segments)
        const realRecordings = (parsed.recordings || []).filter(
          (r) =>
            realCameraIds.has(r.cameraId) &&
            typeof r.filename === 'string' &&
            r.filename.endsWith('.mp4') &&
            fs.existsSync(path.join(ARCHIVE_DIR, r.filename))
        );

        const realClips = (Array.isArray(parsed.clips) ? parsed.clips : []).filter(
          (c) =>
            typeof c.filename === 'string' &&
            c.filename.endsWith('.mp4') &&
            fs.existsSync(path.join(CLIPS_DIR, c.filename))
        );

        const cleaned: PersistedState = {
          ...defaults,
          ...parsed,
          cameras: realCameras,
          screens: hadLegacySimulated && realCameras.length === 0 ? defaults.screens : screens,
          schedules: Object.fromEntries(
            Object.entries(parsed.schedules || {}).filter(([camId]) => realCameraIds.has(camId))
          ),
          recordings: realRecordings,
          clips: realClips,
          events: (parsed.events || []).filter((e) => realCameraIds.has(e.cameraId)),
          snapshots: (parsed.snapshots || []).filter((s) => realCameraIds.has(s.cameraId)),
          cameraPasswords: parsed.cameraPasswords || {},
          cameraSecretUrls: parsed.cameraSecretUrls || {},
          migrations: {
            ...(parsed.migrations || {}),
            directRtspMainV1: true,
            disableAutoRecordV1: true,
            dedupeScreenSlotsV1: true,
          },
          settings: {
            serverName: parsed.settings?.serverName || defaults.settings.serverName,
            storagePathWindows: parsed.settings?.storagePathWindows || defaults.settings.storagePathWindows,
            maxStorageGb: Number((maxStorageMb / 1024).toFixed(2)),
            usedStorageGb: 0,
            cyclicOverwrite: parsed.settings?.cyclicOverwrite ?? defaults.settings.cyclicOverwrite,
            retentionDays: Math.max(1, Math.ceil(retentionMinutes / 1440)),
            retentionMode,
            retentionMinutes,
            maxStorageMb,
            segmentDurationSec: Math.min(60, Math.max(10, Number(parsed.settings?.segmentDurationSec) || 15)),
            recordingQuality: parsed.settings?.recordingQuality === 'sub' ? 'sub' : 'main',
            autoStartWindows: parsed.settings?.autoStartWindows ?? defaults.settings.autoStartWindows,
            hardwareAcceleration: parsed.settings?.hardwareAcceleration || defaults.settings.hardwareAcceleration,
            multiMonitorAutoLaunch: parsed.settings?.multiMonitorAutoLaunch ?? defaults.settings.multiMonitorAutoLaunch,
            ffmpegPath: parsed.settings?.ffmpegPath || defaults.settings.ffmpegPath,
            defaultUsername: parsed.settings?.defaultUsername || defaults.settings.defaultUsername,
            scanSubnetDefault: parsed.settings?.scanSubnetDefault || defaults.settings.scanSubnetDefault,
            scanAllInterfaces: parsed.settings?.scanAllInterfaces ?? defaults.settings.scanAllInterfaces,
            lampaRemoteEnabled: parsed.settings?.lampaRemoteEnabled ?? false,
            lampaRemoteRequireKeyOnLan: parsed.settings?.lampaRemoteRequireKeyOnLan ?? false,
            lampaRemotePublicUrl:
              typeof parsed.settings?.lampaRemotePublicUrl === 'string'
                ? parsed.settings.lampaRemotePublicUrl
                : '',
            lampaDefaultProcessing:
              parsed.settings?.lampaDefaultProcessing === 'original' ? 'original' : 'hd169',
          },
          lampaRemoteKeySalt: typeof parsed.lampaRemoteKeySalt === 'string' ? parsed.lampaRemoteKeySalt : undefined,
          lampaRemoteKeyHash: typeof parsed.lampaRemoteKeyHash === 'string' ? parsed.lampaRemoteKeyHash : undefined,
        };

        if (
          hadLegacySimulated ||
          needsDirectRtspMainMigration ||
          needsDisableAutoRecordMigration ||
          needsDedupeSlotsMigration ||
          anyScreenRepaired ||
          realRecordings.length !== (parsed.recordings || []).length
        ) {
          this.save(cleaned);
        }
        return cleaned;
      }
    } catch {
      // Preserve corrupted state file as backup so user config is never silently destroyed
      try {
        if (fs.existsSync(STATE_FILE)) {
          const backupPath = path.join(DATA_DIR, `nvr-state.corrupt-${Date.now()}.json`);
          fs.copyFileSync(STATE_FILE, backupPath);
        }
      } catch {
        // ignore backup error
      }
    }
    const seed = createInitialState();
    this.save(seed);
    return seed;
  }

  private save(nextState?: PersistedState) {
    if (nextState) this.state = nextState;
    try {
      const serialized = JSON.stringify(this.state, null, 2);
      const tmpFile = `${STATE_FILE}.${process.pid}.tmp`;
      fs.writeFileSync(tmpFile, serialized, { encoding: 'utf8', mode: 0o600 });
      try {
        fs.chmodSync(tmpFile, 0o600);
      } catch {
        // Windows ignores POSIX chmod
      }
      fs.renameSync(tmpFile, STATE_FILE);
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
      clips: this.state.clips,
      events: this.state.events,
      snapshots: this.state.snapshots,
      settings: {
        ...this.state.settings,
        lampaRemoteHasKey: this.hasLampaRemoteKey(),
      },
    };
  }

  hasLampaRemoteKey(): boolean {
    const envKey = String(process.env.VEKTOR_LAMPA_ACCESS_KEY || '').trim();
    if (envKey.length > 0) return true;
    return Boolean(this.state.lampaRemoteKeySalt && this.state.lampaRemoteKeyHash);
  }

  setLampaRemoteKey(plainKey: string): void {
    const clean = String(plainKey || '').trim();
    if (!clean) {
      this.state.lampaRemoteKeySalt = undefined;
      this.state.lampaRemoteKeyHash = undefined;
      this.save();
      return;
    }
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = crypto.scryptSync(clean, salt, 32).toString('hex');
    this.state.lampaRemoteKeySalt = salt;
    this.state.lampaRemoteKeyHash = hash;
    this.save();
  }

  verifyLampaRemoteKey(candidate: string): boolean {
    const raw = String(candidate || '').trim();
    if (!raw) return false;
    const envKey = String(process.env.VEKTOR_LAMPA_ACCESS_KEY || '').trim();
    if (envKey.length > 0) {
      const a = crypto.createHash('sha256').update(raw).digest();
      const b = crypto.createHash('sha256').update(envKey).digest();
      return crypto.timingSafeEqual(a, b);
    }
    if (!this.state.lampaRemoteKeySalt || !this.state.lampaRemoteKeyHash) {
      return false;
    }
    try {
      const derived = crypto.scryptSync(raw, this.state.lampaRemoteKeySalt, 32);
      const expected = Buffer.from(this.state.lampaRemoteKeyHash, 'hex');
      if (derived.length !== expected.length) return false;
      return crypto.timingSafeEqual(derived, expected);
    } catch {
      return false;
    }
  }

  getLampaRemoteConfig() {
    const envKeyActive = String(process.env.VEKTOR_LAMPA_ACCESS_KEY || '').trim().length > 0;
    return {
      enabled: Boolean(this.state.settings.lampaRemoteEnabled) || envKeyActive,
      requireKeyOnLan: Boolean(this.state.settings.lampaRemoteRequireKeyOnLan),
      publicUrl: this.state.settings.lampaRemotePublicUrl || '',
      hasKey: this.hasLampaRemoteKey(),
      envKeyActive,
      defaultProcessing:
        this.state.settings.lampaDefaultProcessing === 'original' ? 'original' : ('hd169' as const),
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
    const nextHasPassword =
      secretPassword !== undefined
        ? secretPassword.length > 0
        : typeof patch.hasPassword === 'boolean'
        ? patch.hasPassword
        : this.state.cameras[idx].hasPassword;
    const updated: Camera = {
      ...this.state.cameras[idx],
      ...patch,
      id,
      hasPassword: nextHasPassword,
    };
    this.state.cameras[idx] = updated;
    if (secretPassword !== undefined) {
      if (secretPassword.length > 0) {
        this.state.cameraPasswords[id] = secretPassword;
      } else {
        delete this.state.cameraPasswords[id];
      }
    }
    if (secretUrls) {
      this.state.cameraSecretUrls[id] = secretUrls;
    }
    this.save();
    return updated;
  }

  private unlinkSafe(dir: string, filename?: string) {
    if (!filename) return;
    const resolved = path.resolve(dir, filename);
    if (!resolved.startsWith(dir + path.sep)) return;
    try {
      if (fs.existsSync(resolved)) {
        fs.unlinkSync(resolved);
      }
    } catch {
      // ignore unlink failures
    }
  }

  deleteCamera(id: string): boolean {
    const before = this.state.cameras.length;
    this.state.cameras = this.state.cameras.filter((c) => c.id !== id);
    if (this.state.cameras.length === before) return false;
    delete this.state.cameraPasswords[id];
    delete this.state.cameraSecretUrls[id];
    delete this.state.schedules[id];

    // Clean up evicted recordings & snapshot files from disk to prevent disk leaks
    const keptRecordings: RecordingSegment[] = [];
    for (const seg of this.state.recordings) {
      if (seg.cameraId === id) {
        this.unlinkSafe(ARCHIVE_DIR, seg.filename);
      } else {
        keptRecordings.push(seg);
      }
    }
    this.state.recordings = keptRecordings;

    const keptSnapshots: SnapshotItem[] = [];
    for (const snap of this.state.snapshots) {
      if (snap.cameraId === id) {
        this.unlinkSafe(SNAPSHOTS_DIR, snap.filename);
      } else {
        keptSnapshots.push(snap);
      }
    }
    this.state.snapshots = keptSnapshots;

    this.state.events = this.state.events.filter((e) => e.cameraId !== id);
    for (const scr of this.state.screens) {
      scr.slots = scr.slots.map((s) => (s === id ? null : s));
    }
    this.save();
    return true;
  }

  updateScreens(screens: ScreenWorkspace[]): ScreenWorkspace[] {
    this.state.screens = screens.map((scr) => ({
      ...scr,
      slots: sanitizeScreenSlots(scr.slots, scr.layout, this.state.cameras).slots,
    }));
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
    const mimeMatch = input.dataUrl.match(/^data:image\/(png|jpeg|jpg|webp);base64,/i);
    const rawExt = mimeMatch?.[1]?.toLowerCase() || 'png';
    const ext = rawExt === 'jpeg' ? 'jpg' : rawExt;
    const safeFile = `${id}.${ext}`;
    const filePath = path.resolve(SNAPSHOTS_DIR, safeFile);

    let savedToDisk = false;
    if (filePath.startsWith(SNAPSHOTS_DIR + path.sep)) {
      const base64Data = input.dataUrl.replace(/^data:image\/(png|jpeg|jpg|webp);base64,/i, '');
      try {
        fs.writeFileSync(filePath, Buffer.from(base64Data, 'base64'));
        savedToDisk = true;
      } catch {
        // ignore FS error in read-only containers
      }
    }

    const publicUrl = savedToDisk ? `/api/snapshots/${safeFile}` : input.dataUrl;
    const item: SnapshotItem = {
      id,
      cameraId: input.cameraId,
      cameraName: input.cameraName,
      timestamp,
      filename: safeFile,
      dataUrl: publicUrl,
      resolution: input.resolution,
    };
    this.state.snapshots.unshift(item);
    if (this.state.snapshots.length > 40) {
      const evicted = this.state.snapshots.slice(40);
      this.state.snapshots = this.state.snapshots.slice(0, 40);
      for (const old of evicted) {
        this.unlinkSafe(SNAPSHOTS_DIR, old.filename);
      }
    }

    this.addEvent({
      cameraId: input.cameraId,
      cameraName: input.cameraName,
      type: 'snapshot',
      severity: 'info',
      message: `Сделан снимок кадра (${input.resolution})`,
      thumbnailUrl: publicUrl,
    });

    this.save();
    return item;
  }

  addRecordingSegment(seg: RecordingSegment): RecordingSegment {
    this.state.recordings.push(seg);
    this.save();
    return seg;
  }

  setRecordings(nextRecordings: RecordingSegment[], usedBytes: number): void {
    this.state.recordings = nextRecordings;
    this.state.settings.usedStorageGb = Number((usedBytes / (1024 * 1024 * 1024)).toFixed(3));
    this.save();
  }

  addSavedClip(clip: SavedClip): SavedClip {
    this.state.clips.unshift(clip);
    if (this.state.clips.length > 100) {
      const evicted = this.state.clips.slice(100);
      this.state.clips = this.state.clips.slice(0, 100);
      for (const old of evicted) {
        this.unlinkSafe(CLIPS_DIR, old.filename);
      }
    }
    this.save();
    return clip;
  }

  deleteSavedClip(id: string): SavedClip | null {
    const idx = this.state.clips.findIndex((c) => c.id === id);
    if (idx === -1) return null;
    const [removed] = this.state.clips.splice(idx, 1);
    this.save();
    return removed;
  }

  getSavedClipById(id: string): SavedClip | undefined {
    return this.state.clips.find((c) => c.id === id);
  }

  getRecordingSegmentById(id: string): RecordingSegment | undefined {
    return this.state.recordings.find((r) => r.id === id);
  }

  markRecentSegmentsType(cameraId: string, type: 'motion' | 'alarm', lookbackMs = 30_000): void {
    const cutoff = Date.now() - lookbackMs;
    let changed = false;
    for (const seg of this.state.recordings) {
      if (seg.cameraId !== cameraId) continue;
      const endMs = seg.endedAt ? Date.parse(seg.endedAt) : 0;
      if (endMs >= cutoff && seg.type !== 'alarm') {
        seg.type = type;
        changed = true;
      }
    }
    if (changed) this.save();
  }

  /**
   * Dedicated mutator for Lampa TV remote-access security configuration
   * (called exclusively from LAN-protected /api/lampa/remote-config).
   */
  updateLampaRemoteSettings(patch: {
    lampaRemoteEnabled?: boolean;
    lampaRemoteRequireKeyOnLan?: boolean;
    lampaRemotePublicUrl?: string;
    lampaDefaultProcessing?: 'hd169' | 'original';
  }): NvrSystemSettings {
    const next = { ...this.state.settings };
    if (typeof patch.lampaRemoteEnabled === 'boolean') {
      next.lampaRemoteEnabled = patch.lampaRemoteEnabled;
    }
    if (typeof patch.lampaRemoteRequireKeyOnLan === 'boolean') {
      next.lampaRemoteRequireKeyOnLan = patch.lampaRemoteRequireKeyOnLan;
    }
    if (typeof patch.lampaRemotePublicUrl === 'string') {
      next.lampaRemotePublicUrl = patch.lampaRemotePublicUrl.trim().slice(0, 256);
    }
    if (patch.lampaDefaultProcessing === 'hd169' || patch.lampaDefaultProcessing === 'original') {
      next.lampaDefaultProcessing = patch.lampaDefaultProcessing;
    }
    this.state.settings = next;
    this.save();
    return this.state.settings;
  }

  /**
   * Strictly allowlisted general settings update (blocks mass-assignment of
   * Lampa security flags, arbitrary binary paths, or computed storage stats).
   */
  updateSettings(patch: Partial<NvrSystemSettings>): NvrSystemSettings {
    const next: NvrSystemSettings = { ...this.state.settings };

    if (typeof patch.serverName === 'string' && patch.serverName.trim()) {
      next.serverName = patch.serverName.trim().slice(0, 64);
    }
    if (typeof patch.storagePathWindows === 'string' && patch.storagePathWindows.trim()) {
      next.storagePathWindows = patch.storagePathWindows.trim().slice(0, 260);
    }
    if (typeof patch.cyclicOverwrite === 'boolean') {
      next.cyclicOverwrite = patch.cyclicOverwrite;
    }
    if (
      patch.retentionMode === 'time' ||
      patch.retentionMode === 'storage' ||
      patch.retentionMode === 'both'
    ) {
      next.retentionMode = patch.retentionMode;
    }
    if (patch.recordingQuality === 'main' || patch.recordingQuality === 'sub') {
      next.recordingQuality = patch.recordingQuality;
    }
    if (typeof patch.autoStartWindows === 'boolean') {
      next.autoStartWindows = patch.autoStartWindows;
    }
    if (
      patch.hardwareAcceleration === 'd3d11va' ||
      patch.hardwareAcceleration === 'dxva2' ||
      patch.hardwareAcceleration === 'cuda' ||
      patch.hardwareAcceleration === 'cpu'
    ) {
      next.hardwareAcceleration = patch.hardwareAcceleration;
    }
    if (typeof patch.multiMonitorAutoLaunch === 'boolean') {
      next.multiMonitorAutoLaunch = patch.multiMonitorAutoLaunch;
    }
    if (typeof patch.ffmpegPath === 'string' && patch.ffmpegPath.trim()) {
      const candidate = patch.ffmpegPath.trim();
      if (isAllowedFfmpegBinaryPath(candidate)) {
        next.ffmpegPath = candidate;
      }
    }
    if (typeof patch.defaultUsername === 'string' && patch.defaultUsername.trim()) {
      next.defaultUsername = patch.defaultUsername.trim().slice(0, 64);
    }
    if (typeof patch.scanSubnetDefault === 'string' && patch.scanSubnetDefault.trim()) {
      const cleanSubnet = patch.scanSubnetDefault.trim();
      if (/^\d{1,3}(?:\.\d{1,3}){3}(?:\/\d{1,2})?$/.test(cleanSubnet)) {
        next.scanSubnetDefault = cleanSubnet;
      }
    }
    if (typeof patch.scanAllInterfaces === 'boolean') {
      next.scanAllInterfaces = patch.scanAllInterfaces;
    }

    // Keep maxStorageMb and maxStorageGb synchronized
    if (typeof patch.maxStorageMb === 'number' && Number.isFinite(patch.maxStorageMb)) {
      next.maxStorageMb = Math.min(32_000_000, Math.max(50, Math.round(patch.maxStorageMb)));
      next.maxStorageGb = Number((next.maxStorageMb / 1024).toFixed(2));
    } else if (typeof patch.maxStorageGb === 'number' && Number.isFinite(patch.maxStorageGb)) {
      next.maxStorageGb = Math.min(32_000, Math.max(0.05, Number(patch.maxStorageGb)));
      next.maxStorageMb = Math.max(50, Math.round(next.maxStorageGb * 1024));
    }
    // Keep retentionMinutes and retentionDays synchronized
    if (typeof patch.retentionMinutes === 'number' && Number.isFinite(patch.retentionMinutes)) {
      next.retentionMinutes = Math.min(43_200, Math.max(1, Math.round(patch.retentionMinutes)));
      next.retentionDays = Math.max(1, Math.ceil(next.retentionMinutes / 1440));
    } else if (typeof patch.retentionDays === 'number' && Number.isFinite(patch.retentionDays)) {
      next.retentionDays = Math.min(365, Math.max(1, Math.round(patch.retentionDays)));
      next.retentionMinutes = next.retentionDays * 1440;
    }
    if (typeof patch.segmentDurationSec === 'number' && Number.isFinite(patch.segmentDurationSec)) {
      next.segmentDurationSec = Math.min(60, Math.max(10, Math.round(patch.segmentDurationSec)));
    }

    this.state.settings = next;
    this.save();
    return this.state.settings;
  }
}

export const nvrStore = new NvrStore();
