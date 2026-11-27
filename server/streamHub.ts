import http from 'node:http';
import { spawn, type ChildProcess } from 'node:child_process';
import { WebSocketServer, WebSocket } from 'ws';
import { nvrStore } from './store.ts';
import { fetchHikvisionIsapiPicture, isPrivateLanIpv4 } from './digestAuth.ts';
import type { Camera, StreamQuality, StreamTransportMode } from '../src/types/nvr.ts';

export interface FfmpegInfo {
  bin: string;
  available: boolean;
  bundled: boolean;
}

type ActiveTransport = 'rtsp_tcp' | 'rtsp_udp' | 'isapi_http' | 'none';

interface StreamStatusPayload {
  type: 'status';
  cameraId: string;
  quality: StreamQuality;
  state: 'connecting' | 'live' | 'error';
  transport: ActiveTransport;
  detail: string;
  fps?: number;
}

interface TransportCandidate {
  mode: 'rtsp_tcp' | 'rtsp_udp' | 'isapi_http';
  url?: string;
  label: string;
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
  if (lower.includes('invalid data found') || lower.includes('could not find codec') || lower.includes('non-existing pps')) {
    return 'Не удалось декодировать поток (проверьте Stream Encryption на DVR)';
  }
  if (lower.includes('connection refused')) {
    return 'Порт RTSP (554) отклонил подключение';
  }
  if (lower.includes('timed out') || lower.includes('timeout')) {
    return 'Таймаут подключения к устройству по RTSP';
  }
  if (lower.includes('no route to host') || lower.includes('network is unreachable')) {
    return 'Нет маршрута к IP-адресу камеры/DVR (проверьте подсеть Wi-Fi/LAN)';
  }
  const lines = stderrText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('ffmpeg version') && !l.startsWith('built with') && !l.startsWith('configuration:') && !l.startsWith('lib'));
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

function encodeFramePacket(cameraId: string, quality: StreamQuality, jpeg: Buffer): Buffer {
  const idBuf = Buffer.from(cameraId, 'utf8');
  const header = Buffer.allocUnsafe(4 + idBuf.length);
  header[0] = 0x01; // binary frame packet
  header.writeUInt16BE(idBuf.length, 1);
  idBuf.copy(header, 3);
  header[3 + idBuf.length] = quality === 'main' ? 1 : 0;
  return Buffer.concat([header, jpeg]);
}

class StreamWorker {
  readonly key: string;
  readonly cameraId: string;
  readonly quality: StreamQuality;
  private subscribers = new Set<WebSocket>();
  private resolveFfmpeg: () => FfmpegInfo;
  private onEmpty: (key: string) => void;

  private ff: ChildProcess | null = null;
  private isapiTimer: NodeJS.Timeout | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private firstFrameTimer: NodeJS.Timeout | null = null;

  private stopped = false;
  private candidateIndex = 0;
  private candidates: TransportCandidate[] = [];
  private lastStatus: StreamStatusPayload;
  private lastFrame: Buffer | null = null;
  private frameCounter = 0;
  private fpsTickStart = Date.now();
  private measuredFps = 0;
  private activeTransport: ActiveTransport = 'none';
  private lastErrorDetail = '';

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

  addSubscriber(ws: WebSocket) {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    const wasEmpty = this.subscribers.size === 0;
    this.subscribers.add(ws);

    // Send latest known status and frame immediately to new viewer
    this.sendStatusTo(ws, this.lastStatus);
    if (this.lastFrame && ws.readyState === WebSocket.OPEN) {
      ws.send(encodeFramePacket(this.cameraId, this.quality, this.lastFrame));
    }

    if (wasEmpty) {
      this.stopped = false;
      this.startFromBeginning();
    }
  }

  removeSubscriber(ws: WebSocket) {
    this.subscribers.delete(ws);
    if (this.subscribers.size === 0 && !this.idleTimer) {
      this.idleTimer = setTimeout(() => {
        if (this.subscribers.size === 0) {
          this.destroy();
          this.onEmpty(this.key);
        }
      }, 3000);
    }
  }

  restart() {
    this.stopCurrentRunner();
    this.lastFrame = null;
    this.stopped = false;
    if (this.subscribers.size > 0) {
      this.startFromBeginning();
    }
  }

  destroy() {
    this.stopped = true;
    this.stopCurrentRunner();
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    this.subscribers.clear();
  }

  getLatestFrame(): Buffer | null {
    return this.lastFrame;
  }

