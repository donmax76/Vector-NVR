import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import {
  diagnoseTargetDevice,
  discoverRealNetworkDevices,
  findDeviceIpByMacViaSadp,
  getLocalInterfaces,
  isPrivateLanIp,
  probeCameraConnection,
  runHikvisionSadpDiscovery,
} from './scanner.ts';
import {
  clearHostAuthCaches,
  disableHikvisionStreamEncryption,
  maskCredentialsInText,
  probeHikvisionIsapi,
  releaseHostWebSessions,
  switchHikvisionSubStreamsToH264,
} from './digestAuth.ts';
import {
  applySecurityHeaders,
  hasControlChars,
  isAllowedFfmpegBinaryPath,
  isExistingAllowedFfmpegFile,
  isValidRasterImageDataUrl,
  requireLocalLanAccess,
} from './security.ts';
import { nvrStore, SNAPSHOTS_DIR } from './store.ts';
import { NvrArchiveRecorder } from './archiveRecorder.ts';
import { NvrStreamHub } from './streamHub.ts';
import { registerLampaRoutes } from './lampaRoutes.ts';
import { LOG_FILE_PATH, nvrLog, type LogLevel, type LogSource } from './logger.ts';
import { buildChannelRtspUrl, buildRtspUrl, getBrandProfile } from '../src/data/rtspProfiles.ts';
import type { Camera, RecordingMode, ScheduleCellState, ScheduleMatrix, ScreenWorkspace, StreamTransportMode } from '../src/types/nvr.ts';

function readAppVersion(): string {
  if (process.env.VEKTOR_APP_VERSION) {
    return process.env.VEKTOR_APP_VERSION;
  }
  const candidates = [
    path.resolve(process.cwd(), 'package.json'),
    path.resolve(process.cwd(), '..', 'package.json'),
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        const pkg = JSON.parse(fs.readFileSync(p, 'utf8')) as { version?: string };
        if (pkg.version) return pkg.version;
      }
    } catch {
      // ignore
    }
  }
  return '1.0.0';
}

export const APP_VERSION = readAppVersion();

export function resolveFfmpegBinary(): { bin: string; available: boolean; bundled: boolean } {
  const envBin = process.env.VEKTOR_FFMPEG_PATH;
  if (envBin && isExistingAllowedFfmpegFile(envBin)) {
    return { bin: envBin, available: true, bundled: true };
  }

  const configuredPath = nvrStore.getPublicState().settings.ffmpegPath;
  if (configuredPath && isExistingAllowedFfmpegFile(configuredPath)) {
    return { bin: configuredPath, available: true, bundled: false };
  }

  try {
    const res = spawnSync('ffmpeg', ['-version'], {
      stdio: 'ignore',
      timeout: 1500,
      shell: false,
      windowsHide: true,
    });
    if (res.status === 0) {
      return { bin: 'ffmpeg', available: true, bundled: false };
    }
  } catch {
    // ignore
  }

  return { bin: 'ffmpeg', available: false, bundled: false };
}

let cachedFfmpegVersion: string | null = null;
function getFfmpegVersionLine(bin: string, available: boolean): string {
  if (!available) return 'FFmpeg не найден';
  if (cachedFfmpegVersion) return cachedFfmpegVersion;
  try {
    const res = spawnSync(bin, ['-version'], {
      encoding: 'utf8',
      timeout: 5000,
      shell: false,
      windowsHide: true,
    });
    const first = (res.stdout || res.stderr || '').split(/\r?\n/)[0]?.trim();
    cachedFfmpegVersion = first || 'unknown';
    return cachedFfmpegVersion;
  } catch (err) {
    return `error: ${String(err)}`;
  }
}

