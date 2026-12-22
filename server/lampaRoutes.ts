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
import {
  AuthRateLimiter,
  getClientRateLimitKey,
  isLocalLanRequest,
} from './security.ts';
import { nvrStore } from './store.ts';

function readProjectLampaAsset(filename: string): string | null {
  const safeName = path.basename(filename);
  const envDist = process.env.VEKTOR_DIST_DIR ? path.resolve(process.env.VEKTOR_DIST_DIR) : '';
  const candidates = [
    envDist ? path.join(envDist, safeName) : '',
    path.resolve(process.cwd(), safeName),
    path.resolve(process.cwd(), 'public', safeName),
    path.resolve(process.cwd(), 'dist', safeName),
  ].filter(Boolean);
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

const HIKCONNECT_REGION_ENDPOINTS: Record<string, string> = {
  auto: 'https://api.hik-connect.com',
  global: 'https://api.hik-connect.com',
  sg: 'https://apiisgp.hik-connect.com',
  eu: 'https://apiieu.hik-connect.com',
  ru: 'https://api.hik-connectru.com',
  us: 'https://apiius.hik-connect.com',
  sa: 'https://apiisa.hik-connect.com',
  guarding: 'https://api.guardingvision.com',
  ezviz_sg: 'https://apiisgp.ezvizlife.com',
  ezviz_eu: 'https://apiieu.ezvizlife.com',
};

const OFFICIAL_HIK_HOST_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:hik-connect|hik-connectru|ezvizlife|ezviz|guardingvision)\.com$/i;

const HIKCONNECT_APP_HEADERS = {
  clientType: '55',
  clientVersion: '7.0.220.1028',
  osVersion: '14',
  netType: 'WIFI',
  clientNo: '',
  appChannel: 'googlePlay',
  customno: '1000002',
  lang: 'en-US',
  appId: 'HikConnect2022',
};

const HIKCONNECT_TERMINAL_NAME = Buffer.from('Vektor NVR TV').toString('base64');

