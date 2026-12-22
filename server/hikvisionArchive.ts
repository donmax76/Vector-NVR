import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import {
  encodeRtspCredential,
  httpRequestWithDigest,
  inspectHikvisionStreamingChannels,
  isPrivateLanIpv4,
  maskCredentialsInText,
  probeHikvisionIsapi,
} from './digestAuth.ts';
import { nvrLog } from './logger.ts';
import { DATA_DIR } from './store.ts';
import { hasControlChars } from './security.ts';

export interface HikvisionArchiveItem {
  id: string;
  trackId: string;
  channelNumber: number;
  startTime: string; // ISO UTC
  endTime: string;   // ISO UTC
  startMinute: number;
  endMinute: number;
  durationSec: number;
  sizeBytes: number;
  recordType: 'continuous' | 'motion' | 'alarm';
  playbackUri: string;
}

export interface HikvisionArchiveSearchResult {
  ok: boolean;
  ip: string;
  channelNumber: number;
  date: string;
  trackIdUsed: string;
  items: HikvisionArchiveItem[];
  totalMatches: number;
  authUsed?: string;
  error?: string;
}

export interface HikvisionChannelDescriptor {
  channelNumber: number;
  name: string;
  online: boolean;
  codec?: string;
  resolution?: string;
}

export interface HikvisionDeviceInspectResult {
  ok: boolean;
  ip: string;
  httpPort: number;
  rtspPort: number;
  model: string;
  deviceName: string;
  deviceType: string;
  macAddress?: string;
  serialNumber?: string;
  channelCount: number;
  channels: HikvisionChannelDescriptor[];
  authFailed?: boolean;
  error?: string;
}

function extractTag(xml: string, tag: string): string | undefined {
  const m = xml.match(new RegExp(`<${tag}[^>]*>([^<]*)</${tag}>`, 'i'));
  return m?.[1]?.trim();
}

function unescapeXml(str: string): string {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function formatCompactUtc(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
  );
}

function normalizeIsoTimestamp(raw: string): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  // Already ISO like 2026-12-21T08:10:00Z
  const parsed = Date.parse(trimmed);
  if (Number.isFinite(parsed)) {
    return new Date(parsed).toISOString();
  }
  // Compact Hikvision format: 20261221T081000Z
  const m = trimmed.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z?$/i);
  if (m) {
    const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`;
    const p2 = Date.parse(iso);
    if (Number.isFinite(p2)) return new Date(p2).toISOString();
  }
  return null;
}

function classifyRecordType(metaText: string): 'continuous' | 'motion' | 'alarm' {
  const lower = (metaText || '').toLowerCase();
  if (lower.includes('alarm') || lower.includes('pir') || lower.includes('intrusion') || lower.includes('line')) {
    return 'alarm';
  }
  if (lower.includes('motion') || lower.includes('vmd') || lower.includes('event') || lower.includes('smart')) {
    return 'motion';
  }
  return 'continuous';
}

export function buildHikvisionLiveRtspUrl(params: {
  ip: string;
  rtspPort?: number;
  channelNumber: number;
  quality: 'main' | 'sub';
  username?: string;
  password?: string;
}): string {
  const port = Number.isInteger(params.rtspPort) && (params.rtspPort || 0) > 0 ? (params.rtspPort as number) : 554;
  const ch = Math.max(1, Math.min(64, Math.floor(params.channelNumber || 1)));
  const streamDigit = params.quality === 'sub' ? '2' : '1';
  const auth =
    params.username
      ? params.password
        ? `${encodeRtspCredential(params.username)}:${encodeRtspCredential(params.password)}@`
        : `${encodeRtspCredential(params.username)}@`
      : '';
  return `rtsp://${auth}${params.ip}:${port}/Streaming/Channels/${ch}0${streamDigit}`;
}

export function buildHikvisionPlaybackRtspUrl(params: {
  ip: string;
  rtspPort?: number;
  channelNumber: number;
  username?: string;
  password?: string;
  playbackUri?: string;
  startIso?: string;
  endIso?: string;
  quality?: 'main' | 'sub';
}): string {
  const port = Number.isInteger(params.rtspPort) && (params.rtspPort || 0) > 0 ? (params.rtspPort as number) : 554;
  const auth =
    params.username
      ? params.password
        ? `${encodeRtspCredential(params.username)}:${encodeRtspCredential(params.password)}@`
        : `${encodeRtspCredential(params.username)}@`
      : '';

  if (params.playbackUri && /^rtsp:\/\//i.test(params.playbackUri.trim())) {
    try {
      const cleaned = unescapeXml(params.playbackUri.trim());
      const u = new URL(cleaned);
      // Enforce private target IP matching requested device IP to prevent redirects outside LAN
      const targetPort = u.port || String(port);
      return `rtsp://${auth}${params.ip}:${targetPort}${u.pathname}${u.search}`;
    } catch {
      // fall through to constructed track URI
    }
  }

  const ch = Math.max(1, Math.min(64, Math.floor(params.channelNumber || 1)));
  const streamDigit = params.quality === 'sub' ? '2' : '1';
  const startDate = params.startIso ? new Date(params.startIso) : new Date(Date.now() - 30 * 60 * 1000);
  const endDate = params.endIso ? new Date(params.endIso) : new Date(startDate.getTime() + 15 * 60 * 1000);
  const st = formatCompactUtc(Number.isFinite(startDate.getTime()) ? startDate : new Date(Date.now() - 30 * 60 * 1000));
  const et = formatCompactUtc(Number.isFinite(endDate.getTime()) ? endDate : new Date());
  return `rtsp://${auth}${params.ip}:${port}/Streaming/tracks/${ch}0${streamDigit}/?starttime=${st}&endtime=${et}`;
}

