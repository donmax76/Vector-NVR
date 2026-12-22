import http from 'node:http';
import { spawn, type ChildProcess } from 'node:child_process';
import { WebSocketServer, WebSocket } from 'ws';
import { nvrStore } from './store.ts';
import {
  clearHostAuthCaches,
  encodeRtspCredential,
  fetchHikvisionIsapiPicture,
  isPrivateLanIpv4,
  maskCredentialsInText,
} from './digestAuth.ts';
import { findDeviceIpByMacViaSadp } from './scanner.ts';
import { isLocalLanRequest } from './security.ts';
import { nvrLog } from './logger.ts';
import type { NvrArchiveRecorder } from './archiveRecorder.ts';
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
  kind: 'fmp4_copy' | 'fmp4_transcode' | 'isapi_http';
  rtspTransport?: 'tcp' | 'udp';
  url?: string;
  label: string;
  isSubFallback?: boolean;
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

// Packet 0x02: fMP4 chunk (flags: 1 = init segment, 2 = media batch starting with IDR keyframe, 0 = delta media batch)
function encodeMp4Packet(cameraId: string, quality: StreamQuality, flags: 0 | 1 | 2, mp4Data: Buffer): Buffer {
  const idBuf = Buffer.from(cameraId, 'utf8');
  const header = Buffer.allocUnsafe(5 + idBuf.length);
  header[0] = 0x02;
  header.writeUInt16BE(idBuf.length, 1);
  idBuf.copy(header, 3);
  header[3 + idBuf.length] = quality === 'main' ? 1 : 0;
  header[4 + idBuf.length] = flags;
  return Buffer.concat([header, mp4Data]);
}

/**
 * Inspects an ISO BMFF `moof` box (`traf` -> `tfhd` / `trun`) to determine whether
 * its first video sample is an IDR sync keyframe (`sample_is_non_sync_sample === 0`).
 */
export function isMoofKeyframe(moofBox: Buffer): boolean {
  if (moofBox.length < 16 || moofBox.subarray(4, 8).toString('ascii') !== 'moof') {
    return false;
  }

  let defaultSampleFlags: number | null = null;
  let firstSampleFlags: number | null = null;

  let pos = 8;
  while (pos + 8 <= moofBox.length) {
    const size = moofBox.readUInt32BE(pos);
    const type = moofBox.subarray(pos + 4, pos + 8).toString('ascii');
    if (size < 8 || pos + size > moofBox.length) break;

    if (type === 'traf') {
      let tPos = pos + 8;
      const tEnd = pos + size;
      while (tPos + 8 <= tEnd) {
        const subSize = moofBox.readUInt32BE(tPos);
        const subType = moofBox.subarray(tPos + 4, tPos + 8).toString('ascii');
        if (subSize < 8 || tPos + subSize > tEnd) break;

        if (subType === 'tfhd' && subSize >= 16) {
          const flags = moofBox.readUInt32BE(tPos + 8) & 0x00ffffff;
          let off = tPos + 16; // skip size(4) + type(4) + ver/flags(4) + track_id(4)
          if (flags & 0x000001) off += 8; // base_data_offset
          if (flags & 0x000002) off += 4; // sample_description_index
          if (flags & 0x000008) off += 4; // default_sample_duration
          if (flags & 0x000010) off += 4; // default_sample_size
          if ((flags & 0x000020) && off + 4 <= tPos + subSize) {
            defaultSampleFlags = moofBox.readUInt32BE(off);
          }
        } else if (subType === 'trun' && subSize >= 16) {
          const flags = moofBox.readUInt32BE(tPos + 8) & 0x00ffffff;
          const sampleCount = moofBox.readUInt32BE(tPos + 12);
          let off = tPos + 16;
          if (flags & 0x000001) off += 4; // data_offset
          if (flags & 0x000004) {
            // first_sample_flags present
            if (off + 4 <= tPos + subSize) {
              firstSampleFlags = moofBox.readUInt32BE(off);
            }
          } else if (sampleCount > 0 && (flags & 0x000400)) {
            // per-sample sample_flags present on sample 0
            if (flags & 0x000100) off += 4; // sample_duration
            if (flags & 0x000200) off += 4; // sample_size
            if (off + 4 <= tPos + subSize) {
              firstSampleFlags = moofBox.readUInt32BE(off);
            }
          }
        }

        tPos += subSize;
      }
    }

    pos += size;
  }

  const effectiveFlags = firstSampleFlags ?? defaultSampleFlags;
  if (effectiveFlags === null) return false;
  // ISO 14496-12: bit 16 = sample_is_non_sync_sample (0 => sync/IDR keyframe)
  const isNonSync = (effectiveFlags & 0x00010000) !== 0;
  const dependsOn = (effectiveFlags >>> 24) & 0x03;
  if (dependsOn === 2) return true;
  if (dependsOn === 1) return false;
  return !isNonSync;
}

/**
 * Inspects length-prefixed AVCC (H.264) / HVCC (H.265) NAL units inside an `mdat` box
 * to reliably identify genuine IDR keyframes even when FFmpeg omits `tfhd`/`trun` flags.
 */
