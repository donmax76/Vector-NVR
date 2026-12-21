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
  type LampaHlsProcessingMode,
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
const SERIAL_RE = /^[A-Za-z0-9_-]{6,32}$/;

// Strictly allowlisted official Hikvision / EZVIZ Open Platform API endpoints by region
const EZVIZ_REGION_ENDPOINTS: Record<string, string> = {
  eu: 'https://ieuopen.ezvizlife.com',
  global: 'https://open.ezvizlife.com',
  sg: 'https://isgpopen.ezvizlife.com',
  us: 'https://iusopen.ezvizlife.com',
  ru: 'https://iruopen.ezvizlife.com',
  cn: 'https://open.ys7.com',
};

function mapEzvizErrorMessage(code: string, rawMsg: string): string {
  switch (code) {
    case '10002':
      return 'Срок действия Access Token истёк — введите AppKey и AppSecret для автообновления токена.';
    case '10005':
      return 'Неверный AppKey или AppSecret облачной платформы EZVIZ / Hik-Connect.';
    case '20002':
      return 'Регистратор сейчас не в сети в облаке Hik-Connect / EZVIZ (проверьте интернет на DVR и «Доступ к платформе»).';
    case '20007':
      return 'Серийный номер устройства не найден или не привязан к этому облачному аккаунту.';
    case '20018':
      return 'Неверный код подтверждения (Verification Code) или включено шифрование видеопотока. Проверьте 6-значный код с наклейки DVR.';
    case '20032':
      return 'Устройство принадлежит другому аккаунту Hik-Connect / EZVIZ.';
    case '60020':
      return 'Этот канал не поддерживает выдачу HLS-адреса в текущем тарифе/режиме облака (проверьте номер канала или отключите шифрование потока).';
    default:
      return rawMsg ? `Облако Hikvision/EZVIZ (${code}): ${rawMsg}` : `Ошибка облака Hikvision/EZVIZ (код ${code})`;
  }
}

function isLocalLanRequest(req: express.Request): boolean {
  // Requests coming through Cloudflare Tunnel or any reverse proxy are treated as remote
  if (
    req.headers['cf-connecting-ip'] ||
    req.headers['x-forwarded-for'] ||
    req.headers['x-real-ip']
  ) {
    return false;
  }
  const raw = String(req.socket.remoteAddress || '').trim();
  const normalized = raw.startsWith('::ffff:') ? raw.slice(7) : raw;
  if (normalized === '127.0.0.1' || normalized === '::1') return true;
  return isPrivateLanIpv4(normalized);
}

function extractRequestAccessKey(req: express.Request): string {
  const authHdr = String(req.headers.authorization || '').trim();
  if (/^Bearer\s+/i.test(authHdr)) {
    return authHdr.replace(/^Bearer\s+/i, '').trim();
  }
  const hdrKey = req.headers['x-vektor-key'];
  if (typeof hdrKey === 'string' && hdrKey.trim()) {
    return hdrKey.trim();
  }
  if (typeof req.query.key === 'string' && req.query.key.trim()) {
    return req.query.key.trim();
  }
  return '';
}