function isSafeStreamUrl(raw: string): boolean {
  if (!raw || hasControlChars(raw)) return false;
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

function normalizeTransport(val: unknown): StreamTransportMode {
  if (val === 'rtsp_tcp' || val === 'rtsp_udp' || val === 'isapi_http') return val;
  return 'auto';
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
  macAddress?: string;
  customUrlTemplate?: string;
  streamTransport?: StreamTransportMode;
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
      macAddress: input.macAddress,
      brandId: profile.id,
      brandLabel: input.brandLabel || profile.name.split(' /')[0],
      model: input.model || `DVR/NVR (${count} кан.)`,
      connectionType: input.connectionType,
      username: input.username,
      hasPassword: input.password.length > 0,
      rtspMainUrl: maskedMain,
      rtspSubUrl: maskedSub,
      // Use Main H.264 stream (101-801) by default: native 0% CPU copy, consistent 960x1080/1080p 25 FPS across all 8 channels
      streamQuality: 'main',
      streamTransport: input.streamTransport || 'auto',
      status: 'online',
      resolution: '1920×1080',
      fps: 25,
      bitrateKbps: 2048,
      codec: 'H.265',
      recordingMode: 'off',
      isRecording: false,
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

function streamMp4WithRange(
  req: express.Request,
  res: express.Response,
  fullPath: string,
  downloadFilename?: string
) {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(fullPath);
  } catch {
    res.status(404).json({ error: 'Видеофайл не найден на диске' });
    return;
  }

  const fileSize = stat.size;
  if (fileSize <= 0) {
    res.status(404).json({ error: 'Видеофайл пуст или повреждён' });
    return;
  }

  if (downloadFilename) {
    const safeName = downloadFilename.replace(/[^a-zA-Z0-9._-]/g, '_');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
  }
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', 'video/mp4');
  res.setHeader('Cache-Control', 'no-cache');

  const pipeFileStream = (opts?: { start: number; end: number }) => {
    const stream = opts ? fs.createReadStream(fullPath, opts) : fs.createReadStream(fullPath);
    stream.on('error', () => {
      if (!res.headersSent) {
        res.status(500).end();
      } else {
        res.end();
      }
    });
    res.on('close', () => {
      stream.destroy();
    });
    stream.pipe(res);
  };

  const rangeHeader = req.headers.range;
  if (rangeHeader && /^bytes=\d*-\d*$/.test(rangeHeader)) {
    const [startStr, endStr] = rangeHeader.replace(/^bytes=/, '').split('-');
    let start: number;
    let end: number;
    if (!startStr && endStr) {
      // RFC 7233 suffix-byte-range-spec: bytes=-500 (last 500 bytes)
      const suffixLen = parseInt(endStr, 10);
      if (Number.isNaN(suffixLen) || suffixLen <= 0) {
        res.status(416).setHeader('Content-Range', `bytes */${fileSize}`).end();
        return;
      }
      start = Math.max(0, fileSize - suffixLen);
      end = fileSize - 1;
    } else {
      start = startStr ? parseInt(startStr, 10) : 0;
      end = endStr ? Math.min(parseInt(endStr, 10), fileSize - 1) : fileSize - 1;
    }
    if (Number.isNaN(start) || Number.isNaN(end) || start < 0 || start > end || start >= fileSize) {
      res.status(416).setHeader('Content-Range', `bytes */${fileSize}`).end();
      return;
    }
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${fileSize}`,
      'Content-Length': end - start + 1,
      'Content-Type': 'video/mp4',
      'Accept-Ranges': 'bytes',
    });
    pipeFileStream({ start, end });
    return;
  }

  res.writeHead(200, {
    'Content-Length': fileSize,
    'Content-Type': 'video/mp4',
    'Accept-Ranges': 'bytes',
  });
  pipeFileStream();
}

export function registerNvrApi(app: express.Express): NvrStreamHub {
  const archiveRecorder = new NvrArchiveRecorder(resolveFfmpegBinary);
  const streamHub = new NvrStreamHub(resolveFfmpegBinary, archiveRecorder);
  let activeMjpegStreams = 0;
  const MAX_CONCURRENT_MJPEG = 8;

  app.disable('x-powered-by');
  app.use(applySecurityHeaders);
  app.use(express.json({ limit: '8mb' }));

  // Protect ALL administrative /api/* endpoints against remote reverse-proxy/tunnel access
  // (e.g. Cloudflare Tunnel used for Lampa TV). Lampa routes (/api/lampa/*) enforce their own
  // fail-closed key + HMAC auth; /api/health remains lightweight.
  const allowProxyAdmin =
    process.env.VEKTOR_ALLOW_PROXY_ADMIN === '1' || Boolean(process.env.K_SERVICE);
  if (!allowProxyAdmin) {
    app.use('/api', (req, res, next) => {
      if (req.path === '/health' || req.path === '/lampa' || req.path.startsWith('/lampa/')) {
        next();
        return;
      }
      requireLocalLanAccess(req, res, next);
    });
  }

  // Start background recording workers shortly after boot for enabled cameras
  const bootRecTimer = setTimeout(() => {
    streamHub.syncRecordingWorkers();
  }, 1200);
  if (bootRecTimer.unref) bootRecTimer.unref();

  const startupFf = resolveFfmpegBinary();
  const startupFfVer = getFfmpegVersionLine(startupFf.bin, startupFf.available);
  nvrLog.info(
    'SERVER',
    `Vektor NVR v${APP_VERSION} запущен (${process.platform}, Node ${process.version}, Electron=${Boolean(
      process.versions.electron || process.env.VEKTOR_ELECTRON === '1'
    )})`,
    {
      detail: `FFmpeg: ${startupFf.bin} (available=${startupFf.available}, bundled=${startupFf.bundled}) | ${startupFfVer} | cameras=${
        nvrStore.getPublicState().cameras.length
      }`,
    }
  );

  app.get('/api/health', (_req, res) => {
    const ff = resolveFfmpegBinary();
    res.json({
      ok: true,
      version: APP_VERSION,
      ffmpegAvailable: ff.available,
      ffmpegBundled: ff.bundled,
    });
  });

  app.get('/api/bootstrap', (_req, res) => {
    const state = nvrStore.getPublicState();
    const ff = resolveFfmpegBinary();
    res.json({
      ...state,
      archiveStats: archiveRecorder.getStorageStats(),
      interfaces: getLocalInterfaces(),
      runtime: {
        version: APP_VERSION,
        platform: process.platform,
        ffmpegAvailable: ff.available,
        ffmpegBundled: ff.bundled,
        nodeVersion: process.version,
        isElectron: Boolean(process.versions.electron || process.env.VEKTOR_ELECTRON === '1'),
      },
    });
  });

  app.get('/api/network/interfaces', (_req, res) => {
    res.json({ interfaces: getLocalInterfaces() });
  });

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

  app.post('/api/network/diagnose', async (req, res) => {
    try {
      const ip = String(req.body?.ip || '').trim();
      if (!ip) {
        res.status(400).json({ error: 'Укажите IP-адрес для диагностики.' });
        return;
      }
      const ff = resolveFfmpegBinary();
      const report = await diagnoseTargetDevice({
        ip,
        port: Number(req.body?.port || 554),
        httpPort: Number(req.body?.httpPort || 80),
        username: String(req.body?.username || 'admin'),
        password: String(req.body?.password || ''),
        brandId: typeof req.body?.brandId === 'string' ? req.body.brandId : undefined,
        ffmpegBin: ff.bin,
        ffmpegAvailable: ff.available,
      });
      res.json(report);
    } catch (err) {
      res.status(500).json({ error: 'Ошибка диагностики устройства', details: String(err) });
    }
  });

  // 1-click diagnostics for an already-connected camera/DVR using its stored server-side password
  app.post('/api/cameras/:id/diagnose', async (req, res) => {
    try {
      const cam = nvrStore.getCameraById(req.params.id);
      if (!cam) {
        res.status(404).json({ error: 'Камера или регистратор не найдены.' });
        return;
      }
      const password = nvrStore.getCameraPassword(cam.id) || '';
      const ff = resolveFfmpegBinary();
      const report = await diagnoseTargetDevice({
        ip: cam.ip,
        port: cam.port || 554,
        httpPort: cam.httpPort || 80,
        username: cam.username || 'admin',
        password,
        brandId: cam.brandId,
        ffmpegBin: ff.bin,
        ffmpegAvailable: ff.available,
      });

      // Automatically remember discovered MAC address on all channels of this DVR for MAC->IP auto-healing
      if (report.detectedMac) {
        const sameHost = nvrStore.getPublicState().cameras.filter((c) => c.ip === cam.ip);
        for (const chCam of sameHost) {
          if (chCam.macAddress !== report.detectedMac) {
            nvrStore.updateCamera(chCam.id, { macAddress: report.detectedMac });
          }
        }
      }

      nvrLog.log(
        report.ffmpegFrameOk ? 'INFO' : 'WARN',
        'DIAG',
        `Диагностика ${cam.ip}: ${report.detectedModel} (${report.detectedChannels} кан.), RTSP OK=${report.ffmpegFrameOk}, транспорт=${report.recommendedTransport}`,
        {
          camera: cam.name,
          detail: [
            report.sdpSummary ? `SDP: ${report.sdpSummary}` : '',
            report.rawFfmpegError ? `FFmpeg: ${report.rawFfmpegError}` : '',
            report.summary,
          ]
            .filter(Boolean)
            .join(' | '),
        }
      );

      res.json(report);
    } catch (err) {
      nvrLog.error('DIAG', `Ошибка диагностики камеры ${req.params.id}: ${String(err)}`);
      res.status(500).json({ error: 'Ошибка диагностики камеры', details: String(err) });
    }
  });

  // 1-click verify & update IP / username / password across ALL channels of the same DVR/host
  app.post('/api/cameras/:id/dvr/update-access', async (req, res) => {
    try {
      const cam = nvrStore.getCameraById(req.params.id);
      if (!cam) {
        res.status(404).json({ ok: false, error: 'Камера или регистратор не найдены.' });
        return;
      }

      const newIp = String(req.body?.ip || cam.ip).trim();
      if (!isPrivateLanIp(newIp)) {
        res.status(400).json({
          ok: false,
          error: 'Укажите корректный локальный IPv4-адрес (192.168.x.x, 10.x.x.x или 172.16-31.x.x).',
        });
        return;
      }

      const newPort = Number(req.body?.port) || cam.port || 554;
      const newHttpPort = Number(req.body?.httpPort) || cam.httpPort || 80;
      const newUser = String(req.body?.username || cam.username || 'admin').trim();
      const suppliedPassword = typeof req.body?.password === 'string' ? req.body.password : '';
      const effectivePassword =
        suppliedPassword.length > 0 ? suppliedPassword : nvrStore.getCameraPassword(cam.id) || '';
      const verifyFirst = req.body?.verifyFirst !== false;

      clearHostAuthCaches(cam.ip);
      clearHostAuthCaches(newIp);
      streamHub.clearHostLock(cam.ip);
      streamHub.clearHostLock(newIp);

      let authMethod: string | undefined;
      let detectedModel: string | undefined;
      let detectedMac: string | undefined =
        typeof req.body?.macAddress === 'string' && req.body.macAddress.trim()
          ? req.body.macAddress.trim().toLowerCase()
          : cam.macAddress;

      if (verifyFirst) {
        const isapi = await probeHikvisionIsapi(newIp, newHttpPort, newUser, effectivePassword);
        await releaseHostWebSessions(newIp).catch(() => {});
        if (isapi.ok) {
          authMethod = isapi.authUsed;
          detectedModel = isapi.model;
          if (isapi.macAddress) detectedMac = isapi.macAddress.replace(/-/g, ':').toLowerCase();
        } else if (isapi.authFailed || isapi.lockStatus === 'lock') {
          res.json({
            ok: false,
            authFailed: true,
            lockStatus: isapi.lockStatus,
            unlockTimeSec: isapi.unlockTimeSec,
            retryLoginTime: isapi.retryLoginTime,
            error: isapi.error || 'Регистратор отклонил логин/пароль (401 Unauthorized).',
          });
          return;
        }
      }

      const oldIp = cam.ip;
      const allCams = nvrStore.getPublicState().cameras;
      const targets = allCams.filter(
        (c) =>
          c.ip === oldIp ||
          (cam.macAddress && c.macAddress && c.macAddress.toLowerCase() === cam.macAddress.toLowerCase())
      );

      for (const target of targets) {
        const profile = getBrandProfile(target.brandId);
        let maskedMain: string;
        let maskedSub: string;
        let secretMain: string;
        let secretSub: string;

        if (target.deviceKind === 'dvr' && target.channelNumber) {
          maskedMain = buildChannelRtspUrl({
            ip: newIp,
            port: newPort,
            brandId: profile.id,
            channelNumber: target.channelNumber,
            streamType: 'main',
            username: newUser,
            password: effectivePassword,
            maskPassword: true,
          });
          maskedSub = buildChannelRtspUrl({
            ip: newIp,
            port: newPort,
            brandId: profile.id,
            channelNumber: target.channelNumber,
            streamType: 'sub',
            username: newUser,
            password: effectivePassword,
            maskPassword: true,
          });
          secretMain = buildChannelRtspUrl({
            ip: newIp,
            port: newPort,
            brandId: profile.id,
            channelNumber: target.channelNumber,
            streamType: 'main',
            username: newUser,
            password: effectivePassword,
            maskPassword: false,
          });
          secretSub = buildChannelRtspUrl({
            ip: newIp,
            port: newPort,
            brandId: profile.id,
            channelNumber: target.channelNumber,
            streamType: 'sub',
            username: newUser,
            password: effectivePassword,
            maskPassword: false,
          });
        } else {
          maskedMain = buildRtspUrl(newIp, newPort, profile.mainStreamPath, newUser, effectivePassword, true);
          maskedSub = buildRtspUrl(newIp, newPort, profile.subStreamPath, newUser, effectivePassword, true);
          secretMain = buildRtspUrl(newIp, newPort, profile.mainStreamPath, newUser, effectivePassword, false);
          secretSub = buildRtspUrl(newIp, newPort, profile.subStreamPath, newUser, effectivePassword, false);
        }

        nvrStore.updateCamera(
          target.id,
          {
            ip: newIp,
            port: newPort,
            httpPort: newHttpPort,
            parentDeviceIp: target.parentDeviceIp ? newIp : undefined,
            location: target.location.replace(oldIp, newIp),
            username: newUser,
            hasPassword: effectivePassword.length > 0,
            macAddress: detectedMac || target.macAddress,
            model: detectedModel || target.model,
            rtspMainUrl: maskedMain,
            rtspSubUrl: maskedSub,
          },
          effectivePassword,
          { main: secretMain, sub: secretSub }
        );
      }

      streamHub.retryAllRtsp();
      res.json({
        ok: true,
        updatedCount: targets.length,
        ip: newIp,
        authMethod,
        model: detectedModel,
        detectedMac,
        message:
          authMethod === 'websession'
            ? `Вход подтверждён через WebSession Cookie (как в браузере)! Обновлено каналов: ${targets.length}.`
            : authMethod
            ? `Вход подтверждён (${authMethod.toUpperCase()})! Обновлено каналов: ${targets.length}.`
            : `Реквизиты обновлены для ${targets.length} кан. (${newIp}), потоки перезапущены.`,
        cameras: nvrStore.getPublicState().cameras,
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: `Ошибка обновления доступа DVR: ${String(err)}` });
    }
  });

  // 1-click SADP MAC -> IP recovery (finds DVR on LAN even if router DHCP changed its IP)
  app.post('/api/cameras/:id/dvr/heal-ip', async (req, res) => {
    try {
      const cam = nvrStore.getCameraById(req.params.id);
      if (!cam) {
        res.status(404).json({ ok: false, error: 'Камера или регистратор не найдены.' });
        return;
      }

      const targetMac =
        (typeof req.body?.macAddress === 'string' && req.body.macAddress.trim()) || cam.macAddress;
      let foundIp: string | undefined;
      let foundMac: string | undefined;
      let foundModel: string | undefined;

      if (targetMac) {
        const hit = await findDeviceIpByMacViaSadp(targetMac, 1800);
        if (hit.found && hit.ip) {
          foundIp = hit.ip;
          foundMac = hit.mac;
          foundModel = hit.model;
        }
      }

      // If no MAC was saved yet (or ARP/MAC lookup missed), inspect Hikvision SADP multicast directly
      if (!foundIp) {
        const sadpMap = await runHikvisionSadpDiscovery(getLocalInterfaces(), 1800);
        const candidates = Array.from(sadpMap.values());
        const exactCurrent = candidates.find((d) => d.ip === cam.ip);
        const preferred = exactCurrent || candidates[0];
        if (preferred && isPrivateLanIp(preferred.ip)) {
          foundIp = preferred.ip;
          foundMac = preferred.mac;
          foundModel = preferred.model;
        }
      }

      if (!foundIp) {
        res.json({
          ok: false,
          changed: false,
          message: 'Регистратор Hikvision не откликнулся по SADP (UDP 37020). Проверьте питание DVR и Wi-Fi/LAN подсеть.',
        });
        return;
      }

      const oldIp = cam.ip;
      const changed = foundIp !== oldIp;
      const allCams = nvrStore.getPublicState().cameras;
      const targets = allCams.filter(
        (c) =>
          c.ip === oldIp ||
          (foundMac && c.macAddress && c.macAddress.toLowerCase() === foundMac.toLowerCase())
      );

      for (const target of targets) {
        const pwd = nvrStore.getCameraPassword(target.id) || '';
        const profile = getBrandProfile(target.brandId);
        let maskedMain = target.rtspMainUrl;
        let maskedSub = target.rtspSubUrl;
        let secretUrls: { main: string; sub: string } | undefined;

        if (changed) {
          if (target.deviceKind === 'dvr' && target.channelNumber) {
            maskedMain = buildChannelRtspUrl({
              ip: foundIp,
              port: target.port,
              brandId: profile.id,
              channelNumber: target.channelNumber,
              streamType: 'main',
              username: target.username,
              password: pwd,
              maskPassword: true,
            });
            maskedSub = buildChannelRtspUrl({
              ip: foundIp,
              port: target.port,
              brandId: profile.id,
              channelNumber: target.channelNumber,
              streamType: 'sub',
              username: target.username,
              password: pwd,
              maskPassword: true,
            });
            secretUrls = {
              main: buildChannelRtspUrl({
                ip: foundIp,
                port: target.port,
                brandId: profile.id,
                channelNumber: target.channelNumber,
                streamType: 'main',
                username: target.username,
                password: pwd,
                maskPassword: false,
              }),
              sub: buildChannelRtspUrl({
                ip: foundIp,
                port: target.port,
                brandId: profile.id,
                channelNumber: target.channelNumber,
                streamType: 'sub',
                username: target.username,
                password: pwd,
                maskPassword: false,
              }),
            };
          } else {
            maskedMain = buildRtspUrl(foundIp, target.port, profile.mainStreamPath, target.username, pwd, true);
            maskedSub = buildRtspUrl(foundIp, target.port, profile.subStreamPath, target.username, pwd, true);
            secretUrls = {
              main: buildRtspUrl(foundIp, target.port, profile.mainStreamPath, target.username, pwd, false),
              sub: buildRtspUrl(foundIp, target.port, profile.subStreamPath, target.username, pwd, false),
            };
          }
        }

        nvrStore.updateCamera(
          target.id,
          {
            ip: foundIp,
            parentDeviceIp: target.parentDeviceIp ? foundIp : undefined,
            location: changed ? target.location.replace(oldIp, foundIp) : target.location,
            macAddress: foundMac || target.macAddress,
            model: foundModel || target.model,
            rtspMainUrl: maskedMain,
            rtspSubUrl: maskedSub,
          },
          undefined,
          secretUrls
        );
      }

      clearHostAuthCaches(oldIp);
      clearHostAuthCaches(foundIp);
      streamHub.clearHostLock(oldIp);
      streamHub.clearHostLock(foundIp);
      if (changed) {
        streamHub.retryAllRtsp();
      }

      res.json({
        ok: true,
        changed,
        oldIp,
        ip: foundIp,
        mac: foundMac,
        model: foundModel,
        updatedCount: targets.length,
        message: changed
          ? `DVR найден по SADP/MAC на новом IP ${foundIp} (был ${oldIp})! Обновлено каналов: ${targets.length}.`
          : `DVR подтверждён по SADP на текущем IP ${foundIp}${foundMac ? ` (MAC ${foundMac} сохранён для автослежения)` : ''}.`,
        cameras: nvrStore.getPublicState().cameras,
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: `Ошибка поиска по SADP/MAC: ${String(err)}` });
    }
  });

  // Apply discovered brand/RTSP settings to all channels sharing the same DVR IP and restart RTSP immediately
  app.post('/api/cameras/:id/apply-rtsp', (req, res) => {
    const cam = nvrStore.getCameraById(req.params.id);
    if (!cam) {
      res.status(404).json({ error: 'Камера не найдена.' });
      return;
    }
    const brandId = typeof req.body?.brandId === 'string' ? req.body.brandId : cam.brandId || 'hikvision';
    const transport = normalizeTransport(req.body?.streamTransport || 'auto');
    const profile = getBrandProfile(brandId);
    const allCams = nvrStore.getPublicState().cameras;
    const sameHost = allCams.filter((c) => c.ip === cam.ip);

    for (const target of sameHost) {
      const pwd = nvrStore.getCameraPassword(target.id) || '';
      const ch = target.channelNumber || 1;
      const maskedMain = buildChannelRtspUrl({
        ip: target.ip,
        port: target.port,
        brandId: profile.id,
        channelNumber: ch,
        streamType: 'main',
        username: target.username,
        password: pwd,
        maskPassword: true,
      });
      const maskedSub = buildChannelRtspUrl({
        ip: target.ip,
        port: target.port,
        brandId: profile.id,
        channelNumber: ch,
        streamType: 'sub',
        username: target.username,
        password: pwd,
        maskPassword: true,
      });
      const secretMain = buildChannelRtspUrl({
        ip: target.ip,
        port: target.port,
        brandId: profile.id,
        channelNumber: ch,
        streamType: 'main',
        username: target.username,
        password: pwd,
        maskPassword: false,
      });
      const secretSub = buildChannelRtspUrl({
        ip: target.ip,
        port: target.port,
        brandId: profile.id,
        channelNumber: ch,
        streamType: 'sub',
        username: target.username,
        password: pwd,
        maskPassword: false,
      });
      nvrStore.updateCamera(
        target.id,
        {
          brandId: profile.id,
          brandLabel: profile.name.split(' /')[0],
          streamTransport: transport,
          rtspMainUrl: maskedMain,
          rtspSubUrl: maskedSub,
        },
        undefined,
        { main: secretMain, sub: secretSub }
      );
    }

    streamHub.retryAllRtsp();
    res.json({
      updatedCount: sameHost.length,
      cameras: nvrStore.getPublicState().cameras,
    });
  });

  // Bulk Main HD / Sub SD switch across all cameras
  app.post('/api/cameras/bulk-quality', (req, res) => {
    const quality = req.body?.streamQuality === 'main' ? 'main' : 'sub';
    const allCams = nvrStore.getPublicState().cameras;
    for (const c of allCams) {
      nvrStore.updateCamera(c.id, { streamQuality: quality });
    }
    res.json({
      streamQuality: quality,
      cameras: nvrStore.getPublicState().cameras,
    });
  });

  // 1-click Hikvision ISAPI: switch all sub-streams (102..802) from H.265 to H.264
  app.post('/api/cameras/:id/dvr/substreams-h264', async (req, res) => {
    try {
      const cam = nvrStore.getCameraById(req.params.id);
      if (!cam) {
        res.status(404).json({ error: 'Камера или регистратор не найдены.' });
        return;
      }
      const password = nvrStore.getCameraPassword(cam.id) || '';
      const result = await switchHikvisionSubStreamsToH264({
        ip: cam.ip,
        httpPort: cam.httpPort || 80,
        username: cam.username || 'admin',
        password,
      });
      await releaseHostWebSessions(cam.ip).catch(() => {});
      if (result.ok) {
        streamHub.retryAllRtsp();
      }
      res.json(result);
    } catch (err) {
      res.status(500).json({ ok: false, message: `Ошибка ISAPI: ${String(err)}` });
    }
  });

  // 1-click Hikvision ISAPI: disable Stream Encryption while keeping Hik-Connect mobile access ON
  app.post('/api/cameras/:id/dvr/disable-encryption', async (req, res) => {
    try {
      const cam = nvrStore.getCameraById(req.params.id);
      if (!cam) {
        res.status(404).json({ error: 'Камера или регистратор не найдены.' });
        return;
      }
      const password = nvrStore.getCameraPassword(cam.id) || '';
      const result = await disableHikvisionStreamEncryption({
        ip: cam.ip,
        httpPort: cam.httpPort || 80,
        username: cam.username || 'admin',
        password,
      });
      await releaseHostWebSessions(cam.ip).catch(() => {});
      if (result.disabled) {
        streamHub.retryAllRtsp();
      }
      res.json(result);
    } catch (err) {
      res.status(500).json({ ok: false, disabled: false, message: `Ошибка ISAPI: ${String(err)}`, manualSteps: [] });
    }
  });

  app.post('/api/cameras/probe', async (req, res) => {
    const ip = String(req.body?.ip || '').trim();
    const port = Number(req.body?.port || 554);
    const httpPort = Number(req.body?.httpPort || 80);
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
      httpPort,
      username,
      password,
      brandId,
      customRtspUrl,
    });
    res.json(result);
  });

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
    if (customMain && !isSafeStreamUrl(customMain)) {
      res.status(400).json({
        error: 'Пользовательский RTSP/HTTP URL должен указывать на локальный LAN IP-адрес и не содержать спецсимволов переноса строки.',
      });
      return;
    }
    const maskedMain = customMain
      ? maskCredentialsInText(customMain)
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
      macAddress: typeof body.macAddress === 'string' ? body.macAddress.toLowerCase() : undefined,
      brandId: profile.id,
      brandLabel: String(body.brandLabel || profile.name.split(' /')[0]),
      model: String(body.model || 'IP-камера ONVIF/RTSP'),
      connectionType: body.connectionType === 'Wi-Fi' ? 'Wi-Fi' : 'LAN',
      username,
      hasPassword: password.length > 0,
      rtspMainUrl: maskedMain,
      rtspSubUrl: maskedSub,
      streamQuality: 'main',
      streamTransport: normalizeTransport(body.streamTransport),
      status: 'online',
      resolution: String(body.resolution || '1920×1080'),
      fps: Number(body.fps) || 25,
      bitrateKbps: Number(body.bitrateKbps) || 2600,
      codec: body.codec === 'H.264' || body.codec === 'MJPEG' ? body.codec : 'H.265',
      recordingMode: 'off',
      isRecording: false,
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
    streamHub.syncRecordingWorkers();
    res.status(201).json({ camera: created, screens: nvrStore.getPublicState().screens });
  });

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
      macAddress: typeof body.macAddress === 'string' ? body.macAddress.toLowerCase() : undefined,
      customUrlTemplate: typeof body.customRtspUrl === 'string' ? body.customRtspUrl.trim() : undefined,
      streamTransport: normalizeTransport(body.streamTransport),
    });

    const added = nvrStore.addDvrChannels(channels, String(body.password || ''), secretUrlsById, dvrName);
    streamHub.syncRecordingWorkers();
    res.status(201).json({
      added,
      cameras: nvrStore.getPublicState().cameras,
      screens: nvrStore.getPublicState().screens,
    });
  });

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
          macAddress: typeof item.mac === 'string' && item.mac && !item.mac.startsWith('—') ? item.mac.toLowerCase() : undefined,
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
          recordingMode: 'off',
          isRecording: false,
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

    streamHub.syncRecordingWorkers();
    res.status(201).json({
      added,
      cameras: nvrStore.getPublicState().cameras,
      screens: nvrStore.getPublicState().screens,
    });
  });

  const sanitizePtzPresets = (raw: unknown, fallback: Camera['ptz']['presets']): Camera['ptz']['presets'] => {
    if (!Array.isArray(raw)) return fallback;
    return raw.slice(0, 32).map((item, idx) => {
      const p = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
      return {
        id: typeof p.id === 'string' && p.id.trim() ? p.id.trim().slice(0, 32) : `p${idx + 1}`,
        name: typeof p.name === 'string' && p.name.trim() ? p.name.trim().slice(0, 48) : `Позиция ${idx + 1}`,
        pan: typeof p.pan === 'number' && Number.isFinite(p.pan) ? Math.max(-100, Math.min(100, p.pan)) : 0,
        tilt: typeof p.tilt === 'number' && Number.isFinite(p.tilt) ? Math.max(-100, Math.min(100, p.tilt)) : 0,
        zoom: typeof p.zoom === 'number' && Number.isFinite(p.zoom) ? Math.max(1, Math.min(4, p.zoom)) : 1,
      };
    });
  };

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
    if (typeof body.username === 'string' && !hasControlChars(body.username)) {
      patch.username = body.username.slice(0, 64);
    }
    if (
      body.recordingMode === 'continuous' ||
      body.recordingMode === 'motion' ||
      body.recordingMode === 'scheduled' ||
      body.recordingMode === 'off'
    ) {
      patch.recordingMode = body.recordingMode as RecordingMode;
    }
    if (typeof body.isRecording === 'boolean') {
      patch.isRecording = body.isRecording;
      if (body.isRecording && !patch.recordingMode && existing.recordingMode === 'off') {
        patch.recordingMode = 'continuous';
      }
    }
    if (typeof body.audioMuted === 'boolean') patch.audioMuted = body.audioMuted;
    if (typeof body.audioVolume === 'number' && Number.isFinite(body.audioVolume)) {
      patch.audioVolume = Math.max(0, Math.min(100, body.audioVolume));
    }
    if (typeof body.irNightMode === 'boolean') patch.irNightMode = body.irNightMode;
    if (body.streamQuality === 'main' || body.streamQuality === 'sub') patch.streamQuality = body.streamQuality;
    if (
      body.streamTransport === 'auto' ||
      body.streamTransport === 'rtsp_tcp' ||
      body.streamTransport === 'rtsp_udp' ||
      body.streamTransport === 'isapi_http'
    ) {
      patch.streamTransport = body.streamTransport;
    }
    if (body.motion && typeof body.motion === 'object') {
      const m = body.motion as Record<string, unknown>;
      const zones =
        Array.isArray(m.zones) && m.zones.length === 48
          ? m.zones.map((z) => Boolean(z))
          : existing.motion.zones;
      patch.motion = {
        enabled: typeof m.enabled === 'boolean' ? m.enabled : existing.motion.enabled,
        sensitivity:
          typeof m.sensitivity === 'number' && Number.isFinite(m.sensitivity)
            ? Math.max(1, Math.min(100, Math.round(m.sensitivity)))
            : existing.motion.sensitivity,
        alarmSound: typeof m.alarmSound === 'boolean' ? m.alarmSound : existing.motion.alarmSound,
        zones,
      };
    }
    if (body.ptz && typeof body.ptz === 'object') {
      const p = body.ptz as Record<string, unknown>;
      patch.ptz = {
        supported: typeof p.supported === 'boolean' ? p.supported : existing.ptz.supported,
        pan:
          typeof p.pan === 'number' && Number.isFinite(p.pan)
            ? Math.max(-100, Math.min(100, p.pan))
            : existing.ptz.pan,
        tilt:
          typeof p.tilt === 'number' && Number.isFinite(p.tilt)
            ? Math.max(-100, Math.min(100, p.tilt))
            : existing.ptz.tilt,
        zoom:
          typeof p.zoom === 'number' && Number.isFinite(p.zoom)
            ? Math.max(1, Math.min(4, p.zoom))
            : existing.ptz.zoom,
        patrolling: typeof p.patrolling === 'boolean' ? p.patrolling : existing.ptz.patrolling,
        presets: sanitizePtzPresets(p.presets, existing.ptz.presets),
      };
    }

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
    if (password || patch.streamTransport || patch.username) {
      streamHub.restartCamera(id);
    }
    if (typeof patch.isRecording === 'boolean' || typeof patch.recordingMode === 'string') {
      streamHub.syncRecordingWorkers();
    }
    res.json({ camera: updated, archiveStats: archiveRecorder.getStorageStats() });
  });

  app.delete('/api/cameras/:id', (req, res) => {
    const ok = nvrStore.deleteCamera(req.params.id);
    if (!ok) {
      res.status(404).json({ error: 'Камера не найдена' });
      return;
    }
    void archiveRecorder.finalizeCamera(req.params.id);
    streamHub.stopCamera(req.params.id);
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
      pan: typeof pan === 'number' && Number.isFinite(pan) ? Math.max(-100, Math.min(100, pan)) : cam.ptz.pan,
      tilt: typeof tilt === 'number' && Number.isFinite(tilt) ? Math.max(-100, Math.min(100, tilt)) : cam.ptz.tilt,
      zoom: typeof zoom === 'number' && Number.isFinite(zoom) ? Math.max(1, Math.min(4, zoom)) : cam.ptz.zoom,
      patrolling: typeof patrolling === 'boolean' ? patrolling : cam.ptz.patrolling,
      presets: sanitizePtzPresets(presets, cam.ptz.presets),
    };
    const updated = nvrStore.updateCamera(cam.id, { ptz: nextPtz });
    res.json({ camera: updated });
  });

  app.get('/api/stream/:id/mjpeg', (req, res) => {
    const cam = nvrStore.getCameraById(req.params.id);
    if (!cam) {
      res.status(404).json({ error: 'Камера или канал DVR не найдены' });
      return;
    }

    if (activeMjpegStreams >= MAX_CONCURRENT_MJPEG) {
      res.status(429).json({ error: 'Превышен лимит одновременных MJPEG-потоков' });
      return;
    }

    const quality = req.query.quality === 'sub' ? 'sub' : 'main';
    const secretUrl = nvrStore.getSecretRtspUrl(cam.id, quality);
    if (!secretUrl || !isSafeStreamUrl(secretUrl)) {
      res.status(400).json({ error: 'Некорректный или недоступный локальный RTSP URL' });
      return;
    }

    const ffInfo = resolveFfmpegBinary();
    if (!ffInfo.available) {
      res.status(503).json({
        error: 'FFmpeg не найден. При сборке через GitHub Actions FFmpeg встраивается автоматически внутрь .exe.',
      });
      return;
    }

    activeMjpegStreams += 1;
    let released = false;
    let stallTimer: NodeJS.Timeout | null = null;
    const args = [
      '-hide_banner',
      '-loglevel',
      'error',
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

    const ff = spawn(ffInfo.bin, args, {
      shell: false,
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });

    const cleanup = () => {
      if (released) return;
      released = true;
      activeMjpegStreams = Math.max(0, activeMjpegStreams - 1);
      if (stallTimer) {
        clearTimeout(stallTimer);
        stallTimer = null;
      }
      try {
        ff.kill('SIGKILL');
      } catch {
        // ignore
      }
    };

    const bumpStall = () => {
      if (stallTimer) clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        cleanup();
        if (!res.writableEnded) res.end();
      }, 30_000);
    };

    res.writeHead(200, {
      'Content-Type': 'multipart/x-mixed-replace; boundary=vektorframe',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      Connection: 'close',
    });

    bumpStall();
    ff.stdout?.on('data', () => bumpStall());
    ff.stdout?.pipe(res);

    ff.on('error', () => {
      cleanup();
      if (!res.writableEnded) res.end();
    });
    ff.on('close', () => {
      cleanup();
      if (!res.writableEnded) res.end();
    });
    req.on('close', cleanup);
    res.on('close', cleanup);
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
    if (!nvrStore.getCameraById(req.params.cameraId)) {
      res.status(404).json({ error: 'Камера не найдена' });
      return;
    }
    const rawMatrix = req.body?.matrix;
    if (
      !Array.isArray(rawMatrix) ||
      rawMatrix.length !== 7 ||
      rawMatrix.some((row) => !Array.isArray(row) || row.length !== 24)
    ) {
      res.status(400).json({ error: 'Неверный формат расписания 7×24' });
      return;
    }
    const cleanMatrix: ScheduleMatrix = rawMatrix.map((row: unknown[]) =>
      row.map((cell): ScheduleCellState => (cell === 0 || cell === 1 || cell === 2 ? cell : 0))
    );
    const saved = nvrStore.updateSchedule(req.params.cameraId, cleanMatrix);
    streamHub.syncRecordingWorkers();
    res.json({ matrix: saved });
  });

  app.post('/api/events', (req, res) => {
    const { cameraId, cameraName, type, severity, message, thumbnailUrl } = req.body || {};
    if (!cameraId || !message) {
      res.status(400).json({ error: 'Недостаточно данных события' });
      return;
    }
    const safeType =
      type === 'alarm' || type === 'offline' || type === 'connection' || type === 'snapshot' ? type : 'motion';
    const safeSeverity =
      severity === 'critical' || severity === 'info' ? severity : 'warning';
    const safeThumb = isValidRasterImageDataUrl(thumbnailUrl, 2 * 1024 * 1024)
      ? thumbnailUrl
      : undefined;
    const evt = nvrStore.addEvent({
      cameraId: String(cameraId).slice(0, 64),
      cameraName: String(cameraName || 'Камера').slice(0, 64),
      type: safeType,
      severity: safeSeverity,
      message: String(message).slice(0, 200),
      thumbnailUrl: safeThumb,
    });
    if (safeType === 'motion' || safeType === 'alarm') {
      archiveRecorder.notifyMotionEvent(String(cameraId), safeType);
      streamHub.syncRecordingWorkers();
    }
    res.status(201).json({
      event: evt,
      recordings: nvrStore.getPublicState().recordings,
      archiveStats: archiveRecorder.getStorageStats(),
    });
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
    if (!cameraId || !isValidRasterImageDataUrl(dataUrl)) {
      res.status(400).json({ error: 'Неверный формат снимка (допускаются только PNG/JPEG/WebP)' });
      return;
    }
    const snapshot = nvrStore.saveSnapshot({
      cameraId: String(cameraId).slice(0, 64),
      cameraName: String(cameraName || 'Камера').slice(0, 64),
      dataUrl,
      resolution: String(resolution || '1920×1080').slice(0, 32),
    });
    res.status(201).json({ snapshot, events: nvrStore.getPublicState().events });
  });

  app.get('/api/snapshots/:filename', (req, res) => {
    const filename = String(req.params.filename || '');
    if (!/^[a-zA-Z0-9_-]+\.(png|jpg|jpeg|webp)$/i.test(filename)) {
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

  // ---- Real Cyclic MP4 Archive & Saved Clips API ----

  app.get('/api/archive/status', (_req, res) => {
    const state = nvrStore.getPublicState();
    res.json({
      recordings: state.recordings,
      clips: state.clips,
      settings: state.settings,
      archiveStats: archiveRecorder.getStorageStats(),
    });
  });

  app.get('/api/archive/segments/:id/stream', (req, res) => {
    const fullPath = archiveRecorder.resolveSegmentFilePath(req.params.id);
    if (!fullPath) {
      res.status(404).json({ error: 'Сегмент архива не найден на диске' });
      return;
    }
    streamMp4WithRange(req, res, fullPath);
  });

  app.get('/api/archive/segments/:id/download', (req, res) => {
    const fullPath = archiveRecorder.resolveSegmentFilePath(req.params.id);
    if (!fullPath) {
      res.status(404).json({ error: 'Сегмент архива не найден на диске' });
      return;
    }
    streamMp4WithRange(req, res, fullPath, path.basename(fullPath));
  });

  app.post('/api/archive/export-clip', async (req, res) => {
    try {
      const cameraId = String(req.body?.cameraId || '').trim();
      if (!cameraId) {
        res.status(400).json({ ok: false, error: 'Укажите камеру для сохранения клипа.' });
        return;
      }
      const minutes = req.body?.minutes !== undefined ? Number(req.body.minutes) : undefined;
      const startIso = typeof req.body?.startIso === 'string' ? req.body.startIso : undefined;
      const endIso = typeof req.body?.endIso === 'string' ? req.body.endIso : undefined;
      const label = typeof req.body?.label === 'string' ? req.body.label.slice(0, 80) : undefined;

      const result = await archiveRecorder.exportClip({ cameraId, minutes, startIso, endIso, label });
      if (!result.ok) {
        res.status(400).json(result);
        return;
      }
      const state = nvrStore.getPublicState();
      res.status(201).json({
        ok: true,
        clip: result.clip,
        clips: state.clips,
        recordings: state.recordings,
        archiveStats: archiveRecorder.getStorageStats(),
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: `Ошибка экспорта MP4-клипа: ${String(err)}` });
    }
  });

  app.get('/api/archive/clips/:id/stream', (req, res) => {
    const resolved = archiveRecorder.resolveClipFilePath(req.params.id);
    if (!resolved) {
      res.status(404).json({ error: 'Сохранённый клип не найден' });
      return;
    }
    streamMp4WithRange(req, res, resolved.fullPath);
  });

  app.get('/api/archive/clips/:id/download', (req, res) => {
    const resolved = archiveRecorder.resolveClipFilePath(req.params.id);
    if (!resolved) {
      res.status(404).json({ error: 'Сохранённый клип не найден' });
      return;
    }
    streamMp4WithRange(req, res, resolved.fullPath, resolved.filename);
  });

  app.delete('/api/archive/clips/:id', (req, res) => {
    const ok = archiveRecorder.deleteClip(req.params.id);
    if (!ok) {
      res.status(404).json({ error: 'Клип не найден' });
      return;
    }
    const state = nvrStore.getPublicState();
    res.json({
      ok: true,
      clips: state.clips,
      archiveStats: archiveRecorder.getStorageStats(),
    });
  });

  app.post('/api/archive/enforce', (_req, res) => {
    const result = archiveRecorder.enforceRetention();
    const state = nvrStore.getPublicState();
    res.json({
      ok: true,
      ...result,
      recordings: state.recordings,
      settings: state.settings,
      archiveStats: archiveRecorder.getStorageStats(),
    });
  });

  app.delete('/api/archive/segments', (req, res) => {
    const cameraId = typeof req.query.cameraId === 'string' && req.query.cameraId.trim() ? req.query.cameraId.trim() : undefined;
    const result = archiveRecorder.clearAllSegments(cameraId);
    const state = nvrStore.getPublicState();
    res.json({
      ok: true,
      ...result,
      recordings: state.recordings,
      settings: state.settings,
      archiveStats: archiveRecorder.getStorageStats(),
    });
  });

  app.post('/api/recording/toggle-all', (req, res) => {
    const enabled = Boolean(req.body?.enabled);
    const cams = nvrStore.getPublicState().cameras;
    for (const c of cams) {
      nvrStore.updateCamera(c.id, {
        isRecording: enabled,
        recordingMode: enabled && c.recordingMode === 'off' ? 'continuous' : c.recordingMode,
      });
    }
    streamHub.syncRecordingWorkers();
    const state = nvrStore.getPublicState();
    res.json({
      ok: true,
      enabled,
      cameras: state.cameras,
      archiveStats: archiveRecorder.getStorageStats(),
    });
  });

  app.put('/api/settings', (req, res) => {
    const body = (req.body || {}) as Record<string, unknown>;
    if (typeof body.ffmpegPath === 'string' && body.ffmpegPath.trim()) {
      if (!isAllowedFfmpegBinaryPath(body.ffmpegPath.trim())) {
        res.status(400).json({
          error: 'Путь к FFmpeg должен указывать непосредственно на исполняемый файл ffmpeg или ffmpeg.exe.',
        });
        return;
      }
    }
    const updated = nvrStore.updateSettings(body);
    cachedFfmpegVersion = null;
    archiveRecorder.enforceRetention();
    streamHub.syncRecordingWorkers();
    const state = nvrStore.getPublicState();
    res.json({
      settings: state.settings || updated,
      recordings: state.recordings,
      archiveStats: archiveRecorder.getStorageStats(),
    });
  });

  const buildLogExportPayload = () => {
    const ff = resolveFfmpegBinary();
    const ffVer = getFfmpegVersionLine(ff.bin, ff.available);
    const cams = nvrStore.getPublicState().cameras;
    return {
      ff,
      ffVer,
      text: nvrLog.buildExportText({
        appVersion: APP_VERSION,
        platform: process.platform,
        nodeVersion: process.version,
        isElectron: Boolean(process.versions.electron || process.env.VEKTOR_ELECTRON === '1'),
        ffmpegBin: ff.bin,
        ffmpegAvailable: ff.available,
        ffmpegVersion: ffVer,
        camerasSummary: cams.map((c) => ({
          name: c.name,
          ip: c.ip,
          port: c.port,
          channel: c.channelNumber,
          quality: c.streamQuality,
          transport: c.streamTransport || 'auto',
          brand: c.brandId,
        })),
      }),
    };
  };

  app.get('/api/logs', (req, res) => {
    const limit = Math.min(1500, Math.max(50, Number(req.query.limit) || 400));
    const { ffVer, text } = buildLogExportPayload();
    const entries = nvrLog.getEntries(limit);
    res.json({
      logFilePath: LOG_FILE_PATH,
      sizeBytes: nvrLog.getFileSizeBytes(),
      totalEntries: entries.length,
      errorCount: nvrLog.getErrorCount(),
      ffmpegVersion: ffVer,
      entries,
      text,
    });
  });

  app.get('/api/logs/download', (_req, res) => {
    const { text } = buildLogExportPayload();
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="vektor-nvr-${stamp}.log"`);
    res.send(text);
  });

  app.post('/api/logs/client', (req, res) => {
    const list = Array.isArray(req.body?.entries) ? req.body.entries : [];
    const validLevels = new Set<LogLevel>(['INFO', 'WARN', 'ERROR']);
    const validSources = new Set<LogSource>(['SERVER', 'RTSP', 'FFMPEG', 'PLAYER', 'WS', 'DIAG']);
    let accepted = 0;
    for (const raw of list.slice(0, 60)) {
      if (!raw || typeof raw.message !== 'string' || !raw.message.trim()) continue;
      const level: LogLevel = validLevels.has(raw.level) ? raw.level : 'INFO';
      const source: LogSource = validSources.has(raw.source) ? raw.source : 'PLAYER';
      nvrLog.log(level, source, raw.message, {
        camera: typeof raw.camera === 'string' ? raw.camera : undefined,
        detail: typeof raw.detail === 'string' ? raw.detail : undefined,
        ts: typeof raw.ts === 'string' ? raw.ts : undefined,
      });
      accepted += 1;
    }
    res.json({ ok: true, accepted });
  });

  app.delete('/api/logs', (_req, res) => {
    nvrLog.clear();
    res.json({ ok: true });
  });

  const lampaHandle = registerLampaRoutes(app, {
    appVersion: APP_VERSION,
    resolveFfmpegBinary,
  });
  streamHub.registerCloseHook(() => lampaHandle.shutdown());

  return streamHub;
}