export async function inspectHikvisionDeviceForTv(params: {
  ip: string;
  httpPort?: number;
  rtspPort?: number;
  username: string;
  password: string;
}): Promise<HikvisionDeviceInspectResult> {
  const ip = String(params.ip || '').trim();
  const httpPort = Number.isInteger(params.httpPort) && (params.httpPort || 0) > 0 && (params.httpPort || 0) <= 65535
    ? (params.httpPort as number)
    : 80;
  const rtspPort = Number.isInteger(params.rtspPort) && (params.rtspPort || 0) > 0 && (params.rtspPort || 0) <= 65535
    ? (params.rtspPort as number)
    : 554;

  if (!isPrivateLanIpv4(ip)) {
    return {
      ok: false,
      ip,
      httpPort,
      rtspPort,
      model: '',
      deviceName: '',
      deviceType: '',
      channelCount: 0,
      channels: [],
      error: 'Разрешены только локальные IPv4-адреса (192.168.x.x, 10.x.x.x, 172.16-31.x.x)',
    };
  }

  const info = await probeHikvisionIsapi(ip, httpPort, params.username, params.password);
  if (!info.ok) {
    return {
      ok: false,
      ip,
      httpPort,
      rtspPort,
      model: '',
      deviceName: '',
      deviceType: '',
      channelCount: 0,
      channels: [],
      authFailed: info.authFailed,
      error: info.error || `Устройство ${ip}:${httpPort} не отвечает по ISAPI`,
    };
  }

  const channelMap = new Map<number, HikvisionChannelDescriptor>();

  // 1) Analog / hybrid video inputs
  const analogRes = await httpRequestWithDigest({
    ip,
    port: httpPort,
    reqPath: '/ISAPI/System/Video/inputs/channels',
    username: params.username,
    password: params.password,
    timeoutMs: 2500,
    keepAlive: true,
  });
  if (analogRes.statusCode === 200) {
    const xml = analogRes.body.toString('utf8');
    const blocks = xml.match(/<VideoInputChannel\b[\s\S]*?<\/VideoInputChannel>/gi) || [];
    for (const blk of blocks) {
      const id = Number(extractTag(blk, 'id'));
      if (!Number.isInteger(id) || id < 1 || id > 64) continue;
      const name = unescapeXml(extractTag(blk, 'name') || `Камера ${String(id).padStart(2, '0')}`);
      const resDesc = extractTag(blk, 'resDesc') || '';
      const online = !/no\s*video/i.test(resDesc);
      channelMap.set(id, { channelNumber: id, name, online });
    }
  }

  // 2) NVR IP proxy channels (Hikvision NVR stores IP cameras under InputProxy/channels)
  const proxyRes = await httpRequestWithDigest({
    ip,
    port: httpPort,
    reqPath: '/ISAPI/ContentMgmt/InputProxy/channels',
    username: params.username,
    password: params.password,
    timeoutMs: 2500,
    keepAlive: true,
  });
  if (proxyRes.statusCode === 200) {
    const xml = proxyRes.body.toString('utf8');
    const blocks = xml.match(/<InputProxyChannel\b[\s\S]*?<\/InputProxyChannel>/gi) || [];
    for (const blk of blocks) {
      const id = Number(extractTag(blk, 'id'));
      if (!Number.isInteger(id) || id < 1 || id > 64) continue;
      const name = unescapeXml(extractTag(blk, 'name') || `IP Камера ${String(id).padStart(2, '0')}`);
      if (!channelMap.has(id)) {
        channelMap.set(id, { channelNumber: id, name, online: true });
      }
    }
  }

  // 3) Enrich with streaming channel resolution & codec
  const profiles = await inspectHikvisionStreamingChannels({
    ip,
    httpPort,
    username: params.username,
    password: params.password,
  });
  for (const prof of profiles) {
    if (prof.quality !== 'main') continue;
    const existing = channelMap.get(prof.channelNumber);
    const resStr = prof.width && prof.height ? `${prof.width}×${prof.height}` : undefined;
    if (existing) {
      existing.codec = prof.codec;
      existing.resolution = resStr;
    } else {
      channelMap.set(prof.channelNumber, {
        channelNumber: prof.channelNumber,
        name: `Канал ${String(prof.channelNumber).padStart(2, '0')}`,
        online: true,
        codec: prof.codec,
        resolution: resStr,
      });
    }
  }

  const channels = Array.from(channelMap.values()).sort((a, b) => a.channelNumber - b.channelNumber);
  const channelCount = channels.length || info.channelCount || 1;
  if (channels.length === 0) {
    for (let i = 1; i <= channelCount; i++) {
      channels.push({
        channelNumber: i,
        name: `Канал ${String(i).padStart(2, '0')}`,
        online: true,
      });
    }
  }

  return {
    ok: true,
    ip,
    httpPort,
    rtspPort,
    model: info.model || 'Hikvision DVR/NVR',
    deviceName: info.deviceName || info.model || ip,
    deviceType: info.deviceType || (channelCount > 1 ? 'DVR/NVR' : 'IPCamera'),
    macAddress: info.macAddress,
    serialNumber: info.serialNumber,
    channelCount,
    channels,
  };
}