  private sendStatusTo(ws: WebSocket, payload: StreamStatusPayload) {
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
    fps?: number
  ) {
    this.lastStatus = {
      type: 'status',
      cameraId: this.cameraId,
      quality: this.quality,
      state,
      transport,
      detail,
      fps,
    };
    const msg = JSON.stringify(this.lastStatus);
    for (const ws of this.subscribers) {
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(msg);
        } catch {
          // ignore
        }
      }
    }
  }

  private broadcastFrame(jpeg: Buffer) {
    this.lastFrame = jpeg;
    this.frameCounter++;
    const now = Date.now();
    if (now - this.fpsTickStart >= 2000) {
      this.measuredFps = Math.round((this.frameCounter * 1000) / (now - this.fpsTickStart));
      this.frameCounter = 0;
      this.fpsTickStart = now;
      if (this.lastStatus.state === 'live') {
        this.broadcastStatus('live', this.activeTransport, this.lastStatus.detail, this.measuredFps);
      }
    }

    const packet = encodeFramePacket(this.cameraId, this.quality, jpeg);
    for (const ws of this.subscribers) {
      // Backpressure guard so slow tabs never accumulate stale memory
      if (ws.readyState === WebSocket.OPEN && ws.bufferedAmount < 512 * 1024) {
        try {
          ws.send(packet);
        } catch {
          // ignore
        }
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

  private buildCandidates(cam: Camera): TransportCandidate[] {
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
      list.push({ mode: 'isapi_http', label: `HTTP ISAPI (порт ${cam.httpPort || 80})` });
      return list;
    }

    if (mode === 'rtsp_udp') {
      if (primaryUrl && isSafePrivateStreamUrl(primaryUrl)) {
        list.push({ mode: 'rtsp_udp', url: primaryUrl, label: 'RTSP UDP' });
      }
      return list;
    }

    if (mode === 'rtsp_tcp') {
      if (primaryUrl && isSafePrivateStreamUrl(primaryUrl)) {
        list.push({ mode: 'rtsp_tcp', url: primaryUrl, label: 'RTSP TCP' });
      }
      if (isHikvisionLike && isPrivateLanIpv4(cam.ip)) {
        const legacy = buildLegacyHikvisionRtsp(cam, password, this.quality);
        if (legacy !== primaryUrl) {
          list.push({ mode: 'rtsp_tcp', url: legacy, label: 'RTSP TCP (Legacy)' });
        }
      }
      return list;
    }

    // 'auto' 3-tier resilient strategy:
    // 1) RTSP TCP primary
    // 2) Legacy Hikvision RTSP TCP (if applicable)
    // 3) RTSP UDP
    // 4) Direct Hikvision HTTP ISAPI (port 80 Digest JPEG stream)
    if (primaryUrl && isSafePrivateStreamUrl(primaryUrl)) {
      list.push({ mode: 'rtsp_tcp', url: primaryUrl, label: 'RTSP TCP' });
    }
    if (isHikvisionLike && isPrivateLanIpv4(cam.ip)) {
      const legacy = buildLegacyHikvisionRtsp(cam, password, this.quality);
      if (legacy !== primaryUrl) {
        list.push({ mode: 'rtsp_tcp', url: legacy, label: 'RTSP TCP (Legacy)' });
      }
    }
    if (primaryUrl && isSafePrivateStreamUrl(primaryUrl)) {
      list.push({ mode: 'rtsp_udp', url: primaryUrl, label: 'RTSP UDP' });
    }
    if (isHikvisionLike && isPrivateLanIpv4(cam.ip)) {
      list.push({ mode: 'isapi_http', label: `HTTP ISAPI (порт ${cam.httpPort || 80})` });
    }

    return list;
  }

  private startFromBeginning() {
    const cam = nvrStore.getCameraById(this.cameraId);
    if (!cam) {
      this.broadcastStatus('error', 'none', 'Камера или канал DVR не найдены');
      return;
    }
    if (!isPrivateLanIpv4(cam.ip)) {
      this.broadcastStatus('error', 'none', 'Разрешены только локальные адреса LAN/Wi-Fi');
      return;
    }

    this.candidates = this.buildCandidates(cam);
    this.candidateIndex = 0;
    this.lastErrorDetail = '';
    if (this.candidates.length === 0) {
      this.broadcastStatus('error', 'none', 'Нет корректного URL потока для подключения');
      return;
    }

    this.runCandidate(cam, 0);
  }

  private advanceOrRetry(cam: Camera, reason: string) {
    if (this.stopped || this.subscribers.size === 0) return;
    this.stopCurrentRunner();
    this.lastErrorDetail = reason;

    const nextIdx = this.candidateIndex + 1;
    if (nextIdx < this.candidates.length) {
      this.candidateIndex = nextIdx;
      this.runCandidate(cam, nextIdx);
      return;
    }

    // All tiers failed — display exact error and auto-retry in 6 seconds
    this.broadcastStatus('error', 'none', reason);
    this.retryTimer = setTimeout(() => {
      if (!this.stopped && this.subscribers.size > 0) {
        this.startFromBeginning();
      }
    }, 6000);
  }

  private runCandidate(cam: Camera, idx: number) {
    if (this.stopped || this.subscribers.size === 0) return;
    const candidate = this.candidates[idx];
    if (!candidate) return;

    this.activeTransport = candidate.mode;
    this.broadcastStatus(
      'connecting',
      candidate.mode,
      `Подключение (${candidate.label})…`
    );

    if (candidate.mode === 'isapi_http') {
      this.runIsapiPoller(cam, candidate.label);
      return;
    }

    const ffInfo = this.resolveFfmpeg();
    if (!ffInfo.available) {
      this.advanceOrRetry(
        cam,
        'FFmpeg не найден (в Windows .exe он встроен автоматически; пробую HTTP ISAPI…)'
      );
      return;
    }

    if (!candidate.url) {
      this.advanceOrRetry(cam, 'Пустой RTSP URL');
      return;
    }

    const transportFlag = candidate.mode === 'rtsp_udp' ? 'udp' : 'tcp';
    const targetFps = this.quality === 'main' ? '14' : '8';
    const scaleFilter = this.quality === 'main' ? 'fps=14,scale=1280:-2' : 'fps=8,scale=768:-2';
    const jpegQuality = this.quality === 'main' ? '5' : '7';

    const args = [
      '-hide_banner',
      '-loglevel',
      'error',
      '-rtsp_transport',
      transportFlag,
      '-analyzeduration',
      '2000000',
      '-probesize',
      '2000000',
      '-fflags',
      'nobuffer',
      '-flags',
      'low_delay',
      '-i',
      candidate.url,
      '-an',
      '-vf',
      scaleFilter,
      '-r',
      targetFps,
      '-q:v',
      jpegQuality,
      '-f',
      'image2pipe',
      '-vcodec',
      'mjpeg',
      'pipe:1',
    ];

    let gotFirstFrame = false;
    let stderrBuf = '';
    let acc: Buffer = Buffer.alloc(0);

    const proc = spawn(ffInfo.bin, args, {
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.ff = proc;

    // If no video frame arrives within 8 seconds, fall back to next transport tier
    this.firstFrameTimer = setTimeout(() => {
      if (!gotFirstFrame && this.ff === proc && !this.stopped) {
        const msg = stderrBuf.trim()
          ? translateFfmpegError(stderrBuf)
          : `Нет видеокадров за 8 сек (${candidate.label})`;
        this.advanceOrRetry(cam, msg);
      }
    }, 8000);

    proc.stderr.on('data', (chunk: Buffer) => {
      if (stderrBuf.length < 4096) {
        stderrBuf += chunk.toString('utf8');
      }
    });

    proc.stdout.on('data', (chunk: Buffer) => {
      if (this.ff !== proc || this.stopped) return;
      acc = acc.length === 0 ? chunk : Buffer.concat([acc, chunk]);

      // Prevent unbounded growth if garbage arrives
      if (acc.length > 2 * 1024 * 1024) {
        acc = acc.subarray(acc.length - 512 * 1024);
      }

      // Extract complete JPEG frames bounded by SOI (FF D8) .. EOI (FF D9)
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
            this.broadcastStatus('live', candidate.mode, candidate.label);
          }
          this.broadcastFrame(frame);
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

  private runIsapiPoller(cam: Camera, label: string) {
    const password = nvrStore.getCameraPassword(cam.id) || '';
    const ch = cam.channelNumber || 1;
    const httpPort = cam.httpPort || 80;
    let consecutiveFails = 0;
    let liveAnnounced = false;
    const intervalMs = this.quality === 'main' ? 180 : 250;

    const tick = async () => {
      if (this.stopped || this.subscribers.size === 0) return;
      const started = Date.now();
      const res = await fetchHikvisionIsapiPicture({
        ip: cam.ip,
        httpPort,
        channelNumber: ch,
        quality: this.quality,
        username: cam.username || 'admin',
        password,
        timeoutMs: 2500,
      });

      if (this.stopped || this.subscribers.size === 0) return;

      if (res.ok && res.buffer) {
        consecutiveFails = 0;
        if (!liveAnnounced) {
          liveAnnounced = true;
          this.broadcastStatus('live', 'isapi_http', label);
        }
        this.broadcastFrame(res.buffer);
        const elapsed = Date.now() - started;
        const wait = Math.max(40, intervalMs - elapsed);
        this.isapiTimer = setTimeout(tick, wait);
      } else {
        consecutiveFails++;
        if (res.statusCode === 401 || consecutiveFails >= 3) {
          const baseErr = res.error || 'HTTP ISAPI не вернул кадр';
          const combined =
            this.lastErrorDetail && !liveAnnounced
              ? `${this.lastErrorDetail} · Резерв ISAPI: ${baseErr}`
              : baseErr;
          this.advanceOrRetry(cam, combined);
          return;
        }
        this.isapiTimer = setTimeout(tick, 450);
      }
    };

    tick();
  }
}

export class NvrStreamHub {
  private workers = new Map<string, StreamWorker>();
  private clientSubs = new Map<WebSocket, Set<string>>();
  private wss: WebSocketServer | null = null;
  private resolveFfmpeg: () => FfmpegInfo;

  constructor(resolveFfmpeg: () => FfmpegInfo) {
    this.resolveFfmpeg = resolveFfmpeg;
  }

  attach(server: http.Server) {
    if (this.wss) return;
    this.wss = new WebSocketServer({ noServer: true });

    server.on('upgrade', (request, socket, head) => {
      try {
        const parsed = new URL(request.url || '/', 'http://127.0.0.1');
        if (parsed.pathname !== '/ws/streams') {
          return;
        }
        this.wss?.handleUpgrade(request, socket, head, (ws) => {
          this.wss?.emit('connection', ws, request);
        });
      } catch {
        socket.destroy();
      }
    });

    this.wss.on('connection', (ws) => {
      const subs = new Set<string>();
      this.clientSubs.set(ws, subs);

      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw.toString('utf8')) as {
            type?: string;
            cameraId?: string;
            quality?: StreamQuality;
          };
          if (!msg.cameraId) return;
          const quality: StreamQuality = msg.quality === 'sub' ? 'sub' : 'main';
          const key = `${msg.cameraId}::${quality}`;

          if (msg.type === 'subscribe') {
            if (!subs.has(key)) {
              subs.add(key);
              let worker = this.workers.get(key);
              if (!worker) {
                worker = new StreamWorker(key, msg.cameraId, quality, this.resolveFfmpeg, (k) => {
                  this.workers.delete(k);
                });
                this.workers.set(key, worker);
              }
              worker.addSubscriber(ws);
            }
          } else if (msg.type === 'unsubscribe') {
            if (subs.delete(key)) {
              this.workers.get(key)?.removeSubscriber(ws);
            }
          } else if (msg.type === 'restart') {
            this.workers.get(key)?.restart();
          }
        } catch {
          // ignore malformed control frame
        }
      });

      ws.on('close', () => {
        for (const key of subs) {
          this.workers.get(key)?.removeSubscriber(ws);
        }
        subs.clear();
        this.clientSubs.delete(ws);
      });
    });
  }

  restartCamera(cameraId: string) {
    for (const [key, worker] of this.workers.entries()) {
      if (key.startsWith(`${cameraId}::`)) {
        worker.restart();
      }
    }
  }

  stopCamera(cameraId: string) {
    for (const [key, worker] of this.workers.entries()) {
      if (key.startsWith(`${cameraId}::`)) {
        worker.destroy();
        this.workers.delete(key);
      }
    }
  }

  getLatestFrame(cameraId: string): Buffer | null {
    return (
      this.workers.get(`${cameraId}::main`)?.getLatestFrame() ||
      this.workers.get(`${cameraId}::sub`)?.getLatestFrame() ||
      null
    );
  }

  closeAll() {
    for (const worker of this.workers.values()) {
      worker.destroy();
    }
    this.workers.clear();
    try {
      this.wss?.close();
    } catch {
      // ignore
    }
    this.wss = null;
  }
}
