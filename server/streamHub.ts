import http from 'node:http';
import { spawn, type ChildProcess } from 'node:child_process';
import { WebSocketServer, WebSocket } from 'ws';
import { nvrStore } from './store.ts';
import {
  clearHostAuthCaches,
  encodeRtspCredential,
  fetchHikvisionIsapiPicture,
  inspectHikvisionStreamingChannels,
  isPrivateLanIpv4,
  maskCredentialsInText,
  resolveOnvifUriForChannel,
  type HikvisionStreamChannelProfile,
  type OnvifProfileStream,
} from './digestAuth.ts';
import { findDeviceIpByMacViaSadp } from './scanner.ts';
import { buildChannelRtspUrl, buildRtspUrl, getBrandProfile } from '../src/data/rtspProfiles.ts';
import type { Camera, StreamQuality, StreamTransportMode } from '../src/types/nvr.ts';

export interface FfmpegInfo {
  bin: string;
  available: boolean;
  bundled: boolean;
}

export type ActiveTransport =
  | 'rtsp_h264'
  | 'rtsp_h265'
  | 'rtsp_transcode'
  | 'rtsp_mjpeg'
  | 'rtsp_udp'
  | 'isapi_http'
  | 'none';

export interface StreamStatusPayload {
  type: 'status';
  cameraId: string;
  quality: StreamQuality;
  state: 'connecting' | 'live' | 'error';
  transport: ActiveTransport;
  detail: string;
  fps?: number;
  bitrateKbps?: number;
  width?: number;
  height?: number;
  sourceCodec?: string;
  mimeCodec?: string;
  fallbackReason?: string;
  attempts?: string[];
}

interface TransportCandidate {
  kind: 'fmp4_copy' | 'fmp4_transcode' | 'rtsp_mjpeg' | 'isapi_http';
  rtspTransport?: 'tcp' | 'udp';
  url?: string;
  label: string;
}

interface ParsedMp4Meta {
  mimeCodec: string;
  isHevc: boolean;
  sourceCodec: 'H.264' | 'H.265' | 'UNKNOWN';
  width: number;
  height: number;
}

function isSafePrivateStreamUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'rtsp:' && parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    return isPrivateLanIpv4(parsed.hostname);
  } catch {
    return false;
  }
}

function extractFfmpegTail(stderrText: string): string {
  const masked = maskCredentialsInText(stderrText);
  const lines = masked
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(
      (l) =>
        l &&
        !l.startsWith('ffmpeg version') &&
        !l.startsWith('built with') &&
        !l.startsWith('configuration:') &&
        !l.startsWith('lib')
    );
  const tail = lines[lines.length - 1];
  return tail ? tail.slice(0, 120) : '';
}

function translateFfmpegError(stderrText: string): string {
  const masked = maskCredentialsInText(stderrText);
  const lower = masked.toLowerCase();
  const tail = extractFfmpegTail(masked);
  if (lower.includes('401 unauthorized') || lower.includes('unauthorized')) {
    return 'RTSP 401 — неверный логин или пароль устройства';
  }
  if (lower.includes('404 not found') || lower.includes('stream not found')) {
    return 'RTSP 404 — путь потока не найден на регистраторе';
  }
  if (lower.includes('453 not enough bandwidth') || lower.includes('max connection') || lower.includes('503')) {
    return 'Регистратор ограничил число одновременных RTSP-потоков';
  }
  if (
    lower.includes('invalid data found') ||
    lower.includes('could not find codec') ||
    lower.includes('non-existing pps') ||
    lower.includes('decode_slice_header') ||
    lower.includes('could not write header')
  ) {
    return `Поток RTSP не декодируется (Stream Encryption или кодек)${tail ? `: ${tail}` : ''}`;
  }
  if (lower.includes('connection refused')) {
    return 'Порт RTSP (554) отклонил подключение';
  }
  if (lower.includes('timed out') || lower.includes('timeout')) {
    return 'Таймаут подключения по RTSP (порт 554)';
  }
  if (lower.includes('no route to host') || lower.includes('network is unreachable')) {
    return 'Нет маршрута к IP-адресу камеры/DVR (проверьте подсеть Wi-Fi/LAN)';
  }
  return tail || 'Поток RTSP прерван';
}

function buildHikvisionRtspUrl(
  cam: Camera,
  password: string,
  quality: StreamQuality,
  variant: 'standard' | 'isapi' | 'legacy'
): string {
  const ch = cam.channelNumber || 1;
  const user = encodeRtspCredential(cam.username || 'admin');
  const pass = password ? `:${encodeRtspCredential(password)}` : '';
  const port = cam.port || 554;
  if (variant === 'standard') {
    return `rtsp://${user}${pass}@${cam.ip}:${port}/Streaming/Channels/${ch}0${quality === 'sub' ? '2' : '1'}`;
  }
  if (variant === 'isapi') {
    return `rtsp://${user}${pass}@${cam.ip}:${port}/ISAPI/Streaming/channels/${ch}0${quality === 'sub' ? '2' : '1'}`;
  }
  const streamTag = quality === 'sub' ? 'sub' : 'main';
  return `rtsp://${user}${pass}@${cam.ip}:${port}/h264/ch${ch}/${streamTag}/av_stream`;
}

// Packet 0x01: JPEG frame (used by both RTSP-MJPEG Tier 3 and ISAPI :80 Tier 4)
function encodeJpegPacket(cameraId: string, quality: StreamQuality, jpeg: Buffer): Buffer {
  const idBuf = Buffer.from(cameraId, 'utf8');
  const header = Buffer.allocUnsafe(4 + idBuf.length);
  header[0] = 0x01;
  header.writeUInt16BE(idBuf.length, 1);
  idBuf.copy(header, 3);
  header[3 + idBuf.length] = quality === 'main' ? 1 : 0;
  return Buffer.concat([header, jpeg]);
}

// Packet 0x02: fMP4 chunk (flags: 1 = init segment, 0 = media fragment)
function encodeMp4Packet(cameraId: string, quality: StreamQuality, isInit: boolean, mp4Data: Buffer): Buffer {
  const idBuf = Buffer.from(cameraId, 'utf8');
  const header = Buffer.allocUnsafe(5 + idBuf.length);
  header[0] = 0x02;
  header.writeUInt16BE(idBuf.length, 1);
  idBuf.copy(header, 3);
  header[3 + idBuf.length] = quality === 'main' ? 1 : 0;
  header[4 + idBuf.length] = isInit ? 1 : 0;
  return Buffer.concat([header, mp4Data]);
}

function toHex2(n: number): string {
  return (n & 0xff).toString(16).padStart(2, '0').toUpperCase();
}