export async function searchHikvisionRecordings(params: {
  ip: string;
  httpPort?: number;
  username: string;
  password: string;
  channelNumber: number;
  date: string; // YYYY-MM-DD (local date window)
  tzOffsetMinutes?: number;
  startHour?: number; // 0..23
  endHour?: number;   // 1..24
  maxResults?: number;
}): Promise<HikvisionArchiveSearchResult> {
  const ip = String(params.ip || '').trim();
  const httpPort = Number.isInteger(params.httpPort) && (params.httpPort || 0) > 0 && (params.httpPort || 0) <= 65535
    ? (params.httpPort as number)
    : 80;
  const ch = Math.max(1, Math.min(64, Math.floor(params.channelNumber || 1)));
  const dateStr = /^\d{4}-\d{2}-\d{2}$/.test(params.date || '')
    ? params.date
    : new Date().toISOString().slice(0, 10);

  if (!isPrivateLanIpv4(ip)) {
    return {
      ok: false,
      ip,
      channelNumber: ch,
      date: dateStr,
      trackIdUsed: `${ch}01`,
      items: [],
      totalMatches: 0,
      error: 'Разрешены только локальные IPv4-адреса DVR/NVR',
    };
  }

  // Convert selected local time window [startHour..endHour] on dateStr to UTC ISO range for Hikvision ISAPI
  const tzOffsetMin = Number.isFinite(params.tzOffsetMinutes) ? Number(params.tzOffsetMinutes) : new Date().getTimezoneOffset();
  const [yr, mo, dy] = dateStr.split('-').map(Number);
  const startH = Number.isFinite(params.startHour) ? Math.max(0, Math.min(23, Math.floor(Number(params.startHour)))) : 0;
  const endH = Number.isFinite(params.endHour) ? Math.max(startH + 1, Math.min(24, Math.floor(Number(params.endHour)))) : 24;
  const pad2 = (n: number) => String(n).padStart(2, '0');

  const dayStartUtcMs = Date.UTC(yr, mo - 1, dy, 0, 0, 0) + tzOffsetMin * 60_000;
  const dayStartLocalZMs = Date.UTC(yr, mo - 1, dy, 0, 0, 0);
  const startUtcMs = Date.UTC(yr, mo - 1, dy, startH, 0, 0) + tzOffsetMin * 60_000;
  const endUtcMs =
    (endH >= 24 ? Date.UTC(yr, mo - 1, dy, 23, 59, 59) : Date.UTC(yr, mo - 1, dy, endH, 0, 0) - 1000) +
    tzOffsetMin * 60_000;
  const startIsoUtc = new Date(startUtcMs).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const endIsoUtc = new Date(endUtcMs).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const startIsoLocalZ = `${dateStr}T${pad2(startH)}:00:00Z`;
  const endIsoLocalZ = endH >= 24 ? `${dateStr}T23:59:59Z` : `${dateStr}T${pad2(endH - 1)}:59:59Z`;

  const timeWindows: Array<{ startIso: string; endIso: string; dayStartMs: number }> = [
    { startIso: startIsoUtc, endIso: endIsoUtc, dayStartMs: dayStartUtcMs },
  ];
  if (tzOffsetMin !== 0 && startIsoLocalZ !== startIsoUtc) {
    timeWindows.push({ startIso: startIsoLocalZ, endIso: endIsoLocalZ, dayStartMs: dayStartLocalZMs });
  }

  const maxTotal = Math.max(100, Math.min(1000, Number(params.maxResults) || 800));
  const pageSize = 50;
  const maxPages = Math.ceil(maxTotal / pageSize);
  const candidateTracks = [`${ch}01`, `${ch}02`, `${ch}`];
  let lastError = '';
  let authUsed = '';

  const buildSearchXml = (
    trackId: string,
    startIso: string,
    endIso: string,
    position: number,
    variant: 'legacy' | 'modern' | 'minimal'
  ): string => {
    const searchId = crypto.randomUUID().toUpperCase();
    const posTag = variant === 'modern' ? 'searchResultPosition' : 'searchResultPostion';
    const metaXml =
      variant === 'minimal'
        ? ''
        : `\n  <metadataList>\n    <metadataDescriptor>//recordType.meta.std-cgi.com</metadataDescriptor>\n  </metadataList>`;
    return `<?xml version="1.0" encoding="utf-8"?>
<CMSearchDescription version="2.0" xmlns="http://www.isapi.org/ver20/XMLSchema">
  <searchID>${searchId}</searchID>
  <trackList>
    <trackID>${trackId}</trackID>
  </trackList>
  <timeSpanList>
    <timeSpan>
      <startTime>${startIso}</startTime>
      <endTime>${endIso}</endTime>
    </timeSpan>
  </timeSpanList>
  <maxResults>${pageSize}</maxResults>
  <${posTag}>${position}</${posTag}>${metaXml}
</CMSearchDescription>`;
  };

  for (const win of timeWindows) {
    for (const trackId of candidateTracks) {
      const collected: HikvisionArchiveItem[] = [];
      let position = 0;
      let totalMatches = 0;
      let trackSucceeded = false;
      let xmlVariant: 'legacy' | 'modern' | 'minimal' = 'legacy';

      for (let page = 0; page < maxPages; page++) {
        let res = await httpRequestWithDigest({
          ip,
          port: httpPort,
          reqPath: '/ISAPI/ContentMgmt/search',
          method: 'POST',
          username: params.username,
          password: params.password,
          body: buildSearchXml(trackId, win.startIso, win.endIso, position, xmlVariant),
          contentType: 'application/xml; charset=utf-8',
          timeoutMs: 6500,
          keepAlive: false,
        });

        // Some newer Hikvision firmwares reject legacy typo <searchResultPostion> or <metadataList> with HTTP 400
        if (res.statusCode === 400 && page === 0) {
          for (const altVariant of ['modern', 'minimal'] as const) {
            const altRes = await httpRequestWithDigest({
              ip,
              port: httpPort,
              reqPath: '/ISAPI/ContentMgmt/search',
              method: 'POST',
              username: params.username,
              password: params.password,
              body: buildSearchXml(trackId, win.startIso, win.endIso, position, altVariant),
              contentType: 'application/xml; charset=utf-8',
              timeoutMs: 6500,
              keepAlive: false,
            });
            if (altRes.statusCode === 200 || altRes.statusCode === 401) {
              res = altRes;
              xmlVariant = altVariant;
              break;
            }
          }
        }

        authUsed = res.authUsed;

        if (res.statusCode === 401) {
          return {
            ok: false,
            ip,
            channelNumber: ch,
            date: dateStr,
            trackIdUsed: trackId,
            items: [],
            totalMatches: 0,
            authUsed,
            error: res.error || 'Hikvision DVR отклонил логин или пароль (HTTP 401)',
          };
        }

        if (res.statusCode !== 200) {
          lastError = res.error || `ISAPI ContentMgmt/search HTTP ${res.statusCode}`;
          break;
        }

        trackSucceeded = true;
        const respXml = res.body.toString('utf8');
        const numMatches = Number(extractTag(respXml, 'numOfMatches')) || 0;
        const totalTag = Number(extractTag(respXml, 'totalMatches')) || numMatches;
        totalMatches = Math.max(totalMatches, totalTag);
        const responseStatusStrg = (extractTag(respXml, 'responseStatusStrg') || '').toUpperCase();

        const blocks = respXml.match(/<searchMatchItem\b[\s\S]*?<\/searchMatchItem>/gi) || [];
        for (const blk of blocks) {
          const rawStart = extractTag(blk, 'startTime') || '';
          const rawEnd = extractTag(blk, 'endTime') || '';
          const normStart = normalizeIsoTimestamp(rawStart);
          const normEnd = normalizeIsoTimestamp(rawEnd);
          const playbackUri = unescapeXml(extractTag(blk, 'playbackURI') || '');
          if (!normStart || !normEnd || !playbackUri) continue;

          const sMs = Date.parse(normStart);
          const eMs = Date.parse(normEnd);
          const durationSec = Math.max(1, Math.round((eMs - sMs) / 1000));

          // Calculate local minute of day [0..1440] relative to queried day start
          const startMinute = Math.max(0, Math.min(1439, Math.floor((sMs - win.dayStartMs) / 60_000)));
          const endMinute = Math.max(startMinute + 1, Math.min(1440, Math.ceil((eMs - win.dayStartMs) / 60_000)));

          const sizeFromUri = playbackUri.match(/[?&]size=(\d+)/i)?.[1];
          const sizeBytes = Number(sizeFromUri || extractTag(blk, 'size') || 0);
          const metaDescriptor = extractTag(blk, 'metadataDescriptor') || blk;
          const recordType = classifyRecordType(metaDescriptor);

          collected.push({
            id: `hik-${ch}-${sMs}-${collected.length}`,
            trackId,
            channelNumber: ch,
            startTime: normStart,
            endTime: normEnd,
            startMinute,
            endMinute,
            durationSec,
            sizeBytes,
            recordType,
            playbackUri,
          });
        }

        position += blocks.length;
        if (
          blocks.length === 0 ||
          collected.length >= maxTotal ||
          responseStatusStrg === 'OK' ||
          responseStatusStrg === 'NO MATCHES' ||
          (responseStatusStrg !== 'MORE' && blocks.length < pageSize)
        ) {
          break;
        }
      }

      if (collected.length > 0) {
        collected.sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime));
        nvrLog.info('SERVER', `Hikvision ISAPI архив: найдено ${collected.length} записей (кан. ${ch}, ${dateStr})`, {
          detail: `${ip}:${httpPort} track=${trackId}`,
        });
        return {
          ok: true,
          ip,
          channelNumber: ch,
          date: dateStr,
          trackIdUsed: trackId,
          items: collected,
          totalMatches: Math.max(totalMatches, collected.length),
          authUsed,
        };
      }

      if (trackSucceeded && trackId === `${ch}01`) {
        continue;
      }
    }
    if (lastError) break;
  }

  if (lastError) {
    nvrLog.warn('SERVER', `Hikvision ISAPI поиск архива: ${lastError}`, { detail: `${ip}:${httpPort} ch=${ch}` });
    return {
      ok: false,
      ip,
      channelNumber: ch,
      date: dateStr,
      trackIdUsed: `${ch}01`,
      items: [],
      totalMatches: 0,
      authUsed,
      error: lastError,
    };
  }

  return {
    ok: true,
    ip,
    channelNumber: ch,
    date: dateStr,
    trackIdUsed: `${ch}01`,
    items: [],
    totalMatches: 0,
    authUsed,
  };
}

