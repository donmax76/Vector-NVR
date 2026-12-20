import type { StreamQuality } from '../types/nvr';
import { clientLog } from './clientLogger';

export type ActiveStreamTransport =
  | 'rtsp_h264'
  | 'rtsp_h265'
  | 'rtsp_transcode'
  | 'rtsp_mjpeg'
  | 'rtsp_udp'
  | 'isapi_http'
  | 'none';

export interface LiveStreamStatus {
  cameraId: string;
  quality: StreamQuality;
  state: 'connecting' | 'live' | 'error';
  transport: ActiveStreamTransport;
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

export interface AggregateStreamStats {
  totalBitrateKbps: number;
  liveCount: number;
  errorCount: number;
  totalSubscribed: number;
  avgFps: number;
  isapiFallbackCount: number;
  fallbackReason: string | null;
  hevcTip: string | null;
}

interface StreamListener {
  onJpegFrame: (jpegBlob: Blob, byteLength: number) => void;
  onMp4Chunk: (chunk: Uint8Array, isInit: boolean, isKeyframe: boolean, byteLength: number) => void;
  onStatus: (status: LiveStreamStatus) => void;
}

const textDecoder = new TextDecoder();

export function detectHevcMseSupport(): boolean {
  if (typeof window === 'undefined' || typeof MediaSource === 'undefined') return false;
  try {
    // FFmpeg fMP4 copy emits hev1 for Hikvision H.265; require exact hev1 support so we never feed H.265 into avc1!
    return MediaSource.isTypeSupported('video/mp4; codecs="hev1.1.6.L93.B0"');
  } catch {
    return false;
  }
}

class NvrStreamClient {
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private statsTimer: number | null = null;
  private lastWsActivityAt = 0;
  private listenersByKey = new Map<string, Set<StreamListener>>();
  private lastStatusByKey = new Map<string, LiveStreamStatus>();
  private clientMetricsByKey = new Map<string, { fps: number; bitrateKbps: number; updatedAt: number }>();
  private aggregateListeners = new Set<(stats: AggregateStreamStats) => void>();
  private intentionallyClosed = false;
  private hevcSupported: boolean | null = null;

  private getHevcSupported(): boolean {
    if (this.hevcSupported === null) {
      this.hevcSupported = detectHevcMseSupport();
      if (typeof MediaSource !== 'undefined') {
        const avc = (() => {
          try {
            return MediaSource.isTypeSupported('video/mp4; codecs="avc1.42E01E"');
          } catch {
            return false;
          }
        })();
        const hvc1 = (() => {
          try {
            return MediaSource.isTypeSupported('video/mp4; codecs="hvc1.1.6.L93.B0"');
          } catch {
            return false;
          }
        })();
        clientLog(
          avc ? 'INFO' : 'ERROR',
          'PLAYER',
          `MSE поддержка кодеков: H.264(avc1)=${avc}, HEVC(hev1)=${this.hevcSupported}, HEVC(hvc1)=${hvc1}`,
          { detail: `UA=${typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown'}` }
        );
      } else {
        clientLog('ERROR', 'PLAYER', 'MediaSource (MSE) недоступен в этом браузере/окне');
      }
    }
    return this.hevcSupported;
  }