function parseMp4InitMetadata(initBuf: Buffer): ParsedMp4Meta {
  let mimeCodec = 'video/mp4; codecs="avc1.42E01E"';
  let isHevc = false;
  let sourceCodec: 'H.264' | 'H.265' | 'UNKNOWN' = 'UNKNOWN';
  let width = 0;
  let height = 0;

  const avcIdx = initBuf.indexOf(Buffer.from('avcC', 'ascii'));
  if (avcIdx >= 4 && avcIdx + 8 < initBuf.length) {
    const profile = initBuf[avcIdx + 5];
    const compat = initBuf[avcIdx + 6];
    const level = initBuf[avcIdx + 7];
    mimeCodec = `video/mp4; codecs="avc1.${toHex2(profile)}${toHex2(compat)}${toHex2(level)}"`;
    sourceCodec = 'H.264';
    isHevc = false;
  } else {
    const hvcIdx = initBuf.indexOf(Buffer.from('hvcC', 'ascii'));
    if (hvcIdx >= 4) {
      isHevc = true;
      sourceCodec = 'H.265';
      const hasHev1 = initBuf.indexOf(Buffer.from('hev1', 'ascii')) !== -1;
      mimeCodec = hasHev1 ? 'video/mp4; codecs="hev1.1.6.L93.B0"' : 'video/mp4; codecs="hvc1.1.6.L93.B0"';
    }
  }

  for (const tag of ['avc1', 'hvc1', 'hev1']) {
    const idx = initBuf.indexOf(Buffer.from(tag, 'ascii'));
    if (idx >= 4 && idx + 32 <= initBuf.length) {
      const w = initBuf.readUInt16BE(idx + 28);
      const h = initBuf.readUInt16BE(idx + 30);
      if (w >= 160 && w <= 7680 && h >= 120 && h <= 4320) {
        width = w;
        height = h;
        break;
      }
    }
  }

  return { mimeCodec, isHevc, sourceCodec, width, height };
}

// Host-level RTSP failure cache (only populated after ALL RTSP tiers including RTSP-MJPEG fail)
interface HostRtspFailure {
  reason: string;
  at: number;
}
const hostRtspFailureCache = new Map<string, HostRtspFailure>();
const HOST_CACHE_TTL_MS = 60_000;

// Anti-Lockout Circuit Breaker: immediately pauses background retries for a host after 401/lock
// so 8 parallel channels NEVER trigger Hikvision's 30-minute Illegal Login Lock!
interface HostAuthLockState {
  reason: string;
  at: number;
  unlockAt?: number;
}
const hostAuthLockMap = new Map<string, HostAuthLockState>();

// Rate-limit SADP MAC->IP auto-healing to max once per 45s per MAC
const macHealCooldown = new Map<string, number>();

export function clearHostAuthLock(ip?: string) {
  if (ip) {
    hostAuthLockMap.delete(ip);
    hostRtspFailureCache.delete(ip);
    clearHostAuthCaches(ip);
  } else {
    hostAuthLockMap.clear();
    hostRtspFailureCache.clear();
  }
}

export function getHostAuthLock(ip: string): HostAuthLockState | undefined {
  const entry = hostAuthLockMap.get(ip);
  if (!entry) return undefined;
  if (entry.unlockAt && Date.now() >= entry.unlockAt) {
    hostAuthLockMap.delete(ip);
    return undefined;
  }
  return entry;
}

async function tryAutoHealHostIpByMac(cam: Camera): Promise<boolean> {
  if (!cam.macAddress) return false;
  const macKey = cam.macAddress.toLowerCase();
  const lastCheck = macHealCooldown.get(macKey) || 0;
  if (Date.now() - lastCheck < 45_000) return false;
  macHealCooldown.set(macKey, Date.now());

  try {
    const res = await findDeviceIpByMacViaSadp(cam.macAddress, 1500);
    if (!res.found || !res.ip || res.ip === cam.ip || !isPrivateLanIpv4(res.ip)) {
      return false;
    }

    const oldIp = cam.ip;
    const newIp = res.ip;
    const allCams = nvrStore.getPublicState().cameras;
    const targets = allCams.filter(
      (c) => c.ip === oldIp || (c.macAddress && c.macAddress.toLowerCase() === macKey)
    );

    for (const target of targets) {
      const pwd = nvrStore.getCameraPassword(target.id) || '';
      const profile = getBrandProfile(target.brandId);
      let maskedMain: string;
      let maskedSub: string;
      let secretMain: string;
      let secretSub: string;

      if (target.deviceKind === 'dvr' && target.channelNumber) {
        maskedMain = buildChannelRtspUrl({
          ip: newIp,
          port: target.port,
          brandId: profile.id,
          channelNumber: target.channelNumber,
          streamType: 'main',
          username: target.username,
          password: pwd,
          maskPassword: true,
        });
        maskedSub = buildChannelRtspUrl({
          ip: newIp,
          port: target.port,
          brandId: profile.id,
          channelNumber: target.channelNumber,
          streamType: 'sub',
          username: target.username,
          password: pwd,
          maskPassword: true,
        });
        secretMain = buildChannelRtspUrl({
          ip: newIp,
          port: target.port,
          brandId: profile.id,
          channelNumber: target.channelNumber,
          streamType: 'main',
          username: target.username,
          password: pwd,
          maskPassword: false,
        });
        secretSub = buildChannelRtspUrl({
          ip: newIp,
          port: target.port,
          brandId: profile.id,
          channelNumber: target.channelNumber,
          streamType: 'sub',
          username: target.username,
          password: pwd,
          maskPassword: false,
        });
      } else {
        maskedMain = buildRtspUrl(newIp, target.port, profile.mainStreamPath, target.username, pwd, true);
        maskedSub = buildRtspUrl(newIp, target.port, profile.subStreamPath, target.username, pwd, true);
        secretMain = buildRtspUrl(newIp, target.port, profile.mainStreamPath, target.username, pwd, false);
        secretSub = buildRtspUrl(newIp, target.port, profile.subStreamPath, target.username, pwd, false);
      }

      nvrStore.updateCamera(
        target.id,
        {
          ip: newIp,
          parentDeviceIp: target.parentDeviceIp ? newIp : undefined,
          location: target.location.replace(oldIp, newIp),
          rtspMainUrl: maskedMain,
          rtspSubUrl: maskedSub,
        },
        undefined,
        { main: secretMain, sub: secretSub }
      );
    }

    clearHostAuthLock(oldIp);
    clearHostAuthLock(newIp);
    return targets.length > 0;
  } catch {
    return false;
  }
}

class StreamWorker {
  readonly key: string;
  readonly cameraId: string;
  readonly quality: StreamQuality;
  private subscribers = new Map<WebSocket, { hevcSupported: boolean }>();
  private resolveFfmpeg: () => FfmpegInfo;
  private onEmpty: (key: string) => void;