// ---------------------------------------------------------------------------
// On-Demand Read-Only HLS Remuxer for Lampa TV (Zero Permanent Recording!)
// ---------------------------------------------------------------------------

export type LampaHlsProcessingMode = 'hd169' | 'original';

interface HlsSession {
  token: string;
  kind: 'live' | 'playback';
  label: string;
  rtspUrl: string;
  maskedUrl: string;
  quality: 'main' | 'sub';
  processing: LampaHlsProcessingMode;
  dir: string;
  createdAt: number;
  lastTouchAt: number;
  proc: ChildProcess | null;
  started: boolean;
  lastError: string;
  fallbackTranscode: boolean;
}

export const LAMPA_HLS_TMP_DIR = path.resolve(DATA_DIR, 'tmp-lampa-hls');
const TOKEN_REGEX = /^[a-f0-9]{24,64}$/;
const SEG_REGEX = /^seg_\d{1,6}\.ts$/;

function isSafeLanRtspUrl(raw: string): boolean {
  if (!raw || hasControlChars(raw)) return false;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'rtsp:') return false;
    return isPrivateLanIpv4(u.hostname);
  } catch {
    return false;
  }
}

interface CachedRtspSnap {
  buffer: Buffer;
  at: number;
}

export interface MjpegStreamWriter {
  writableEnded: boolean;
  destroyed: boolean;
  writableLength?: number;
  write(chunk: Buffer | string): boolean;
  end(): void;
  on(event: string, listener: () => void): void;
  setHeader(name: string, value: string): void;
  flushHeaders?: () => void;
}

interface LiveMjpegWorker {
  key: string;
  rtspUrl: string;
  maskedUrl: string;
  quality: 'main' | 'sub';
  fullHd: boolean;
  proc: ChildProcess | null;
  clients: Set<MjpegStreamWriter>;
  waiters: Array<(frame: Buffer | null) => void>;
  latestFrame: Buffer | null;
  latestFrameAt: number;
  lastTouchAt: number;
  carry: Buffer;
}

const JPEG_SOI = Buffer.from([0xff, 0xd8]);
const JPEG_EOI = Buffer.from([0xff, 0xd9]);
const MJPEG_BOUNDARY = 'vektorframe';