  private getWsUrl(): string {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${window.location.host}/ws/streams`;
  }

  private ensureStatsTimer() {
    if (this.statsTimer !== null || typeof window === 'undefined') return;
    this.statsTimer = window.setInterval(() => {
      if (
        this.ws &&
        this.ws.readyState === WebSocket.OPEN &&
        this.listenersByKey.size > 0 &&
        this.lastWsActivityAt > 0 &&
        Date.now() - this.lastWsActivityAt > 28_000
      ) {
        clientLog('WARN', 'WS', 'Нет пакетов по WebSocket более 28с — принудительное переподключение');
        try {
          this.ws.close();
        } catch {
          // ignore
        }
      }
      if (this.aggregateListeners.size === 0) return;
      this.emitAggregateStats();
    }, 1000);
  }

  private computeAggregateStats(): AggregateStreamStats {
    let totalBitrateKbps = 0;
    let liveCount = 0;
    let errorCount = 0;
    let fpsSum = 0;
    let fpsCount = 0;
    let isapiFallbackCount = 0;
    let fallbackReason: string | null = null;
    let errorReason: string | null = null;
    let hevcTip: string | null = null;

    const now = Date.now();
    for (const key of this.listenersByKey.keys()) {
      const status = this.lastStatusByKey.get(key);
      const clientM = this.clientMetricsByKey.get(key);
      const freshClient = clientM && now - clientM.updatedAt < 4000 ? clientM : null;

      if (status?.state === 'live') {
        liveCount += 1;
        const kbps = freshClient?.bitrateKbps || status.bitrateKbps || 0;
        totalBitrateKbps += kbps;
        const fps = freshClient?.fps || status.fps || 0;
        if (fps > 0) {
          fpsSum += fps;
          fpsCount += 1;
        }
        if (status.transport === 'isapi_http') {
          isapiFallbackCount += 1;
          if (!fallbackReason && status.fallbackReason) {
            fallbackReason = status.fallbackReason;
          }
        }
        if (status.transport === 'rtsp_transcode' && status.fallbackReason && !hevcTip) {
          hevcTip = status.fallbackReason;
        }
      } else if (status?.state === 'error') {
        errorCount += 1;
        if (!errorReason && (status.fallbackReason || status.detail)) {
          errorReason = status.fallbackReason || status.detail;
        }
      }
    }

    return {
      totalBitrateKbps: Math.round(totalBitrateKbps),
      liveCount,
      errorCount,
      totalSubscribed: this.listenersByKey.size,
      avgFps: fpsCount > 0 ? Math.round((fpsSum / fpsCount) * 10) / 10 : 0,
      isapiFallbackCount,
      fallbackReason: fallbackReason || errorReason,
      hevcTip,
    };
  }

  private emitAggregateStats() {
    if (this.aggregateListeners.size === 0) return;
    const stats = this.computeAggregateStats();
    for (const cb of this.aggregateListeners) {
      cb(stats);
    }
  }

  reportClientMetrics(cameraId: string, quality: StreamQuality, fps: number, bitrateKbps: number) {
    const key = `${cameraId}::${quality}`;
    this.clientMetricsByKey.set(key, { fps, bitrateKbps, updatedAt: Date.now() });
  }

  subscribeAggregateStats(cb: (stats: AggregateStreamStats) => void): () => void {
    this.aggregateListeners.add(cb);
    this.ensureStatsTimer();
    cb(this.computeAggregateStats());
    return () => {
      this.aggregateListeners.delete(cb);
    };
  }

  private ensureSocket() {
    if (typeof window === 'undefined') return;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    this.intentionallyClosed = false;
    try {
      const ws = new WebSocket(this.getWsUrl());
      ws.binaryType = 'arraybuffer';
      this.ws = ws;

      ws.onopen = () => {
        this.lastWsActivityAt = Date.now();
        const hevcSupported = this.getHevcSupported();
        clientLog('INFO', 'WS', `WebSocket потоков подключён (подписок: ${this.listenersByKey.size})`);
        for (const key of this.listenersByKey.keys()) {
          const [cameraId, quality] = key.split('::');
          this.sendJson({ type: 'subscribe', cameraId, quality, hevcSupported });
        }
      };

      ws.onmessage = (event) => {
        this.lastWsActivityAt = Date.now();
        if (typeof event.data === 'string') {
          try {
            const msg = JSON.parse(event.data) as LiveStreamStatus & { type?: string };
            if (msg.type === 'status' && msg.cameraId) {
              const key = `${msg.cameraId}::${msg.quality || 'main'}`;
              this.lastStatusByKey.set(key, msg);
              const set = this.listenersByKey.get(key);
              if (set) {
                for (const l of set) l.onStatus(msg);
              }
            }
          } catch {
            // ignore malformed JSON
          }
          return;
        }

        if (event.data instanceof ArrayBuffer) {
          this.handleBinaryPacket(event.data);
        } else if (event.data instanceof Blob) {
          event.data.arrayBuffer().then((buf) => this.handleBinaryPacket(buf)).catch(() => {});
        }
      };

      ws.onclose = (ev) => {
        if (this.ws === ws) this.ws = null;
        if (!this.intentionallyClosed && this.listenersByKey.size > 0) {
          clientLog(
            'WARN',
            'WS',
            `WebSocket потоков закрыт (code=${ev.code}, clean=${ev.wasClean}) — переподключение через 1.2с`,
            { detail: ev.reason || undefined }
          );
          this.scheduleReconnect();
        }
      };

      ws.onerror = () => {
        clientLog('ERROR', 'WS', 'Ошибка соединения WebSocket /ws/streams');
      };
    } catch (err) {
      clientLog('ERROR', 'WS', `Не удалось создать WebSocket /ws/streams: ${String(err)}`);
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect() {
    if (this.reconnectTimer !== null) return;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (this.listenersByKey.size > 0) {
        this.ensureSocket();
      }
    }, 1200);
  }

  private handleBinaryPacket(buffer: ArrayBuffer) {
    if (buffer.byteLength < 6) return;
    const view = new DataView(buffer);
    const packetType = view.getUint8(0);

    if (packetType === 0x01) {
      // JPEG frame
      const idLen = view.getUint16(1, false);
      if (buffer.byteLength < 4 + idLen + 10) return;

      const cameraId = textDecoder.decode(new Uint8Array(buffer, 3, idLen));
      const qualityByte = view.getUint8(3 + idLen);
      const quality: StreamQuality = qualityByte === 1 ? 'main' : 'sub';
      const key = `${cameraId}::${quality}`;

      const set = this.listenersByKey.get(key);
      if (!set || set.size === 0) return;

      const jpegBytes = new Uint8Array(buffer, 4 + idLen);
      const blob = new Blob([jpegBytes], { type: 'image/jpeg' });
      for (const l of set) {
        l.onJpegFrame(blob, jpegBytes.byteLength);
      }
      return;
    }

    if (packetType === 0x02) {
      // fMP4 chunk (flags: 1 = init, 2 = IDR keyframe batch, 0 = delta batch)
      const idLen = view.getUint16(1, false);
      if (buffer.byteLength < 5 + idLen + 8) return;

      const cameraId = textDecoder.decode(new Uint8Array(buffer, 3, idLen));
      const qualityByte = view.getUint8(3 + idLen);
      const flags = view.getUint8(4 + idLen);
      const isInit = flags === 1;
      const isKeyframe = flags === 2;
      const quality: StreamQuality = qualityByte === 1 ? 'main' : 'sub';
      const key = `${cameraId}::${quality}`;

      const set = this.listenersByKey.get(key);
      if (!set || set.size === 0) return;

      // Copy slice cleanly so each MSE SourceBuffer append receives an owned Uint8Array
      const payload = new Uint8Array(buffer.slice(5 + idLen));
      for (const l of set) {
        l.onMp4Chunk(payload, isInit, isKeyframe, payload.byteLength);
      }
    }
  }

  private sendJson(payload: Record<string, unknown>) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(JSON.stringify(payload));
      } catch {
        // ignore
      }
    }
  }

  subscribe(
    cameraId: string,
    quality: StreamQuality,
    listener: StreamListener
  ): () => void {
    const key = `${cameraId}::${quality}`;
    let set = this.listenersByKey.get(key);
    const isNewKey = !set;
    if (!set) {
      set = new Set();
      this.listenersByKey.set(key, set);
    }
    set.add(listener);

    const cached = this.lastStatusByKey.get(key);
    if (cached) {
      listener.onStatus(cached);
    } else {
      listener.onStatus({
        cameraId,
        quality,
        state: 'connecting',
        transport: 'none',
        detail: 'Подключение к серверу потоков…',
      });
    }

    this.ensureSocket();
    if (isNewKey) {
      this.sendJson({
        type: 'subscribe',
        cameraId,
        quality,
        hevcSupported: this.getHevcSupported(),
      });
    } else {
      // Another component subscribed to the same running stream (e.g. Solo / 2nd monitor) -> replay cached GOP!
      this.sendJson({
        type: 'resync',
        cameraId,
        quality,
        hevcSupported: this.getHevcSupported(),
      });
    }

    return () => {
      const currentSet = this.listenersByKey.get(key);
      if (!currentSet) return;
      currentSet.delete(listener);
      if (currentSet.size === 0) {
        this.listenersByKey.delete(key);
        this.clientMetricsByKey.delete(key);
        this.sendJson({ type: 'unsubscribe', cameraId, quality });
      }
    };
  }

  // Non-destructive local MSE recovery: asks server to resend [init + latest IDR GOP] without killing RTSP!
  resync(cameraId: string, quality: StreamQuality, reason?: string) {
    clientLog('WARN', 'PLAYER', `Локальный resync MSE (${quality})${reason ? `: ${reason}` : ''}`, {
      camera: cameraId,
    });
    this.ensureSocket();
    this.sendJson({
      type: 'resync',
      cameraId,
      quality,
      hevcSupported: this.getHevcSupported(),
    });
  }

  restart(cameraId: string, quality: StreamQuality) {
    clientLog('INFO', 'WS', `Ручной перезапуск потока (${quality})`, { camera: cameraId });
    this.ensureSocket();
    this.sendJson({
      type: 'restart',
      cameraId,
      quality,
      hevcSupported: this.getHevcSupported(),
    });
  }

  retryRtspAll() {
    clientLog('INFO', 'WS', 'Запрошен повторный запуск RTSP для всех камер');
    this.ensureSocket();
    this.sendJson({ type: 'retry_rtsp' });
  }
}

export const nvrStreamClient = new NvrStreamClient();
