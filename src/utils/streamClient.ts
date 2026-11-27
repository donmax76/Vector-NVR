import type { StreamQuality } from '../types/nvr';

export type ActiveStreamTransport = 'rtsp_tcp' | 'rtsp_udp' | 'isapi_http' | 'none';

export interface LiveStreamStatus {
  cameraId: string;
  quality: StreamQuality;
  state: 'connecting' | 'live' | 'error';
  transport: ActiveStreamTransport;
  detail: string;
  fps?: number;
}

interface StreamListener {
  onFrame: (jpegBlob: Blob) => void;
  onStatus: (status: LiveStreamStatus) => void;
}

const textDecoder = new TextDecoder();

class NvrStreamClient {
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private listenersByKey = new Map<string, Set<StreamListener>>();
  private lastStatusByKey = new Map<string, LiveStreamStatus>();
  private intentionallyClosed = false;

  private getWsUrl(): string {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${window.location.host}/ws/streams`;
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
        // Re-subscribe all currently visible camera tiles
        for (const key of this.listenersByKey.keys()) {
          const [cameraId, quality] = key.split('::');
          this.sendJson({ type: 'subscribe', cameraId, quality });
        }
      };

      ws.onmessage = (event) => {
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
          this.handleBinaryFrame(event.data);
        } else if (event.data instanceof Blob) {
          event.data.arrayBuffer().then((buf) => this.handleBinaryFrame(buf)).catch(() => {});
        }
      };

      ws.onclose = () => {
        if (this.ws === ws) this.ws = null;
        if (!this.intentionallyClosed && this.listenersByKey.size > 0) {
          this.scheduleReconnect();
        }
      };

      ws.onerror = () => {
        // close event will handle reconnect
      };
    } catch {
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
    }, 1500);
  }

  private handleBinaryFrame(buffer: ArrayBuffer) {
    if (buffer.byteLength < 6) return;
    const view = new DataView(buffer);
    const packetType = view.getUint8(0);
    if (packetType !== 0x01) return;

    const idLen = view.getUint16(1, false);
    if (buffer.byteLength < 4 + idLen + 10) return;

    const idBytes = new Uint8Array(buffer, 3, idLen);
    const cameraId = textDecoder.decode(idBytes);
    const qualityByte = view.getUint8(3 + idLen);
    const quality: StreamQuality = qualityByte === 1 ? 'main' : 'sub';
    const key = `${cameraId}::${quality}`;

    const set = this.listenersByKey.get(key);
    if (!set || set.size === 0) return;

    const jpegBytes = new Uint8Array(buffer, 4 + idLen);
    const blob = new Blob([jpegBytes], { type: 'image/jpeg' });
    for (const l of set) {
      l.onFrame(blob);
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
      this.sendJson({ type: 'subscribe', cameraId, quality });
    }

    return () => {
      const currentSet = this.listenersByKey.get(key);
      if (!currentSet) return;
      currentSet.delete(listener);
      if (currentSet.size === 0) {
        this.listenersByKey.delete(key);
        this.sendJson({ type: 'unsubscribe', cameraId, quality });
      }
    };
  }

  restart(cameraId: string, quality: StreamQuality) {
    this.ensureSocket();
    this.sendJson({ type: 'restart', cameraId, quality });
  }
}

export const nvrStreamClient = new NvrStreamClient();