  private ff: ChildProcess | null = null;
  private isapiTimer: NodeJS.Timeout | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private firstFrameTimer: NodeJS.Timeout | null = null;
  private statsTimer: NodeJS.Timeout | null = null;

  private stopped = false;
  private candidateIndex = 0;
  private candidates: TransportCandidate[] = [];
  private lastStatus: StreamStatusPayload;
  private lastJpegFrame: Buffer | null = null;
  private mp4InitSegment: Buffer | null = null;
  private mp4Meta: ParsedMp4Meta | null = null;
  private detectedProfile: HikvisionStreamChannelProfile | null = null;
  private mainChannelProfile: HikvisionStreamChannelProfile | null = null;
  private onvifStream: OnvifProfileStream | null = null;

  private bytesInWindow = 0;
  private framesInWindow = 0;
  private windowStart = Date.now();
  private measuredFps = 0;
  private measuredBitrateKbps = 0;
  private activeTransport: ActiveTransport = 'none';
  private primaryRtspError = '';
  private attemptLog: string[] = [];
  private currentCandidate: TransportCandidate | null = null;

  constructor(
    key: string,
    cameraId: string,
    quality: StreamQuality,
    resolveFfmpeg: () => FfmpegInfo,
    onEmpty: (key: string) => void
  ) {
    this.key = key;
    this.cameraId = cameraId;
    this.quality = quality;
    this.resolveFfmpeg = resolveFfmpeg;
    this.onEmpty = onEmpty;
    this.lastStatus = {
      type: 'status',
      cameraId,
      quality,
      state: 'connecting',
      transport: 'none',
      detail: 'Подключение к устройству…',
    };
  }

  private allSubscribersSupportHevc(): boolean {
    if (this.subscribers.size === 0) return false;
    for (const meta of this.subscribers.values()) {
      if (!meta.hevcSupported) return false;
    }
    return true;
  }

  addSubscriber(ws: WebSocket, hevcSupported: boolean) {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    const wasEmpty = this.subscribers.size === 0;
    this.subscribers.set(ws, { hevcSupported });

    this.sendJson(ws, this.lastStatus);

    if (this.mp4InitSegment && ws.readyState === WebSocket.OPEN) {
      if (this.mp4Meta?.isHevc && !hevcSupported) {
        this.restart(false);
        return;
      }
      ws.send(encodeMp4Packet(this.cameraId, this.quality, true, this.mp4InitSegment));
    } else if (this.lastJpegFrame && ws.readyState === WebSocket.OPEN) {
      ws.send(encodeJpegPacket(this.cameraId, this.quality, this.lastJpegFrame));
    }

    if (wasEmpty) {
      this.stopped = false;
      this.startStatsTicker();
      void this.startFromBeginning();
    }
  }

  removeSubscriber(ws: WebSocket) {
    this.subscribers.delete(ws);
    if (this.subscribers.size === 0 && !this.idleTimer) {
      this.idleTimer = setTimeout(() => {
        if (this.subscribers.size === 0) {
          this.stop();
          this.onEmpty(this.key);
        }
      }, 3000);
    }
  }

  restart(clearHostCache = false) {
    const cam = nvrStore.getCameraById(this.cameraId);
    if (clearHostCache && cam) {
      hostRtspFailureCache.delete(cam.ip);
    }
    this.stopCurrentRunner();
    this.mp4InitSegment = null;
    this.mp4Meta = null;
    this.lastJpegFrame = null;
    this.candidateIndex = 0;
    this.primaryRtspError = '';
    this.attemptLog = [];
    if (this.subscribers.size > 0) {
      this.stopped = false;
      void this.startFromBeginning();
    }
  }