export function registerLampaRoutes(
  app: express.Express,
  deps: {
    appVersion: string;
    resolveFfmpegBinary: () => { bin: string; available: boolean; bundled: boolean };
  }
) {
  const hlsManager = new LampaHlsManager(() => deps.resolveFfmpegBinary());
  const deviceTokens = new Map<string, DeviceTokenEntry>();
  // Ephemeral per-process HMAC secret for signing HLS segment URLs when remote auth is enabled
  const hlsSegmentHmacSecret = crypto.randomBytes(32);

  function signHlsToken(token: string): string {
    return crypto
      .createHmac('sha256', hlsSegmentHmacSecret)
      .update(token)
      .digest('hex')
      .slice(0, 32);
  }

  function verifyHlsSegmentSig(token: string, sig: string): boolean {
    if (!sig || sig.length !== 32) return false;
    try {
      const expected = Buffer.from(signHlsToken(token), 'utf8');
      const actual = Buffer.from(sig, 'utf8');
      if (expected.length !== actual.length) return false;
      return crypto.timingSafeEqual(expected, actual);
    } catch {
      return false;
    }
  }

  function isAuthRequiredForRequest(req: express.Request): boolean {
    const cfg = nvrStore.getLampaRemoteConfig();
    if (!cfg.hasKey) return false;
    if (cfg.requireKeyOnLan) return true;
    return cfg.enabled && !isLocalLanRequest(req);
  }

  function isRequestAuthenticated(req: express.Request): boolean {
    if (!isAuthRequiredForRequest(req)) return true;
    const key = extractRequestAccessKey(req);
    if (!key) return false;
    return nvrStore.verifyLampaRemoteKey(key);
  }

  const requireLampaAuth: express.RequestHandler = (req, res, next) => {
    if (isRequestAuthenticated(req)) {
      next();
      return;
    }
    res.status(401).json({
      ok: false,
      authRequired: true,
      error: 'Требуется пароль / ключ удалённого доступа к Vektor NVR',
    });
  };

  const pruneTimer = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of deviceTokens.entries()) {
      if (now - v.lastTouchAt > 30 * 60 * 1000) {
        deviceTokens.delete(k);
      }
    }
  }, 5 * 60 * 1000);
  if (pruneTimer.unref) pruneTimer.unref();

  // Public unauthenticated static plugin asset CORS
  const applyPublicScriptCors: express.RequestHandler = (req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  };

  // API CORS: never mix wildcard with credentials; echo explicit Origin for Smart TV / WebOS clients
  const applyLampaApiCors: express.RequestHandler = (req, res, next) => {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
    if (origin && /^https?:\/\//i.test(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    } else if (!isAuthRequiredForRequest(req)) {
      res.setHeader('Access-Control-Allow-Origin', '*');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Vektor-Key');
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  };

  app.use('/lampa', applyPublicScriptCors);
  app.use('/lampa.js', applyPublicScriptCors);
  app.use('/vektor_lampa.js', applyPublicScriptCors);
  app.use('/lampa_version.json', applyPublicScriptCors);
  app.use('/api/lampa', applyLampaApiCors);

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

  // Desktop / LAN-only remote access config endpoints (never exposed to remote Internet clients)
  app.get('/api/lampa/remote-config', (req, res) => {
    if (!isLocalLanRequest(req)) {
      res.status(403).json({ ok: false, error: 'Настройки удалённого доступа можно менять только с локального ПК' });
      return;
    }
    res.json({ ok: true, config: nvrStore.getLampaRemoteConfig() });
  });

  app.put('/api/lampa/remote-config', (req, res) => {
    if (!isLocalLanRequest(req)) {
      res.status(403).json({ ok: false, error: 'Настройки удалённого доступа можно менять только с локального ПК' });
      return;
    }
    const body = (req.body || {}) as Record<string, unknown>;
    const patch: {
      lampaRemoteEnabled?: boolean;
      lampaRemoteRequireKeyOnLan?: boolean;
      lampaRemotePublicUrl?: string;
      lampaDefaultProcessing?: LampaHlsProcessingMode;
    } = {};

    if (typeof body.enabled === 'boolean') {
      patch.lampaRemoteEnabled = body.enabled;
    }
    if (typeof body.requireKeyOnLan === 'boolean') {
      patch.lampaRemoteRequireKeyOnLan = body.requireKeyOnLan;
    }
    if (typeof body.publicUrl === 'string') {
      const cleanUrl = body.publicUrl.trim().replace(/\/+$/, '');
      if (cleanUrl && !/^https?:\/\/[a-zA-Z0-9._:/-]+$/i.test(cleanUrl)) {
        res.status(400).json({ ok: false, error: 'Укажите корректный HTTP/HTTPS адрес удалённого шлюза' });
        return;
      }
      patch.lampaRemotePublicUrl = cleanUrl;
    }
    if (body.defaultProcessing === 'hd169' || body.defaultProcessing === 'original') {
      patch.lampaDefaultProcessing = body.defaultProcessing;
    }

    if (body.clearKey === true) {
      nvrStore.setLampaRemoteKey('');
    } else if (typeof body.accessKey === 'string' && body.accessKey.trim().length > 0) {
      const cleanKey = body.accessKey.trim();
      if (cleanKey.length < 4 || cleanKey.length > 64) {
        res.status(400).json({ ok: false, error: 'Пароль / ключ доступа должен быть от 4 до 64 символов' });
        return;
      }
      nvrStore.setLampaRemoteKey(cleanKey);
    }

    nvrStore.updateSettings(patch);
    res.json({ ok: true, config: nvrStore.getLampaRemoteConfig() });
  });

  app.get('/api/lampa/ping', (req, res) => {
    const ff = deps.resolveFfmpegBinary();
    const authRequired = isAuthRequiredForRequest(req);
    const authenticated = isRequestAuthenticated(req);
    const remoteCfg = nvrStore.getLampaRemoteConfig();
    const state = nvrStore.getPublicState();

    res.json({
      ok: true,
      version: deps.appVersion,
      authRequired,
      authenticated,
      ffmpegAvailable: authenticated ? ff.available : false,
      activeHlsSessions: authenticated ? hlsManager.getActiveCount() : 0,
      cameraCount: authenticated ? state.cameras.length : 0,
      defaultProcessing: remoteCfg.defaultProcessing,
    });
  });

  app.get('/api/lampa/cameras', requireLampaAuth, (_req, res) => {
    const cams = nvrStore.getPublicState().cameras;
    res.json({ ok: true, cameras: cams });
  });

  app.post('/api/lampa/device-token', requireLampaAuth, (req, res) => {
    const ip = String(req.body?.ip || '').trim();
    if (!isPrivateLanIpv4(ip)) {
      res.status(400).json({ ok: false, error: 'Разрешены только локальные IPv4-адреса' });
      return;
    }
    const httpPort = Number.isInteger(Number(req.body?.httpPort)) ? Number(req.body.httpPort) : 80;
    const rtspPort = Number.isInteger(Number(req.body?.rtspPort)) ? Number(req.body.rtspPort) : 554;
    const username = String(req.body?.username || 'admin');
    const password = String(req.body?.password || '');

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

  app.get('/api/lampa/snapshot/camera/:cameraId', requireLampaAuth, async (req, res) => {
    const cam = nvrStore.getCameraById(req.params.cameraId);
    if (!cam) {
      res.status(404).end();
      return;
    }
    const password = nvrStore.getCameraPassword(cam.id);
    const quality: 'main' | 'sub' = req.query.quality === 'main' ? 'main' : 'sub';
    const sourcePref = String(req.query.source || 'auto');

    // Try crisp deinterlaced 16:9 RTSP frame first when FFmpeg is available (solves blurry DVR ISAPI /picture!)
    if (sourcePref !== 'isapi') {
      const secretRtsp =
        nvrStore.getSecretRtspUrl(cam.id, quality) ||
        buildHikvisionLiveRtspUrl({
          ip: cam.ip,
          rtspPort: cam.port || 554,
          channelNumber: cam.channelNumber || 1,
          quality,
          username: cam.username,
          password,
        });
      const rtspBuf = await hlsManager.captureRtspJpeg({
        cacheKey: `cam:${cam.id}:${quality}`,
        rtspUrl: secretRtsp,
        quality,
        deinterlace169: true,
        timeoutMs: 4200,
      });
      if (rtspBuf) {
        res.setHeader('Content-Type', 'image/jpeg');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Vektor-Snap-Source', 'rtsp-hd');
        res.send(rtspBuf);
        return;
      }
    }

    const pic = await fetchHikvisionIsapiPicture({
      ip: cam.ip,
      httpPort: cam.httpPort || 80,
      channelNumber: cam.channelNumber || 1,
      quality,
      username: cam.username,
      password,
      timeoutMs: 2400,
    });
    if (!pic.ok || !pic.buffer) {
      res.status(502).end();
      return;
    }
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Vektor-Snap-Source', 'isapi');
    res.send(pic.buffer);
  });

  app.get('/api/lampa/snapshot/token/:token/:channel', requireLampaAuth, async (req, res) => {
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
    const quality: 'main' | 'sub' = req.query.quality === 'main' ? 'main' : 'sub';
    const sourcePref = String(req.query.source || 'auto');

    if (sourcePref !== 'isapi') {
      const rtspUrl = buildHikvisionLiveRtspUrl({
        ip: entry.ip,
        rtspPort: entry.rtspPort,
        channelNumber,
        quality,
        username: entry.username,
        password: entry.password,
      });
      const rtspBuf = await hlsManager.captureRtspJpeg({
        cacheKey: `tok:${entry.ip}:${channelNumber}:${quality}`,
        rtspUrl,
        quality,
        deinterlace169: true,
        timeoutMs: 4200,
      });
      if (rtspBuf) {
        res.setHeader('Content-Type', 'image/jpeg');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Vektor-Snap-Source', 'rtsp-hd');
        res.send(rtspBuf);
        return;
      }
    }

    const pic = await fetchHikvisionIsapiPicture({
      ip: entry.ip,
      httpPort: entry.httpPort,
      channelNumber,
      quality,
      username: entry.username,
      password: entry.password,
      timeoutMs: 2400,
    });
    if (!pic.ok || !pic.buffer) {
      res.status(502).end();
      return;
    }
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Vektor-Snap-Source', 'isapi');
    res.send(pic.buffer);
  });

  app.post('/api/lampa/hikvision/inspect', requireLampaAuth, async (req, res) => {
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
    res.status(200).json(result);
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
        return {
          ok: false,
          error: 'Камера не найдена в Vektor NVR',
          ip: '',
          httpPort: 80,
          rtspPort: 554,
          channelNumber: 1,
          username: '',
          password: '',
          label: '',
        };
      }
      const password = nvrStore.getCameraPassword(cam.id);
      // CRITICAL FIX: always use unmasked secret RTSP URLs from nvrStore, never masked cam.rtspMainUrl!
      const secretMain = nvrStore.getSecretRtspUrl(cam.id, 'main') || undefined;
      const secretSub = nvrStore.getSecretRtspUrl(cam.id, 'sub') || undefined;
      return {
        ok: true,
        ip: cam.ip,
        httpPort: cam.httpPort || 80,
        rtspPort: cam.port || 554,
        channelNumber: Number(body.channelNumber) || cam.channelNumber || 1,
        username: cam.username,
        password,
        label: String(body.label || cam.name),
        rtspMainOverride: secretMain && !secretMain.includes('••••') ? secretMain : undefined,
        rtspSubOverride: secretSub && !secretSub.includes('••••') ? secretSub : undefined,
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

  app.post('/api/lampa/hikvision/recordings', requireLampaAuth, async (req, res) => {
    const target = resolveTargetCredentials((req.body || {}) as Record<string, unknown>);
    if (!target.ok) {
      res.status(400).json({ ok: false, items: [], error: target.error });
      return;
    }

    const date =
      typeof req.body?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.body.date)
        ? req.body.date
        : new Date().toISOString().slice(0, 10);
    const tzOffsetMinutes =
      req.body?.tzOffsetMinutes !== undefined ? Number(req.body.tzOffsetMinutes) : undefined;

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

  app.post('/api/lampa/stream/live', requireLampaAuth, (req, res) => {
    const target = resolveTargetCredentials((req.body || {}) as Record<string, unknown>);
    if (!target.ok) {
      res.status(400).json({ ok: false, error: target.error });
      return;
    }

    const defaultProc: LampaHlsProcessingMode =
      nvrStore.getLampaRemoteConfig().defaultProcessing === 'original' ? 'original' : 'hd169';
    const processing: LampaHlsProcessingMode =
      req.body?.processing === 'original'
        ? 'original'
        : req.body?.processing === 'hd169'
        ? 'hd169'
        : defaultProc;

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
      quality: 'main',
      processing,
    });
    const subSession = hlsManager.createSession({
      kind: 'live',
      label: `${target.label} [SD]`,
      rtspUrl: subRtsp,
      quality: 'sub',
      processing,
    });

    const prefQuality = req.body?.quality === 'sub' ? 'sub' : 'main';
    const needSig = isAuthRequiredForRequest(req);
    const withSig = (playlistPath: string, token: string) =>
      needSig ? `${playlistPath}?sig=${signHlsToken(token)}` : playlistPath;

    const mainUrl = withSig(mainSession.playlistPath, mainSession.token);
    const subUrl = withSig(subSession.playlistPath, subSession.token);

    res.json({
      ok: true,
      processing,
      hlsUrl: prefQuality === 'sub' ? subUrl : mainUrl,
      hlsUrlMain: mainUrl,
      hlsUrlSub: subUrl,
    });
  });

  app.post('/api/lampa/stream/playback', requireLampaAuth, (req, res) => {
    const target = resolveTargetCredentials((req.body || {}) as Record<string, unknown>);
    if (!target.ok) {
      res.status(400).json({ ok: false, error: target.error });
      return;
    }

    const defaultProc: LampaHlsProcessingMode =
      nvrStore.getLampaRemoteConfig().defaultProcessing === 'original' ? 'original' : 'hd169';
    const processing: LampaHlsProcessingMode =
      req.body?.processing === 'original'
        ? 'original'
        : req.body?.processing === 'hd169'
        ? 'hd169'
        : defaultProc;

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
      quality: 'main',
      processing,
    });

    const needSig = isAuthRequiredForRequest(req);
    const hlsUrl = needSig
      ? `${session.playlistPath}?sig=${signHlsToken(session.token)}`
      : session.playlistPath;

    res.json({
      ok: true,
      processing,
      hlsUrl,
    });
  });

  app.get('/api/lampa/hls/:token/index.m3u8', async (req, res) => {
    const token = String(req.params.token || '');
    const sig = typeof req.query.sig === 'string' ? req.query.sig : '';
    const authRequired = isAuthRequiredForRequest(req);
    if (authRequired && !isRequestAuthenticated(req) && !verifyHlsSegmentSig(token, sig)) {
      res.status(401).json({ ok: false, error: 'Требуется ключ доступа к HLS-потоку' });
      return;
    }

    const out = await hlsManager.getPlaylist(token);
    if (!out.ok || !out.content) {
      res.status(out.status).json({ ok: false, error: out.error || 'HLS unavailable' });
      return;
    }

    let playlistText = out.content;
    if (authRequired) {
      const segSig = signHlsToken(token);
      playlistText = playlistText.replace(/^(seg_\d{1,6}\.ts)$/gm, `$1?sig=${segSig}`);
    }

    res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.send(playlistText);
  });

  app.get('/api/lampa/hls/:token/:segment', (req, res) => {
    const token = String(req.params.token || '');
    const sig = typeof req.query.sig === 'string' ? req.query.sig : '';
    if (isAuthRequiredForRequest(req) && !isRequestAuthenticated(req) && !verifyHlsSegmentSig(token, sig)) {
      res.status(401).end();
      return;
    }
    const segPath = hlsManager.getSegmentPath(token, req.params.segment);
    if (!segPath) {
      res.status(404).end();
      return;
    }
    res.setHeader('Content-Type', 'video/mp2t');
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(segPath);
  });

  // Official Hikvision / EZVIZ Open Platform Cloud HLS proxy (strictly allowlisted official HTTPS hosts)
  app.post('/api/lampa/cloud/ezviz/live', requireLampaAuth, async (req, res) => {
    try {
      const body = (req.body || {}) as Record<string, unknown>;
      const regionKey = String(body.region || 'eu').trim().toLowerCase();
      const baseUrl = EZVIZ_REGION_ENDPOINTS[regionKey];
      if (!baseUrl) {
        res.status(400).json({ ok: false, error: 'Неподдерживаемый регион облака Hikvision / EZVIZ' });
        return;
      }

      const deviceSerial = String(body.deviceSerial || '').trim().toUpperCase();
      if (!SERIAL_RE.test(deviceSerial)) {
        res.status(400).json({ ok: false, error: 'Некорректный серийный номер регистратора (обычно 9 букв и цифр)' });
        return;
      }

      const channelNo = Math.max(1, Math.min(64, Number(body.channelNo) || 1));
      const quality = body.quality === 'sub' ? 'sub' : 'main';
      const verificationCode = String(body.verificationCode || '').trim();
      let accessToken = String(body.accessToken || '').trim();
      const appKey = String(body.appKey || '').trim();
      const appSecret = String(body.appSecret || '').trim();
      let expireTime = 0;

      if (!accessToken) {
        if (!appKey || !appSecret) {
          res.status(400).json({
            ok: false,
            error: 'Укажите Access Token или пару AppKey + AppSecret из кабинета EZVIZ / Hikvision Open Platform',
          });
          return;
        }
        const tokenForm = new URLSearchParams({ appKey, appSecret });
        const tokResp = await fetch(`${baseUrl}/api/lapp/token/get`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: tokenForm.toString(),
          signal: AbortSignal.timeout(9000),
        });
        const tokJson = (await tokResp.json()) as {
          code?: string;
          msg?: string;
          data?: { accessToken?: string; expireTime?: number };
        };
        if (String(tokJson.code || '') !== '200' || !tokJson.data?.accessToken) {
          res.status(200).json({
            ok: false,
            code: String(tokJson.code || tokResp.status),
            error: mapEzvizErrorMessage(String(tokJson.code || tokResp.status), String(tokJson.msg || '')),
          });
          return;
        }
        accessToken = tokJson.data.accessToken;
        expireTime = Number(tokJson.data.expireTime) || 0;
      }

      const liveForm = new URLSearchParams({
        accessToken,
        deviceSerial,
        channelNo: String(channelNo),
        protocol: '2', // HLS (.m3u8)
        quality: quality === 'sub' ? '2' : '1',
      });
      if (verificationCode) {
        liveForm.set('code', verificationCode);
      }

      const liveResp = await fetch(`${baseUrl}/api/lapp/v2/live/address/get`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: liveForm.toString(),
        signal: AbortSignal.timeout(9000),
      });
      const liveJson = (await liveResp.json()) as {
        code?: string;
        msg?: string;
        data?: { url?: string; expireTime?: string };
      };

      const streamUrl = String(liveJson.data?.url || '').trim();
      if (String(liveJson.code || '') !== '200' || !/^https?:\/\//i.test(streamUrl)) {
        res.status(200).json({
          ok: false,
          code: String(liveJson.code || liveResp.status),
          error: mapEzvizErrorMessage(String(liveJson.code || liveResp.status), String(liveJson.msg || '')),
        });
        return;
      }

      res.json({
        ok: true,
        hlsUrl: streamUrl,
        accessToken,
        expireTime,
        deviceSerial,
        channelNo,
        quality,
      });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: `Не удалось связаться с облаком Hikvision / EZVIZ: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  });

  app.post('/api/lampa/scan', requireLampaAuth, async (req, res) => {
    try {
      const subnetCidr =
        typeof req.body?.subnetCidr === 'string' ? req.body.subnetCidr.trim() : undefined;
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