function resolveSafeHikConnectApiBase(rawServer: string): string | null {
  const s = String(rawServer || '').trim().toLowerCase();
  if (!s || s === 'auto' || s === 'global') return HIKCONNECT_REGION_ENDPOINTS.auto;
  if (HIKCONNECT_REGION_ENDPOINTS[s]) return HIKCONNECT_REGION_ENDPOINTS[s];
  if (s.includes('hik-connectru.com')) return HIKCONNECT_REGION_ENDPOINTS.ru;
  if (s.includes('guardingvision.com')) return HIKCONNECT_REGION_ENDPOINTS.guarding;
  // Map DVR platform-access hostnames like litedev.sgp.hik-connect.com -> apiisgp.hik-connect.com
  if (s.includes('hik-connect.com') || s.includes('ezvizlife.com') || s.includes('ys7.com') || s.includes('hikvision.com')) {
    if (s.includes('sgp') || s.includes('isgp')) return HIKCONNECT_REGION_ENDPOINTS.sg;
    if (s.includes('rus') || s.includes('iru')) return HIKCONNECT_REGION_ENDPOINTS.ru;
    if (s.includes('.eu.') || s.includes('ieu')) return HIKCONNECT_REGION_ENDPOINTS.eu;
    if (s.includes('.us.') || s.includes('ius')) return HIKCONNECT_REGION_ENDPOINTS.us;
    if (s.includes('.sa.') || s.includes('isa')) return HIKCONNECT_REGION_ENDPOINTS.sa;
  }
  const cleanedHost = s.replace(/^https?:\/\//i, '').replace(/\/.*$/, '').replace(/:\d+$/, '');
  if (OFFICIAL_HIK_HOST_RE.test(cleanedHost)) {
    return `https://${cleanedHost}`;
  }
  return null;
}

function decryptHikConnectImage(image: Buffer, verificationCode: string): Buffer | null {
  if (!image || image.length <= 48) return null;
  if (image.subarray(0, 9).toString('ascii') !== 'hikencode') {
    return image[0] === 0xff && image[1] === 0xd8 ? image : null;
  }
  const codeBuf = Buffer.from(String(verificationCode || ''), 'utf8');
  if (codeBuf.length === 0) return null;
  const key = Buffer.alloc(16, 0);
  codeBuf.copy(key, 0, 0, Math.min(16, codeBuf.length));
  const iv = Buffer.alloc(16, 0);
  Buffer.from('01234567', 'ascii').copy(iv, 0);
  try {
    const decipher = crypto.createDecipheriv('aes-128-cbc', key, iv);
    const decrypted = Buffer.concat([decipher.update(image.subarray(48)), decipher.final()]);
    if (decrypted.length > 2 && decrypted[0] === 0xff && decrypted[1] === 0xd8) {
      return decrypted;
    }
    return null;
  } catch {
    return null;
  }
}

function mapHikConnectErrorMessage(code: string, rawMsg: string): string {
  switch (code) {
    case '1012':
    case '1013':
    case '1014':
    case '1226':
    case '10004':
      return 'Неверный логин (email/телефон), пароль или регион аккаунта Hik-Connect. Проверьте раскладку/регистр и что логин совпадает с приложением Hik-Connect (не пароль DVR).';
    case '10002':
    case '10003':
      return 'Сессия Hik-Connect истекла — выполните вход повторно.';
    case '1011':
    case '1101':
      return 'Неверный код с картинки (капча) — введите код заново.';
    case '1015':
    case '1020':
      return 'Hik-Connect запросил проверку капчей (код 1015). Введите символы с картинки или войдите сначала в мобильное приложение Hik-Connect.';
    case '6002':
      return 'В приложении Hik-Connect включена «Привязка терминала» (код 6002). Отключите Terminal Binding в настройках аккаунта Hik-Connect и повторите вход.';
    case '20002':
      return 'Устройство сейчас не в сети в облаке Hik-Connect.';
    default:
      return rawMsg ? `Hik-Connect (${code}): ${rawMsg}` : `Ошибка входа Hik-Connect (код ${code})`;
  }
}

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
): { shutdown: () => void } {
  const hlsManager = new LampaHlsManager(() => deps.resolveFfmpegBinary());
  const deviceTokens = new Map<string, DeviceTokenEntry>();
  const authLimiter = new AuthRateLimiter({ maxFailures: 10, windowMs: 5 * 60 * 1000 });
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

  /**
   * Fail-closed remote gate:
   * - Direct LAN/localhost requests are allowed (unless requireKeyOnLan + key is set).
   * - Remote (tunneled/proxied/public IP) requests are DENIED unless remote access is
   *   explicitly enabled AND protected with an access key.
   */
  function isRemoteBlocked(req: express.Request): boolean {
    if (isLocalLanRequest(req)) return false;
    const cfg = nvrStore.getLampaRemoteConfig();
    return !cfg.enabled || !cfg.hasKey;
  }

  function isAuthRequiredForRequest(req: express.Request): boolean {
    const cfg = nvrStore.getLampaRemoteConfig();
    if (!isLocalLanRequest(req)) {
      return true;
    }
    return cfg.hasKey && cfg.requireKeyOnLan;
  }

  function verifyRequestKeyWithRateLimit(req: express.Request): {
    ok: boolean;
    rateLimited?: boolean;
    retryAfterSec?: number;
  } {
    if (!isAuthRequiredForRequest(req)) return { ok: true };
    const rateKey = getClientRateLimitKey(req);
    const limitState = authLimiter.check(rateKey);
    if (!limitState.allowed) {
      return { ok: false, rateLimited: true, retryAfterSec: limitState.retryAfterSec };
    }
    const key = extractRequestAccessKey(req);
    if (!key) {
      return { ok: false };
    }
    if (nvrStore.verifyLampaRemoteKey(key)) {
      authLimiter.recordSuccess(rateKey);
      return { ok: true };
    }
    authLimiter.recordFailure(rateKey);
    return { ok: false };
  }

  const requireLampaAuth: express.RequestHandler = (req, res, next) => {
    if (isRemoteBlocked(req)) {
      res.status(403).json({
        ok: false,
        remoteDisabled: true,
        error: 'Удалённый доступ Lampa TV отключён или не задан пароль доступа в Vektor NVR',
      });
      return;
    }
    const authRes = verifyRequestKeyWithRateLimit(req);
    if (authRes.ok) {
      next();
      return;
    }
    if (authRes.rateLimited) {
      res.setHeader('Retry-After', String(authRes.retryAfterSec || 60));
      res.status(429).json({
        ok: false,
        authRequired: true,
        error: `Слишком много неверных попыток входа. Повторите через ${authRes.retryAfterSec || 60} сек.`,
      });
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
    if (origin && /^https?:\/\/[^\r\n]+$/i.test(origin)) {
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
        const rawHost = String(req.get('host') || '127.0.0.1:3000').trim();
        const safeHost = /^[a-zA-Z0-9._:-]+$/.test(rawHost) ? rawHost : '127.0.0.1:3000';
        defaultBridge = `${proto}://${safeHost}`;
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
      if (cleanKey.length < 6 || cleanKey.length > 64) {
        res.status(400).json({ ok: false, error: 'Пароль / ключ доступа должен быть от 6 до 64 символов' });
        return;
      }
      nvrStore.setLampaRemoteKey(cleanKey);
    }

    nvrStore.updateLampaRemoteSettings(patch);
    res.json({ ok: true, config: nvrStore.getLampaRemoteConfig() });
  });

  app.get('/api/lampa/ping', (req, res) => {
    if (isRemoteBlocked(req)) {
      res.status(403).json({
        ok: false,
        remoteDisabled: true,
        authRequired: true,
        authenticated: false,
        error: 'Удалённый доступ Lampa TV отключён или не задан пароль доступа в Vektor NVR',
      });
      return;
    }
    const ff = deps.resolveFfmpegBinary();
    const authRequired = isAuthRequiredForRequest(req);
    const authCheck = verifyRequestKeyWithRateLimit(req);
    if (authCheck.rateLimited) {
      res.setHeader('Retry-After', String(authCheck.retryAfterSec || 60));
      res.status(429).json({
        ok: false,
        authRequired: true,
        authenticated: false,
        error: `Слишком много неверных попыток входа. Повторите через ${authCheck.retryAfterSec || 60} сек.`,
      });
      return;
    }
    const authenticated = authCheck.ok;
    const remoteCfg = nvrStore.getLampaRemoteConfig();
    const state = nvrStore.getPublicState();

    res.json({
      ok: true,
      version: authenticated ? deps.appVersion : undefined,
      authRequired,
      authenticated,
      ffmpegAvailable: authenticated ? ff.available : false,
      activeHlsSessions: authenticated ? hlsManager.getActiveCount() : 0,
      cameraCount: authenticated ? state.cameras.length : 0,
      defaultProcessing: authenticated ? remoteCfg.defaultProcessing : 'hd169',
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
    const fullHd = req.query.full === '1';
    const sourcePref = String(req.query.source || 'auto');

    // Prefer warm live FFmpeg frame buffer (<5ms) for smooth Home/Multi updates with real HD vs SD quality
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
      const rtspBuf =
        (await hlsManager.getWarmLiveFrame({
          workerKey: `cam:${cam.id}`,
          rtspUrl: secretRtsp,
          quality,
          fullHd,
          timeoutMs: 4200,
        })) ||
        (await hlsManager.captureRtspJpeg({
          cacheKey: `cam:${cam.id}:${quality}`,
          rtspUrl: secretRtsp,
          quality,
          deinterlace169: true,
          timeoutMs: 4200,
        }));
      if (rtspBuf) {
        res.setHeader('Content-Type', 'image/jpeg');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Vektor-Snap-Source', 'rtsp-live');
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
    const fullHd = req.query.full === '1';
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
      const rtspBuf =
        (await hlsManager.getWarmLiveFrame({
          workerKey: `tok:${entry.ip}:${channelNumber}`,
          rtspUrl,
          quality,
          fullHd,
          timeoutMs: 4200,
        })) ||
        (await hlsManager.captureRtspJpeg({
          cacheKey: `tok:${entry.ip}:${channelNumber}:${quality}`,
          rtspUrl,
          quality,
          deinterlace169: true,
          timeoutMs: 4200,
        }));
      if (rtspBuf) {
        res.setHeader('Content-Type', 'image/jpeg');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Vektor-Snap-Source', 'rtsp-live');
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

  app.get('/api/lampa/mjpeg/camera/:cameraId', requireLampaAuth, (req, res) => {
    const cam = nvrStore.getCameraById(req.params.cameraId);
    if (!cam) {
      res.status(404).end();
      return;
    }
    const password = nvrStore.getCameraPassword(cam.id);
    const quality: 'main' | 'sub' = req.query.quality === 'sub' ? 'sub' : 'main';
    const fullHd = req.query.full === '1';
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

    const ok = hlsManager.subscribeLiveMjpeg(
      {
        workerKey: `cam:${cam.id}`,
        rtspUrl: secretRtsp,
        quality,
        fullHd,
      },
      res
    );
    if (!ok) {
      res.status(503).json({ ok: false, error: 'FFmpeg недоступен или адрес RTSP запрещён' });
    }
  });

  app.get('/api/lampa/mjpeg/token/:token/:channel', requireLampaAuth, (req, res) => {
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
    const quality: 'main' | 'sub' = req.query.quality === 'sub' ? 'sub' : 'main';
    const fullHd = req.query.full === '1';
    const rtspUrl = buildHikvisionLiveRtspUrl({
      ip: entry.ip,
      rtspPort: entry.rtspPort,
      channelNumber,
      quality,
      username: entry.username,
      password: entry.password,
    });

    const ok = hlsManager.subscribeLiveMjpeg(
      {
        workerKey: `tok:${entry.ip}:${channelNumber}`,
        rtspUrl,
        quality,
        fullHd,
      },
      res
    );
    if (!ok) {
      res.status(503).json({ ok: false, error: 'FFmpeg недоступен или адрес RTSP запрещён' });
    }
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
    const startHour =
      req.body?.startHour !== undefined ? Number(req.body.startHour) : undefined;
    const endHour =
      req.body?.endHour !== undefined ? Number(req.body.endHour) : undefined;

    const result = await searchHikvisionRecordings({
      ip: target.ip,
      httpPort: target.httpPort,
      username: target.username,
      password: target.password,
      channelNumber: target.channelNumber,
      date,
      tzOffsetMinutes,
      startHour,
      endHour,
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
    hlsManager.prewarmSession(prefQuality === 'sub' ? subSession.token : mainSession.token);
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
    hlsManager.prewarmSession(session.token);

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
    if (isRemoteBlocked(req)) {
      res.status(403).json({ ok: false, error: 'Удалённый доступ Lampa TV отключён' });
      return;
    }
    const token = String(req.params.token || '');
    const sig = typeof req.query.sig === 'string' ? req.query.sig : '';
    const authRequired = isAuthRequiredForRequest(req);
    if (authRequired && !verifyHlsSegmentSig(token, sig)) {
      const authCheck = verifyRequestKeyWithRateLimit(req);
      if (!authCheck.ok) {
        if (authCheck.rateLimited) {
          res.setHeader('Retry-After', String(authCheck.retryAfterSec || 60));
          res.status(429).json({ ok: false, error: 'Слишком много неверных попыток входа' });
          return;
        }
        res.status(401).json({ ok: false, error: 'Требуется ключ доступа к HLS-потоку' });
        return;
      }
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
    if (isRemoteBlocked(req)) {
      res.status(403).end();
      return;
    }
    const token = String(req.params.token || '');
    const sig = typeof req.query.sig === 'string' ? req.query.sig : '';
    if (isAuthRequiredForRequest(req) && !verifyHlsSegmentSig(token, sig)) {
      const authCheck = verifyRequestKeyWithRateLimit(req);
      if (!authCheck.ok) {
        res.status(authCheck.rateLimited ? 429 : 401).end();
        return;
      }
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
        const tokText = await tokResp.text();
        let tokJson: {
          code?: string;
          msg?: string;
          data?: { accessToken?: string; expireTime?: number };
        };
        try {
          tokJson = JSON.parse(tokText);
        } catch {
          res.status(502).json({
            ok: false,
            error: `Облако EZVIZ вернуло некорректный ответ (HTTP ${tokResp.status})`,
          });
          return;
        }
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
      const liveText = await liveResp.text();
      let liveJson: {
        code?: string;
        msg?: string;
        data?: { url?: string; expireTime?: string };
      };
      try {
        liveJson = JSON.parse(liveText);
      } catch {
        res.status(502).json({
          ok: false,
          error: `Облако EZVIZ вернуло некорректный ответ при запросе HLS (HTTP ${liveResp.status})`,
        });
        return;
      }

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

  // Hik-Connect Cloud Account login + device discovery (Hik-Connect 7.x login/v6 RSA + login/v2 fallback, no AppKey/AppSecret required)
  app.post('/api/lampa/cloud/hikconnect/login', requireLampaAuth, async (req, res) => {
    try {
      const body = (req.body || {}) as Record<string, unknown>;
      const rawAccount = String(body.account || '').trim();
      const passwordRaw = String(body.password || '');
      const passwordMd5 = String(body.passwordMd5 || '').trim().toLowerCase();
      const serverRaw = String(body.server || 'auto').trim();
      const imageCode = String(body.imageCode || '').trim();

      if (!rawAccount || (!passwordRaw && !/^[a-f0-9]{32}$/.test(passwordMd5))) {
        res.status(400).json({ ok: false, error: 'Введите логин (email/телефон) и пароль аккаунта Hik-Connect' });
        return;
      }

      const pwdHash = /^[a-f0-9]{32}$/.test(passwordMd5)
        ? passwordMd5
        : crypto.createHash('md5').update(passwordRaw, 'utf8').digest('hex').toLowerCase();

      const featureCode = crypto
        .createHash('md5')
        .update(`vektor-lampa-hc-${rawAccount.toLowerCase()}`)
        .digest('hex')
        .toLowerCase();

      const buildHeaders = (sessionId?: string, userId?: string): Record<string, string> => {
        const hdrs: Record<string, string> = {
          ...HIKCONNECT_APP_HEADERS,
          featureCode,
        };
        if (sessionId) hdrs.sessionId = sessionId;
        if (userId) hdrs.userId = userId;
        return hdrs;
      };

      const fetchPublicKey = async (baseUrl: string): Promise<crypto.KeyObject | null> => {
        try {
          const resp = await fetch(`${baseUrl}/v3/users/publickey`, {
            method: 'GET',
            headers: buildHeaders(),
            signal: AbortSignal.timeout(7_000),
          });
          const j = (await resp.json()) as Record<string, unknown>;
          const b64 = String(j.publicKey || '').trim();
          if (!b64) return null;
          return crypto.createPublicKey({
            key: Buffer.from(b64, 'base64'),
            format: 'der',
            type: 'spki',
          });
        } catch {
          return null;
        }
      };

      const postLoginV6 = async (baseUrl: string, acct: string, redirectFlag: string, imgCode: string) => {
        const pubKey = await fetchPublicKey(baseUrl);
        if (!pubKey) return null;
        const tsSec = Math.floor(Date.now() / 1000);
        const encryptedPwd = crypto
          .publicEncrypt(
            { key: pubKey, padding: crypto.constants.RSA_PKCS1_PADDING },
            Buffer.from(`${pwdHash},${tsSec}`, 'utf8')
          )
          .toString('base64');

        const params: Record<string, string> = {
          account: acct,
          password: encryptedPwd,
          featureCode,
          cuName: HIKCONNECT_TERMINAL_NAME,
          longitude: '',
          latitude: '',
          smsToken: '',
          redirect: redirectFlag,
          pushRegisterJson: '[{"channel":99}]',
          pushExtJson: '{"language":"default"}',
          msgType: '0',
          supportSelectRegion: 'false',
          checkSign: 'true',
        };
        if (imgCode) params.imageCode = imgCode;

        const resp = await fetch(`${baseUrl}/v3/users/login/v6`, {
          method: 'POST',
          headers: {
            ...buildHeaders(),
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: new URLSearchParams(params).toString(),
          signal: AbortSignal.timeout(10_000),
        });
        const txt = await resp.text();
        let json: Record<string, unknown>;
        try {
          json = JSON.parse(txt);
        } catch {
          return null;
        }
        const meta = (json.meta || {}) as Record<string, unknown>;
        const code = String(meta.code ?? json.code ?? resp.status);
        const msg = String(meta.message ?? json.msg ?? '');
        return { ok: code === '200', code, msg, json };
      };

      const postLoginV2 = async (baseUrl: string, acct: string, imgCode: string) => {
        const params: Record<string, string> = {
          account: acct,
          password: pwdHash,
        };
        if (imgCode) params.imageCode = imgCode;

        const resp = await fetch(`${baseUrl}/v3/users/login/v2`, {
          method: 'POST',
          headers: {
            ...buildHeaders(),
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: new URLSearchParams(params).toString(),
          signal: AbortSignal.timeout(10_000),
        });
        const txt = await resp.text();
        let json: Record<string, unknown>;
        try {
          json = JSON.parse(txt);
        } catch {
          return { ok: false as const, code: String(resp.status), msg: `HTTP ${resp.status}`, json: null };
        }
        const meta = (json.meta || {}) as Record<string, unknown>;
        const code = String(meta.code ?? json.code ?? resp.status);
        const msg = String(meta.message ?? json.msg ?? '');
        return { ok: code === '200', code, msg, json };
      };

      const knownAuthCodes = new Set(['200', '1011', '1013', '1014', '1015', '1100', '1101', '1226', '6002']);

      const doLoginAt = async (baseUrl: string, acct: string, redirectFlag: string, imgCode: string) => {
        const v6 = await postLoginV6(baseUrl, acct, redirectFlag, imgCode);
        if (v6 && (v6.ok || Boolean(v6.json && v6.json.loginSession) || knownAuthCodes.has(v6.code))) {
          return v6;
        }
        return postLoginV2(baseUrl, acct, imgCode);
      };

      const attemptWithRedirect = async (startBase: string, acct: string, imgCode: string) => {
        let base = startBase;
        let r = await doLoginAt(base, acct, '', imgCode);
        // Follow regional redirect (code 1100 or any loginArea.apiDomain) with redirect="1"
        if (!r.ok && r.json) {
          const area = (r.json.loginArea || {}) as Record<string, unknown>;
          const redirDomain = String(area.apiDomain || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
          if (redirDomain && OFFICIAL_HIK_HOST_RE.test(redirDomain)) {
            const nextBase = `https://${redirDomain}`;
            if (nextBase !== base) {
              base = nextBase;
              r = await doLoginAt(base, acct, '1', imgCode);
            }
          }
        }
        return { base, res: r };
      };

      const resolvedBase = resolveSafeHikConnectApiBase(serverRaw);
      if (!resolvedBase) {
        res.status(400).json({ ok: false, error: 'Недопустимый сервер Hik-Connect. Выберите регион из списка или официальный домен *.hik-connect.com.' });
        return;
      }

      // Build ordered account variants (exact first, then lowercase email if TV keyboard auto-capitalized)
      const accountVariants: string[] = [rawAccount];
      if (rawAccount.includes('@') && rawAccount.toLowerCase() !== rawAccount) {
        accountVariants.push(rawAccount.toLowerCase());
      } else if (/^\+\d[\d\s-]{6,}$/.test(rawAccount)) {
        const compact = rawAccount.replace(/[\s-]/g, '');
        if (compact !== rawAccount) accountVariants.push(compact);
        const noPlus = compact.replace(/^\+/, '');
        if (noPlus && !accountVariants.includes(noPlus)) accountVariants.push(noPlus);
      }

      // If user selected a regional endpoint (e.g. Singapore from DVR) and gets 1226,
      // also check the global dispatcher and adjacent regions (separate user DBs)
      const candidateBases: string[] = [resolvedBase];
      for (const fallbackBase of [
        HIKCONNECT_REGION_ENDPOINTS.auto,
        HIKCONNECT_REGION_ENDPOINTS.eu,
        HIKCONNECT_REGION_ENDPOINTS.sg,
        HIKCONNECT_REGION_ENDPOINTS.ru,
        HIKCONNECT_REGION_ENDPOINTS.us,
      ]) {
        if (!candidateBases.includes(fallbackBase)) {
          candidateBases.push(fallbackBase);
        }
      }

      let activeBase = resolvedBase;
      let activeAccount = rawAccount;
      let loginRes: { ok: boolean; code: string; msg: string; json: Record<string, unknown> | null } = {
        ok: false,
        code: '0',
        msg: 'Нет ответа',
        json: null,
      };
      const triedBases = new Set<string>();

      outerLoop: for (const tryBase of candidateBases) {
        if (triedBases.has(tryBase)) continue;
        triedBases.add(tryBase);
        for (let ai = 0; ai < accountVariants.length; ai++) {
          const acct = accountVariants[ai];
          try {
            const attempt = await attemptWithRedirect(tryBase, acct, imageCode);
            activeBase = attempt.base;
            activeAccount = acct;
            loginRes = attempt.res;
            triedBases.add(attempt.base);
            if (loginRes.ok) break outerLoop;
            // CAPTCHA or terminal binding means we found the right account & region — stop probing!
            if (loginRes.code === '1015' || loginRes.code === '1011' || loginRes.code === '1101' || loginRes.code === '6002') {
              break outerLoop;
            }
            // Only keep probing other account variants / regions on user-not-found (1226 / 1013 / 1014)
            if (loginRes.code !== '1226' && loginRes.code !== '1013' && loginRes.code !== '1014') {
              break outerLoop;
            }
          } catch {
            // Try next candidate region
          }
        }
      }

      // If CAPTCHA required (code 1015 / 1011 / 1101), fetch official CAPTCHA image for user to enter
      if (!loginRes.ok && (loginRes.code === '1015' || loginRes.code === '1011' || loginRes.code === '1101')) {
        let captchaImage = '';
        try {
          const capUrl = `${activeBase}/v3/captcha?account=${encodeURIComponent(activeAccount)}&featureCode=${encodeURIComponent(featureCode)}`;
          const capResp = await fetch(capUrl, {
            method: 'GET',
            headers: buildHeaders(),
            signal: AbortSignal.timeout(7_000),
          });
          const capBuf = Buffer.from(await capResp.arrayBuffer());
          if (capBuf.length > 64 && capBuf[0] !== 0x7b) {
            const ct = capResp.headers.get('content-type') || 'image/jpeg';
            captchaImage = `data:${ct.split(';')[0].trim()};base64,${capBuf.toString('base64')}`;
          }
        } catch {
          // ignore captcha download error
        }
        res.status(200).json({
          ok: false,
          code: loginRes.code,
          captchaRequired: true,
          captchaImage,
          apiDomain: activeBase.replace(/^https?:\/\//i, ''),
          error: mapHikConnectErrorMessage(loginRes.code, loginRes.msg),
        });
        return;
      }

      if (!loginRes.ok || !loginRes.json) {
        res.status(200).json({
          ok: false,
          code: loginRes.code,
          error: mapHikConnectErrorMessage(loginRes.code, loginRes.msg),
        });
        return;
      }

      const loginSession = (loginRes.json.loginSession || {}) as Record<string, unknown>;
      const loginArea = (loginRes.json.loginArea || {}) as Record<string, unknown>;
      const loginUser = (loginRes.json.loginUser || {}) as Record<string, unknown>;
      const sessionId = String(loginSession.sessionId || '').trim();
      const userId = String(loginUser.userId || '').trim();
      const apiDomainRaw = String(loginArea.apiDomain || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
      if (apiDomainRaw && OFFICIAL_HIK_HOST_RE.test(apiDomainRaw)) {
        activeBase = `https://${apiDomainRaw}`;
      }

      if (!sessionId) {
        res.status(200).json({
          ok: false,
          error: 'Hik-Connect не выдал sessionId (возможно, требуется подтверждение входа в мобильном приложении)',
        });
        return;
      }

      // Fetch user's devices via official Hik-Connect 7.x devices/pagelist (plus resources/pagelist fallback)
      const filterParam = 'TIME_PLAN,CONNECTION,SWITCH,STATUS,STATUS_EXT,WIFI,NODISTURB,P2P,KMS,HIDDNS';
      const fetchJsonGet = async (urlPath: string): Promise<Record<string, unknown>> => {
        try {
          const resp = await fetch(`${activeBase}${urlPath}`, {
            method: 'GET',
            headers: buildHeaders(sessionId, userId),
            signal: AbortSignal.timeout(10_000),
          });
          const txt = await resp.text();
          return JSON.parse(txt) as Record<string, unknown>;
        } catch {
          return {};
        }
      };

      const devPage = await fetchJsonGet(
        `/v3/userdevices/v1/devices/pagelist?groupId=-1&limit=50&offset=0&filter=${filterParam}`
      );
      const resPage =
        Array.isArray(devPage.deviceInfos) && (devPage.deviceInfos as unknown[]).length > 0
          ? {}
          : await fetchJsonGet(
              `/v3/userdevices/v1/resources/pagelist?groupId=-1&limit=50&offset=0&filter=${filterParam}`
            );

      const rawDevs = (
        Array.isArray(devPage.deviceInfos) && (devPage.deviceInfos as unknown[]).length > 0
          ? devPage.deviceInfos
          : Array.isArray(resPage.deviceInfos)
          ? resPage.deviceInfos
          : []
      ) as Array<Record<string, unknown>>;

      const connMap = (
        devPage.connectionInfos ||
        resPage.connectionInfos ||
        devPage.CONNECTION ||
        resPage.CONNECTION ||
        {}
      ) as Record<string, Record<string, unknown>>;
      const ddnsMap = (
        devPage.hiddnsInfos ||
        resPage.hiddnsInfos ||
        devPage.HIDDNS ||
        resPage.HIDDNS ||
        {}
      ) as Record<string, Record<string, unknown>>;
      const statusMap = (
        devPage.statusInfos ||
        resPage.statusInfos ||
        devPage.STATUS ||
        resPage.STATUS ||
        {}
      ) as Record<string, Record<string, unknown>>;
      const wifiMap = (
        devPage.wifiInfos ||
        resPage.wifiInfos ||
        {}
      ) as Record<string, Record<string, unknown>>;

      const devices = rawDevs.map((d) => {
        const serial = String(d.deviceSerial || d.fullSerial || '').trim().toUpperCase();
        const conn = connMap[serial] || {};
        const ddns = ddnsMap[serial] || {};
        const st = statusMap[serial] || {};
        const wifi = wifiMap[serial] || {};
        const onlineFlag =
          st.globalStatus !== undefined
            ? Number(st.globalStatus) === 1
            : Number(d.status) === 1;
        const isEnc =
          Number(d.isEncrypt) === 1 ||
          Number(st.isEncrypt) === 1 ||
          Boolean(st.optionals && typeof st.optionals === 'object' && Number((st.optionals as Record<string, unknown>).isEncrypt) === 1);
        const cleanIp = (v: unknown) => {
          const s = String(v || '').trim();
          return s && s !== '0.0.0.0' ? s : '';
        };
        return {
          deviceSerial: serial,
          name: String(d.name || d.deviceName || serial || 'Hikvision DVR').trim(),
          model: String(d.deviceType || d.model || 'Hikvision').trim(),
          status: onlineFlag ? 'online' : 'offline',
          localIp: cleanIp(conn.localIp) || cleanIp(wifi.address) || cleanIp(d.localIp),
          localHttpPort: Number(conn.localHttpPort || d.localHttpPort || 80) || 80,
          localRtspPort: Number(conn.localRtspPort || d.localRtspPort || 554) || 554,
          netIp: cleanIp(conn.netIp) || cleanIp(ddns.domainIp) || cleanIp(d.netIp),
          netHttpPort: Number(ddns.httpPort || conn.netHttpPort || 0) || 0,
          netRtspPort: Number(ddns.rtspPort || conn.netRtspPort || 0) || 0,
          ddnsDomain: String(ddns.domain || d.ddnsDomain || '').trim(),
          isEncrypted: isEnc,
          channelCount: Number(d.channelNumber || d.cameraNum || 0) || 0,
        };
      });

      // Fetch real camera list per device via /v3/userdevices/v1/cameras/info?deviceSerial=...
      const cameras: Array<{ deviceSerial: string; channelNo: number; name: string; coverUrl: string }> = [];
      const seenCamKey = new Set<string>();
      const pushCam = (ser: string, chNo: number, name: string, coverUrl: string) => {
        if (!ser) return;
        const ch = Math.max(1, chNo || 1);
        const k = `${ser}:${ch}`;
        if (seenCamKey.has(k)) return;
        seenCamKey.add(k);
        cameras.push({
          deviceSerial: ser,
          channelNo: ch,
          name: name || `Канал ${String(ch).padStart(2, '0')}`,
          coverUrl: /^https?:\/\//i.test(coverUrl) ? coverUrl : '',
        });
      };

      const isVisibleCam = (c: Record<string, unknown> | null | undefined): boolean => {
        if (!c || typeof c !== 'object') return false;
        if (c.isShow === 0 || c.isShow === false || c.isShown === 0 || c.isShown === false) return false;
        if (c.isZeroChannel === 1 || c.channelType === 2) return false;
        const ch = Number(c.channelNo || c.cameraNo || 0);
        if (!Number.isFinite(ch) || ch <= 0) return false;
        return true;
      };

      const isActiveCam = (c: Record<string, unknown> | null | undefined): boolean => {
        if (!isVisibleCam(c) || !c) return false;
        if (c.enable === 0 || c.enable === false) return false;
        if (c.status === 0 || c.status === '0' || c.cameraStatus === 0 || c.cameraStatus === '0') return false;
        if (c.onlineStatus === 0 || c.onlineStatus === '0') return false;
        const dci = c.deviceChannelInfo as Record<string, unknown> | undefined;
        if (dci && typeof dci === 'object') {
          if (dci.signalStatus === 0 || dci.signalStatus === '0') return false;
          if (dci.online === 0 || dci.online === false || dci.enable === 0 || dci.enable === false) return false;
        }
        return true;
      };

      for (const dev of devices) {
        if (!dev.deviceSerial) continue;
        const camInfoJson = await fetchJsonGet(
          `/v3/userdevices/v1/cameras/info?deviceSerial=${encodeURIComponent(dev.deviceSerial)}`
        );
        const infoList = Array.isArray(camInfoJson.cameraInfos)
          ? (camInfoJson.cameraInfos as Array<Record<string, unknown>>)
          : [];
        const activeList = infoList.filter(isActiveCam);
        const chosenList = activeList.length > 0 ? activeList : infoList.filter(isVisibleCam);
        chosenList.sort((a, b) => (Number(a.channelNo || a.cameraNo || 1) || 1) - (Number(b.channelNo || b.cameraNo || 1) || 1));
        for (const c of chosenList) {
          const chNo = Number(c.channelNo || c.cameraNo || 1) || 1;
          pushCam(
            String(c.deviceSerial || dev.deviceSerial).trim().toUpperCase(),
            chNo,
            String(c.cameraName || c.name || `${dev.name} · Канал ${String(chNo).padStart(2, '0')}`).trim(),
            String(c.cameraCover || c.picUrl || '').trim()
          );
        }
      }

      // Merge any cameras returned directly on pagelist (only when cameras/info didn't already populate that device)
      const fallbackRawCams = (
        Array.isArray(resPage.cameraInfos)
          ? resPage.cameraInfos
          : Array.isArray(devPage.cameraInfos)
          ? devPage.cameraInfos
          : []
      ) as Array<Record<string, unknown>>;
      const activeFallback = fallbackRawCams.filter(isActiveCam);
      const chosenFallback = activeFallback.length > 0 ? activeFallback : fallbackRawCams.filter(isVisibleCam);
      for (const c of chosenFallback) {
        const ser = String(c.deviceSerial || '').trim().toUpperCase();
        if (cameras.some((existing) => existing.deviceSerial === ser)) continue;
        const chNo = Number(c.channelNo || c.cameraNo || 1) || 1;
        pushCam(
          ser,
          chNo,
          String(c.cameraName || c.name || `Канал ${String(chNo).padStart(2, '0')}`).trim(),
          String(c.cameraCover || '').trim()
        );
      }

      // If a device was found in deviceInfos but cameras/info returned 0 rows, expose its channels so user never gets 0!
      for (const dev of devices) {
        if (!dev.deviceSerial) continue;
        const hasAnyForDev = cameras.some((c) => c.deviceSerial === dev.deviceSerial);
        if (!hasAnyForDev) {
          const fallbackCnt = Math.max(1, Math.min(16, dev.channelCount || 4));
          for (let ch = 1; ch <= fallbackCnt; ch++) {
            pushCam(dev.deviceSerial, ch, `${dev.name} · Канал ${String(ch).padStart(2, '0')}`, '');
          }
        }
      }

      res.json({
        ok: true,
        sessionId,
        userId,
        apiDomain: activeBase.replace(/^https?:\/\//i, ''),
        devices,
        cameras,
      });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: `Не удалось подключиться к облаку Hik-Connect: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  });

  // Hik-Connect Cloud Snapshot via official PUT /v3/devices/security/capture (+ optional AES-128-CBC hikencode decryption)
  app.post('/api/lampa/cloud/hikconnect/snapshot', requireLampaAuth, async (req, res) => {
    try {
      const body = (req.body || {}) as Record<string, unknown>;
      const sessionId = String(body.sessionId || '').trim();
      const deviceSerial = String(body.deviceSerial || '').trim().toUpperCase();
      const channelNo = Math.max(1, Math.min(64, Number(body.channelNo) || 1));
      const isEncrypted = Boolean(body.isEncrypted);
      const verificationCode = String(body.verificationCode || '').trim();
      const apiDomainRaw = String(body.apiDomain || 'api.hik-connect.com')
        .trim()
        .replace(/^https?:\/\//i, '')
        .replace(/\/.*$/, '');

      if (!sessionId || !SERIAL_RE.test(deviceSerial) || !OFFICIAL_HIK_HOST_RE.test(apiDomainRaw)) {
        res.status(400).json({ ok: false, error: 'Некорректные параметры облачного снимка Hik-Connect' });
        return;
      }

      const featureCode = crypto
        .createHash('md5')
        .update(`vektor-lampa-snap-${deviceSerial}`)
        .digest('hex')
        .toLowerCase();

      const baseHdrs: Record<string, string> = {
        ...HIKCONNECT_APP_HEADERS,
        featureCode,
      };

      const capUrl = `https://${apiDomainRaw}/v3/devices/security/capture?deviceSerial=${encodeURIComponent(deviceSerial)}&channelNo=${channelNo}&isEncrypted=${isEncrypted ? 1 : 0}`;
      const capResp = await fetch(capUrl, {
        method: 'PUT',
        headers: {
          ...baseHdrs,
          sessionId,
        },
        signal: AbortSignal.timeout(9_000),
      });
      const capTxt = await capResp.text();
      let capJson: Record<string, unknown> = {};
      try {
        capJson = JSON.parse(capTxt);
      } catch {
        capJson = {};
      }
      const meta = (capJson.meta || {}) as Record<string, unknown>;
      const capInfo = (capJson.captureInfo && typeof capJson.captureInfo === 'object' ? capJson.captureInfo : {}) as Record<string, unknown>;
      const dataObj = (capJson.data && typeof capJson.data === 'object' ? capJson.data : {}) as Record<string, unknown>;
      const picUrl = String(capInfo.picUrl || dataObj.picUrl || capJson.picUrl || '').trim();

      if (String(meta.code ?? capJson.code ?? '') === '200' && /^https?:\/\//i.test(picUrl)) {
        // Download image on server (without leaking sessionId) so TV avoids CORS and supports encrypted streams
        try {
          const picParsed = new URL(picUrl);
          const picHost = picParsed.hostname.toLowerCase();
          const isUnsafePicHost =
            !picHost ||
            picHost === 'localhost' ||
            picHost.endsWith('.local') ||
            isPrivateLanIpv4(picHost) ||
            /^127\.|^169\.254\.|^0\.|^\[?::1\]?$|^\[?fe80:/i.test(picHost);
          if ((picParsed.protocol === 'https:' || picParsed.protocol === 'http:') && !isUnsafePicHost) {
            const imgResp = await fetch(picUrl, {
              method: 'GET',
              headers: baseHdrs,
              signal: AbortSignal.timeout(8_000),
            });
            if (imgResp.ok) {
              const rawBuf = Buffer.from(await imgResp.arrayBuffer());
              const isHikEnc = rawBuf.length > 48 && rawBuf.subarray(0, 9).toString('ascii') === 'hikencode';
              if (isHikEnc) {
                const dec = decryptHikConnectImage(rawBuf, verificationCode);
                if (!dec) {
                  res.status(200).json({
                    ok: false,
                    error: verificationCode
                      ? 'Не удалось расшифровать снимок — проверьте 6-значный код подтверждения DVR'
                      : 'Поток зашифрован — укажите 6-значный код подтверждения (Verification Code) с наклейки DVR',
                  });
                  return;
                }
                res.json({ ok: true, imageDataUrl: `data:image/jpeg;base64,${dec.toString('base64')}` });
                return;
              }
              if (rawBuf.length > 64 && rawBuf[0] === 0xff && rawBuf[1] === 0xd8) {
                res.json({ ok: true, imageDataUrl: `data:image/jpeg;base64,${rawBuf.toString('base64')}`, picUrl });
                return;
              }
            }
          }
        } catch {
          // fall back to returning picUrl directly
        }
        res.json({ ok: true, picUrl });
        return;
      }

      res.status(200).json({
        ok: false,
        code: String(meta.code ?? capJson.code ?? capResp.status),
        error: mapHikConnectErrorMessage(
          String(meta.code ?? capJson.code ?? capResp.status),
          String(meta.message ?? capJson.msg ?? '')
        ),
      });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: `Ошибка облачного снимка Hik-Connect: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  });

  // Hik-Connect Cloud Archive Search via official Cloud ISAPI passthrough (/api/device/isapi)
  app.post('/api/lampa/cloud/hikconnect/recordings', requireLampaAuth, async (req, res) => {
    try {
      const body = (req.body || {}) as Record<string, unknown>;
      const sessionId = String(body.sessionId || '').trim();
      const userId = String(body.userId || '').trim();
      const deviceSerial = String(body.deviceSerial || '').trim().toUpperCase();
      const channelNo = Math.max(1, Math.min(64, Number(body.channelNo) || 1));
      const dateStr =
        typeof body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date)
          ? body.date
          : new Date().toISOString().slice(0, 10);
      const tzOffsetMin =
        body.tzOffsetMinutes !== undefined && Number.isFinite(Number(body.tzOffsetMinutes))
          ? Number(body.tzOffsetMinutes)
          : new Date().getTimezoneOffset();
      const startH =
        body.startHour !== undefined && Number.isFinite(Number(body.startHour))
          ? Math.max(0, Math.min(23, Math.floor(Number(body.startHour))))
          : 0;
      const endH =
        body.endHour !== undefined && Number.isFinite(Number(body.endHour))
          ? Math.max(startH + 1, Math.min(24, Math.floor(Number(body.endHour))))
          : 24;
      const apiDomainRaw = String(body.apiDomain || 'api.hik-connect.com')
        .trim()
        .replace(/^https?:\/\//i, '')
        .replace(/\/.*$/, '');

      if (!sessionId || !SERIAL_RE.test(deviceSerial) || !OFFICIAL_HIK_HOST_RE.test(apiDomainRaw)) {
        res.status(400).json({ ok: false, items: [], error: 'Некорректные параметры облачного архива Hik-Connect' });
        return;
      }

      const [yr, mo, dy] = dateStr.split('-').map(Number);
      const dayStartMs = Date.UTC(yr, mo - 1, dy, 0, 0, 0) + tzOffsetMin * 60_000;
      const startUtcMs = Date.UTC(yr, mo - 1, dy, startH, 0, 0) + tzOffsetMin * 60_000;
      const endUtcMs =
        (endH >= 24 ? Date.UTC(yr, mo - 1, dy, 23, 59, 59) : Date.UTC(yr, mo - 1, dy, endH, 0, 0) - 1000) +
        tzOffsetMin * 60_000;
      const startIso = new Date(startUtcMs).toISOString().replace(/\.\d{3}Z$/, 'Z');
      const endIso = new Date(endUtcMs).toISOString().replace(/\.\d{3}Z$/, 'Z');

      const featureCode = crypto
        .createHash('md5')
        .update(`vektor-lampa-arch-${deviceSerial}`)
        .digest('hex')
        .toLowerCase();

      const hdrs: Record<string, string> = {
        ...HIKCONNECT_APP_HEADERS,
        'Content-Type': 'application/x-www-form-urlencoded',
        featureCode,
        sessionId,
      };
      if (userId) hdrs.userId = userId;

      const trackId = `${channelNo}01`;
      const items: Array<Record<string, unknown>> = [];
      let totalMatches = 0;
      let position = 0;
      const pageSize = 50;

      for (let page = 0; page < 8; page++) {
        const xmlBody =
          `<?xml version="1.0" encoding="utf-8"?>` +
          `<CMSearchDescription version="2.0" xmlns="http://www.isapi.org/ver20/XMLSchema">` +
          `<searchID>${crypto.randomUUID().toUpperCase()}</searchID>` +
          `<trackList><trackID>${trackId}</trackID></trackList>` +
          `<timeSpanList><timeSpan><startTime>${startIso}</startTime><endTime>${endIso}</endTime></timeSpan></timeSpanList>` +
          `<maxResults>${pageSize}</maxResults>` +
          `<searchResultPostion>${position}</searchResultPostion>` +
          `<metadataList><metadataDescriptor>//recordType.meta.std-cgi.com</metadataDescriptor></metadataList>` +
          `</CMSearchDescription>`;

        const form = new URLSearchParams({
          subSerial: deviceSerial,
          cmdId: '19713',
          transmissionData: `POST /ISAPI/ContentMgmt/search\r\n${xmlBody}`,
        });

        const resp = await fetch(`https://${apiDomainRaw}/api/device/isapi`, {
          method: 'POST',
          headers: hdrs,
          body: form.toString(),
          signal: AbortSignal.timeout(12_000),
        });
        const txt = await resp.text();
        let json: Record<string, unknown> = {};
        try {
          json = JSON.parse(txt);
        } catch {
          json = {};
        }
        const okCode = String(json.resultCode ?? (json.meta as Record<string, unknown> | undefined)?.code ?? '');
        const rawXml = typeof json.data === 'string' ? json.data : '';
        if ((okCode !== '0' && okCode !== '200') || !rawXml) {
          if (items.length > 0) break;
          res.status(200).json({
            ok: false,
            items: [],
            error: 'Регистратор не ответил на облачный ISAPI-поиск архива (проверьте что DVR в сети в Hik-Connect).',
          });
          return;
        }

        const totM = rawXml.match(/<totalMatches[^>]*>(\d+)<\/totalMatches>/i);
        if (totM) totalMatches = Math.max(totalMatches, Number(totM[1]) || 0);
        const stStr = (rawXml.match(/<responseStatusStrg[^>]*>([^<]+)<\/responseStatusStrg>/i)?.[1] || '').toUpperCase();

        const blocks = rawXml.match(/<searchMatchItem\b[\s\S]*?<\/searchMatchItem>/gi) || [];
        for (const blk of blocks) {
          const st = blk.match(/<startTime[^>]*>([^<]+)<\/startTime>/i)?.[1] || '';
          const et = blk.match(/<endTime[^>]*>([^<]+)<\/endTime>/i)?.[1] || '';
          const uri = (blk.match(/<playbackURI[^>]*>([^<]+)<\/playbackURI>/i)?.[1] || '').replace(/&amp;/g, '&');
          if (!st || !et || !uri) continue;
          const sMs = Date.parse(st);
          const eMs = Date.parse(et);
          if (!Number.isFinite(sMs) || !Number.isFinite(eMs)) continue;
          const sizeM = uri.match(/[?&]size=(\d+)/i)?.[1];
          const metaStr = blk.match(/<metadataDescriptor[^>]*>([^<]+)<\/metadataDescriptor>/i)?.[1] || blk;
          const recordType = /alarm|pir|intrusion|linedetection/i.test(metaStr)
            ? 'alarm'
            : /motion|vmd|smart|event/i.test(metaStr)
            ? 'motion'
            : 'continuous';
          items.push({
            id: `hc-arch-${channelNo}-${sMs}-${items.length}`,
            trackId,
            channelNumber: channelNo,
            startTime: new Date(sMs).toISOString(),
            endTime: new Date(eMs).toISOString(),
            startMinute: Math.max(0, Math.min(1439, Math.floor((sMs - dayStartMs) / 60_000))),
            endMinute: Math.max(1, Math.min(1440, Math.ceil((eMs - dayStartMs) / 60_000))),
            durationSec: Math.max(1, Math.round((eMs - sMs) / 1000)),
            sizeBytes: sizeM ? Number(sizeM) : 0,
            recordType,
            playbackUri: uri,
          });
        }
        position += blocks.length;
        if (blocks.length === 0 || stStr === 'OK' || stStr === 'NO MATCHES' || (stStr !== 'MORE' && blocks.length < pageSize)) {
          break;
        }
      }

      res.json({
        ok: true,
        items,
        totalMatches: Math.max(totalMatches, items.length),
        trackIdUsed: trackId,
      });
    } catch (err) {
      res.status(502).json({
        ok: false,
        items: [],
        error: `Ошибка облачного архива Hik-Connect: ${err instanceof Error ? err.message : String(err)}`,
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

  const shutdown = () => {
    clearInterval(pruneTimer);
    deviceTokens.clear();
    hlsManager.shutdown();
  };

  return { shutdown };
}
