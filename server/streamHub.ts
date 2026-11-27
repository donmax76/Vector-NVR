import http from 'node:http';
import { spawn, type ChildProcess } from 'node:child_process';
import { WebSocketServer, WebSocket } from 'ws';
import { nvrStore } from './store.ts';
import {
  fetchHikvisionIsapiPicture,
  inspectHikvisionStreamingChannels,
  isPrivateLanIpv4,
  type HikvisionStreamChannelProfile,
} from './digestAuth.ts';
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
}

interface TransportCandidate {
  kind: 'fmp4_copy' | 'fmp4_transcode' | 'isapi_http';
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

function translateFfmpegError(stderrText: string): string {
  const lower = stderrText.toLowerCase();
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
    lower.includes('could not write header')
  ) {
    return 'Поток RTSP не декодируется (возможен H.265+ или Stream Encryption на DVR)';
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
  const lines = stderrText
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
  return tail ? tail.slice(0, 140) : 'Поток RTSP прерван';
}

function buildLegacyHikvisionRtsp(cam: Camera, password: string, quality: StreamQuality): string {
  const ch = cam.channelNumber || 1;
  const user = encodeURIComponent(cam.username || 'admin');
  const pass = password ? `:${encodeURIComponent(password)}` : '';
  const streamTag = quality === 'sub' ? 'sub' : 'main';
  return `rtsp://${user}${pass}@${cam.ip}:${cam.port || 554}/h264/ch${ch}/${streamTag}/av_stream`;
}

// Packet 0x01: JPEG frame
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

  // Locate avcC box for exact H.264 profile/level
  const avcIdx = initBuf.indexOf(Buffer.from('avcC', 'ascii'));
  if (avcIdx >= 4 && avcIdx + 8 < initBuf.length) {
    const profile = initBuf[avcIdx + 5];
    const compat = initBuf[avcIdx + 6];
    const level = initBuf[avcIdx + 7];
    mimeCodec = `video/mp4; codecs="avc1.${toHex2(profile)}${toHex2(compat)}${toHex2(level)}"`;
    sourceCodec = 'H.264';
    isHevc = false;
  } else {
    // Check for HEVC / H.265 (hvcC / hvc1 / hev1)
    const hvcIdx = initBuf.indexOf(Buffer.from('hvcC', 'ascii'));
    if (hvcIdx >= 4) {
      isHevc = true;
      sourceCodec = 'H.265';
      const hasHev1 = initBuf.indexOf(Buffer.from('hev1', 'ascii')) !== -1;
      mimeCodec = hasHev1 ? 'video/mp4; codecs="hev1.1.6.L93.B0"' : 'video/mp4; codecs="hvc1.1.6.L93.B0"';
    }
  }

  // Extract width/height from avc1/hvc1/hev1 VisualSampleEntry (bytes +24..+28 after box type)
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

// Host-level RTSP failure cache so channels 2..8 on the same DVR don't each burn timeouts
interface HostRtspFailure {
  reason: string;
  at: number;
}
const hostRtspFailureCache = new Map<string, HostRtspFailure>();
const HOST_CACHE_TTL_MS = 60_000;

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

  private bytesInWindow = 0;
  private framesInWindow = 0;
  private windowStart = Date.now();
  private measuredFps = 0;
  private measuredBitrateKbps = 0;
  private activeTransport: ActiveTransport = 'none';
  private lastRtspError = '';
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

    // Send latest status immediately
    this.sendJson(ws, this.lastStatus);

