import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type express from 'express';
import {
  fetchHikvisionIsapiPicture,
  isPrivateLanIpv4,
} from './digestAuth.ts';
import {
  buildHikvisionLiveRtspUrl,
  buildHikvisionPlaybackRtspUrl,
  inspectHikvisionDeviceForTv,
  LampaHlsManager,
  searchHikvisionRecordings,
} from './hikvisionArchive.ts';
import { discoverRealNetworkDevices } from './scanner.ts';
import { nvrStore } from './store.ts';

function readProjectLampaAsset(filename: string): string | null {
  const safeName = path.basename(filename);
  const candidates = [
    path.resolve(process.cwd(), safeName),
    path.resolve(process.cwd(), 'public', safeName),
    path.resolve(process.cwd(), 'dist', safeName),
  ];
  for (const filePath of candidates) {
    try {
      if (fs.existsSync(filePath)) {
        return fs.readFileSync(filePath, 'utf8');
      }
    } catch {
      // try next candidate
    }
  }
  return null;
}

interface DeviceTokenEntry {
  ip: string;
  httpPort: number;
  rtspPort: number;
  username: string;
  password: string;
  lastTouchAt: number;
}

const TOKEN_RE = /^[a-f0-9]{24,64}$/;

export function registerLampaRoutes(
  app: express.Express,
  deps: {
    appVersion: string;
    resolveFfmpegBinary: () => { bin: string; available: boolean; bundled: boolean };
  }
) {
  const hlsManager = new LampaHlsManager(() => deps.resolveFfmpegBinary());
  const deviceTokens = new Map<string, DeviceTokenEntry>();

  const pruneTimer = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of deviceTokens.entries()) {
      if (now - v.lastTouchAt > 30 * 60 * 1000) {
        deviceTokens.delete(k);
      }
    }
  }, 5 * 60 * 1000);
  if (pruneTimer.unref) pruneTimer.unref();

  // CORS for Lampa TV running on Smart TV / Android TV / Web origins (strictly unauthenticated LAN routes)
  const applyLampaCors: express.RequestHandler = (req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  };

  app.use('/lampa', applyLampaCors);
  app.use('/lampa.js', applyLampaCors);
  app.use('/vektor_lampa.js', applyLampaCors);
  app.use('/lampa_version.json', applyLampaCors);
  app.use('/api/lampa', applyLampaCors);

  // Permanent auto-updating loader (/lampa.js)
  app.get('/lampa.js', (req, res) => {
    const content = readProjectLampaAsset('lampa.js');
    if (!content) {
      res.status(404).send('// lampa.js not found');
      return;
    }
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    if (req.query.download === '1' || req.query.download === 'true') {
      res.setHeader('Content-Disposition', 'attachment; filename="lampa.js"');
    }
    res.send(content);
  });

  // Main strict-ES5 plugin script (/vektor_lampa.js)
  app.get('/vektor_lampa.js', (req, res) => {
    const content = readProjectLampaAsset('vektor_lampa.js');
    if (!content) {
      res.status(404).send('// vektor_lampa.js not found');
      return;
    }
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    if (req.query.download === '1' || req.query.download === 'true') {
      res.setHeader('Content-Disposition', 'attachment; filename="vektor_lampa.js"');
    }
    res.send(content);
  });

  // Version manifest (/lampa_version.json)
  app.get('/lampa_version.json', (_req, res) => {
    const content = readProjectLampaAsset('lampa_version.json');
    if (!content) {
      res.status(404).json({ error: 'lampa_version.json not found' });
      return;
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    res.send(content);
  });

  // Compatibility direct endpoint (/lampa/vektor-tv.js) with optional auto-bridge preset
  app.get('/lampa/vektor-tv.js', (req, res) => {
    const standalone = req.query.standalone === '1' || req.query.standalone === 'true';
    const download = req.query.download === '1' || req.query.download === 'true';
    const body = readProjectLampaAsset('vektor_lampa.js');
    if (!body) {
      res.status(404).send('// vektor_lampa.js not found');
      return;
    }

    let prefix = '';
    if (!standalone) {
      const explicitBridge = typeof req.query.bridge === 'string' ? req.query.bridge.trim() : '';
      let defaultBridge = '';
      if (explicitBridge && /^https?:\/\/[a-zA-Z0-9._:-]+$/i.test(explicitBridge)) {
        defaultBridge = explicitBridge.replace(/\/+$/, '');
      } else {
        const proto = req.headers['x-forwarded-proto'] === 'https' ? 'https' : req.protocol || 'http';
        const host = req.get('host') || '127.0.0.1:3000';
        defaultBridge = `${proto}://${host}`;
      }
      prefix = `window.__VEKTOR_DEFAULT_BRIDGE__ = ${JSON.stringify(defaultBridge)};\n`;
    }

    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    if (download) {
      res.setHeader('Content-Disposition', 'attachment; filename="vektor_lampa.js"');
    }
    res.send(prefix + body);
  });

  app.get('/api/lampa/ping', (_req, res) => {
    const ff = deps.resolveFfmpegBinary();
    const state = nvrStore.getPublicState();
    res.json({
      ok: true,
      version: deps.appVersion,
      ffmpegAvailable: ff.available,
      activeHlsSessions: hlsManager.getActiveCount(),
      cameraCount: state.cameras.length,
    });
  });

  app.get('/api/lampa/cameras', (_req, res) => {
    const cams = nvrStore.getPublicState().cameras;
    res.json({ ok: true, cameras: cams });
  });

  app.post('/api/lampa/device-token', (req, res) => {
    const ip = String(req.body?.ip || '').trim();
    if (!isPrivateLanIpv4(ip)) {
      res.status(400).json({ ok: false, error: 'Разрешены только локальные IPv4-адреса' });
      return;
    }
    const httpPort = Number.isInteger(Number(req.body?.httpPort)) ? Number(req.body.httpPort) : 80;
    const rtspPort = Number.isInteger(Number(req.body?.rtspPort)) ? Number(req.body.rtspPort) : 554;
    const username = String(req.body?.username || 'admin');
    const password = String(req.body?.password || '');

    // Keep memory bounded
    if (deviceTokens.size > 200) {
      const firstKey = deviceTokens.keys().next().value;
      if (firstKey) deviceTokens.delete(firstKey);
    }

    const token = crypto.randomBytes(18).toString('hex');
    deviceTokens.set(token, {
      ip,
      httpPort: httpPort > 0 && httpPort <= 65535 ? httpPort : 80,
      rtspPort: rtspPort > 0 && rtspPort <= 65535 ? rtspPort : 554,
      username,
      password,
      lastTouchAt: Date.now(),
    });
    res.json({ ok: true, token });
  });

  app.get('/api/lampa/snapshot/camera/:cameraId', async (req, res) => {
    const cam = nvrStore.getCameraById(req.params.cameraId);
    if (!cam) {
      res.status(404).end();
      return;
    }
    const password = nvrStore.getCameraPassword(cam.id);
    const quality = req.query.quality === 'main' ? 'main' : 'sub';
    const pic = await fetchHikvisionIsapiPicture({
      ip: cam.ip,
      httpPort: cam.httpPort || 80,
      channelNumber: cam.channelNumber || 1,
      quality,
      username: cam.username,
      password,
      timeoutMs: 2200,
    });
    if (!pic.ok || !pic.buffer) {
      res.status(502).end();
      return;
    }
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'no-store');
    res.send(pic.buffer);
  });

  app.get('/api/lampa/snapshot/token/:token/:channel', async (req, res) => {
    const token = String(req.params.token || '');
    if (!TOKEN_RE.test(token)) {
      res.status(400).end();
      return;
    }
    const entry = deviceTokens.get(token);
    if (!entry) {
      res.status(404).end();
      return;
    }
    entry.lastTouchAt = Date.now();
    const channelNumber = Math.max(1, Math.min(64, Number(req.params.channel) || 1));
    const quality = req.query.quality === 'main' ? 'main' : 'sub';
    const pic = await fetchHikvisionIsapiPicture({
      ip: entry.ip,
      httpPort: entry.httpPort,
      channelNumber,
      quality,
      username: entry.username,
      password: entry.password,
      timeoutMs: 2200,
    });
    if (!pic.ok || !pic.buffer) {
      res.status(502).end();
      return;
    }
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'no-store');
    res.send(pic.buffer);
  });

  app.post('/api/lampa/hikvision/inspect', async (req, res) => {
    const ip = String(req.body?.ip || '').trim();
    if (!isPrivateLanIpv4(ip)) {
      res.status(400).json({ ok: false, error: 'Разрешены только локальные IPv4-адреса' });
      return;
    }
    const result = await inspectHikvisionDeviceForTv({
      ip,
      httpPort: Number(req.body?.httpPort) || 80,
      rtspPort: Number(req.body?.rtspPort) || 554,
      username: String(req.body?.username || 'admin'),
      password: String(req.body?.password || ''),
    });
    res.status(result.ok ? 200 : 200).json(result);
  });

  function resolveTargetCredentials(body: Record<string, unknown>): {
    ok: boolean;
    error?: string;
    ip: string;
    httpPort: number;
    rtspPort: number;
    channelNumber: number;
    username: string;
    password: string;
    label: string;
    rtspMainOverride?: string;
    rtspSubOverride?: string;
  } {
    const cameraId = typeof body.cameraId === 'string' ? body.cameraId.trim() : '';
    if (cameraId) {
      const cam = nvrStore.getCameraById(cameraId);
      if (!cam) {
        return { ok: false, error: 'Камера не найдена в Vektor NVR', ip: '', httpPort: 80, rtspPort: 554, channelNumber: 1, username: '', password: '', label: '' };
      }
      const password = nvrStore.getCameraPassword(cam.id);
      return {
        ok: true,
        ip: cam.ip,
        httpPort: cam.httpPort || 80,
        rtspPort: cam.port || 554,
        channelNumber: Number(body.channelNumber) || cam.channelNumber || 1,
        username: cam.username,
        password,
        label: String(body.label || cam.name),
        rtspMainOverride: cam.rtspMainUrl,
        rtspSubOverride: cam.rtspSubUrl,
      };
    }

    const ip = String(body.ip || '').trim();
    if (!isPrivateLanIpv4(ip)) {
      return {
        ok: false,
        error: 'Разрешены только локальные IPv4-адреса устройств (192.168.x.x, 10.x.x.x, 172.16-31.x.x)',
        ip: '',
        httpPort: 80,
        rtspPort: 554,
        channelNumber: 1,
        username: '',
        password: '',
        label: '',
      };
    }

    const httpPort = Number(body.httpPort) || 80;
    const rtspPort = Number(body.rtspPort) || 554;
    return {
      ok: true,
      ip,
      httpPort: httpPort > 0 && httpPort <= 65535 ? httpPort : 80,
      rtspPort: rtspPort > 0 && rtspPort <= 65535 ? rtspPort : 554,
      channelNumber: Math.max(1, Math.min(64, Number(body.channelNumber) || 1)),
      username: String(body.username || 'admin'),
      password: String(body.password || ''),
      label: String(body.label || `${ip} CH ${Number(body.channelNumber) || 1}`),
    };
  }

  app.post('/api/lampa/hikvision/recordings', async (req, res) => {
    const target = resolveTargetCredentials((req.body || {}) as Record<string, unknown>);
    if (!target.ok) {
      res.status(400).json({ ok: false, items: [], error: target.error });
      return;
    }

    const date = typeof req.body?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.body.date)
      ? req.body.date
      : new Date().toISOString().slice(0, 10);
    const tzOffsetMinutes = req.body?.tzOffsetMinutes !== undefined ? Number(req.body.tzOffsetMinutes) : undefined;

    const result = await searchHikvisionRecordings({
      ip: target.ip,
      httpPort: target.httpPort,
      username: target.username,
      password: target.password,
      channelNumber: target.channelNumber,
      date,
      tzOffsetMinutes,
    });
    res.json(result);
  });

  app.post('/api/lampa/stream/live', (req, res) => {
    const target = resolveTargetCredentials((req.body || {}) as Record<string, unknown>);
    if (!target.ok) {
      res.status(400).json({ ok: false, error: target.error });
      return;
    }

    const mainRtsp =
      target.rtspMainOverride && target.rtspMainOverride.startsWith('rtsp://')
        ? target.rtspMainOverride
        : buildHikvisionLiveRtspUrl({
            ip: target.ip,
            rtspPort: target.rtspPort,
            channelNumber: target.channelNumber,
            quality: 'main',
            username: target.username,
            password: target.password,
          });

    const subRtsp =
      target.rtspSubOverride && target.rtspSubOverride.startsWith('rtsp://')
        ? target.rtspSubOverride
        : buildHikvisionLiveRtspUrl({
            ip: target.ip,
            rtspPort: target.rtspPort,
            channelNumber: target.channelNumber,
            quality: 'sub',
            username: target.username,
            password: target.password,
          });

    const mainSession = hlsManager.createSession({
      kind: 'live',
      label: `${target.label} [HD]`,
      rtspUrl: mainRtsp,
    });
    const subSession = hlsManager.createSession({
      kind: 'live',
      label: `${target.label} [SD]`,
      rtspUrl: subRtsp,
    });

    const prefQuality = req.body?.quality === 'sub' ? 'sub' : 'main';
    res.json({
      ok: true,
      hlsUrl: prefQuality === 'sub' ? subSession.playlistPath : mainSession.playlistPath,
      hlsUrlMain: mainSession.playlistPath,
      hlsUrlSub: subSession.playlistPath,
    });
  });

  app.post('/api/lampa/stream/playback', (req, res) => {
    const target = resolveTargetCredentials((req.body || {}) as Record<string, unknown>);
    if (!target.ok) {
      res.status(400).json({ ok: false, error: target.error });
      return;
    }

    const playbackRtsp = buildHikvisionPlaybackRtspUrl({
      ip: target.ip,
      rtspPort: target.rtspPort,
      channelNumber: target.channelNumber,
      username: target.username,
      password: target.password,
      playbackUri: typeof req.body?.playbackUri === 'string' ? req.body.playbackUri : undefined,
      startIso: typeof req.body?.startTime === 'string' ? req.body.startTime : undefined,
      endIso: typeof req.body?.endTime === 'string' ? req.body.endTime : undefined,
    });

    const session = hlsManager.createSession({
      kind: 'playback',
      label: `${target.label} [Archive]`,
      rtspUrl: playbackRtsp,
    });

    res.json({
      ok: true,
      hlsUrl: session.playlistPath,
    });
  });

  app.get('/api/lampa/hls/:token/index.m3u8', async (req, res) => {
    const out = await hlsManager.getPlaylist(req.params.token);
    if (!out.ok || !out.content) {
      res.status(out.status).json({ ok: false, error: out.error || 'HLS unavailable' });
      return;
    }
    res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.send(out.content);
  });

  app.get('/api/lampa/hls/:token/:segment', (req, res) => {
    const segPath = hlsManager.getSegmentPath(req.params.token, req.params.segment);
    if (!segPath) {
      res.status(404).end();
      return;
    }
    res.setHeader('Content-Type', 'video/mp2t');
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(segPath);
  });

  app.post('/api/lampa/scan', async (req, res) => {
    try {
      const subnetCidr = typeof req.body?.subnetCidr === 'string' ? req.body.subnetCidr.trim() : undefined;
      const existingIps = new Set(nvrStore.getPublicState().cameras.map((c) => c.ip));
      const scanRes = await discoverRealNetworkDevices({
        cidr: subnetCidr,
        scanAllInterfaces: true,
        existingIps,
      });
      res.json({
        ok: true,
        devices: scanRes.devices,
        scannedSubnets: scanRes.scannedSubnets,
        durationMs: scanRes.durationMs,
      });
    } catch (err) {
      res.status(500).json({ ok: false, devices: [], error: String(err) });
    }
  });

  process.once('SIGINT', () => hlsManager.shutdown());
  process.once('SIGTERM', () => hlsManager.shutdown());
}
