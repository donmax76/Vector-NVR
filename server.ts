import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createServer as createViteServer } from 'vite';
import {
  discoverRealNetworkDevices,
  getLocalInterfaces,
  isPrivateLanIp,
  probeCameraConnection,
} from './server/scanner.ts';
import { nvrStore, SNAPSHOTS_DIR } from './server/store.ts';
import { buildChannelRtspUrl, buildRtspUrl, getBrandProfile } from './src/data/rtspProfiles.ts';
import type { Camera, ScheduleMatrix, ScreenWorkspace } from './src/types/nvr.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function detectFfmpeg(): boolean {
  try {
    const res = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore', timeout: 1500, shell: false });
    return res.status === 0;
  } catch {
    return false;
  }
}

const ffmpegAvailable = detectFfmpeg();

function isSafeStreamUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'rtsp:' && parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    return isPrivateLanIp(parsed.hostname);
  } catch {
    return false;
  }
}

function buildDvrChannelEntities(input: {
  name: string;
  ip: string;
  port: number;
  httpPort?: number;
  brandId: string;
  brandLabel?: string;
  model?: string;
  connectionType: 'LAN' | 'Wi-Fi';
  username: string;
  password: string;
  channelCount: number;
  customUrlTemplate?: string;
}): { channels: Camera[]; secretUrlsById: Record<string, { main: string; sub: string }> } {
  const profile = getBrandProfile(input.brandId);
  const count = Math.max(1, Math.min(32, Math.floor(input.channelCount || 4)));
  const channels: Camera[] = [];
  const secretUrlsById: Record<string, { main: string; sub: string }> = {};

  for (let ch = 1; ch <= count; ch++) {
    const id = `dvr-${crypto.randomUUID().slice(0, 6)}-ch${ch}`;
    const maskedMain = buildChannelRtspUrl({
      ip: input.ip,
      port: input.port,
      brandId: profile.id,
      channelNumber: ch,
      streamType: 'main',
      username: input.username,
      password: input.password,
      maskPassword: true,
      customUrlTemplate: input.customUrlTemplate,
    });
    const maskedSub = buildChannelRtspUrl({
      ip: input.ip,
      port: input.port,
      brandId: profile.id,
      channelNumber: ch,
      streamType: 'sub',
      username: input.username,
      password: input.password,
      maskPassword: true,
      customUrlTemplate: input.customUrlTemplate,
    });
    const secretMain = buildChannelRtspUrl({
      ip: input.ip,
      port: input.port,
      brandId: profile.id,
      channelNumber: ch,
      streamType: 'main',
      username: input.username,
      password: input.password,
      maskPassword: false,
      customUrlTemplate: input.customUrlTemplate,
    });
    const secretSub = buildChannelRtspUrl({
      ip: input.ip,
      port: input.port,
      brandId: profile.id,
      channelNumber: ch,
      streamType: 'sub',
      username: input.username,
      password: input.password,
      maskPassword: false,
      customUrlTemplate: input.customUrlTemplate,
    });

    secretUrlsById[id] = { main: secretMain, sub: secretSub };

    channels.push({
      id,
      name: `${input.name} · Канал ${ch}`,
      location: `DVR ${input.ip} · Канал ${ch}/${count}`,
      ip: input.ip,
      port: input.port,
      httpPort: input.httpPort || profile.defaultHttpPort,
      protocol: 'RTSP',
      deviceKind: 'dvr',
      channelNumber: ch,
      dvrTotalChannels: count,
      parentDeviceIp: input.ip,
      brandId: profile.id,
      brandLabel: input.brandLabel || profile.name.split(' /')[0],
      model: input.model || `DVR/NVR (${count} кан.)`,
      connectionType: input.connectionType,
      username: input.username,
      hasPassword: input.password.length > 0,
      rtspMainUrl: maskedMain,
      rtspSubUrl: maskedSub,
      streamQuality: 'main',
      status: 'online',
      resolution: '1920×1080',
      fps: 25,
      bitrateKbps: 2048,
      codec: 'H.265',
      recordingMode: 'continuous',
      isRecording: true,
      audioEnabled: true,
      audioMuted: true,
      audioVolume: 75,
      talkbackSupported: false,
      irNightMode: false,
      ptz: {
        supported: true,
        pan: 0,
        tilt: 0,
        zoom: 1,
        patrolling: false,
        presets: [{ id: 'p1', name: 'Базовая позиция', pan: 0, tilt: 0, zoom: 1 }],
      },
      motion: {
        enabled: true,
        sensitivity: 65,
        alarmSound: false,
        zones: Array.from({ length: 48 }, (_, i) => i >= 8 && i < 40),
      },
      lastSeen: new Date().toISOString(),
    });
  }

  return { channels, secretUrlsById };
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '8mb' }));

  app.get('/api/bootstrap', (_req, res) => {
    const state = nvrStore.getPublicState();
    res.json({
      ...state,
      interfaces: getLocalInterfaces(),
      runtime: {
        platform: process.platform,
        ffmpegAvailable,
        nodeVersion: process.version,
        isElectron: Boolean(process.versions.electron),
      },
    });
  });

  app.get('/api/network/interfaces', (_req, res) => {
    res.json({ interfaces: getLocalInterfaces() });
  });

  // Real-only ONVIF WS-Discovery + Full /24 (1-254) Multi-Adapter LAN/Wi-Fi Scanner
  app.post('/api/network/scan', async (req, res) => {
    try {
      const scanAllInterfaces = req.body?.scanAllInterfaces !== false;
      const cidr = typeof req.body?.cidr === 'string' && req.body.cidr.trim() ? req.body.cidr.trim() : undefined;
      const existingIps = new Set(nvrStore.getPublicState().cameras.map((c) => c.ip));
      const result = await discoverRealNetworkDevices({
        cidr,
        scanAllInterfaces,
        existingIps,
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: 'Ошибка сканирования локальной сети', details: String(err) });
    }
  });

  // Probe real camera / DVR credentials & RTSP stream path
  app.post('/api/cameras/probe', async (req, res) => {
    const ip = String(req.body?.ip || '').trim();
    const port = Number(req.body?.port || 554);
    const username = String(req.body?.username || 'admin');
    const password = String(req.body?.password || '');
    const brandId = String(req.body?.brandId || 'universal_auto');
    const customRtspUrl = typeof req.body?.customRtspUrl === 'string' ? req.body.customRtspUrl.trim() : undefined;

    if (!ip) {
      res.status(400).json({ error: 'Укажите IP-адрес камеры или DVR.' });
      return;
    }

    const result = await probeCameraConnection({
      ip,
      port,
      username,
      password,
      brandId,
      customRtspUrl,
    });
    res.json(result);
  });

  // Add single real IP camera
  app.post('/api/cameras', (req, res) => {
    const body = req.body || {};
    const ip = String(body.ip || '').trim();
    if (!ip || !isPrivateLanIp(ip)) {
      res.status(400).json({
        error: 'Укажите корректный локальный IP-адрес (192.168.x.x, 10.x.x.x или 172.16-31.x.x).',
      });
      return;
    }

    const profile = getBrandProfile(String(body.brandId || 'universal_auto'));
    const port = Number(body.port) || profile.defaultPort;
    const httpPort = Number(body.httpPort) || profile.defaultHttpPort;
    const username = String(body.username || profile.defaultUser || 'admin');
    const password = String(body.password || '');

    const customMain = typeof body.customRtspUrl === 'string' && body.customRtspUrl.trim() ? body.customRtspUrl.trim() : '';
    const maskedMain = customMain
      ? customMain.replace(/(:\/\/[^:@/]+):([^@/]+)@/, '$1:******@')
      : buildRtspUrl(ip, port, profile.mainStreamPath, username, password, true);
    const maskedSub = customMain
      ? maskedMain
      : buildRtspUrl(ip, port, profile.subStreamPath, username, password, true);

    const secretMain = customMain || buildRtspUrl(ip, port, profile.mainStreamPath, username, password, false);
    const secretSub = customMain || buildRtspUrl(ip, port, profile.subStreamPath, username, password, false);

    const camId = `cam-${crypto.randomUUID().slice(0, 6)}`;
    const camera: Camera = {
      id: camId,
      name: String(body.name || `${profile.name.split(' ')[0]} ${ip.split('.').pop()}`).slice(0, 60),
      location: String(body.location || 'Локальная сеть').slice(0, 60),
      ip,
      port,
      httpPort,
      protocol: body.protocol === 'HTTP-MJPEG' ? 'HTTP-MJPEG' : body.protocol === 'ONVIF' ? 'ONVIF' : 'RTSP',
      deviceKind: 'camera',
      brandId: profile.id,
      brandLabel: String(body.brandLabel || profile.name.split(' /')[0]),
      model: String(body.model || 'IP-камера ONVIF/RTSP'),
      connectionType: body.connectionType === 'Wi-Fi' ? 'Wi-Fi' : 'LAN',
      username,
      hasPassword: password.length > 0,
      rtspMainUrl: maskedMain,
      rtspSubUrl: maskedSub,
      streamQuality: 'main',
      status: 'online',
      resolution: String(body.resolution || '1920×1080'),
      fps: Number(body.fps) || 25,
      bitrateKbps: Number(body.bitrateKbps) || 2600,
      codec: body.codec === 'H.264' || body.codec === 'MJPEG' ? body.codec : 'H.265',
      recordingMode: 'continuous',
      isRecording: true,
      audioEnabled: body.audioSupported !== false,
      audioMuted: true,
      audioVolume: 75,
      talkbackSupported: Boolean(body.audioSupported),
      irNightMode: false,
      ptz: {
        supported: Boolean(body.ptzSupported),
        pan: 0,
        tilt: 0,
        zoom: 1,
        patrolling: false,
        presets: Boolean(body.ptzSupported)
          ? [{ id: 'p1', name: 'Центр', pan: 0, tilt: 0, zoom: 1 }]
          : [],
      },
      motion: {
        enabled: true,
        sensitivity: 65,
        alarmSound: false,
        zones: Array.from({ length: 48 }, (_, i) => i >= 8 && i < 40),
      },
      lastSeen: new Date().toISOString(),
    };

    const created = nvrStore.addCamera(camera, password, { main: secretMain, sub: secretSub });
    res.status(201).json({ camera: created, screens: nvrStore.getPublicState().screens });
  });

  // Connect multi-channel DVR / NVR recorder (4, 8, 16 channels) & auto-layout grid
  app.post('/api/dvr/connect', (req, res) => {
    const body = req.body || {};
    const ip = String(body.ip || '').trim();
    if (!ip || !isPrivateLanIp(ip)) {
      res.status(400).json({
        error: 'Укажите корректный локальный IP-адрес DVR/NVR (192.168.x.x, 10.x.x.x, 172.16-31.x.x).',
      });
      return;
    }

    const brandId = String(body.brandId || 'hikvision');
    const profile = getBrandProfile(brandId);
    const port = Number(body.port) || profile.defaultPort;
    const channelCount = Math.max(1, Math.min(32, Number(body.channelCount) || 4));
    const dvrName = String(body.name || `DVR ${ip.split('.').pop()}`).slice(0, 48);

    const { channels, secretUrlsById } = buildDvrChannelEntities({
      name: dvrName,
      ip,
      port,
      httpPort: Number(body.httpPort) || profile.defaultHttpPort,
      brandId,
      brandLabel: String(body.brandLabel || profile.name.split(' /')[0]),
      model: String(body.model || `DVR/NVR (${channelCount} кан.)`),
      connectionType: body.connectionType === 'Wi-Fi' ? 'Wi-Fi' : 'LAN',
      username: String(body.username || profile.defaultUser || 'admin'),
      password: String(body.password || ''),
      channelCount,
      customUrlTemplate: typeof body.customRtspUrl === 'string' ? body.customRtspUrl.trim() : undefined,
    });

    const added = nvrStore.addDvrChannels(channels, String(body.password || ''), secretUrlsById, dvrName);
    res.status(201).json({
      added,
      cameras: nvrStore.getPublicState().cameras,
      screens: nvrStore.getPublicState().screens,
    });
  });

  // Batch connect all discovered real cameras and multi-channel DVRs
  app.post('/api/cameras/batch-connect', (req, res) => {
    const items = Array.isArray(req.body?.devices) ? req.body.devices : [];
    const defaultUser = String(req.body?.username || 'admin');
    const defaultPass = String(req.body?.password || '');
    const existingIps = new Set(nvrStore.getPublicState().cameras.map((c) => c.ip));
    const added: Camera[] = [];

    for (const item of items) {
      const ip = String(item?.ip || '').trim();
      if (!ip || existingIps.has(ip) || !isPrivateLanIp(ip)) continue;

      const profile = getBrandProfile(String(item.brandId || 'universal_auto'));
      const username = String(item.username || defaultUser);
      const password = String(item.password ?? defaultPass);
      const port = Number(item.port) || profile.defaultPort;
      const isDvr = item.deviceKind === 'dvr' && Number(item.channelCount || item.defaultChannels || 1) > 1;

      if (isDvr) {
        const channelCount = Math.max(2, Math.min(32, Number(item.channelCount || item.defaultChannels || 4)));
        const dvrName = String(item.name || `DVR ${ip.split('.').pop()}`).slice(0, 48);
        const { channels, secretUrlsById } = buildDvrChannelEntities({
          name: dvrName,
          ip,
          port,
          brandId: profile.id,
          brandLabel: String(item.manufacturer || profile.name.split(' /')[0]),
          model: String(item.model || `DVR/NVR (${channelCount} кан.)`),
          connectionType: item.connectionType === 'Wi-Fi' ? 'Wi-Fi' : 'LAN',
          username,
          password,
          channelCount,
        });
        const createdChs = nvrStore.addDvrChannels(channels, password, secretUrlsById, dvrName);
        added.push(...createdChs);
      } else {
        const camId = `cam-${crypto.randomUUID().slice(0, 6)}`;
        const cam: Camera = {
          id: camId,
          name: String(item.name || `${item.manufacturer || profile.name.split(' ')[0]} · ${ip.split('.').pop()}`).slice(0, 60),
          location: item.connectionType === 'Wi-Fi' ? 'Wi-Fi Автопоиск' : 'LAN Автопоиск',
          ip,
          port,
          httpPort: profile.defaultHttpPort,
          protocol: item.onvifUrl ? 'ONVIF' : 'RTSP',
          deviceKind: 'camera',
          brandId: profile.id,
          brandLabel: String(item.manufacturer || profile.name.split(' /')[0]),
          model: String(item.model || 'ONVIF/RTSP Камера'),
          connectionType: item.connectionType === 'Wi-Fi' ? 'Wi-Fi' : 'LAN',
          username,
          hasPassword: password.length > 0,
          rtspMainUrl: buildRtspUrl(ip, port, profile.mainStreamPath, username, password, true),
          rtspSubUrl: buildRtspUrl(ip, port, profile.subStreamPath, username, password, true),
          streamQuality: 'main',
          status: 'online',
          resolution: '1920×1080',
          fps: 25,
          bitrateKbps: 2600,
          codec: 'H.265',
          recordingMode: 'continuous',
          isRecording: true,
          audioEnabled: item.audioSupported !== false,
          audioMuted: true,
          audioVolume: 75,
          talkbackSupported: Boolean(item.audioSupported),
          irNightMode: false,
          ptz: {
            supported: Boolean(item.ptzSupported),
            pan: 0,
            tilt: 0,
            zoom: 1,
            patrolling: false,
            presets: Boolean(item.ptzSupported)
              ? [{ id: 'p1', name: 'Базовая позиция', pan: 0, tilt: 0, zoom: 1 }]
              : [],
          },
          motion: {
            enabled: true,
            sensitivity: 65,
            alarmSound: false,
            zones: Array.from({ length: 48 }, (_, i) => i >= 8 && i < 40),
          },
          lastSeen: new Date().toISOString(),
        };

        const secretMain = buildRtspUrl(ip, port, profile.mainStreamPath, username, password, false);
        const secretSub = buildRtspUrl(ip, port, profile.subStreamPath, username, password, false);
        added.push(nvrStore.addCamera(cam, password, { main: secretMain, sub: secretSub }));
      }
      existingIps.add(ip);
    }

    res.status(201).json({
      added,
      cameras: nvrStore.getPublicState().cameras,
      screens: nvrStore.getPublicState().screens,
    });
  });

  // Update camera
  app.patch('/api/cameras/:id', (req, res) => {
    const id = req.params.id;
    const existing = nvrStore.getCameraById(id);
    if (!existing) {
      res.status(404).json({ error: 'Камера не найдена' });
      return;
    }

    const body = req.body || {};
    const password = typeof body.password === 'string' && body.password.length > 0 ? body.password : undefined;
    let secretUrls: { main: string; sub: string } | undefined;

    const patch: Partial<Camera> = {};
    if (typeof body.name === 'string') patch.name = body.name.slice(0, 60);
    if (typeof body.location === 'string') patch.location = body.location.slice(0, 60);
    if (typeof body.username === 'string') patch.username = body.username;
    if (typeof body.recordingMode === 'string') patch.recordingMode = body.recordingMode;
    if (typeof body.isRecording === 'boolean') patch.isRecording = body.isRecording;
    if (typeof body.audioMuted === 'boolean') patch.audioMuted = body.audioMuted;
    if (typeof body.audioVolume === 'number') patch.audioVolume = Math.max(0, Math.min(100, body.audioVolume));
    if (typeof body.irNightMode === 'boolean') patch.irNightMode = body.irNightMode;
    if (body.streamQuality === 'main' || body.streamQuality === 'sub') patch.streamQuality = body.streamQuality;
    if (body.motion && typeof body.motion === 'object') patch.motion = body.motion;
    if (body.ptz && typeof body.ptz === 'object') patch.ptz = body.ptz;

    if (password) {
      const profile = getBrandProfile(existing.brandId);
      const user = patch.username || existing.username;
      if (existing.deviceKind === 'dvr' && existing.channelNumber) {
        patch.rtspMainUrl = buildChannelRtspUrl({
          ip: existing.ip,
          port: existing.port,
          brandId: profile.id,
          channelNumber: existing.channelNumber,
          streamType: 'main',
          username: user,
          password,
          maskPassword: true,
        });
        patch.rtspSubUrl = buildChannelRtspUrl({
          ip: existing.ip,
          port: existing.port,
          brandId: profile.id,
          channelNumber: existing.channelNumber,
          streamType: 'sub',
          username: user,
          password,
          maskPassword: true,
        });
        secretUrls = {
          main: buildChannelRtspUrl({
            ip: existing.ip,
            port: existing.port,
            brandId: profile.id,
            channelNumber: existing.channelNumber,
            streamType: 'main',
            username: user,
            password,
            maskPassword: false,
          }),
          sub: buildChannelRtspUrl({
            ip: existing.ip,
            port: existing.port,
            brandId: profile.id,
            channelNumber: existing.channelNumber,
            streamType: 'sub',
            username: user,
            password,
            maskPassword: false,
          }),
        };
      } else {
        patch.rtspMainUrl = buildRtspUrl(existing.ip, existing.port, profile.mainStreamPath, user, password, true);
        patch.rtspSubUrl = buildRtspUrl(existing.ip, existing.port, profile.subStreamPath, user, password, true);
        secretUrls = {
          main: buildRtspUrl(existing.ip, existing.port, profile.mainStreamPath, user, password, false),
          sub: buildRtspUrl(existing.ip, existing.port, profile.subStreamPath, user, password, false),
        };
      }
    }

    const updated = nvrStore.updateCamera(id, patch, password, secretUrls);
    res.json({ camera: updated });
  });

  app.delete('/api/cameras/:id', (req, res) => {
    const ok = nvrStore.deleteCamera(req.params.id);
    if (!ok) {
      res.status(404).json({ error: 'Камера не найдена' });
      return;
    }
    res.json({ deleted: true, screens: nvrStore.getPublicState().screens });
  });

  app.post('/api/cameras/:id/ptz', (req, res) => {
    const cam = nvrStore.getCameraById(req.params.id);
    if (!cam) {
      res.status(404).json({ error: 'Камера не найдена' });
      return;
    }
    const { pan, tilt, zoom, patrolling, presets } = req.body || {};
    const nextPtz = {
      ...cam.ptz,
      pan: typeof pan === 'number' ? Math.max(-100, Math.min(100, pan)) : cam.ptz.pan,
      tilt: typeof tilt === 'number' ? Math.max(-100, Math.min(100, tilt)) : cam.ptz.tilt,
      zoom: typeof zoom === 'number' ? Math.max(1, Math.min(4, zoom)) : cam.ptz.zoom,
      patrolling: typeof patrolling === 'boolean' ? patrolling : cam.ptz.patrolling,
      presets: Array.isArray(presets) ? presets : cam.ptz.presets,
    };
    const updated = nvrStore.updateCamera(cam.id, { ptz: nextPtz });
    res.json({ camera: updated });
  });

  // Real FFmpeg RTSP -> MJPEG stream relay for physical local LAN/Wi-Fi cameras and DVR channels
  app.get('/api/stream/:id/mjpeg', (req, res) => {
    const cam = nvrStore.getCameraById(req.params.id);
    if (!cam) {
      res.status(404).json({ error: 'Камера или канал DVR не найдены' });
      return;
    }

    const quality = req.query.quality === 'sub' ? 'sub' : 'main';
    const secretUrl = nvrStore.getSecretRtspUrl(cam.id, quality);
    if (!secretUrl || !isSafeStreamUrl(secretUrl)) {
      res.status(400).json({ error: 'Некорректный или недоступный локальный RTSP URL' });
      return;
    }

    if (!ffmpegAvailable) {
      res.status(503).json({
        error: 'FFmpeg не установлен в текущей среде. При запуске на Windows (.exe) FFmpeg транслирует реальный RTSP-поток.',
      });
      return;
    }

    res.writeHead(200, {
      'Content-Type': 'multipart/x-mixed-replace; boundary=vektorframe',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      Connection: 'close',
    });

    const args = [
      '-rtsp_transport',
      'tcp',
      '-i',
      secretUrl,
      '-f',
      'mpjpeg',
      '-boundary_tag',
      'vektorframe',
      '-q:v',
      '6',
      '-r',
      '12',
      'pipe:1',
    ];

    const ff = spawn('ffmpeg', args, { shell: false, stdio: ['ignore', 'pipe', 'ignore'] });
    ff.stdout.pipe(res);

    req.on('close', () => {
      try {
        ff.kill('SIGKILL');
      } catch {
        // ignore
      }
    });
  });

  app.put('/api/screens', (req, res) => {
    const screens = Array.isArray(req.body?.screens) ? (req.body.screens as ScreenWorkspace[]) : null;
    if (!screens || screens.length === 0) {
      res.status(400).json({ error: 'Список экранов не может быть пустым' });
      return;
    }
    const saved = nvrStore.updateScreens(screens);
    res.json({ screens: saved });
  });

  app.put('/api/schedules/:cameraId', (req, res) => {
    const matrix = req.body?.matrix as ScheduleMatrix;
    if (!Array.isArray(matrix) || matrix.length !== 7) {
      res.status(400).json({ error: 'Неверный формат расписания 7×24' });
      return;
    }
    const saved = nvrStore.updateSchedule(req.params.cameraId, matrix);
    res.json({ matrix: saved });
  });

  app.post('/api/events', (req, res) => {
    const { cameraId, cameraName, type, severity, message, thumbnailUrl } = req.body || {};
    if (!cameraId || !message) {
      res.status(400).json({ error: 'Недостаточно данных события' });
      return;
    }
    const evt = nvrStore.addEvent({
      cameraId: String(cameraId),
      cameraName: String(cameraName || 'Камера'),
      type: type || 'motion',
      severity: severity || 'warning',
      message: String(message).slice(0, 200),
      thumbnailUrl: typeof thumbnailUrl === 'string' && thumbnailUrl.startsWith('data:image/') ? thumbnailUrl : undefined,
    });
    res.status(201).json({ event: evt, recordings: nvrStore.getPublicState().recordings });
  });

  app.post('/api/events/:id/ack', (req, res) => {
    nvrStore.acknowledgeEvent(req.params.id);
    res.json({ ok: true });
  });

  app.delete('/api/events', (_req, res) => {
    nvrStore.clearEvents();
    res.json({ ok: true });
  });

  app.post('/api/snapshots', (req, res) => {
    const { cameraId, cameraName, dataUrl, resolution } = req.body || {};
    if (!cameraId || typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
      res.status(400).json({ error: 'Неверный формат снимка' });
      return;
    }
    const snapshot = nvrStore.saveSnapshot({
      cameraId: String(cameraId),
      cameraName: String(cameraName || 'Камера'),
      dataUrl,
      resolution: String(resolution || '1920×1080'),
    });
    res.status(201).json({ snapshot, events: nvrStore.getPublicState().events });
  });

  app.get('/api/snapshots/:filename', (req, res) => {
    const filename = String(req.params.filename || '');
    if (!/^[a-zA-Z0-9_-]+\.png$/.test(filename)) {
      res.status(400).json({ error: 'Некорректное имя файла' });
      return;
    }
    const resolved = path.resolve(SNAPSHOTS_DIR, filename);
    if (!resolved.startsWith(SNAPSHOTS_DIR + path.sep) || !fs.existsSync(resolved)) {
      res.status(404).json({ error: 'Снимок не найден' });
      return;
    }
    res.sendFile(resolved);
  });

  app.put('/api/settings', (req, res) => {
    const updated = nvrStore.updateSettings(req.body || {});
    res.json({ settings: updated });
  });

  app.get('/api/windows/build-script', (_req, res) => {
    const batContent = [
      '@echo off',
      'title Vektor NVR - Windows Installer (.exe) Builder',
      'echo ==========================================================',
      'echo   Vektor NVR - Build Windows NSIS Installer (.exe)',
      'echo ==========================================================',
      'echo.',
      'where node >nul 2>nul',
      'if %errorlevel% neq 0 (',
      '  echo [ERROR] Node.js 20+ is required. Download from https://nodejs.org/',
      '  pause',
      '  exit /b 1',
      ')',
      'echo [1/3] Installing runtime and Electron packaging dependencies...',
      'call npm install',
      'call npm install -D electron electron-builder',
      'echo.',
      'echo [2/3] Building Vektor NVR web interface...',
      'call npm run build',
      'echo.',
      'echo [3/3] Packaging Windows Setup .exe (NSIS)...',
      'call npm run dist:win',
      'echo.',
      'echo Done! Find your installer in dist-electron\\Vektor-NVR-Setup.exe',
      'pause',
    ].join('\r\n');

    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', 'attachment; filename="build-vektor-nvr-win.bat"');
    res.send(batContent);
  });

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const PORT = Number(process.env.PORT) || 3000;
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Vektor NVR server running on http://localhost:${PORT}`);
  });
}

startServer();