export class LampaHlsManager {
  private sessions = new Map<string, HlsSession>();
  private snapCache = new Map<string, CachedRtspSnap>();
  private snapInFlight = new Map<string, Promise<Buffer | null>>();
  private liveWorkers = new Map<string, LiveMjpegWorker>();
  private ffmpegResolver: () => { bin: string; available: boolean };
  private cleanupTimer: NodeJS.Timeout | null = null;

  constructor(ffmpegResolver: () => { bin: string; available: boolean }) {
    this.ffmpegResolver = ffmpegResolver;
    this.resetTempRoot();
    this.cleanupTimer = setInterval(() => this.sweepIdleSessions(), 5_000);
    if (this.cleanupTimer.unref) this.cleanupTimer.unref();
  }

  private resetTempRoot() {
    try {
      fs.rmSync(LAMPA_HLS_TMP_DIR, { recursive: true, force: true });
      fs.mkdirSync(LAMPA_HLS_TMP_DIR, { recursive: true, mode: 0o700 });
    } catch {
      // best effort
    }
  }

  createSession(params: {
    kind: 'live' | 'playback';
    label: string;
    rtspUrl: string;
    quality?: 'main' | 'sub';
    processing?: LampaHlsProcessingMode;
  }): { token: string; playlistPath: string; maskedUrl: string; processing: LampaHlsProcessingMode } {
    if (!isSafeLanRtspUrl(params.rtspUrl)) {
      throw new Error('Разрешены только локальные RTSP-адреса в частной сети LAN');
    }

    // Limit concurrent TV streams to 8 to protect DVR & PC
    if (this.sessions.size >= 8) {
      let oldestKey: string | null = null;
      let oldestTs = Infinity;
      for (const [k, s] of this.sessions.entries()) {
        if (s.lastTouchAt < oldestTs) {
          oldestTs = s.lastTouchAt;
          oldestKey = k;
        }
      }
      if (oldestKey) this.destroySession(oldestKey);
    }

    const token = crypto.randomBytes(18).toString('hex');
    const dir = path.resolve(LAMPA_HLS_TMP_DIR, token);
    if (!dir.startsWith(LAMPA_HLS_TMP_DIR + path.sep)) {
      throw new Error('Invalid HLS temp path');
    }
    fs.mkdirSync(dir, { recursive: true });

    const quality: 'main' | 'sub' = params.quality === 'sub' ? 'sub' : 'main';
    const processing: LampaHlsProcessingMode =
      params.processing === 'original' ? 'original' : 'hd169';

    const maskedUrl = maskCredentialsInText(params.rtspUrl);
    const session: HlsSession = {
      token,
      kind: params.kind,
      label: params.label,
      rtspUrl: params.rtspUrl,
      maskedUrl,
      quality,
      processing,
      dir,
      createdAt: Date.now(),
      lastTouchAt: Date.now(),
      proc: null,
      started: false,
      lastError: '',
      fallbackTranscode: false,
    };

    this.sessions.set(token, session);
    return {
      token,
      playlistPath: `/api/lampa/hls/${token}/index.m3u8`,
      maskedUrl,
      processing,
    };
  }

  private startFfmpeg(session: HlsSession, forceTranscode = false): { ok: boolean; error?: string } {
    const ff = this.ffmpegResolver();
    if (!ff.available) {
      session.lastError = 'FFmpeg не найден на сервере Vektor NVR';
      return { ok: false, error: session.lastError };
    }

    if (session.proc) {
      try {
        session.proc.kill('SIGKILL');
      } catch {
        // ignore
      }
      session.proc = null;
    }

    const playlistFile = path.resolve(session.dir, 'index.m3u8');
    const segPattern = path.resolve(session.dir, 'seg_%05d.ts');

    const isLive = session.kind === 'live';
    const shouldTranscode = forceTranscode || session.processing === 'hd169';

    let videoArgs: string[];
    if (shouldTranscode) {
      // Real yadif deinterlace + 16:9 square-pixel Lanczos upscale + subtle sharpening for LG TV
      const vfFilter =
        session.quality === 'sub'
          ? 'yadif=0:-1:0,scale=854:480:flags=bilinear,setsar=1'
          : 'yadif=0:-1:0,scale=1920:1080:flags=lanczos,setsar=1,unsharp=3:3:0.5:3:3:0.0';
      const bitrateArgs =
        session.quality === 'sub'
          ? ['-b:v', '900k', '-maxrate', '1200k', '-bufsize', '1800k']
          : ['-b:v', '4200k', '-maxrate', '5500k', '-bufsize', '8400k'];

      videoArgs = [
        '-vf',
        vfFilter,
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-tune',
        'zerolatency',
        '-profile:v',
        'high',
        '-level',
        '4.1',
        '-pix_fmt',
        'yuv420p',
        ...bitrateArgs,
        '-g',
        '50',
        '-keyint_min',
        '25',
        '-sc_threshold',
        '0',
      ];
    } else {
      // Zero-CPU original stream copy with 16:9 display aspect ratio hint for 960x1080 1080p-Lite
      videoArgs = ['-c:v', 'copy', '-aspect', '16:9'];
    }

    // Drop audio on copy-first pass to prevent G.711 pcm_mulaw mux failures in MPEG-TS on Hikvision DVRs
    const args: string[] = [
      '-hide_banner',
      '-loglevel',
      'warning',
      '-rtsp_transport',
      'tcp',
      '-rw_timeout',
      '15000000',
      '-fflags',
      isLive ? '+genpts+nobuffer+discardcorrupt' : '+genpts+discardcorrupt',
      ...(isLive
        ? ['-flags', 'low_delay', '-analyzeduration', '2500000', '-probesize', '2500000']
        : ['-analyzeduration', '3500000', '-probesize', '3500000']),
      '-i',
      session.rtspUrl,
      '-map',
      '0:v:0',
      '-an',
      ...videoArgs,
      '-f',
      'hls',
      '-hls_time',
      isLive ? '2' : '3',
      '-hls_list_size',
      isLive ? '6' : '0',
      '-hls_flags',
      isLive ? 'delete_segments+append_list+independent_segments' : 'independent_segments',
      '-hls_segment_filename',
      segPattern,
      playlistFile,
    ];

    session.started = true;
    session.lastError = '';
    const proc = spawn(ff.bin, args, {
      stdio: ['ignore', 'ignore', 'pipe'],
      shell: false,
      windowsHide: true,
    });
    session.proc = proc;

    nvrLog.info('FFMPEG', `Lampa TV HLS (${session.kind}) запущен: ${session.label}`, {
      detail: `${session.maskedUrl} [${shouldTranscode ? (session.quality === 'sub' ? 'SD 16:9 deint' : 'HD 16:9 deint') : 'original copy'}]`,
    });

    proc.stderr?.on('data', (chunk: Buffer) => {
      const line = maskCredentialsInText(chunk.toString('utf8')).trim();
      if (!line) return;
      if (/error|failed|invalid|401|404|refused|timed out|unsupported/i.test(line)) {
        session.lastError = line.slice(0, 260);
      }
    });

    proc.on('error', (err) => {
      if (session.proc === proc) {
        session.proc = null;
      }
      session.lastError = `Ошибка запуска FFmpeg: ${err.message}`;
      nvrLog.error('FFMPEG', `Lampa TV HLS spawn error: ${err.message}`, { camera: session.label });
    });

    proc.on('exit', (code) => {
      if (session.proc === proc) {
        session.proc = null;
      }
      // If H.265/codec copy failed immediately before producing a playlist, try one H.264 transcode fallback
      const hasPlaylist = fs.existsSync(playlistFile);
      if (
        code !== 0 &&
        !hasPlaylist &&
        !shouldTranscode &&
        !session.fallbackTranscode &&
        this.sessions.has(session.token) &&
        !/401|unauthorized|404|not found|refused/i.test(session.lastError)
      ) {
        session.fallbackTranscode = true;
        this.startFfmpeg(session, true);
      }
    });

    return { ok: true };
  }