export function isMdatKeyframe(mdatBox: Buffer, isHevc: boolean): boolean | null {
  if (mdatBox.length < 13 || mdatBox.subarray(4, 8).toString('ascii') !== 'mdat') {
    return null;
  }
  const boxSize32 = mdatBox.readUInt32BE(0);
  let pos = boxSize32 === 1 ? 16 : 8;
  let inspected = 0;

  while (pos + 5 <= mdatBox.length && inspected < 24) {
    const nalLen = mdatBox.readUInt32BE(pos);
    if (nalLen === 0 || pos + 4 + nalLen > mdatBox.length) {
      return null;
    }
    const header = mdatBox[pos + 4];
    if (isHevc) {
      const nalType = (header >>> 1) & 0x3f;
      if (nalType >= 16 && nalType <= 21) return true; // BLA / IDR / CRA IRAP keyframe
      if (nalType <= 9) return false; // non-IRAP VCL slice
    } else {
      const nalType = header & 0x1f;
      if (nalType === 5) return true; // H.264 IDR slice
      if (nalType === 1) return false; // H.264 non-IDR slice
    }
    pos += 4 + nalLen;
    inspected += 1;
  }
  return null;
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

// Per-host RTSP startup stagger (prevents 8 channels hitting Hikvision RTSP daemon at t=0ms)
const hostNextStartAt = new Map<string, number>();
export const RTSP_STAGGER_MS = 280;

export function reserveHostStartDelayMs(ip: string, now = Date.now()): number {
  const prev = hostNextStartAt.get(ip) || 0;
  const scheduled = Math.max(now, prev);
  hostNextStartAt.set(ip, scheduled + RTSP_STAGGER_MS);
  return Math.max(0, scheduled - now);
}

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
    hostNextStartAt.delete(ip);
    clearHostAuthCaches(ip);
  } else {
    hostAuthLockMap.clear();
    hostNextStartAt.clear();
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

interface SubscriberMeta {
  hevcSupported: boolean;
  needsKeyframe: boolean;
}

const WORKER_IDLE_KEEPALIVE_MS = 8_000;
const COALESCE_WINDOW_MS = 180;
const MAX_GOP_CACHE_BYTES = 3 * 1024 * 1024;
const WS_BACKPRESSURE_LIMIT_BYTES = 4 * 1024 * 1024;

class StreamWorker {
  readonly key: string;
  readonly cameraId: string;
  readonly quality: StreamQuality;
  private subscribers = new Map<WebSocket, SubscriberMeta>();
  private resolveFfmpeg: () => FfmpegInfo;
  private onEmpty: (key: string) => void;
  private archiveRecorder?: NvrArchiveRecorder;

  private ff: ChildProcess | null = null;
  private isapiTimer: NodeJS.Timeout | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private staggerTimer: NodeJS.Timeout | null = null;
  private firstFrameTimer: NodeJS.Timeout | null = null;
  private stallTimer: NodeJS.Timeout | null = null;
  private statsTimer: NodeJS.Timeout | null = null;
  private coalesceTimer: NodeJS.Timeout | null = null;

  private stopped = false;
  private started = false;
  private idleSince: number | null = null;
  private candidateIndex = 0;
  private candidates: TransportCandidate[] = [];
  private lastStatus: StreamStatusPayload;
  private lastJpegFrame: Buffer | null = null;
  private mp4InitSegment: Buffer | null = null;
  private mp4Meta: ParsedMp4Meta | null = null;

  // Server-side GOP keyframe cache (latest IDR keyframe -> current frame) for <50ms instant view / resync!
  private gopFragments: Buffer[] = [];
  private gopBytes = 0;

  // Outbound ~180ms fMP4 batch coalescer (cuts WebSocket + MSE overhead by 5x while keeping <0.3s latency)
  private pendingBatch: Buffer[] = [];
  private pendingBatchBytes = 0;
  private pendingBatchIsKey = false;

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
    onEmpty: (key: string) => void,
    archiveRecorder?: NvrArchiveRecorder
  ) {
    this.key = key;
    this.cameraId = cameraId;
    this.quality = quality;
    this.resolveFfmpeg = resolveFfmpeg;
    this.onEmpty = onEmpty;
    this.archiveRecorder = archiveRecorder;
    this.lastStatus = {
      type: 'status',
      cameraId,
      quality,
      state: 'connecting',
      transport: 'none',
      detail: 'Подключение к устройству…',
    };
  }

  isRecordingActive(): boolean {
    if (!this.archiveRecorder) return false;
    const settings = nvrStore.getPublicState().settings;
    if (this.quality !== settings.recordingQuality) return false;
    return this.archiveRecorder.shouldRecordCamera(this.cameraId);
  }

  get subscriberCount(): number {
    return this.subscribers.size;
  }

  get isIdle(): boolean {
    return this.subscribers.size === 0 && !this.isRecordingActive();
  }

  get idleTimestamp(): number {
    return this.idleSince ?? Number.MAX_SAFE_INTEGER;
  }

  ensureStartedForRecording() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    this.idleSince = null;
    if (!this.started) {
      this.started = true;
      this.stopped = false;
      this.startStatsTicker();
      void this.startFromBeginning();
    }
  }

  releaseIfIdleAndNotRecording() {
    if (this.subscribers.size === 0 && !this.isRecordingActive() && !this.idleTimer && this.started) {
      this.idleSince = Date.now();
      this.idleTimer = setTimeout(() => {
        if (this.subscribers.size === 0 && !this.isRecordingActive()) {
          this.stop();
          this.onEmpty(this.key);
        }
      }, WORKER_IDLE_KEEPALIVE_MS);
    }
  }

  private allSubscribersSupportHevc(): boolean {
    if (this.subscribers.size === 0) return false;
    for (const meta of this.subscribers.values()) {
      if (!meta.hevcSupported) return false;
    }
    return true;
  }

  private sendCachedGopToSubscriber(ws: WebSocket, sub: SubscriberMeta) {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (this.mp4InitSegment) {
      // Flush any queued delta batch to OTHER subscribers BEFORE sending this subscriber's GOP snapshot,
      // otherwise this subscriber would receive duplicate overlapping fragments 180ms later!
      sub.needsKeyframe = true;
      if (this.pendingBatch.length > 0 && !this.pendingBatchIsKey) {
        this.flushPendingBatch();
      }

      ws.send(encodeMp4Packet(this.cameraId, this.quality, 1, this.mp4InitSegment));
      if (this.gopFragments.length > 0) {
        const gopBlob =
          this.gopFragments.length === 1 ? this.gopFragments[0] : Buffer.concat(this.gopFragments);
        ws.send(encodeMp4Packet(this.cameraId, this.quality, 2, gopBlob));
        sub.needsKeyframe = false;
      } else {
        sub.needsKeyframe = true;
      }
    } else if (this.lastJpegFrame) {
      ws.send(encodeJpegPacket(this.cameraId, this.quality, this.lastJpegFrame));
    }
  }

  addSubscriber(ws: WebSocket, hevcSupported: boolean) {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    this.idleSince = null;

    const sub: SubscriberMeta = { hevcSupported, needsKeyframe: true };
    this.subscribers.set(ws, sub);

    this.sendJson(ws, this.lastStatus);

    if (this.mp4InitSegment && ws.readyState === WebSocket.OPEN) {
      if (this.mp4Meta?.isHevc && !hevcSupported) {
        this.restart(false);
        return;
      }
      this.sendCachedGopToSubscriber(ws, sub);
    } else if (this.lastJpegFrame && ws.readyState === WebSocket.OPEN) {
      ws.send(encodeJpegPacket(this.cameraId, this.quality, this.lastJpegFrame));
    }

    if (!this.started) {
      this.started = true;
      this.stopped = false;
      this.startStatsTicker();
      void this.startFromBeginning();
    }
  }

  // Instant local MSE recovery: replay cached [init + latest IDR GOP] WITHOUT killing server RTSP!
  resyncSubscriber(ws: WebSocket, hevcSupported = true) {
    if (ws.readyState !== WebSocket.OPEN) return;
    const sub = this.subscribers.get(ws);
    if (!sub) {
      this.addSubscriber(ws, hevcSupported);
      return;
    }
    this.sendJson(ws, this.lastStatus);
    this.sendCachedGopToSubscriber(ws, sub);
  }

  removeSubscriber(ws: WebSocket) {
    this.subscribers.delete(ws);
    if (this.subscribers.size === 0 && !this.isRecordingActive() && !this.idleTimer) {
      this.idleSince = Date.now();
      // Keep RTSP worker warm briefly (8s) for rapid view toggles, then free DVR RTSP slot promptly
      this.idleTimer = setTimeout(() => {
        if (this.subscribers.size === 0 && !this.isRecordingActive()) {
          this.stop();
          this.onEmpty(this.key);
        }
      }, WORKER_IDLE_KEEPALIVE_MS);
    }
  }

  restart(clearHostCache = false) {
    const cam = nvrStore.getCameraById(this.cameraId);
    if (clearHostCache && cam) {
      hostNextStartAt.delete(cam.ip);
    }
    this.stopCurrentRunner();
    this.mp4InitSegment = null;
    this.mp4Meta = null;
    this.lastJpegFrame = null;
    this.gopFragments = [];
    this.gopBytes = 0;
    this.candidateIndex = 0;
    this.primaryRtspError = '';
    this.attemptLog = [];
    if (this.subscribers.size > 0 || this.started) {
      this.stopped = false;
      this.started = true;
      void this.startFromBeginning();
    }
  }

  stop() {
    this.stopped = true;
    this.started = false;
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (this.statsTimer) {
      clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
    this.stopCurrentRunner();
    void this.archiveRecorder?.finalizeCamera(this.cameraId);
    this.gopFragments = [];
    this.gopBytes = 0;
    this.subscribers.clear();
  }

  private startStatsTicker() {
    if (this.statsTimer) return;
    this.windowStart = Date.now();
    this.bytesInWindow = 0;
    this.framesInWindow = 0;

    this.statsTimer = setInterval(() => {
      if (this.stopped || (this.subscribers.size === 0 && !this.isRecordingActive())) return;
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
    const width = this.mp4Meta?.width || undefined;
    const height = this.mp4Meta?.height || undefined;

    this.lastStatus = {
      type: 'status',
      cameraId: this.cameraId,
      quality: this.quality,
      state,
      transport,
      detail,
      fps: this.measuredFps || undefined,
      bitrateKbps: this.measuredBitrateKbps || undefined,
      width,
      height,
      sourceCodec:
        this.mp4Meta?.sourceCodec && this.mp4Meta.sourceCodec !== 'UNKNOWN'
          ? this.mp4Meta.sourceCodec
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

  private flushPendingBatch() {
    if (this.coalesceTimer) {
      clearTimeout(this.coalesceTimer);
      this.coalesceTimer = null;
    }
    if (this.pendingBatch.length === 0) return;

    const payload =
      this.pendingBatch.length === 1 ? this.pendingBatch[0] : Buffer.concat(this.pendingBatch);
    const isKeyBatch = this.pendingBatchIsKey;
    this.pendingBatch = [];
    this.pendingBatchBytes = 0;
    this.pendingBatchIsKey = false;

    const flags: 0 | 2 = isKeyBatch ? 2 : 0;
    const packet = encodeMp4Packet(this.cameraId, this.quality, flags, payload);

    for (const [ws, sub] of this.subscribers.entries()) {
      if (ws.readyState !== WebSocket.OPEN) continue;

      // GOP-safe backpressure: NEVER drop a middle P-frame! If congested, pause this subscriber until next IDR keyframe
      if (ws.bufferedAmount > WS_BACKPRESSURE_LIMIT_BYTES) {
        sub.needsKeyframe = true;
        continue;
      }

      if (sub.needsKeyframe) {
        if (!isKeyBatch) {
          continue;
        }
        sub.needsKeyframe = false;
      }

      try {
        ws.send(packet);
      } catch {
        // ignore
      }
    }
  }

  private enqueueMp4Fragment(frag: Buffer, isKeyframe: boolean) {
    this.bytesInWindow += frag.length;
    this.framesInWindow += 1;

    // Update server-side GOP cache (ONLY anchored at genuine IDR keyframes so resync/join always decodes cleanly!)
    if (isKeyframe) {
      // Flush previous GOP delta frames before starting a fresh keyframe batch
      if (this.pendingBatch.length > 0) {
        this.flushPendingBatch();
      }
      this.gopFragments = [frag];
      this.gopBytes = frag.length;
      this.pendingBatch.push(frag);
      this.pendingBatchBytes += frag.length;
      this.pendingBatchIsKey = true;
      // Flush keyframe immediately so new/resyncing viewers get sub-100ms lock
      this.flushPendingBatch();
      return;
    }

    if (this.gopFragments.length > 0 && this.gopBytes + frag.length <= MAX_GOP_CACHE_BYTES) {
      this.gopFragments.push(frag);
      this.gopBytes += frag.length;
    }

    this.pendingBatch.push(frag);
    this.pendingBatchBytes += frag.length;

    if (this.pendingBatchBytes >= 160 * 1024) {
      this.flushPendingBatch();
      return;
    }

    if (!this.coalesceTimer) {
      this.coalesceTimer = setTimeout(() => {
        this.coalesceTimer = null;
        this.flushPendingBatch();
      }, COALESCE_WINDOW_MS);
    }
  }

  private broadcastMp4Init(initSeg: Buffer) {
    this.bytesInWindow += initSeg.length;
    const packet = encodeMp4Packet(this.cameraId, this.quality, 1, initSeg);
    for (const [ws, sub] of this.subscribers.entries()) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      sub.needsKeyframe = true;
      try {
        ws.send(packet);
      } catch {
        // ignore
      }
    }
  }

  private stopCurrentRunner() {
    if (this.coalesceTimer) {
      clearTimeout(this.coalesceTimer);
      this.coalesceTimer = null;
    }
    this.pendingBatch = [];
    this.pendingBatchBytes = 0;
    this.pendingBatchIsKey = false;
    if (this.staggerTimer) {
      clearTimeout(this.staggerTimer);
      this.staggerTimer = null;
    }
    if (this.firstFrameTimer) {
      clearTimeout(this.firstFrameTimer);
      this.firstFrameTimer = null;
    }
    if (this.stallTimer) {
      clearTimeout(this.stallTimer);
      this.stallTimer = null;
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

  private buildCandidates(cam: Camera): TransportCandidate[] {
    const mode: StreamTransportMode = cam.streamTransport || 'auto';
    const savedUrl = nvrStore.getSecretRtspUrl(cam.id, this.quality) || '';
    const password = nvrStore.getCameraPassword(cam.id) || '';
    const isHikvisionLike =
      cam.brandId === 'hikvision' ||
      cam.brandLabel.toLowerCase().includes('hik') ||
      cam.brandLabel.toLowerCase().includes('hiwatch') ||
      cam.deviceKind === 'dvr';

    const list: TransportCandidate[] = [];

    // Port 80 HTTP ISAPI is ONLY used when explicitly chosen by the user — NEVER during normal RTSP viewing!
    if (mode === 'isapi_http') {
      list.push({ kind: 'isapi_http', label: `HTTP ISAPI (порт ${cam.httpPort || 80})` });
      return list;
    }

    const orderedUrls: Array<{ url: string; tag: string }> = [];
    const seenUrls = new Set<string>();
    const pushUrl = (url: string | undefined, tag: string) => {
      if (!url || seenUrls.has(url) || !isSafePrivateStreamUrl(url)) return;
      seenUrls.add(url);
      orderedUrls.push({ url, tag });
    };

    if (isHikvisionLike && isPrivateLanIpv4(cam.ip)) {
      pushUrl(buildHikvisionRtspUrl(cam, password, this.quality, 'standard'), 'RTSP :554');
    }
    pushUrl(savedUrl, 'RTSP');
    if (isHikvisionLike && isPrivateLanIpv4(cam.ip)) {
      pushUrl(buildHikvisionRtspUrl(cam, password, this.quality, 'isapi'), 'RTSP /ISAPI');
    }

    const bestUrl = orderedUrls[0];
    const secondUrl = orderedUrls[1];
    if (!bestUrl) return list;

    const rtspTransport: 'tcp' | 'udp' = mode === 'rtsp_udp' ? 'udp' : 'tcp';

    // 1) Primary zero-CPU direct passthrough (-c:v copy, exact native resolution)
    list.push({
      kind: 'fmp4_copy',
      rtspTransport,
      url: bestUrl.url,
      label: `${bestUrl.tag} (${rtspTransport.toUpperCase()})`,
    });

    // 2) Alternate RTSP URL passthrough (only in TCP/Auto when distinct)
    // NOTE: Never add an automatic H.265->H.264 transcode fallback for RTSP errors!
    // Transcode is spawned dynamically ONLY if an actual hvcC (H.265) init header is received without GPU HEVC.
    if (secondUrl && rtspTransport === 'tcp') {
      list.push({
        kind: 'fmp4_copy',
        rtspTransport: 'tcp',
        url: secondUrl.url,
        label: `${secondUrl.tag} (TCP)`,
      });
    }

    // 3) In 'auto' mode, add RTSP UDP fallback in case TCP interleaved fails on specific routers/DVRs
    if (mode === 'auto') {
      list.push({
        kind: 'fmp4_copy',
        rtspTransport: 'udp',
        url: bestUrl.url,
        label: `${bestUrl.tag} (UDP)`,
      });
    }

    // 4) Auto-failover Main -> Sub: if a Main RTSP stream fails to deliver keyframes (e.g. overloaded Hikvision DVR),
    //    fall back to the lighter Sub RTSP stream (X02) instead of leaving the tile black!
    if (this.quality === 'main') {
      const savedSubUrl = nvrStore.getSecretRtspUrl(cam.id, 'sub') || '';
      const subCandidateUrl =
        (isHikvisionLike && isPrivateLanIpv4(cam.ip)
          ? buildHikvisionRtspUrl(cam, password, 'sub', 'standard')
          : '') || savedSubUrl;
      if (subCandidateUrl && !seenUrls.has(subCandidateUrl) && isSafePrivateStreamUrl(subCandidateUrl)) {
        seenUrls.add(subCandidateUrl);
        list.push({
          kind: 'fmp4_copy',
          rtspTransport: 'tcp',
          url: subCandidateUrl,
          label: 'RTSP Sub (авто)',
          isSubFallback: true,
        });
      }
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
    this.gopFragments = [];
    this.gopBytes = 0;
    this.primaryRtspError = '';
    this.attemptLog = [];

    const camTag = `${cam.name} [${this.quality}]`;

    // Anti-Lockout check: if this host recently returned 401/lock, pause immediately instead of hammering 8 channels!
    const existingLock = getHostAuthLock(cam.ip);
    if (existingLock) {
      nvrLog.warn('RTSP', `Запуск приостановлен (Anti-Lockout): ${existingLock.reason}`, { camera: camTag });
      this.broadcastStatus('error', 'none', existingLock.reason, existingLock.reason);
      return;
    }

    if (this.stopped) return;

    // 100% direct RTSP :554 startup — ZERO port-80 WebSession / ISAPI / ONVIF requests!
    this.candidates = this.buildCandidates(cam);
    this.candidateIndex = 0;

    if (this.candidates.length === 0) {
      nvrLog.error('RTSP', 'Нет корректного URL потока для подключения', { camera: camTag });
      this.broadcastStatus('error', 'none', 'Нет корректного URL потока для подключения');
      return;
    }

    const firstCandidate = this.candidates[0];
    const delayMs = firstCandidate.kind === 'isapi_http' ? 0 : reserveHostStartDelayMs(cam.ip);

    nvrLog.info('RTSP', `Старт потока (${cam.ip}:${cam.port}, mode=${cam.streamTransport || 'auto'}, candidates=${this.candidates.length}, stagger=${delayMs}ms)`, {
      camera: camTag,
    });

    if (delayMs > 0) {
      this.broadcastStatus(
        'connecting',
        firstCandidate.rtspTransport === 'udp' ? 'rtsp_udp' : 'rtsp_h264',
        `Очередь RTSP (${firstCandidate.label})…`
      );
      this.staggerTimer = setTimeout(() => {
        this.staggerTimer = null;
        if (!this.stopped) {
          this.runCandidate(cam, 0);
        }
      }, delayMs);
      return;
    }

    this.runCandidate(cam, 0);
  }

  private advanceOrRetry(
    cam: Camera,
    reason: string,
    authLockMeta?: { locked?: boolean; unlockTimeSec?: number; jumpToTranscode?: boolean }
  ) {
    if (this.stopped) return;
    this.stopCurrentRunner();

    const camTag = `${cam.name} [${this.quality}]`;
    const safeReason = maskCredentialsInText(reason);
    const isAuthFailure =
      Boolean(authLockMeta?.locked) || /401|unauthorized|заблокирован|неверный логин/i.test(safeReason);

    if (this.currentCandidate && this.currentCandidate.kind !== 'isapi_http') {
      const entry = `${this.currentCandidate.label}: ${safeReason}`;
      this.attemptLog.push(entry);
      if (!this.primaryRtspError) {
        this.primaryRtspError = entry;
      }
    }

    nvrLog.warn('RTSP', `Кандидат ${this.currentCandidate?.label || '?'} завершён: ${safeReason}`, {
      camera: camTag,
    });

    // Immediate Anti-Lockout pause on 401 or DVR lockout (never spam all 8 channels with bad credentials!)
    if (isAuthFailure) {
      const pauseReason = authLockMeta?.locked
        ? safeReason
        : `${safeReason} — автоповторы приостановлены для защиты от 30-мин блокировки DVR. Обновите пароль в «Диагностика RTSP».`;
      hostAuthLockMap.set(cam.ip, {
        reason: pauseReason,
        at: Date.now(),
        unlockAt: authLockMeta?.unlockTimeSec ? Date.now() + authLockMeta.unlockTimeSec * 1000 : undefined,
      });
      nvrLog.error('RTSP', `Anti-Lockout активирован для ${cam.ip}: ${pauseReason}`, { camera: camTag });
      this.broadcastStatus('error', 'none', pauseReason, pauseReason);
      return;
    }

    // ONLY when an actual H.265 (hvcC) header arrived on a GPU without HEVC support, spawn a dynamic transcode candidate
    if (authLockMeta?.jumpToTranscode && this.currentCandidate?.url) {
      const dynamicCandidate: TransportCandidate = {
        kind: 'fmp4_transcode',
        rtspTransport: this.currentCandidate.rtspTransport || 'tcp',
        url: this.currentCandidate.url,
        label: `${this.currentCandidate.label} (H.265→H.264)`,
      };
      this.candidates.push(dynamicCandidate);
      const transcodeIdx = this.candidates.length - 1;
      nvrLog.info('RTSP', `Обнаружен реальный H.265 без аппаратного HEVC — запуск конвертации H.265→H.264`, {
        camera: camTag,
      });
      this.candidateIndex = transcodeIdx;
      this.runCandidate(cam, transcodeIdx);
      return;
    }

    const nextIdx = this.candidateIndex + 1;
    if (nextIdx < this.candidates.length) {
      this.candidateIndex = nextIdx;
      this.runCandidate(cam, nextIdx);
      return;
    }

    const finalMsg = maskCredentialsInText(this.primaryRtspError || safeReason);
    nvrLog.error('RTSP', `Все кандидаты исчерпаны: ${finalMsg}`, { camera: camTag });

    // If host is unreachable (e.g. DHCP changed DVR IP) and we know its MAC, attempt SADP auto-healing!
    if (cam.macAddress && /таймаут|отклонил подключение|нет маршрута|timeout|EHOSTUNREACH|ECONNREFUSED/i.test(finalMsg)) {
      void tryAutoHealHostIpByMac(cam).then((healed) => {
        if (healed && !this.stopped && (this.subscribers.size > 0 || this.isRecordingActive())) {
          nvrLog.info('RTSP', `SADP автовосстановление обновило IP для MAC ${cam.macAddress}`, { camera: camTag });
          this.restart(true);
        }
      });
    }

    this.broadcastStatus('error', 'none', finalMsg, finalMsg);
    const retryJitterMs = 4500 + ((cam.channelNumber || 1) % 8) * 350;
    this.retryTimer = setTimeout(() => {
      if (!this.stopped && (this.subscribers.size > 0 || this.isRecordingActive())) {
        void this.startFromBeginning();
      }
    }, retryJitterMs);
  }

  private runCandidate(cam: Camera, idx: number) {
    if (this.stopped) return;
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
        'FFmpeg не найден (в Windows .exe он встроен автоматически; проверьте путь к ffmpeg.exe)'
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
    const camTag = `${cam.name} [${this.quality}]`;
    const startedAt = Date.now();

    // CRITICAL: Do NOT pass version-specific -rw_timeout / -stimeout flags that break FFmpeg 5/6/7/8!
    // Connection and live stalls are supervised cleanly by firstFrameTimer (11s) and stallTimer (15s).
    const movFlags = 'empty_moov+default_base_moof+frag_every_frame+omit_tfhd_offset';

    let args: string[];
    if (isTranscode) {
      args = [
        '-hide_banner',
        '-loglevel',
        'error',
        '-rtsp_transport',
        rtspTransport,
        '-analyzeduration',
        '1500000',
        '-probesize',
        '1500000',
        '-err_detect',
        'ignore_err',
        '-fflags',
        '+nobuffer+genpts',
        '-flags',
        'low_delay',
        '-i',
        candidate.url!,
        '-an',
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
        '-crf',
        '24',
        '-maxrate',
        this.quality === 'sub' ? '1200k' : '2500k',
        '-bufsize',
        this.quality === 'sub' ? '600k' : '1200k',
        '-flush_packets',
        '1',
        '-f',
        'mp4',
        '-movflags',
        movFlags,
        'pipe:1',
      ];
    } else {
      // Zero-CPU direct passthrough (-c:v copy) with fast 1.5s/1.5MB probe so moov arrives quickly without dropping initial IDR packets
      args = [
        '-hide_banner',
        '-loglevel',
        'error',
        '-rtsp_transport',
        rtspTransport,
        '-analyzeduration',
        '1500000',
        '-probesize',
        '1500000',
        '-err_detect',
        'ignore_err',
        '-fflags',
        '+nobuffer+genpts',
        '-flags',
        'low_delay',
        '-i',
        candidate.url!,
        '-an',
        '-c:v',
        'copy',
        '-flush_packets',
        '1',
        '-f',
        'mp4',
        '-movflags',
        movFlags,
        'pipe:1',
      ];
    }

    nvrLog.info('FFMPEG', `Spawn (${candidate.label})`, {
      camera: camTag,
      detail: `${ffmpegBin} ${args.join(' ')}`,
    });

    let gotFirstFragment = false;
    let moovReceivedAt = 0;
    let stderrBuf = '';
    let acc: Buffer = Buffer.alloc(0);
    let initParts: Buffer[] = [];
    let initSent = false;
    let pendingMoof: Buffer | null = null;

    const proc = spawn(ffmpegBin, args, {
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.ff = proc;

    const resetStallWatchdog = () => {
      if (this.stallTimer) clearTimeout(this.stallTimer);
      this.stallTimer = setTimeout(() => {
        if (this.ff === proc && !this.stopped) {
          const msg = `Поток завис (нет данных от FFmpeg 18 сек, ${candidate.label})`;
          nvrLog.error('FFMPEG', msg, {
            camera: camTag,
            detail: stderrBuf.trim() || undefined,
          });
          this.advanceOrRetry(cam, msg);
        }
      }, 18_000);
    };

    // Two-stage startup watchdog:
    // Stage 1: 12s to complete RTSP handshake and receive `moov` header.
    // Stage 2: once `moov` arrives, extend by +14s so Hikvision DVRs with long 4-10s Smart H.264+ GOPs are NEVER prematurely killed!
    const armFirstFrameWatchdog = (ms: number, stageLabel: string) => {
      if (this.firstFrameTimer) {
        clearTimeout(this.firstFrameTimer);
      }
      this.firstFrameTimer = setTimeout(() => {
        if (!gotFirstFragment && this.ff === proc && !this.stopped) {
          const msg = stderrBuf.trim()
            ? translateFfmpegError(stderrBuf)
            : `Нет ${stageLabel} за ${Math.round(ms / 1000)} сек (${candidate.label})`;
          nvrLog.error('FFMPEG', `Таймаут первого кадра (${ms}ms, ${stageLabel}): ${msg}`, {
            camera: camTag,
            detail: stderrBuf.trim() || `stderr пуст (${stageLabel})`,
          });
          this.advanceOrRetry(cam, msg);
        }
      }, ms);
    };

    armFirstFrameWatchdog(12_000, 'заголовка RTSP');

    proc.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      if (stderrBuf.length < 8192) {
        stderrBuf += text;
      }
      const trimmed = text.trim();
      if (trimmed) {
        nvrLog.warn('FFMPEG', `stderr: ${trimmed}`, { camera: camTag });
      }
    });

    proc.stdout?.on('data', (chunk: Buffer) => {
      if (this.ff !== proc || this.stopped) return;
      if (gotFirstFragment) {
        resetStallWatchdog();
      }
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

              nvrLog.info(
                'FFMPEG',
                `Получен заголовок moov за ${Date.now() - startedAt}ms: codec=${meta.sourceCodec} ${meta.width}x${meta.height}`,
                { camera: camTag, detail: `mime=${meta.mimeCodec} | isHevc=${meta.isHevc}` }
              );

              if (!isTranscode && meta.isHevc && !this.allSubscribersSupportHevc()) {
                this.advanceOrRetry(
                  cam,
                  'Поток реально в H.265 (HEVC), видеокарта без аппаратного HEVC — переход на H.264',
                  { jumpToTranscode: true }
                );
                return;
              }

              initSent = true;
              moovReceivedAt = Date.now();
              // Extend Stage 2 watchdog so streams with 4-10s GOP intervals finish delivering their first IDR cleanly!
              armFirstFrameWatchdog(14_000, 'IDR-кадра после moov');

              const activeMode: ActiveTransport = isTranscode
                ? 'rtsp_transcode'
                : meta.isHevc
                ? 'rtsp_h265'
                : rtspTransport === 'udp'
                ? 'rtsp_udp'
                : 'rtsp_h264';

              const tipReason = candidate.isSubFallback
                ? 'Основной поток Main не ответил — активен резервный RTSP Sub'
                : isTranscode
                ? 'Канал DVR реально передаёт H.265 — переключение доп. потока на H.264 в меню DVR снизит нагрузку CPU'
                : undefined;

              this.broadcastStatus('live', activeMode, candidate.label, tipReason);
              this.broadcastMp4Init(initSeg);
            }
          }
        } else {
          if (boxType === 'moof') {
            pendingMoof = box;
          } else if (boxType === 'mdat') {
            const moofBox = pendingMoof;
            const frag = moofBox ? Buffer.concat([moofBox, box]) : box;
            pendingMoof = null;

            const isHevc = Boolean(this.mp4Meta?.isHevc);
            const mdatKey = isMdatKeyframe(box, isHevc);
            const moofKey = moofBox ? isMoofKeyframe(moofBox) : false;
            const isKey = mdatKey !== null ? mdatKey : moofKey;

            // Drop leading mid-GOP P-frames for up to 6s AFTER `moov` so Chromium MSE always starts on a genuine IDR keyframe
            if (!gotFirstFragment && !isKey && Date.now() - (moovReceivedAt || startedAt) < 6000) {
              continue;
            }

            if (!gotFirstFragment) {
              gotFirstFragment = true;
              if (this.firstFrameTimer) {
                clearTimeout(this.firstFrameTimer);
                this.firstFrameTimer = null;
              }
              resetStallWatchdog();
              nvrLog.info(
                'RTSP',
                `LIVE! Первый ${isKey ? 'IDR-' : ''}кадр получен за ${Date.now() - startedAt}ms (после moov: ${
                  moovReceivedAt ? Date.now() - moovReceivedAt : 0
                }ms, ${candidate.label})`,
                { camera: camTag }
              );
            }
            const effectiveKey = isKey || this.gopFragments.length === 0;
            if (this.mp4InitSegment) {
              this.archiveRecorder?.ingestMp4Fragment(
                this.cameraId,
                this.quality,
                this.mp4InitSegment,
                frag,
                effectiveKey
              );
            }
            this.enqueueMp4Fragment(frag, effectiveKey);
          }
        }
      }
    });

    proc.on('error', (err) => {
      if (this.ff !== proc || this.stopped) return;
      nvrLog.error('FFMPEG', `Ошибка процесса FFmpeg: ${err.message}`, { camera: camTag });
      this.advanceOrRetry(cam, `Ошибка запуска FFmpeg: ${err.message}`);
    });

    proc.on('close', (code, signal) => {
      if (this.ff !== proc || this.stopped) return;
      const reason = stderrBuf.trim()
        ? translateFfmpegError(stderrBuf)
        : `Поток ${candidate.label} закрылся (код ${code ?? 'null'}, сигнал ${signal ?? 'none'})`;
      nvrLog.error('FFMPEG', `Процесс завершился (code=${code ?? 'null'}, signal=${signal ?? 'none'}): ${reason}`, {
        camera: camTag,
        detail: stderrBuf.trim() || undefined,
      });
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
  private socketAlive = new WeakMap<WebSocket, boolean>();
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private closeHooks: Array<() => void> = [];
  private resolveFfmpeg: () => FfmpegInfo;
  private archiveRecorder?: NvrArchiveRecorder;

  constructor(resolveFfmpeg: () => FfmpegInfo, archiveRecorder?: NvrArchiveRecorder) {
    this.resolveFfmpeg = resolveFfmpeg;
    this.archiveRecorder = archiveRecorder;
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

    this.heartbeatTimer = setInterval(() => {
      for (const ws of this.wss.clients) {
        if (this.socketAlive.get(ws) === false) {
          try {
            ws.terminate();
          } catch {
            // ignore
          }
          continue;
        }
        this.socketAlive.set(ws, false);
        try {
          ws.ping();
        } catch {
          // ignore
        }
      }
    }, 15_000);
    if (this.heartbeatTimer.unref) this.heartbeatTimer.unref();

    this.wss.on('connection', (ws) => {
      this.socketSubs.set(ws, new Set());
      this.socketAlive.set(ws, true);

      ws.on('pong', () => {
        this.socketAlive.set(ws, true);
      });

      ws.on('message', (raw) => {
        this.socketAlive.set(ws, true);
        try {
          const msg = JSON.parse(raw.toString('utf8')) as {
            type?: string;
            cameraId?: string;
            quality?: StreamQuality;
            hevcSupported?: boolean;
          };

          if (msg.type === 'retry_rtsp') {
            clearHostAuthLock();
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
          } else if (msg.type === 'resync') {
            const worker = this.workers.get(key);
            const subs = this.socketSubs.get(ws);
            if (subs) subs.add(key);
            if (worker) {
              worker.resyncSubscriber(ws, Boolean(msg.hevcSupported));
            } else {
              this.subscribe(ws, msg.cameraId, quality, Boolean(msg.hevcSupported));
            }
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
    const allowProxyAdmin =
      process.env.VEKTOR_ALLOW_PROXY_ADMIN === '1' || Boolean(process.env.K_SERVICE);
    server.on('upgrade', (req, socket, head) => {
      const reqUrl = req.url || '';
      if (!reqUrl.startsWith('/ws/streams')) {
        return;
      }
      if (!allowProxyAdmin && !isLocalLanRequest(req)) {
        try {
          socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        } catch {
          // ignore
        }
        socket.destroy();
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => {
        this.wss.emit('connection', ws, req);
      });
    });
  }

  /**
   * Ensures every camera enabled for continuous/scheduled/motion recording has a live
   * StreamWorker running in the configured recording quality (even when 0 browsers are watching),
   * and releases idle workers when recording is turned off.
   */
  syncRecordingWorkers() {
    if (!this.archiveRecorder) return;
    const state = nvrStore.getPublicState();
    const recQuality: StreamQuality = state.settings.recordingQuality === 'sub' ? 'sub' : 'main';

    for (const cam of state.cameras) {
      const shouldRec = this.archiveRecorder.shouldRecordCamera(cam.id);
      const key = `${cam.id}::${recQuality}`;
      const otherKey = `${cam.id}::${recQuality === 'main' ? 'sub' : 'main'}`;
      if (shouldRec) {
        // Strict 1-RTSP-per-camera: if another quality stream is already live with viewers, reuse it for recording!
        const existingOther = this.workers.get(otherKey);
        if (existingOther && existingOther.subscriberCount > 0 && !this.workers.has(key)) {
          continue;
        }
        let worker = this.workers.get(key);
        if (!worker) {
          this.evictExcessIdleWorkers(10);
          worker = new StreamWorker(
            key,
            cam.id,
            recQuality,
            this.resolveFfmpeg,
            (emptyKey) => {
              this.workers.delete(emptyKey);
            },
            this.archiveRecorder
          );
          this.workers.set(key, worker);
        }
        worker.ensureStartedForRecording();
      } else {
        void this.archiveRecorder.finalizeCamera(cam.id);
        for (const [wKey, worker] of this.workers.entries()) {
          if (wKey.startsWith(`${cam.id}::`)) {
            worker.releaseIfIdleAndNotRecording();
          }
        }
      }
    }
  }

  private subscribe(ws: WebSocket, cameraId: string, quality: StreamQuality, hevcSupported: boolean) {
    const key = `${cameraId}::${quality}`;
    const otherQuality: StreamQuality = quality === 'main' ? 'sub' : 'main';
    const otherKey = `${cameraId}::${otherQuality}`;
    const subs = this.socketSubs.get(ws);
    if (!subs) return;
    if (subs.has(key)) return;
    subs.add(key);

    // Strict 1-RTSP-per-camera: immediately stop any opposite-quality worker for this camera that has no viewers
    // (including idle warm workers and background-only recording workers — NvrArchiveRecorder seamlessly taps the new stream!)
    const oppositeWorker = this.workers.get(otherKey);
    if (oppositeWorker && oppositeWorker.subscriberCount === 0) {
      oppositeWorker.stop();
      this.workers.delete(otherKey);
    }

    let worker = this.workers.get(key);
    if (!worker) {
      // Cap total idle background workers so DVR RTSP slots stay healthy
      this.evictExcessIdleWorkers(10);
      worker = new StreamWorker(
        key,
        cameraId,
        quality,
        this.resolveFfmpeg,
        (emptyKey) => {
          this.workers.delete(emptyKey);
          this.syncRecordingWorkers();
        },
        this.archiveRecorder
      );
      this.workers.set(key, worker);
    }
    worker.addSubscriber(ws, hevcSupported);
  }

  private evictExcessIdleWorkers(maxTotalWorkers: number) {
    if (this.workers.size < maxTotalWorkers) return;
    const idleWorkers = Array.from(this.workers.values())
      .filter((w) => w.isIdle)
      .sort((a, b) => a.idleTimestamp - b.idleTimestamp);
    for (const w of idleWorkers) {
      if (this.workers.size < maxTotalWorkers) break;
      w.stop();
      this.workers.delete(w.key);
    }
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

  registerCloseHook(hook: () => void) {
    this.closeHooks.push(hook);
  }

  closeAll() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const worker of this.workers.values()) {
      worker.stop();
    }
    this.workers.clear();
    this.socketSubs.clear();
    for (const hook of this.closeHooks) {
      try {
        hook();
      } catch {
        // ignore close hook failures
      }
    }
    this.closeHooks = [];
    void this.archiveRecorder?.shutdown();
    try {
      this.wss.close();
    } catch {
      // ignore
    }
  }
}