    // If native fMP4 is already running, immediately send cached init segment to the new viewer
    if (this.mp4InitSegment && ws.readyState === WebSocket.OPEN) {
      // If stream is HEVC native and the new viewer cannot decode HEVC, switch to H.264 transcode
      if (this.mp4Meta?.isHevc && !hevcSupported) {
        this.restart();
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
    this.lastRtspError = '';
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
      if (this.activeTransport === 'isapi_http') {
        this.measuredFps = Math.max(0, Math.round((this.framesInWindow / elapsedSec) * 10) / 10);
      } else if (this.framesInWindow > 0) {
        // fMP4 fragments per second gives a rough fallback estimate; client overrides with exact decoded FPS
        this.measuredFps = this.detectedProfile?.maxFrameRate || Math.min(25, Math.max(15, this.framesInWindow * 2));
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
    this.lastStatus = {
      type: 'status',
      cameraId: this.cameraId,
      quality: this.quality,
      state,
      transport,
      detail,
      fps: this.measuredFps || this.detectedProfile?.maxFrameRate || undefined,
      bitrateKbps: this.measuredBitrateKbps || undefined,
      width: this.mp4Meta?.width || this.detectedProfile?.width || undefined,
      height: this.mp4Meta?.height || this.detectedProfile?.height || undefined,
      sourceCodec:
        this.mp4Meta?.sourceCodec && this.mp4Meta.sourceCodec !== 'UNKNOWN'
          ? this.mp4Meta.sourceCodec
          : this.detectedProfile?.codec !== 'UNKNOWN'
          ? this.detectedProfile?.codec
          : transport === 'isapi_http'
          ? 'MJPEG'
          : undefined,
      mimeCodec: this.mp4Meta?.mimeCodec,
      fallbackReason: fallbackReason ?? this.lastStatus.fallbackReason,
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
      // Never drop init segments; only drop media fragments under extreme backpressure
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
    skipRtspDueToCache: boolean
  ): TransportCandidate[] {
    const mode: StreamTransportMode = cam.streamTransport || 'auto';
    const primaryUrl = nvrStore.getSecretRtspUrl(cam.id, this.quality) || '';
    const password = nvrStore.getCameraPassword(cam.id) || '';
    const isHikvisionLike =
      cam.brandId === 'hikvision' ||
      cam.brandLabel.toLowerCase().includes('hik') ||
      cam.brandLabel.toLowerCase().includes('hiwatch') ||
      cam.deviceKind === 'dvr';

    const list: TransportCandidate[] = [];

    if (mode === 'isapi_http') {
      list.push({ kind: 'isapi_http', label: `HTTP ISAPI (порт ${cam.httpPort || 80})` });
      return list;
    }

    // If this DVR IP just failed RTSP recently in auto mode, jump directly to Turbo ISAPI :80!
    if (mode === 'auto' && skipRtspDueToCache && isHikvisionLike && isPrivateLanIpv4(cam.ip)) {
      list.push({ kind: 'isapi_http', label: `HTTP ISAPI (порт ${cam.httpPort || 80})` });
      return list;
    }

    const hevcOk = this.allSubscribersSupportHevc();
    const isKnownHevc = profile?.codec === 'H.265';
    const isSmartCodec = Boolean(profile?.smartCodec);

    const addRtspPipelines = (url: string, rtspTransport: 'tcp' | 'udp', tag: string) => {
      if (!url || !isSafePrivateStreamUrl(url)) return;
      // If we already know the DVR is outputting H.265(+) and client GPU lacks HEVC MSE,
      // jump straight to ultra-low-latency H.265 -> H.264 transcode without wasting time on copy!
      if ((isKnownHevc && !hevcOk) || isSmartCodec) {
        list.push({
          kind: 'fmp4_transcode',
          rtspTransport,
          url,
          label: `${tag} (H.265→H.264)`,
        });
      } else {
        list.push({
          kind: 'fmp4_copy',
          rtspTransport,
          url,
          label: isKnownHevc ? `${tag} H.265` : `${tag} H.264`,
        });
        // Fallback transcode if copy fails (e.g. quirky SPS/PPS or SmartCodec)
        list.push({
          kind: 'fmp4_transcode',
          rtspTransport,
          url,
          label: `${tag} (H.264 авто)`,
        });
      }
    };

    if (mode === 'rtsp_udp') {
      addRtspPipelines(primaryUrl, 'udp', 'RTSP UDP');
      return list;
    }

    if (mode === 'rtsp_tcp') {
      addRtspPipelines(primaryUrl, 'tcp', 'RTSP TCP');
      if (isHikvisionLike && isPrivateLanIpv4(cam.ip)) {
        const legacy = buildLegacyHikvisionRtsp(cam, password, this.quality);
        if (legacy !== primaryUrl) {
          addRtspPipelines(legacy, 'tcp', 'RTSP Legacy');
        }
      }
      return list;
    }

    // 'auto' fast strategy:
    // 1) Primary RTSP TCP (native H.264 copy or H.265->H.264)
    // 2) Legacy Hikvision RTSP TCP copy (fast check)
    // 3) Turbo HTTP ISAPI :80 (Keep-Alive + Digest cache)
    addRtspPipelines(primaryUrl, 'tcp', 'RTSP');

    if (isHikvisionLike && isPrivateLanIpv4(cam.ip)) {
      const legacy = buildLegacyHikvisionRtsp(cam, password, this.quality);
      if (legacy !== primaryUrl && isSafePrivateStreamUrl(legacy)) {
        list.push({
          kind: isKnownHevc && !hevcOk ? 'fmp4_transcode' : 'fmp4_copy',
          rtspTransport: 'tcp',
          url: legacy,
          label: 'RTSP Legacy',
        });
      }
      list.push({
        kind: 'isapi_http',
        label: `HTTP ISAPI (порт ${cam.httpPort || 80})`,
      });
    } else if (primaryUrl && isSafePrivateStreamUrl(primaryUrl)) {
      list.push({
        kind: 'fmp4_copy',
        rtspTransport: 'udp',
        url: primaryUrl,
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
    this.lastRtspError = '';

    // Fast cached ISAPI channel codec introspection (H.264 vs H.265, width, height, FPS)
    const isHikvisionLike =
      cam.brandId === 'hikvision' ||
      cam.brandLabel.toLowerCase().includes('hik') ||
      cam.brandLabel.toLowerCase().includes('hiwatch') ||
      cam.deviceKind === 'dvr';

    this.detectedProfile = null;
    if (isHikvisionLike) {
      try {
        const password = nvrStore.getCameraPassword(cam.id) || '';
        const profiles = await inspectHikvisionStreamingChannels({
          ip: cam.ip,
          httpPort: cam.httpPort || 80,
          username: cam.username || 'admin',
          password,
        });
        const ch = cam.channelNumber || 1;
        this.detectedProfile =
          profiles.find((p) => p.channelNumber === ch && p.quality === this.quality) ||
          profiles.find((p) => p.channelNumber === ch) ||
          null;
      } catch {
        // non-fatal
      }
    }

    if (this.stopped || this.subscribers.size === 0) return;

    const cachedFail = hostRtspFailureCache.get(cam.ip);
    const skipRtsp = Boolean(
      cachedFail && Date.now() - cachedFail.at < HOST_CACHE_TTL_MS && (cam.streamTransport || 'auto') === 'auto'
    );
    if (skipRtsp && cachedFail) {
      this.lastRtspError = cachedFail.reason;
    }

    this.candidates = this.buildCandidates(cam, this.detectedProfile, skipRtsp);
    this.candidateIndex = 0;

    if (this.candidates.length === 0) {
      this.broadcastStatus('error', 'none', 'Нет корректного URL потока для подключения');
      return;
    }

    this.runCandidate(cam, 0);
  }

  private advanceOrRetry(cam: Camera, reason: string) {
    if (this.stopped || this.subscribers.size === 0) return;
    this.stopCurrentRunner();

    if (this.currentCandidate && this.currentCandidate.kind !== 'isapi_http') {
      this.lastRtspError = reason;
    }

    const nextIdx = this.candidateIndex + 1;
    if (nextIdx < this.candidates.length) {
      const nextCand = this.candidates[nextIdx];
      // If we are about to fall back from RTSP to ISAPI :80, remember on this host IP for 60s
      if (nextCand.kind === 'isapi_http' && this.lastRtspError) {
        hostRtspFailureCache.set(cam.ip, { reason: this.lastRtspError, at: Date.now() });
      }
      this.candidateIndex = nextIdx;
      this.runCandidate(cam, nextIdx);
      return;
    }

    this.broadcastStatus('error', 'none', reason, this.lastRtspError || undefined);
    this.retryTimer = setTimeout(() => {
      if (!this.stopped && this.subscribers.size > 0) {
        void this.startFromBeginning();
      }
    }, 5000);
  }

  private runCandidate(cam: Camera, idx: number) {
    if (this.stopped || this.subscribers.size === 0) return;
    const candidate = this.candidates[idx];
    if (!candidate) return;
    this.currentCandidate = candidate;

    const tentativeTransport: ActiveTransport =
      candidate.kind === 'isapi_http'
        ? 'isapi_http'
        : candidate.kind === 'fmp4_transcode'
        ? 'rtsp_transcode'
        : candidate.rtspTransport === 'udp'
        ? 'rtsp_udp'
        : 'rtsp_h264';

    this.broadcastStatus(
      'connecting',
      tentativeTransport,
      `Подключение (${candidate.label})…`,
      candidate.kind === 'isapi_http' ? this.lastRtspError || undefined : undefined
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

    this.runFfmpegFmp4(cam, candidate, ffInfo.bin);
  }

  private runFfmpegFmp4(cam: Camera, candidate: TransportCandidate, ffmpegBin: string) {
    const rtspTransport = candidate.rtspTransport || 'tcp';
    const isTranscode = candidate.kind === 'fmp4_transcode';

    let args: string[];
    if (isTranscode) {
      const targetScale = this.quality === 'main' ? 'scale=1280:-2' : 'scale=768:-2';
      const bitrate = this.quality === 'main' ? '2200k' : '900k';
      const maxrate = this.quality === 'main' ? '2800k' : '1200k';
      const bufsize = this.quality === 'main' ? '1200k' : '600k';
      args = [
        '-hide_banner',
        '-loglevel',
        'error',
        '-rtsp_transport',
        rtspTransport,
        '-analyzeduration',
        '800000',
        '-probesize',
        '800000',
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
        '-f',
        'mp4',
        '-movflags',
        'frag_keyframe+empty_moov+default_base_moof+omit_tfhd_offset',
        'pipe:1',
      ];
    } else {
      // Zero-transcode native H.264 / H.265 remux to fragmented MP4 (<1% CPU, up to 25 FPS!)
      args = [
        '-hide_banner',
        '-loglevel',
        'error',
        '-rtsp_transport',
        rtspTransport,
        '-analyzeduration',
        '600000',
        '-probesize',
        '600000',
        '-fflags',
        '+nobuffer+genpts+discardcorrupt',
        '-flags',
        'low_delay',
        '-i',
        candidate.url!,
        '-an',
        '-c:v',
        'copy',
        '-f',
        'mp4',
        '-movflags',
        'frag_keyframe+empty_moov+default_base_moof+omit_tfhd_offset',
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

    const timeoutMs = isTranscode ? 5200 : 4200;
    this.firstFrameTimer = setTimeout(() => {
      if (!gotFirstFragment && this.ff === proc && !this.stopped) {
        const msg = stderrBuf.trim()
          ? translateFfmpegError(stderrBuf)
          : `Нет RTSP-кадров за ${Math.round(timeoutMs / 1000)} сек (${candidate.label})`;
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

      // Safety cap on buffer growth
      if (acc.length > 6 * 1024 * 1024) {
        acc = Buffer.alloc(0);
        pendingMoof = null;
        return;
      }

      // Parse complete ISO BMFF (MP4) boxes
      while (acc.length >= 8) {
        let boxSize = acc.readUInt32BE(0);
        const boxType = acc.subarray(4, 8).toString('ascii');

        if (boxSize === 1) {
          // 64-bit extended box size
          if (acc.length < 16) break;
          const hi = acc.readUInt32BE(8);
          const lo = acc.readUInt32BE(12);
          boxSize = hi * 0x100000000 + lo;
        }
        if (boxSize < 8 || boxSize > 16 * 1024 * 1024) {
          // Stream desynced
          acc = Buffer.alloc(0);
          break;
        }
        if (acc.length < boxSize) {
          break; // wait for rest of box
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

              // If native copy discovered H.265/HEVC and the client GPU does NOT support HEVC MSE,
              // immediately advance to our H.265 -> H.264 ultrafast transcode candidate!
              if (!isTranscode && meta.isHevc && !this.allSubscribersSupportHevc()) {
                this.advanceOrRetry(
                  cam,
                  'Камера передаёт H.265 (HEVC), видеокарта ноутбука без аппаратного HEVC — переход на H.264'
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
                isTranscode && this.detectedProfile?.codec === 'H.265'
                  ? 'Канал DVR работает в H.265 — переключите на H.264 в меню DVR для 0% нагрузки на CPU'
                  : undefined;

              // Clear any stale host RTSP failure cache since RTSP succeeded!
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

  private runTurboIsapiPoller(cam: Camera, label: string) {
    const password = nvrStore.getCameraPassword(cam.id) || '';
    const ch = cam.channelNumber || 1;
    const httpPort = cam.httpPort || 80;
    let consecutiveFails = 0;
    let liveAnnounced = false;

    // Adaptive minimal yield: runs back-to-back over HTTP Keep-Alive + cached Digest nonce!
    // Pushes local LAN Hikvision ISAPI from 4 FPS up to 8-15 FPS!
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
        if (!liveAnnounced) {
          liveAnnounced = true;
          const fallbackHint =
            this.lastRtspError ||
            (cam.streamTransport === 'isapi_http'
              ? undefined
              : 'RTSP не ответил — активен ускоренный резервный HTTP ISAPI :80');
          this.broadcastStatus('live', 'isapi_http', label, fallbackHint);
        }
        this.broadcastJpegFrame(res.buffer);
        this.isapiTimer = setTimeout(tick, minGapMs);
      } else {
        consecutiveFails += 1;
        if (res.statusCode === 401 || consecutiveFails >= 4) {
          this.advanceOrRetry(
            cam,
            res.error || `HTTP ISAPI (порт ${httpPort}) недоступен (код ${res.statusCode})`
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
          // ignore malformed client messages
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

  restartCamera(cameraId: string) {
    const cam = nvrStore.getCameraById(cameraId);
    if (cam) hostRtspFailureCache.delete(cam.ip);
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
    hostRtspFailureCache.clear();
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