  async captureRtspJpeg(params: {
    cacheKey: string;
    rtspUrl: string;
    quality: 'main' | 'sub';
    deinterlace169?: boolean;
    timeoutMs?: number;
  }): Promise<Buffer | null> {
    if (!isSafeLanRtspUrl(params.rtspUrl)) return null;
    const ff = this.ffmpegResolver();
    if (!ff.available) return null;

    const now = Date.now();
    const cached = this.snapCache.get(params.cacheKey);
    if (cached && now - cached.at < 450) {
      return cached.buffer;
    }

    const existingPromise = this.snapInFlight.get(params.cacheKey);
    if (existingPromise) {
      return existingPromise;
    }

    const promise = new Promise<Buffer | null>((resolve) => {
      const vf =
        params.deinterlace169 === false
          ? 'scale=iw:ih'
          : params.quality === 'sub'
          ? 'yadif=0:-1:0,scale=640:360:flags=bilinear,setsar=1'
          : 'yadif=0:-1:0,scale=1280:720:flags=lanczos,setsar=1,unsharp=3:3:0.4:3:3:0.0';

      const args = [
        '-hide_banner',
        '-loglevel',
        'error',
        '-rtsp_transport',
        'tcp',
        '-rw_timeout',
        '6000000',
        '-analyzeduration',
        '1200000',
        '-probesize',
        '1200000',
        '-i',
        params.rtspUrl,
        '-frames:v',
        '1',
        '-an',
        '-vf',
        vf,
        '-q:v',
        params.quality === 'sub' ? '7' : '3',
        '-f',
        'image2pipe',
        '-vcodec',
        'mjpeg',
        'pipe:1',
      ];

      const proc = spawn(ff.bin, args, {
        stdio: ['ignore', 'pipe', 'ignore'],
        shell: false,
        windowsHide: true,
      });

      const chunks: Buffer[] = [];
      let totalBytes = 0;
      let settled = false;

      const finish = (buf: Buffer | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (buf && buf.length > 512 && buf[0] === 0xff && buf[1] === 0xd8) {
          this.snapCache.set(params.cacheKey, { buffer: buf, at: Date.now() });
          if (this.snapCache.size > 64) {
            const first = this.snapCache.keys().next().value;
            if (first) this.snapCache.delete(first);
          }
          resolve(buf);
        } else {
          resolve(null);
        }
      };

      const timer = setTimeout(() => {
        try {
          proc.kill('SIGKILL');
        } catch {
          // ignore
        }
        finish(null);
      }, params.timeoutMs || 5500);

      proc.stdout?.on('data', (chunk: Buffer) => {
        totalBytes += chunk.length;
        if (totalBytes <= 4 * 1024 * 1024) {
          chunks.push(chunk);
        }
      });

      proc.on('error', () => finish(null));
      proc.on('close', () => {
        finish(chunks.length > 0 ? Buffer.concat(chunks) : null);
      });
    });

    this.snapInFlight.set(params.cacheKey, promise);
    try {
      return await promise;
    } finally {
      this.snapInFlight.delete(params.cacheKey);
    }
  }

  private pushFrameToClient(client: MjpegStreamWriter, frame: Buffer): boolean {
    if (client.writableEnded || client.destroyed) return false;
    // Skip frame if socket send buffer is backed up so slow TVs never build latency
    if (typeof client.writableLength === 'number' && client.writableLength > 512 * 1024) {
      return true;
    }
    try {
      client.write(
        `--${MJPEG_BOUNDARY}\r\nContent-Type: image/jpeg\r\nContent-Length: ${frame.length}\r\n\r\n`
      );
      client.write(frame);
      client.write('\r\n');
      return true;
    } catch {
      return false;
    }
  }