  stop() {
    this.stopped = true;
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (this.statsTimer) {
      clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
    this.stopCurrentRunner();
    this.subscribers.clear();
  }

  private startStatsTicker() {
    if (this.statsTimer) return;
    this.windowStart = Date.now();
    this.bytesInWindow = 0;
    this.framesInWindow = 0;

    this.statsTimer = setInterval(() => {
      if (this.stopped || this.subscribers.size === 0) return;
      const now = Date.now();
      const elapsedSec = Math.max(0.25, (now - this.windowStart) / 1000);
      this.measuredBitrateKbps = Math.round((this.bytesInWindow * 8) / (elapsedSec * 1000));
      if (this.activeTransport === 'isapi_http' || this.activeTransport === 'rtsp_mjpeg') {
        this.measuredFps = Math.max(0, Math.round((this.framesInWindow / elapsedSec) * 10) / 10);
      } else if (this.framesInWindow > 0) {
        // With frag_every_frame, framesInWindow ≈ real video FPS!
        this.measuredFps = Math.min(30, Math.max(1, Math.round((this.framesInWindow / elapsedSec) * 10) / 10));
      }
      this.bytesInWindow = 0;
      this.framesInWindow = 0;
      this.windowStart = now;

      if (this.lastStatus.state === 'live') {
        this.broadcastStatus(
          'live',
          this.activeTransport,
          this.lastStatus.detail,
          this.lastStatus.fallbackReason
        );
      }
    }, 1000);
  }

  private sendJson(ws: WebSocket, payload: StreamStatusPayload) {
    if (ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify(payload));
      } catch {
        // ignore
      }
    }
  }

  private broadcastStatus(
    state: StreamStatusPayload['state'],
    transport: ActiveTransport,
    detail: string,
    fallbackReason?: string
  ) {
    this.activeTransport = transport;
    const width = this.mp4Meta?.width || this.detectedProfile?.width || this.onvifStream?.width || undefined;
    const height = this.mp4Meta?.height || this.detectedProfile?.height || this.onvifStream?.height || undefined;

    this.lastStatus = {
      type: 'status',
      cameraId: this.cameraId,
      quality: this.quality,
      state,
      transport,
      detail,
      fps: this.measuredFps || this.detectedProfile?.maxFrameRate || undefined,
      bitrateKbps: this.measuredBitrateKbps || undefined,
      width,
      height,
      sourceCodec:
        this.mp4Meta?.sourceCodec && this.mp4Meta.sourceCodec !== 'UNKNOWN'
          ? this.mp4Meta.sourceCodec
          : this.detectedProfile?.codec && this.detectedProfile.codec !== 'UNKNOWN'
          ? this.detectedProfile.codec
          : this.onvifStream?.codec && this.onvifStream.codec !== 'UNKNOWN'
          ? this.onvifStream.codec
          : transport === 'isapi_http' || transport === 'rtsp_mjpeg'
          ? 'MJPEG'
          : undefined,
      mimeCodec: this.mp4Meta?.mimeCodec,
      fallbackReason: fallbackReason ?? this.lastStatus.fallbackReason,
      attempts: this.attemptLog.length > 0 ? this.attemptLog.slice(-6) : undefined,
    };

    const encoded = JSON.stringify(this.lastStatus);
    for (const ws of this.subscribers.keys()) {
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(encoded);
        } catch {
          // ignore
        }
      }
    }
  }

  private broadcastJpegFrame(jpeg: Buffer) {
    this.lastJpegFrame = jpeg;
    this.bytesInWindow += jpeg.length;
    this.framesInWindow += 1;

    const packet = encodeJpegPacket(this.cameraId, this.quality, jpeg);
    for (const ws of this.subscribers.keys()) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      if (ws.bufferedAmount > 512 * 1024) continue;
      try {
        ws.send(packet);
      } catch {
        // ignore
      }
    }
  }

  private broadcastMp4Chunk(chunk: Buffer, isInit: boolean) {
    this.bytesInWindow += chunk.length;
    if (!isInit) this.framesInWindow += 1;

    const packet = encodeMp4Packet(this.cameraId, this.quality, isInit, chunk);
    for (const ws of this.subscribers.keys()) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      if (!isInit && ws.bufferedAmount > 2 * 1024 * 1024) continue;
      try {
        ws.send(packet);
      } catch {
        // ignore
      }
    }
  }

  private stopCurrentRunner() {
    if (this.firstFrameTimer) {
      clearTimeout(this.firstFrameTimer);
      this.firstFrameTimer = null;
    }
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.isapiTimer) {
      clearTimeout(this.isapiTimer);
      this.isapiTimer = null;
    }
    if (this.ff) {
      const proc = this.ff;
      this.ff = null;
      try {
        proc.stdout?.removeAllListeners();
        proc.stderr?.removeAllListeners();
        proc.removeAllListeners();
        proc.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
  }

  private buildCandidates(
    cam: Camera,
    profile: HikvisionStreamChannelProfile | null,
    onvif: OnvifProfileStream | null,
    skipRtspDueToCache: boolean
  ): TransportCandidate[] {
    const mode: StreamTransportMode = cam.streamTransport || 'auto';
    const savedUrl = nvrStore.getSecretRtspUrl(cam.id, this.quality) || '';
    const password = nvrStore.getCameraPassword(cam.id) || '';
    const isHikvisionLike =
      cam.brandId === 'hikvision' ||
      cam.brandLabel.toLowerCase().includes('hik') ||
      cam.brandLabel.toLowerCase().includes('hiwatch') ||
      Boolean(profile) ||
      cam.deviceKind === 'dvr';

    const list: TransportCandidate[] = [];

    if (mode === 'isapi_http') {
      list.push({ kind: 'isapi_http', label: `HTTP ISAPI (порт ${cam.httpPort || 80})` });
      return list;
    }

    if (mode === 'auto' && skipRtspDueToCache && isHikvisionLike && isPrivateLanIpv4(cam.ip)) {
      list.push({ kind: 'isapi_http', label: `HTTP ISAPI (порт ${cam.httpPort || 80})` });
      return list;
    }

    // Build deduplicated ordered list of real RTSP URLs:
    // 0) If requested Sub stream is H.265 while Main stream on the same channel is ALREADY H.264
    //    (e.g. Hikvision DS-7108HQHI-K1), prioritize native Main H.264 (0% CPU, 25 FPS!)
    // 1) ONVIF GetStreamUri
    // 2) Standard Hikvision /Streaming/Channels/{ch}0{2|1}
    // 3) Saved primary URL
    // 4) Alternate /ISAPI/Streaming/channels/{ch}0{2|1}
    const orderedUrls: Array<{ url: string; tag: string; isNativeH264Main?: boolean }> = [];
    const seenUrls = new Set<string>();
    const pushUrl = (url: string | undefined, tag: string, isNativeH264Main = false) => {
      if (!url || seenUrls.has(url) || !isSafePrivateStreamUrl(url)) return;
      seenUrls.add(url);
      orderedUrls.push({ url, tag, isNativeH264Main });
    };

    const preferMainH264OverHevcSub =
      this.quality === 'sub' &&
      isHikvisionLike &&
      isPrivateLanIpv4(cam.ip) &&
      profile?.codec === 'H.265' &&
      this.mainChannelProfile?.codec === 'H.264';

    if (preferMainH264OverHevcSub) {
      pushUrl(buildHikvisionRtspUrl(cam, password, 'main', 'standard'), 'RTSP Main H.264', true);
    }
    if (onvif?.rtspUri) {
      pushUrl(onvif.rtspUri, 'ONVIF RTSP');
    }
    if (isHikvisionLike && isPrivateLanIpv4(cam.ip)) {
      pushUrl(buildHikvisionRtspUrl(cam, password, this.quality, 'standard'), 'RTSP /Channels');
    }
    pushUrl(savedUrl, 'RTSP');
    if (isHikvisionLike && isPrivateLanIpv4(cam.ip)) {
      pushUrl(buildHikvisionRtspUrl(cam, password, this.quality, 'isapi'), 'RTSP /ISAPI');
    }

    const hevcOk = this.allSubscribersSupportHevc();
    const detectedCodec = profile?.codec !== 'UNKNOWN' ? profile?.codec : onvif?.codec;
    const isKnownHevc = detectedCodec === 'H.265';
    const isSmartCodec = Boolean(profile?.smartCodec);

    const bestUrl = orderedUrls[0];
    const secondUrl = orderedUrls[1];

    const addPipelinesForUrl = (
      entry: { url: string; tag: string; isNativeH264Main?: boolean },
      rtspTransport: 'tcp' | 'udp'
    ) => {
      const entryIsHevc = entry.isNativeH264Main ? false : isKnownHevc;
      const entryIsSmart = entry.isNativeH264Main ? false : isSmartCodec;

      if ((entryIsHevc && !hevcOk) || entryIsSmart) {
        // Known H.265 on non-HEVC GPU -> go directly to low-latency H.265->H.264 fMP4
        list.push({
          kind: 'fmp4_transcode',
          rtspTransport,
          url: entry.url,
          label: `${entry.tag} (H.265→H.264)`,
        });
      } else {
        list.push({
          kind: 'fmp4_copy',
          rtspTransport,
          url: entry.url,
          label: entryIsHevc ? `${entry.tag} H.265` : `${entry.tag} H.264`,
        });
        list.push({
          kind: 'fmp4_transcode',
          rtspTransport,
          url: entry.url,
          label: `${entry.tag} (H.264 авто)`,
        });
      }
      // Tier 3: Direct FFmpeg RTSP -> HD MJPEG (15-20 FPS over port 554, bypassing MSE!)
      list.push({
        kind: 'rtsp_mjpeg',
        rtspTransport,
        url: entry.url,
        label: `${entry.tag} HD MJPEG`,
      });
    };

    if (mode === 'rtsp_udp') {
      if (bestUrl) addPipelinesForUrl(bestUrl, 'udp');
      return list;
    }

    if (mode === 'rtsp_tcp') {
      if (bestUrl) addPipelinesForUrl(bestUrl, 'tcp');
      if (secondUrl) {
        list.push({
          kind: isKnownHevc && !hevcOk ? 'fmp4_transcode' : 'fmp4_copy',
          rtspTransport: 'tcp',
          url: secondUrl.url,
          label: secondUrl.tag,
        });
      }
      return list;
    }

    // 'auto' resilient 4-tier strategy
    if (bestUrl) {
      addPipelinesForUrl(bestUrl, 'tcp');
    }
    if (secondUrl) {
      list.push({
        kind: isKnownHevc && !hevcOk ? 'fmp4_transcode' : 'fmp4_copy',
        rtspTransport: 'tcp',
        url: secondUrl.url,
        label: secondUrl.tag,
      });
    }

    if (isHikvisionLike && isPrivateLanIpv4(cam.ip)) {
      list.push({
        kind: 'isapi_http',
        label: `HTTP ISAPI (порт ${cam.httpPort || 80})`,
      });
    } else if (bestUrl) {
      list.push({
        kind: 'fmp4_copy',
        rtspTransport: 'udp',
        url: bestUrl.url,
        label: 'RTSP UDP',
      });
    }

    return list;
  }

  private async startFromBeginning() {
    const cam = nvrStore.getCameraById(this.cameraId);
    if (!cam) {
      this.broadcastStatus('error', 'none', 'Камера или канал DVR не найдены');
      return;
    }
    if (!isPrivateLanIpv4(cam.ip)) {
      this.broadcastStatus('error', 'none', 'Разрешены только локальные адреса LAN/Wi-Fi');
      return;
    }

    this.mp4InitSegment = null;
    this.mp4Meta = null;
    this.primaryRtspError = '';
    this.attemptLog = [];
    this.detectedProfile = null;
    this.onvifStream = null;

    // Anti-Lockout check: if this host recently returned 401/lock, pause immediately instead of hammering 8 channels!
    const existingLock = getHostAuthLock(cam.ip);
    if (existingLock) {
      this.broadcastStatus('error', 'none', existingLock.reason, existingLock.reason);
      return;
    }

    const password = nvrStore.getCameraPassword(cam.id) || '';
    const ch = cam.channelNumber || 1;
    const httpPort = cam.httpPort || 80;
    const username = cam.username || 'admin';
    const isHikvisionLike =
      cam.brandId === 'hikvision' ||
      cam.brandLabel.toLowerCase().includes('hik') ||
      cam.brandLabel.toLowerCase().includes('hiwatch') ||
      cam.deviceKind === 'dvr';

    // Parallel fast cached inspection: Hikvision ISAPI channel codecs (and ONVIF ONLY for non-Hikvision devices
    // so we never spam Hikvision with unauthorized ONVIF requests that trigger Illegal Login Lock!)
    const [profilesRes, onvifRes] = await Promise.all([
      inspectHikvisionStreamingChannels({ ip: cam.ip, httpPort, username, password }).catch(() => []),
      isHikvisionLike
        ? Promise.resolve(null)
        : resolveOnvifUriForChannel({
            ip: cam.ip,
            httpPort,
            username,
            password,
            channelNumber: ch,
            quality: this.quality,
          }).catch(() => null),
    ]);

    if (this.stopped || this.subscribers.size === 0) return;

    this.detectedProfile =
      profilesRes.find((p) => p.channelNumber === ch && p.quality === this.quality) ||
      profilesRes.find((p) => p.channelNumber === ch) ||
      null;
    this.mainChannelProfile =
      profilesRes.find((p) => p.channelNumber === ch && p.quality === 'main') || null;
    this.onvifStream = onvifRes;

    const cachedFail = hostRtspFailureCache.get(cam.ip);
    const skipRtsp = Boolean(
      cachedFail && Date.now() - cachedFail.at < HOST_CACHE_TTL_MS && (cam.streamTransport || 'auto') === 'auto'
    );
    if (skipRtsp && cachedFail) {
      this.primaryRtspError = cachedFail.reason;
    }

    this.candidates = this.buildCandidates(cam, this.detectedProfile, this.onvifStream, skipRtsp);
    this.candidateIndex = 0;

    if (this.candidates.length === 0) {
      this.broadcastStatus('error', 'none', 'Нет корректного URL потока для подключения');
      return;
    }

    this.runCandidate(cam, 0);
  }

  private advanceOrRetry(cam: Camera, reason: string, authLockMeta?: { locked?: boolean; unlockTimeSec?: number }) {
    if (this.stopped || this.subscribers.size === 0) return;
    this.stopCurrentRunner();

    const safeReason = maskCredentialsInText(reason);
    const isAuthFailure =
      Boolean(authLockMeta?.locked) || /401|unauthorized|заблокирован|неверный логин/i.test(safeReason);

    if (this.currentCandidate && this.currentCandidate.kind !== 'isapi_http') {
      const entry = `${this.currentCandidate.label}: ${safeReason}`;
      this.attemptLog.push(entry);
      // Keep the FIRST substantive RTSP error (from primary /Streaming/Channels or ONVIF), not overwritten by later fallbacks
      if (!this.primaryRtspError) {
        this.primaryRtspError = entry;
      }
    }

    // If we hit a hard HTTP ISAPI 401 or DVR lockout, engage Anti-Lockout pause immediately!
    if (isAuthFailure && (!this.currentCandidate || this.currentCandidate.kind === 'isapi_http' || authLockMeta?.locked)) {
      const pauseReason = authLockMeta?.locked
        ? safeReason
        : `${safeReason} — автоповторы приостановлены для защиты от 30-мин блокировки DVR. Обновите пароль в «Диагностика RTSP».`;
      hostAuthLockMap.set(cam.ip, {
        reason: pauseReason,
        at: Date.now(),
        unlockAt: authLockMeta?.unlockTimeSec ? Date.now() + authLockMeta.unlockTimeSec * 1000 : undefined,
      });
      this.broadcastStatus('error', 'none', pauseReason, pauseReason);
      return;
    }

    const nextIdx = this.candidateIndex + 1;
    if (nextIdx < this.candidates.length) {
      const nextCand = this.candidates[nextIdx];
      // Only cache host-level RTSP failure for genuine port-unreachable errors, NEVER for single-channel codec errors!
      const isHostUnreachable =
        /отклонил подключение|таймаут подключения|нет маршрута|401/i.test(this.primaryRtspError);
      if (nextCand.kind === 'isapi_http' && this.primaryRtspError && isHostUnreachable) {
        hostRtspFailureCache.set(cam.ip, { reason: this.primaryRtspError, at: Date.now() });
      }
      this.candidateIndex = nextIdx;
      this.runCandidate(cam, nextIdx);
      return;
    }

    const finalMsg = maskCredentialsInText(this.primaryRtspError || safeReason);
    if (/401|unauthorized|заблокирован|неверный логин/i.test(finalMsg)) {
      const pauseReason = `${finalMsg} — автоповторы приостановлены (защита от 30-мин блокировки DVR). Обновите пароль в «Диагностика RTSP».`;
      hostAuthLockMap.set(cam.ip, { reason: pauseReason, at: Date.now() });
      this.broadcastStatus('error', 'none', pauseReason, pauseReason);
      return;
    }

    // If host is unreachable (e.g. DHCP changed DVR IP) and we know its MAC, attempt SADP auto-healing!
    if (cam.macAddress && /таймаут|отклонил подключение|нет маршрута|timeout|EHOSTUNREACH|ECONNREFUSED/i.test(finalMsg)) {
      void tryAutoHealHostIpByMac(cam).then((healed) => {
        if (healed && !this.stopped && this.subscribers.size > 0) {
          this.restart(true);
        }
      });
    }

    this.broadcastStatus('error', 'none', finalMsg, finalMsg);
    this.retryTimer = setTimeout(() => {
      if (!this.stopped && this.subscribers.size > 0) {
        void this.startFromBeginning();
      }
    }, 6000);
  }

  private runCandidate(cam: Camera, idx: number) {
    if (this.stopped || this.subscribers.size === 0) return;
    const candidate = this.candidates[idx];
    if (!candidate) return;
    this.currentCandidate = candidate;

    const tentativeTransport: ActiveTransport =
      candidate.kind === 'isapi_http'
        ? 'isapi_http'
        : candidate.kind === 'rtsp_mjpeg'
        ? 'rtsp_mjpeg'
        : candidate.kind === 'fmp4_transcode'
        ? 'rtsp_transcode'
        : candidate.rtspTransport === 'udp'
        ? 'rtsp_udp'
        : 'rtsp_h264';

    this.broadcastStatus(
      'connecting',
      tentativeTransport,
      `Подключение (${candidate.label})…`,
      candidate.kind === 'isapi_http' ? this.primaryRtspError || undefined : undefined
    );

    if (candidate.kind === 'isapi_http') {
      this.runTurboIsapiPoller(cam, candidate.label);
      return;
    }

    const ffInfo = this.resolveFfmpeg();
    if (!ffInfo.available) {
      this.advanceOrRetry(
        cam,
        'FFmpeg не найден (в Windows .exe он встроен автоматически; переход на HTTP ISAPI…)'
      );
      return;
    }

    if (!candidate.url) {
      this.advanceOrRetry(cam, 'Пустой RTSP URL');
      return;
    }

    if (candidate.kind === 'rtsp_mjpeg') {
      this.runFfmpegRtspMjpeg(cam, candidate, ffInfo.bin);
      return;
    }

    this.runFfmpegFmp4(cam, candidate, ffInfo.bin);
  }

  private runFfmpegFmp4(cam: Camera, candidate: TransportCandidate, ffmpegBin: string) {
    const rtspTransport = candidate.rtspTransport || 'tcp';
    const isTranscode = candidate.kind === 'fmp4_transcode';

    // CRITICAL: frag_every_frame + flush_packets 1 flushes EVERY video frame immediately (<0.3s)
    // without ever waiting 4-8 seconds for the 2nd Hikvision H.265/H.265+ keyframe!
    const movFlags = 'empty_moov+default_base_moof+frag_every_frame+omit_tfhd_offset';

    let args: string[];
    if (isTranscode) {
      const targetScale = this.quality === 'main' ? 'scale=1280:-2' : 'scale=768:-2';
      const bitrate = this.quality === 'main' ? '2400k' : '950k';
      const maxrate = this.quality === 'main' ? '3200k' : '1300k';
      const bufsize = this.quality === 'main' ? '1200k' : '650k';
      args = [
        '-hide_banner',
        '-loglevel',
        'error',
        '-rtsp_transport',
        rtspTransport,
        '-analyzeduration',
        '5000000',
        '-probesize',
        '5000000',
        '-err_detect',
        'ignore_err',
        '-fflags',
        '+nobuffer+genpts+discardcorrupt',
        '-flags',
        'low_delay',
        '-i',
        candidate.url!,
        '-an',
        '-vf',
        targetScale,
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-tune',
        'zerolatency',
        '-profile:v',
        'baseline',
        '-pix_fmt',
        'yuv420p',
        '-g',
        '25',
        '-keyint_min',
        '25',
        '-sc_threshold',
        '0',
        '-b:v',
        bitrate,
        '-maxrate',
        maxrate,
        '-bufsize',
        bufsize,
        '-flush_packets',
        '1',
        '-f',
        'mp4',
        '-movflags',
        movFlags,
        'pipe:1',
      ];
    } else {
      const isHevcCopy = candidate.label.includes('H.265');
      args = [
        '-hide_banner',
        '-loglevel',
        'error',
        '-rtsp_transport',
        rtspTransport,
        '-analyzeduration',
        '5000000',
        '-probesize',
        '5000000',
        '-err_detect',
        'ignore_err',
        '-fflags',
        '+nobuffer+genpts+discardcorrupt',
        '-flags',
        'low_delay',
        '-i',
        candidate.url!,
        '-an',
        '-c:v',
        'copy',
        ...(isHevcCopy ? ['-tag:v', 'hvc1'] : []),
        '-flush_packets',
        '1',
        '-f',
        'mp4',
        '-movflags',
        movFlags,
        'pipe:1',
      ];
    }

    let gotFirstFragment = false;
    let stderrBuf = '';
    let acc: Buffer = Buffer.alloc(0);
    let initParts: Buffer[] = [];
    let initSent = false;
    let pendingMoof: Buffer | null = null;

    const proc = spawn(ffmpegBin, args, {
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.ff = proc;

    // Generous 10s startup window so long-GOP H.265/H.265+ streams never abort prematurely
    const timeoutMs = 10000;
    this.firstFrameTimer = setTimeout(() => {
      if (!gotFirstFragment && this.ff === proc && !this.stopped) {
        const msg = stderrBuf.trim()
          ? translateFfmpegError(stderrBuf)
          : `Нет RTSP-кадров за 10 сек (${candidate.label})`;
        this.advanceOrRetry(cam, msg);
      }
    }, timeoutMs);

    proc.stderr?.on('data', (chunk: Buffer) => {
      if (stderrBuf.length < 4096) {
        stderrBuf += chunk.toString('utf8');
      }
    });

    proc.stdout?.on('data', (chunk: Buffer) => {
      if (this.ff !== proc || this.stopped) return;
      acc = acc.length === 0 ? chunk : Buffer.concat([acc, chunk]);

      if (acc.length > 6 * 1024 * 1024) {
        acc = Buffer.alloc(0);
        pendingMoof = null;
        return;
      }

      while (acc.length >= 8) {
        let boxSize = acc.readUInt32BE(0);
        const boxType = acc.subarray(4, 8).toString('ascii');

        if (boxSize === 1) {
          if (acc.length < 16) break;
          const hi = acc.readUInt32BE(8);
          const lo = acc.readUInt32BE(12);
          boxSize = hi * 0x100000000 + lo;
        }
        if (boxSize < 8 || boxSize > 16 * 1024 * 1024) {
          acc = Buffer.alloc(0);
          break;
        }
        if (acc.length < boxSize) {
          break;
        }

        const box = Buffer.from(acc.subarray(0, boxSize));
        acc = acc.subarray(boxSize);

        if (!initSent) {
          if (boxType === 'ftyp' || boxType === 'moov') {
            initParts.push(box);
            if (boxType === 'moov') {
              const initSeg = Buffer.concat(initParts);
              const meta = parseMp4InitMetadata(initSeg);
              this.mp4Meta = meta;
              this.mp4InitSegment = initSeg;

              if (!isTranscode && meta.isHevc && !this.allSubscribersSupportHevc()) {
                this.advanceOrRetry(
                  cam,
                  'Поток в H.265 (HEVC), видеокарта без аппаратного HEVC — переход на H.264'
                );
                return;
              }

              initSent = true;
              const activeMode: ActiveTransport = isTranscode
                ? 'rtsp_transcode'
                : meta.isHevc
                ? 'rtsp_h265'
                : rtspTransport === 'udp'
                ? 'rtsp_udp'
                : 'rtsp_h264';

              const tipReason =
                isTranscode && (this.detectedProfile?.codec === 'H.265' || this.onvifStream?.codec === 'H.265')
                  ? 'Канал DVR работает в H.265 — переключение на H.264 в меню DVR дополнительно снизит нагрузку CPU'
                  : undefined;

              hostRtspFailureCache.delete(cam.ip);
              this.broadcastStatus('live', activeMode, candidate.label, tipReason);
              this.broadcastMp4Chunk(initSeg, true);
            }
          }
        } else {
          if (boxType === 'moof') {
            pendingMoof = box;
          } else if (boxType === 'mdat') {
            const frag = pendingMoof ? Buffer.concat([pendingMoof, box]) : box;
            pendingMoof = null;

            if (!gotFirstFragment) {
              gotFirstFragment = true;
              if (this.firstFrameTimer) {
                clearTimeout(this.firstFrameTimer);
                this.firstFrameTimer = null;
              }
            }
            this.broadcastMp4Chunk(frag, false);
          }
        }
      }
    });

    proc.on('error', (err) => {
      if (this.ff !== proc || this.stopped) return;
      this.advanceOrRetry(cam, `Ошибка запуска FFmpeg: ${err.message}`);
    });

    proc.on('close', (code) => {
      if (this.ff !== proc || this.stopped) return;
      const reason = stderrBuf.trim()
        ? translateFfmpegError(stderrBuf)
        : `Поток ${candidate.label} закрылся (код ${code ?? 0})`;
      this.advanceOrRetry(cam, reason);
    });
  }

  // Tier 3: Direct RTSP (port 554) -> high-FPS HD MJPEG over WebSocket (bypasses MSE if bitstream is quirky)
  private runFfmpegRtspMjpeg(cam: Camera, candidate: TransportCandidate, ffmpegBin: string) {
    const rtspTransport = candidate.rtspTransport || 'tcp';
    const targetFps = this.quality === 'main' ? '20' : '15';
    const scaleFilter = this.quality === 'main' ? 'fps=20,scale=1280:-2' : 'fps=15,scale=768:-2';
    const jpegQ = this.quality === 'main' ? '4' : '6';

    const args = [
      '-hide_banner',
      '-loglevel',
      'error',
      '-rtsp_transport',
      rtspTransport,
      '-analyzeduration',
      '5000000',
      '-probesize',
      '5000000',
      '-err_detect',
      'ignore_err',
      '-fflags',
      '+nobuffer+discardcorrupt',
      '-flags',
      'low_delay',
      '-i',
      candidate.url!,
      '-an',
      '-vf',
      scaleFilter,
      '-q:v',
      jpegQ,
      '-flush_packets',
      '1',
      '-f',
      'image2pipe',
      '-vcodec',
      'mjpeg',
      'pipe:1',
    ];

    let gotFirstFrame = false;
    let stderrBuf = '';
    let acc: Buffer = Buffer.alloc(0);

    const proc = spawn(ffmpegBin, args, {
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.ff = proc;

    this.firstFrameTimer = setTimeout(() => {
      if (!gotFirstFrame && this.ff === proc && !this.stopped) {
        const msg = stderrBuf.trim()
          ? translateFfmpegError(stderrBuf)
          : `Нет RTSP-кадров за 9 сек (${candidate.label})`;
        this.advanceOrRetry(cam, msg);
      }
    }, 9000);

    proc.stderr?.on('data', (chunk: Buffer) => {
      if (stderrBuf.length < 4096) stderrBuf += chunk.toString('utf8');
    });

    proc.stdout?.on('data', (chunk: Buffer) => {
      if (this.ff !== proc || this.stopped) return;
      acc = acc.length === 0 ? chunk : Buffer.concat([acc, chunk]);
      if (acc.length > 2 * 1024 * 1024) {
        acc = acc.subarray(acc.length - 512 * 1024);
      }

      while (true) {
        const start = acc.indexOf(Buffer.from([0xff, 0xd8]));
        if (start === -1) {
          acc = Buffer.alloc(0);
          break;
        }
        const end = acc.indexOf(Buffer.from([0xff, 0xd9]), start + 2);
        if (end === -1) {
          if (start > 0) acc = acc.subarray(start);
          break;
        }
        const frame = acc.subarray(start, end + 2);
        acc = acc.subarray(end + 2);

        if (frame.length > 256) {
          if (!gotFirstFrame) {
            gotFirstFrame = true;
            if (this.firstFrameTimer) {
              clearTimeout(this.firstFrameTimer);
              this.firstFrameTimer = null;
            }
            hostRtspFailureCache.delete(cam.ip);
            this.broadcastStatus('live', 'rtsp_mjpeg', `${candidate.label} (${targetFps} fps)`);
          }
          this.broadcastJpegFrame(frame);
        }
      }
    });

    proc.on('error', (err) => {
      if (this.ff !== proc || this.stopped) return;
      this.advanceOrRetry(cam, `Ошибка FFmpeg: ${err.message}`);
    });

    proc.on('close', (code) => {
      if (this.ff !== proc || this.stopped) return;
      const reason = stderrBuf.trim()
        ? translateFfmpegError(stderrBuf)
        : `Поток ${candidate.label} закрылся (код ${code ?? 0})`;
      this.advanceOrRetry(cam, reason);
    });
  }

  private runTurboIsapiPoller(cam: Camera, label: string) {
    const password = nvrStore.getCameraPassword(cam.id) || '';
    const ch = cam.channelNumber || 1;
    const httpPort = cam.httpPort || 80;
    let consecutiveFails = 0;
    let liveAnnounced = false;

    const minGapMs = this.quality === 'main' ? 18 : 35;

    const tick = async () => {
      if (this.stopped || this.subscribers.size === 0) return;
      const res = await fetchHikvisionIsapiPicture({
        ip: cam.ip,
        httpPort,
        channelNumber: ch,
        quality: this.quality,
        username: cam.username || 'admin',
        password,
        timeoutMs: 2200,
      });

      if (this.stopped || this.subscribers.size === 0) return;

      if (res.ok && res.buffer) {
        consecutiveFails = 0;
        hostAuthLockMap.delete(cam.ip);
        if (!liveAnnounced) {
          liveAnnounced = true;
          const fallbackHint =
            this.primaryRtspError ||
            (cam.streamTransport === 'isapi_http'
              ? undefined
              : 'RTSP не ответил — активен резервный HTTP ISAPI :80');
          this.broadcastStatus('live', 'isapi_http', label, fallbackHint);
        }
        this.broadcastJpegFrame(res.buffer);
        this.isapiTimer = setTimeout(tick, minGapMs);
      } else {
        consecutiveFails += 1;
        if (res.statusCode === 401 || consecutiveFails >= 4) {
          this.advanceOrRetry(
            cam,
            res.error || `HTTP ISAPI (порт ${httpPort}) недоступен (код ${res.statusCode})`,
            {
              locked: res.lockStatus === 'lock',
              unlockTimeSec: res.unlockTimeSec,
            }
          );
          return;
        }
        this.isapiTimer = setTimeout(tick, 250);
      }
    };

    void tick();
  }
}

export class NvrStreamHub {
  private wss: WebSocketServer;
  private workers = new Map<string, StreamWorker>();
  private socketSubs = new Map<WebSocket, Set<string>>();
  private resolveFfmpeg: () => FfmpegInfo;

  constructor(resolveFfmpeg: () => FfmpegInfo) {
    this.resolveFfmpeg = resolveFfmpeg;
    this.wss = new WebSocketServer({ noServer: true });

    this.wss.on('connection', (ws) => {
      this.socketSubs.set(ws, new Set());

      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw.toString('utf8')) as {
            type?: string;
            cameraId?: string;
            quality?: StreamQuality;
            hevcSupported?: boolean;
          };

          if (msg.type === 'retry_rtsp') {
            hostRtspFailureCache.clear();
            for (const worker of this.workers.values()) {
              worker.restart(true);
            }
            return;
          }

          if (!msg.cameraId || typeof msg.cameraId !== 'string') return;
          const quality: StreamQuality = msg.quality === 'sub' ? 'sub' : 'main';
          const key = `${msg.cameraId}::${quality}`;

          if (msg.type === 'subscribe') {
            this.subscribe(ws, msg.cameraId, quality, Boolean(msg.hevcSupported));
          } else if (msg.type === 'unsubscribe') {
            this.unsubscribe(ws, key);
          } else if (msg.type === 'restart') {
            const worker = this.workers.get(key);
            if (worker) {
              worker.restart(true);
            } else {
              this.subscribe(ws, msg.cameraId, quality, Boolean(msg.hevcSupported));
            }
          }
        } catch {
          // ignore malformed messages
        }
      });

      ws.on('close', () => {
        const subs = this.socketSubs.get(ws);
        if (subs) {
          for (const key of subs) {
            const worker = this.workers.get(key);
            worker?.removeSubscriber(ws);
          }
          this.socketSubs.delete(ws);
        }
      });

      ws.on('error', () => {
        // close event cleans up
      });
    });
  }

  attach(server: http.Server) {
    server.on('upgrade', (req, socket, head) => {
      const reqUrl = req.url || '';
      if (!reqUrl.startsWith('/ws/streams')) {
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => {
        this.wss.emit('connection', ws, req);
      });
    });
  }

  private subscribe(ws: WebSocket, cameraId: string, quality: StreamQuality, hevcSupported: boolean) {
    const key = `${cameraId}::${quality}`;
    const subs = this.socketSubs.get(ws);
    if (!subs) return;
    if (subs.has(key)) return;
    subs.add(key);

    let worker = this.workers.get(key);
    if (!worker) {
      worker = new StreamWorker(key, cameraId, quality, this.resolveFfmpeg, (emptyKey) => {
        this.workers.delete(emptyKey);
      });
      this.workers.set(key, worker);
    }
    worker.addSubscriber(ws, hevcSupported);
  }

  private unsubscribe(ws: WebSocket, key: string) {
    const subs = this.socketSubs.get(ws);
    if (subs) subs.delete(key);
    const worker = this.workers.get(key);
    worker?.removeSubscriber(ws);
  }

  clearHostLock(ip?: string) {
    clearHostAuthLock(ip);
  }

  restartCamera(cameraId: string) {
    const cam = nvrStore.getCameraById(cameraId);
    if (cam) clearHostAuthLock(cam.ip);
    for (const [key, worker] of this.workers.entries()) {
      if (key.startsWith(`${cameraId}::`)) {
        worker.restart(true);
      }
    }
  }

  stopCamera(cameraId: string) {
    for (const [key, worker] of this.workers.entries()) {
      if (key.startsWith(`${cameraId}::`)) {
        worker.stop();
        this.workers.delete(key);
      }
    }
  }

  retryAllRtsp() {
    clearHostAuthLock();
    for (const worker of this.workers.values()) {
      worker.restart(true);
    }
  }

  closeAll() {
    for (const worker of this.workers.values()) {
      worker.stop();
    }
    this.workers.clear();
    this.socketSubs.clear();
    try {
      this.wss.close();
    } catch {
      // ignore
    }
  }
}