  private ensureLiveWorker(params: {
    workerKey: string;
    rtspUrl: string;
    quality: 'main' | 'sub';
    fullHd?: boolean;
  }): LiveMjpegWorker | null {
    if (!isSafeLanRtspUrl(params.rtspUrl)) return null;
    const ff = this.ffmpegResolver();
    if (!ff.available) return null;

    const fullHd = Boolean(params.fullHd && params.quality === 'main');
    const key = `${params.workerKey}:${params.quality}:${fullHd ? 'fhd' : 'std'}`;
    const existing = this.liveWorkers.get(key);
    if (existing && existing.proc) {
      existing.lastTouchAt = Date.now();
      return existing;
    }
    if (existing) {
      this.destroyLiveWorker(key);
    }

    // Cap concurrent warm MJPEG workers to 8 (evict oldest idle worker first)
    if (this.liveWorkers.size >= 8) {
      let evictKey: string | null = null;
      let oldestTs = Infinity;
      for (const [k, w] of this.liveWorkers.entries()) {
        if (w.clients.size === 0 && w.lastTouchAt < oldestTs) {
          oldestTs = w.lastTouchAt;
          evictKey = k;
        }
      }
      if (!evictKey) {
        for (const [k, w] of this.liveWorkers.entries()) {
          if (w.lastTouchAt < oldestTs) {
            oldestTs = w.lastTouchAt;
            evictKey = k;
          }
        }
      }
      if (evictKey) this.destroyLiveWorker(evictKey);
    }

    const vf =
      params.quality === 'sub'
        ? 'yadif=0:-1:0,scale=640:360:flags=bilinear,setsar=1'
        : fullHd
        ? 'yadif=0:-1:0,scale=1920:1080:flags=fast_bilinear,setsar=1'
        : 'yadif=0:-1:0,scale=1280:720:flags=bilinear,setsar=1';
    const fps = params.quality === 'sub' ? '12' : fullHd ? '25' : '15';
    const qv = params.quality === 'sub' ? '7' : fullHd ? '4' : '4';

    const args = [
      '-hide_banner',
      '-loglevel',
      'error',
      '-rtsp_transport',
      'tcp',
      '-rw_timeout',
      '10000000',
      '-fflags',
      '+nobuffer+discardcorrupt',
      '-flags',
      'low_delay',
      '-analyzeduration',
      '1000000',
      '-probesize',
      '1000000',
      '-i',
      params.rtspUrl,
      '-an',
      '-vf',
      vf,
      '-r',
      fps,
      '-q:v',
      qv,
      '-f',
      'image2pipe',
      '-vcodec',
      'mjpeg',
      'pipe:1',
    ];

    const proc = spawn(ff.bin, args, {
      stdio: ['ignore', 'pipe', 'ignore'],
      shell: false,
      windowsHide: true,
    });

    const worker: LiveMjpegWorker = {
      key,
      rtspUrl: params.rtspUrl,
      maskedUrl: maskCredentialsInText(params.rtspUrl),
      quality: params.quality,
      fullHd,
      proc,
      clients: new Set<MjpegStreamWriter>(),
      waiters: [],
      latestFrame: null,
      latestFrameAt: 0,
      lastTouchAt: Date.now(),
      carry: Buffer.alloc(0),
    };
    this.liveWorkers.set(key, worker);

    proc.stdout?.on('data', (chunk: Buffer) => {
      if (this.liveWorkers.get(key) !== worker) return;
      worker.carry = worker.carry.length > 0 ? Buffer.concat([worker.carry, chunk]) : chunk;
      // Guard against runaway buffer if no EOI found
      if (worker.carry.length > 3 * 1024 * 1024) {
        worker.carry = Buffer.alloc(0);
        return;
      }

      while (worker.carry.length >= 4) {
        const start = worker.carry.indexOf(JPEG_SOI);
        if (start < 0) {
          worker.carry = Buffer.alloc(0);
          break;
        }
        if (start > 0) {
          worker.carry = worker.carry.subarray(start);
        }
        const end = worker.carry.indexOf(JPEG_EOI, 2);
        if (end < 0) break;

        const frameEnd = end + 2;
        const frame = Buffer.from(worker.carry.subarray(0, frameEnd));
        worker.carry = worker.carry.subarray(frameEnd);

        if (frame.length < 512) continue;

        worker.latestFrame = frame;
        worker.latestFrameAt = Date.now();
        if (worker.clients.size > 0) {
          worker.lastTouchAt = worker.latestFrameAt;
        }

        if (worker.waiters.length > 0) {
          const pending = worker.waiters.splice(0, worker.waiters.length);
          for (const cb of pending) {
            try {
              cb(frame);
            } catch {
              // ignore
            }
          }
        }

        for (const client of Array.from(worker.clients)) {
          const ok = this.pushFrameToClient(client, frame);
          if (!ok) {
            worker.clients.delete(client);
          }
        }
      }
    });

    const handleStop = () => {
      if (worker.proc === proc) {
        worker.proc = null;
      }
      if (worker.waiters.length > 0) {
        const pending = worker.waiters.splice(0, worker.waiters.length);
        for (const cb of pending) {
          try {
            cb(worker.latestFrame);
          } catch {
            // ignore
          }
        }
      }
      for (const client of Array.from(worker.clients)) {
        try {
          if (!client.writableEnded && !client.destroyed) client.end();
        } catch {
          // ignore
        }
      }
      worker.clients.clear();
      if (this.liveWorkers.get(key) === worker) {
        this.liveWorkers.delete(key);
      }
    };

    proc.on('error', handleStop);
    proc.on('close', handleStop);
    return worker;
  }

  async getWarmLiveFrame(params: {
    workerKey: string;
    rtspUrl: string;
    quality: 'main' | 'sub';
    fullHd?: boolean;
    timeoutMs?: number;
  }): Promise<Buffer | null> {
    const worker = this.ensureLiveWorker(params);
    if (!worker) return null;
    worker.lastTouchAt = Date.now();

    if (worker.latestFrame && Date.now() - worker.latestFrameAt < 2000) {
      return worker.latestFrame;
    }

    return new Promise<Buffer | null>((resolve) => {
      let settled = false;
      const done = (buf: Buffer | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(buf);
      };
      const timer = setTimeout(() => {
        const idx = worker.waiters.indexOf(done);
        if (idx >= 0) worker.waiters.splice(idx, 1);
        done(worker.latestFrame);
      }, params.timeoutMs || 4200);

      worker.waiters.push(done);
    });
  }

  subscribeLiveMjpeg(
    params: {
      workerKey: string;
      rtspUrl: string;
      quality: 'main' | 'sub';
      fullHd?: boolean;
    },
    res: MjpegStreamWriter
  ): boolean {
    const worker = this.ensureLiveWorker(params);
    if (!worker) return false;

    res.setHeader('Content-Type', `multipart/x-mixed-replace; boundary=${MJPEG_BOUNDARY}`);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') {
      res.flushHeaders();
    }

    worker.clients.add(res);
    worker.lastTouchAt = Date.now();

    if (worker.latestFrame && Date.now() - worker.latestFrameAt < 3000) {
      this.pushFrameToClient(res, worker.latestFrame);
    }

    res.on('close', () => {
      worker.clients.delete(res);
      worker.lastTouchAt = Date.now();
    });
    return true;
  }

  destroyLiveWorker(key: string) {
    const worker = this.liveWorkers.get(key);
    if (!worker) return;
    this.liveWorkers.delete(key);
    if (worker.proc) {
      try {
        worker.proc.kill('SIGKILL');
      } catch {
        // ignore
      }
      worker.proc = null;
    }
    if (worker.waiters.length > 0) {
      const pending = worker.waiters.splice(0, worker.waiters.length);
      for (const cb of pending) {
        try {
          cb(null);
        } catch {
          // ignore
        }
      }
    }
    for (const client of Array.from(worker.clients)) {
      try {
        if (!client.writableEnded && !client.destroyed) client.end();
      } catch {
        // ignore
      }
    }
    worker.clients.clear();
  }

  prewarmSession(token: string) {
    if (!TOKEN_REGEX.test(token)) return;
    const session = this.sessions.get(token);
    if (!session || session.started) return;
    session.lastTouchAt = Date.now();
    this.startFfmpeg(session, false);
  }

  async getPlaylist(token: string): Promise<{ ok: boolean; content?: string; status: number; error?: string }> {
    if (!TOKEN_REGEX.test(token)) {
      return { ok: false, status: 400, error: 'Некорректный токен HLS-потока' };
    }
    const session = this.sessions.get(token);
    if (!session) {
      return { ok: false, status: 404, error: 'HLS-сессия не найдена или уже завершена' };
    }
    session.lastTouchAt = Date.now();

    if (!session.started) {
      const startRes = this.startFfmpeg(session, false);
      if (!startRes.ok) {
        return { ok: false, status: 503, error: startRes.error || 'FFmpeg недоступен' };
      }
    }

    const playlistFile = path.resolve(session.dir, 'index.m3u8');
    const deadline = Date.now() + 12_500;

    while (Date.now() < deadline) {
      if (fs.existsSync(playlistFile)) {
        try {
          const text = fs.readFileSync(playlistFile, 'utf8');
          if (text.includes('.ts')) {
            return { ok: true, status: 200, content: text };
          }
        } catch {
          // retry while ffmpeg finishes atomic rename
        }
      }
      if (!session.proc && session.started && session.fallbackTranscode) {
        break;
      }
      if (!session.proc && session.started && /401|unauthorized|404|refused/i.test(session.lastError)) {
        break;
      }
      await new Promise((r) => setTimeout(r, 220));
    }

    if (fs.existsSync(playlistFile)) {
      try {
        const text = fs.readFileSync(playlistFile, 'utf8');
        if (text.trim().length > 0) {
          return { ok: true, status: 200, content: text };
        }
      } catch {
        // ignore
      }
    }

    return {
      ok: false,
      status: 502,
      error: session.lastError || 'Не удалось получить видеопоток с Hikvision DVR за 12 сек',
    };
  }

  getSegmentPath(token: string, filename: string): string | null {
    if (!TOKEN_REGEX.test(token) || !SEG_REGEX.test(filename)) return null;
    const session = this.sessions.get(token);
    if (!session) return null;
    session.lastTouchAt = Date.now();
    const resolved = path.resolve(session.dir, filename);
    if (!resolved.startsWith(session.dir + path.sep)) return null;
    if (!fs.existsSync(resolved)) return null;
    return resolved;
  }

  destroySession(token: string) {
    const session = this.sessions.get(token);
    if (!session) return;
    this.sessions.delete(token);
    if (session.proc) {
      try {
        session.proc.kill('SIGKILL');
      } catch {
        // ignore
      }
      session.proc = null;
    }
    try {
      fs.rmSync(session.dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }

  sweepIdleSessions() {
    const now = Date.now();
    for (const [token, session] of this.sessions.entries()) {
      const idleMs = now - session.lastTouchAt;
      const limitMs = session.kind === 'playback' ? 45_000 : 30_000;
      if (idleMs > limitMs) {
        this.destroySession(token);
      }
    }
    for (const [key, worker] of this.liveWorkers.entries()) {
      const idleMs = now - worker.lastTouchAt;
      if (worker.clients.size === 0 && idleMs > 12_000) {
        this.destroyLiveWorker(key);
      } else if (worker.latestFrameAt > 0 && now - worker.latestFrameAt > 25_000) {
        // Kill stalled FFmpeg stream
        this.destroyLiveWorker(key);
      }
    }
  }

  getActiveCount(): number {
    return this.sessions.size + this.liveWorkers.size;
  }

  shutdown() {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    for (const token of Array.from(this.sessions.keys())) {
      this.destroySession(token);
    }
    for (const key of Array.from(this.liveWorkers.keys())) {
      this.destroyLiveWorker(key);
    }
    this.resetTempRoot();
  }
}
