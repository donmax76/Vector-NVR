import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { AlertTriangle, Loader2, RefreshCw, VideoOff, Zap } from 'lucide-react';
import type { Camera, StreamQuality, StreamTransportMode } from '../types/nvr';
import { nvrStreamClient, type LiveStreamStatus } from '../utils/streamClient';
import { clientLog } from '../utils/clientLogger';

export type VideoFitMode = 'auto16x9' | 'contain' | 'cover';

function toHex2(n: number): string {
  return (n & 0xff).toString(16).padStart(2, '0').toUpperCase();
}

/**
 * Reads exact avcC / hvcC codec string directly from an fMP4 init segment so MSE
 * never suffers a race condition against async React status state.
 */
function extractMimeFromMp4Init(buf: Uint8Array): string | null {
  const len = buf.length;
  for (let i = 4; i + 8 < len; i++) {
    // 'avcC' = 0x61 0x76 0x63 0x43
    if (buf[i] === 0x61 && buf[i + 1] === 0x76 && buf[i + 2] === 0x63 && buf[i + 3] === 0x43) {
      const profile = buf[i + 5];
      const compat = buf[i + 6];
      const level = buf[i + 7];
      return `video/mp4; codecs="avc1.${toHex2(profile)}${toHex2(compat)}${toHex2(level)}"`;
    }
    // 'hvcC' = 0x68 0x76 0x63 0x43
    if (buf[i] === 0x68 && buf[i + 1] === 0x76 && buf[i + 2] === 0x63 && buf[i + 3] === 0x43) {
      return 'video/mp4; codecs="hev1.1.6.L93.B0"';
    }
  }
  return null;
}

export function isAnamorphicDvrFrame(w: number, h: number): boolean {
  if (w <= 0 || h <= 0) return false;
  // Hikvision 1080p Lite (960x1080), 720p Lite / WD1 / 960H / D1 (960x576, 704x576, 704x480)
  // are anamorphic widescreen frames intended to display as 16:9 without vertical cropping.
  return (
    w / h < 1.35 ||
    (w === 960 && (h === 1080 || h === 576 || h === 480)) ||
    (w === 704 && (h === 576 || h === 480))
  );
}

export interface CameraFeedHandle {
  captureSnapshot: () => string | null;
}

interface CameraCanvasFeedProps {
  camera: Camera;
  showOsd?: boolean;
  showMotionZones?: boolean;
  compact?: boolean;
  forceMainStream?: boolean;
  qualityOverride?: StreamQuality;
  videoFitMode?: VideoFitMode;
  playbackMode?: boolean;
  playbackDate?: string;
  playbackMinute?: number;
  playbackPlaying?: boolean;
  playbackSpeed?: number;
  onMotionDetected?: (camera: Camera, snapshotDataUrl?: string) => void;
  onSwitchTransport?: (cameraId: string, transport: StreamTransportMode) => void;
  className?: string;
}

function formatClock(playbackMode: boolean, playbackDate?: string, playbackMinute?: number): string {
  if (playbackMode && playbackDate && typeof playbackMinute === 'number') {
    const totalSec = Math.floor(playbackMinute * 60) % 86400;
    const hh = String(Math.floor(totalSec / 3600)).padStart(2, '0');
    const mm = String(Math.floor((totalSec % 3600) / 60)).padStart(2, '0');
    const ss = String(totalSec % 60).padStart(2, '0');
    return `${playbackDate} ${hh}:${mm}:${ss}`;
  }
  const now = new Date();
  const y = now.getFullYear();
  const mo = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const ss = String(now.getSeconds()).padStart(2, '0');
  return `${y}-${mo}-${d} ${hh}:${mm}:${ss}`;
}

function formatTransportBadge(transport: LiveStreamStatus['transport'], sourceCodec?: string): string {
  switch (transport) {
    case 'rtsp_h264':
      return 'RTSP H.264';
    case 'rtsp_h265':
      return 'RTSP H.265';
    case 'rtsp_transcode':
      return sourceCodec === 'H.265' ? 'H.265→264' : 'RTSP H.264*';
    case 'rtsp_mjpeg':
      return 'RTSP HD';
    case 'rtsp_udp':
      return 'RTSP UDP';
    case 'isapi_http':
      return 'ISAPI :80';
    default:
      return 'RTSP';
  }
}

export function formatBitrate(kbps: number): string {
  if (!kbps || kbps <= 0) return '';
  if (kbps >= 1000) {
    return `${(kbps / 1000).toFixed(1)} Мбит/с`;
  }
  return `${Math.round(kbps)} Кбит/с`;
}

function fpsColorClass(fps: number): string {
  if (fps >= 15) return 'text-[#4ADE80]';
  if (fps >= 6) return 'text-[#FBBF24]';
  return 'text-[#F87171]';
}

export const CameraCanvasFeed = forwardRef<CameraFeedHandle, CameraCanvasFeedProps>(function CameraCanvasFeed(
  {
    camera,
    showOsd = true,
    showMotionZones = false,
    compact = false,
    forceMainStream = false,
    qualityOverride,
    videoFitMode = 'auto16x9',
    playbackMode = false,
    playbackDate,
    playbackMinute,
    playbackSpeed = 1,
    onMotionDetected,
    onSwitchTransport,
    className = '',
  },
  ref
) {
  const imgRef = useRef<HTMLImageElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const objectUrlRef = useRef<string | null>(null);

  const [renderMode, setRenderMode] = useState<'none' | 'mse' | 'jpeg'>('none');
  const [frameUrl, setFrameUrl] = useState<string | null>(null);
  const [mseHasVideo, setMseHasVideo] = useState(false);

  const [liveFps, setLiveFps] = useState<number>(0);
  const [liveBitrateKbps, setLiveBitrateKbps] = useState<number>(0);
  const [resolution, setResolution] = useState<{ w: number; h: number }>({ w: 0, h: 0 });

  const effectiveQuality: StreamQuality = qualityOverride || (forceMainStream ? 'main' : camera.streamQuality);

  const [streamStatus, setStreamStatus] = useState<LiveStreamStatus>({
    cameraId: camera.id,
    quality: effectiveQuality,
    state: 'connecting',
    transport: 'none',
    detail: 'Подключение к устройству…',
  });
  const [clockText, setClockText] = useState(() => formatClock(playbackMode, playbackDate, playbackMinute));
  const [motionFlash, setMotionFlash] = useState(false);

  const statusRef = useRef<LiveStreamStatus>(streamStatus);
  statusRef.current = streamStatus;
  const cameraRef = useRef<Camera>(camera);
  cameraRef.current = camera;
  const onMotionRef = useRef(onMotionDetected);
  onMotionRef.current = onMotionDetected;

  // Live clock
  useEffect(() => {
    setClockText(formatClock(playbackMode, playbackDate, playbackMinute));
    if (playbackMode) return;
    const id = window.setInterval(() => {
      setClockText(formatClock(false));
    }, 1000);
    return () => window.clearInterval(id);
  }, [playbackMode, playbackDate, playbackMinute]);

  // Subscribe to multiplexed WebSocket stream (supports BOTH 0x02 fMP4 MSE and 0x01 Turbo JPEG)
  useEffect(() => {
    let disposed = false;

    // Client-side exact telemetry counters
    let bytesWindow = 0;
    let jpegFramesWindow = 0;
    let lastDecodedVideoFrames = 0;
    let lastMetricTick = Date.now();

    // MSE state scoped to this subscription
    let mediaSource: MediaSource | null = null;
    let mediaSourceUrl: string | null = null;
    let sourceBuffer: SourceBuffer | null = null;
    // Keep ftyp+moov init segment strictly isolated so GOP pruning NEVER evicts it before SourceBuffer appends it!
    let pendingInitChunk: Uint8Array | null = null;
    let initAppended = false;
    let mp4Queue: Array<{ data: Uint8Array; isKeyframe: boolean }> = [];
    let currentMimeCodec = 'video/mp4; codecs="avc1.42E01E"';
    let latestMimeCodec = '';
    let lastResyncAt = 0;
    let hasInitialAnchor = false;
    let appendingChunkIsKey = false;
    let bufEndBeforeAppend: number | null = null;
    let knownKeyframeTimes: number[] = [];
    let zeroFpsStreak = 0;
    let stallLoggedForCycle = false;
    const camTag = `${camera.name} (${effectiveQuality})`;

    const cleanupMse = () => {
      pendingInitChunk = null;
      initAppended = false;
      hasInitialAnchor = false;
      appendingChunkIsKey = false;
      bufEndBeforeAppend = null;
      knownKeyframeTimes = [];
      mp4Queue = [];
      sourceBuffer = null;
      if (mediaSource) {
        try {
          if (mediaSource.readyState === 'open') {
            mediaSource.endOfStream();
          }
        } catch {
          // ignore
        }
        mediaSource = null;
      }
      if (mediaSourceUrl) {
        URL.revokeObjectURL(mediaSourceUrl);
        mediaSourceUrl = null;
      }
      if (videoRef.current) {
        try {
          videoRef.current.pause();
          videoRef.current.playbackRate = 1.0;
        } catch {
          // ignore
        }
        // Do NOT call videoRef.current.load() after removing src — Chromium fires false MEDIA_ERR_SRC_NOT_SUPPORTED (code 4)!
        videoRef.current.removeAttribute('src');
      }
      setMseHasVideo(false);
    };

    // Local MSE recovery: NEVER kills the server RTSP stream; simply replays cached [init + latest IDR GOP]
    const triggerLocalResync = (reason: string) => {
      if (disposed) return;
      const now = Date.now();
      if (now - lastResyncAt < 2000) return;
      lastResyncAt = now;
      zeroFpsStreak = 0;
      stallLoggedForCycle = false;
      cleanupMse();
      nvrStreamClient.resync(camera.id, effectiveQuality, `${camTag}: ${reason}`);
    };

    // Helper: pick the latest verified IDR keyframe boundary inside [minTime, maxTime].
    // Guarantees Chromium MSE NEVER seeks onto a mid-GOP P-frame (which causes readyState=1 0 FPS stalls!).
    const pickSafeKeyframeTime = (lastStart: number, lastEnd: number, minTime: number): number | null => {
      const maxAllowed = lastEnd - 0.35;
      if (maxAllowed < minTime) return null;
      let best: number | null = null;
      for (const t of knownKeyframeTimes) {
        if (t >= lastStart && t >= minTime && t <= maxAllowed) {
          if (best === null || t > best) best = t;
        }
      }
      return best;
    };

    // Smooth IDR-safe live-edge controller (0.5–1.0s buffer):
    // 1. Anchors ONCE to `lastStart + 0.02` (exact IDR keyframe start) when outside buffered range.
    // 2. NEVER seeks blindly to `lastEnd - 0.75` (which lands mid-GOP on a P-frame during 4-10s Hikvision GOPs).
    // 3. Uses smooth `playbackRate` catch-up (1.06x–1.22x) for drift, and only hard-jumps to a VERIFIED IDR boundary.
    const seekToLiveEdgeIfNeeded = (forceImmediate = false) => {
      const vid = videoRef.current;
      if (!vid || !mediaSource || vid.buffered.length === 0) return;
      const rangeCount = vid.buffered.length;
      const lastStart = vid.buffered.start(rangeCount - 1);
      const lastEnd = vid.buffered.end(rangeCount - 1);
      if (!Number.isFinite(lastStart) || !Number.isFinite(lastEnd) || lastEnd <= lastStart) return;

      // Prune keyframe timestamps that have been evicted from the buffer
      if (knownKeyframeTimes.length > 0) {
        knownKeyframeTimes = knownKeyframeTimes.filter((t) => t >= lastStart - 0.05 && t <= lastEnd + 0.05);
      }

      const cur = vid.currentTime;
      const outsideRange = cur < lastStart - 0.05 || cur > lastEnd + 0.5;
      const lag = lastEnd - cur;

      if (!hasInitialAnchor || outsideRange) {
        // Anchor directly onto a verified IDR keyframe boundary (default: exact start of GOP at lastStart + 0.02)
        const latestSafeKey = pickSafeKeyframeTime(lastStart, lastEnd, lastStart);
        const target = latestSafeKey !== null ? Math.max(lastStart + 0.02, latestSafeKey + 0.02) : lastStart + 0.02;
        hasInitialAnchor = true;
        if (Math.abs(target - cur) > 0.04) {
          try {
            vid.currentTime = target;
          } catch {
            // ignore seek error before metadata
          }
        }
        try {
          vid.playbackRate = 1.0;
        } catch {
          // ignore
        }
      } else if (forceImmediate && lag > 2.0) {
        // Only hard-jump on tab wake if a verified newer IDR keyframe exists ahead of cur
        const safeKey = pickSafeKeyframeTime(lastStart, lastEnd, cur + 0.5);
        if (safeKey !== null) {
          try {
            vid.currentTime = safeKey + 0.02;
            vid.playbackRate = 1.0;
          } catch {
            // ignore
          }
        }
      } else if (vid.readyState >= 2 && !document.hidden) {
        if (lag > 6.0) {
          const safeKey = pickSafeKeyframeTime(lastStart, lastEnd, cur + 1.0);
          if (safeKey !== null) {
            try {
              vid.currentTime = safeKey + 0.02;
              vid.playbackRate = 1.0;
            } catch {
              // ignore
            }
          } else if (vid.playbackRate !== 1.22) {
            try {
              vid.playbackRate = 1.22;
            } catch {
              // ignore
            }
          }
        } else if (lag > 3.0) {
          if (vid.playbackRate !== 1.22) {
            try {
              vid.playbackRate = 1.22;
            } catch {
              // ignore
            }
          }
        } else if (lag > 1.8) {
          if (vid.playbackRate !== 1.14) {
            try {
              vid.playbackRate = 1.14;
            } catch {
              // ignore
            }
          }
        } else if (lag > 1.1) {
          if (vid.playbackRate !== 1.06) {
            try {
              vid.playbackRate = 1.06;
            } catch {
              // ignore
            }
          }
        } else if (lag < 0.75 && vid.playbackRate !== 1.0) {
          try {
            vid.playbackRate = 1.0;
          } catch {
            // ignore
          }
        }
      }

      if (vid.paused && !document.hidden) {
        vid.play().catch(() => {});
      }
    };

    const flushMp4Queue = () => {
      if (disposed || !sourceBuffer || sourceBuffer.updating) return;
      if (!mediaSource || mediaSource.readyState !== 'open') return;

      if (pendingInitChunk) {
        const initData = pendingInitChunk;
        pendingInitChunk = null;
        appendingChunkIsKey = false;
        bufEndBeforeAppend = null;
        try {
          sourceBuffer.appendBuffer(initData as unknown as BufferSource);
          initAppended = true;
        } catch (err) {
          const name = (err as DOMException)?.name || '';
          const msg = (err as DOMException)?.message || String(err);
          clientLog('ERROR', 'PLAYER', `Ошибка appendBuffer init (${name || 'DOMException'})`, {
            camera: camTag,
            detail: `${msg} | mime=${currentMimeCodec} | init=${initData.byteLength}B`,
          });
          triggerLocalResync(`appendInit:${name || 'error'}`);
        }
        return;
      }

      if (!initAppended || mp4Queue.length === 0) return;

      const next = mp4Queue.shift();
      if (!next) return;
      appendingChunkIsKey = next.isKeyframe;
      try {
        bufEndBeforeAppend =
          sourceBuffer.buffered.length > 0
            ? sourceBuffer.buffered.end(sourceBuffer.buffered.length - 1)
            : null;
      } catch {
        bufEndBeforeAppend = null;
      }
      try {
        sourceBuffer.appendBuffer(next.data as unknown as BufferSource);
      } catch (err) {
        const name = (err as DOMException)?.name || '';
        const msg = (err as DOMException)?.message || String(err);
        if (name === 'QuotaExceededError') {
          clientLog('WARN', 'PLAYER', 'MSE QuotaExceededError — очистка старого буфера', {
            camera: camTag,
            detail: msg,
          });
          // Evict old buffered video and retry next chunk
          mp4Queue.unshift(next);
          try {
            const vid = videoRef.current;
            if (vid && sourceBuffer.buffered.length > 0) {
              const start = sourceBuffer.buffered.start(0);
              const end = Math.max(start + 0.5, vid.currentTime - 1);
              if (end > start && !sourceBuffer.updating) {
                sourceBuffer.remove(start, end);
              }
            }
          } catch {
            // ignore
          }
        } else {
          clientLog('ERROR', 'PLAYER', `Ошибка appendBuffer (${name || 'DOMException'})`, {
            camera: camTag,
            detail: `${msg} | mime=${currentMimeCodec} | chunk=${next.data.byteLength}B`,
          });
          // Local MSE decode/buffer hiccup -> resync cleanly from server GOP cache without killing RTSP!
          triggerLocalResync(`appendBuffer:${name || 'error'}`);
        }
      }
    };

    const initMsePipeline = (mimeCandidate: string, initChunk: Uint8Array) => {
      cleanupMse();
      if (typeof MediaSource === 'undefined') return;

      const isHevcCandidate = /hvc1|hev1/i.test(mimeCandidate);
      // CRITICAL: Never fall back an H.265/HEVC stream into an H.264 (avc1) SourceBuffer!
      const candidates = isHevcCandidate
        ? [mimeCandidate, 'video/mp4; codecs="hev1.1.6.L93.B0"', 'video/mp4; codecs="hvc1.1.6.L93.B0"'].filter(Boolean)
        : [
            mimeCandidate,
            'video/mp4; codecs="avc1.42E01E"',
            'video/mp4; codecs="avc1.640028"',
            'video/mp4; codecs="avc1.4D401F"',
          ].filter(Boolean);

      const chosenMime = candidates.find((m) => {
        try {
          return MediaSource.isTypeSupported(m);
        } catch {
          return false;
        }
      });

      if (!chosenMime) {
        clientLog('ERROR', 'PLAYER', `Браузер не поддерживает MIME-тип видеопотока: ${mimeCandidate}`, {
          camera: camTag,
          detail: `Проверенные варианты: ${candidates.join(', ')}`,
        });
        return;
      }
      currentMimeCodec = chosenMime;

      const ms = new MediaSource();
      mediaSource = ms;
      mediaSourceUrl = URL.createObjectURL(ms);
      pendingInitChunk = initChunk;
      initAppended = false;
      hasInitialAnchor = false;
      mp4Queue = [];
      zeroFpsStreak = 0;
      stallLoggedForCycle = false;

      setRenderMode('mse');
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
        objectUrlRef.current = null;
        setFrameUrl(null);
      }

      const attachToVideo = () => {
        const vid = videoRef.current;
        if (!vid || disposed || mediaSource !== ms) return;
        vid.src = mediaSourceUrl!;
        vid.muted = true;
        vid.play().catch(() => {});
      };

      ms.addEventListener(
        'sourceopen',
        () => {
          if (disposed || mediaSource !== ms) return;
          try {
            const sb = ms.addSourceBuffer(currentMimeCodec);
            sb.mode = 'segments';
            sourceBuffer = sb;
            sb.addEventListener('updateend', () => {
              if (disposed) return;
              if (appendingChunkIsKey && sb.buffered.length > 0) {
                try {
                  const lastIdx = sb.buffered.length - 1;
                  const rangeStart = sb.buffered.start(lastIdx);
                  const rangeEnd = sb.buffered.end(lastIdx);
                  const keyTs =
                    bufEndBeforeAppend !== null && bufEndBeforeAppend >= rangeStart && bufEndBeforeAppend < rangeEnd
                      ? bufEndBeforeAppend
                      : rangeStart;
                  if (Number.isFinite(keyTs)) {
                    knownKeyframeTimes.push(keyTs);
                    if (knownKeyframeTimes.length > 10) {
                      knownKeyframeTimes = knownKeyframeTimes.slice(-10);
                    }
                  }
                } catch {
                  // ignore buffered read error
                }
              }
              appendingChunkIsKey = false;
              bufEndBeforeAppend = null;
              // Immediately anchor currentTime onto the IDR boundary on the very first chunk!
              seekToLiveEdgeIfNeeded(false);
              flushMp4Queue();
            });
            sb.addEventListener('error', () => {
              if (!disposed) {
                clientLog('ERROR', 'PLAYER', 'Событие error на MSE SourceBuffer', {
                  camera: camTag,
                  detail: `mime=${currentMimeCodec}`,
                });
                triggerLocalResync('sourcebuffer_error');
              }
            });
            flushMp4Queue();
          } catch (err) {
            clientLog('ERROR', 'PLAYER', `Ошибка addSourceBuffer(${currentMimeCodec})`, {
              camera: camTag,
              detail: String(err),
            });
            triggerLocalResync('add_sourcebuffer_error');
          }
        },
        { once: true }
      );

      // Attach on next microtask so <video> is mounted if mode just switched to 'mse'
      window.setTimeout(attachToVideo, 0);
    };

    const onVisibilityChange = () => {
      if (!disposed && document.visibilityState === 'visible') {
        seekToLiveEdgeIfNeeded(true);
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    // 1-second telemetry & MSE live-edge maintenance ticker
    const maintenanceInterval = window.setInterval(() => {
      if (disposed) return;
      const now = Date.now();
      const elapsedSec = Math.max(0.25, (now - lastMetricTick) / 1000);
      const clientKbps = Math.round((bytesWindow * 8) / (elapsedSec * 1000));
      let measuredFps = 0;

      const vid = videoRef.current;
      if (vid && mediaSource) {
        // ALWAYS keep currentTime inside the live buffered range even if readyState === 1!
        seekToLiveEdgeIfNeeded(false);

        if (vid.readyState >= 2) {
          // Measure exact real GPU-decoded video FPS
          const q = typeof vid.getVideoPlaybackQuality === 'function' ? vid.getVideoPlaybackQuality() : null;
          if (q) {
            const deltaFrames = Math.max(0, q.totalVideoFrames - lastDecodedVideoFrames);
            lastDecodedVideoFrames = q.totalVideoFrames;
            measuredFps = Math.round((deltaFrames / elapsedSec) * 10) / 10;
          }
          if (vid.videoWidth > 0 && vid.videoHeight > 0) {
            setResolution((prev) =>
              prev.w === vid.videoWidth && prev.h === vid.videoHeight
                ? prev
                : { w: vid.videoWidth, h: vid.videoHeight }
            );
            setMseHasVideo(true);
          }

          // Conservatively evict old buffered frames (>22s behind playback head, keeping 12s behind head)
          // so active 6-10s Hikvision Smart H.264+ GOPs NEVER lose their anchor IDR keyframe!
          if (sourceBuffer && !sourceBuffer.updating && vid.buffered.length > 0) {
            const bufStart = vid.buffered.start(0);
            if (vid.currentTime - bufStart > 22) {
              try {
                sourceBuffer.remove(bufStart, vid.currentTime - 12);
              } catch {
                // ignore
              }
            }
          }
        }
      } else if (jpegFramesWindow > 0) {
        measuredFps = Math.round((jpegFramesWindow / elapsedSec) * 10) / 10;
        const img = imgRef.current;
        if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
          setResolution((prev) =>
            prev.w === img.naturalWidth && prev.h === img.naturalHeight
              ? prev
              : { w: img.naturalWidth, h: img.naturalHeight }
          );
        }
      }

      const effectiveKbps = clientKbps > 0 ? clientKbps : statusRef.current.bitrateKbps || 0;
      const effectiveFps = measuredFps > 0 ? measuredFps : statusRef.current.fps || 0;

      if (statusRef.current.state === 'live') {
        setLiveBitrateKbps(effectiveKbps);
        setLiveFps(effectiveFps);
        nvrStreamClient.reportClientMetrics(camera.id, effectiveQuality, effectiveFps, effectiveKbps);

        // Detect sustained 0 FPS live stall in MSE player while window is visible and playable frames are actually buffered ahead
        if (mediaSource && !document.hidden) {
          const v = videoRef.current;
          const hasBufferedData = Boolean(v && v.buffered.length > 0);
          const aheadSec =
            v && v.buffered.length > 0 ? v.buffered.end(v.buffered.length - 1) - v.currentTime : 0;
          const shouldExpectFrames = hasBufferedData && (clientKbps > 0 || aheadSec > 1.5);
          if (measuredFps > 0 || !shouldExpectFrames) {
            zeroFpsStreak = 0;
            stallLoggedForCycle = false;
          } else {
            zeroFpsStreak += 1;
            if (zeroFpsStreak === 4) {
              // Gentle play resume or jump strictly to a verified newer IDR keyframe (never onto a P-frame!)
              seekToLiveEdgeIfNeeded(true);
            } else if (zeroFpsStreak >= 10 && !stallLoggedForCycle) {
              stallLoggedForCycle = true;
              const bufInfo =
                v && v.buffered.length > 0
                  ? `${v.buffered.start(0).toFixed(2)}..${v.buffered.end(v.buffered.length - 1).toFixed(2)} (ranges=${v.buffered.length})`
                  : 'empty';
              clientLog('WARN', 'PLAYER', 'Видеоплеер завис на 0 fps более 10с (живой поток) — локальный resync', {
                camera: camTag,
                detail: `readyState=${v?.readyState ?? -1} paused=${v?.paused ?? true} curTime=${
                  v?.currentTime?.toFixed(2) ?? '0'
                } buf=${bufInfo} rx=${clientKbps}kbps queue=${mp4Queue.length}`,
              });
              triggerLocalResync('fps_stall_10s');
            }
          }
        }
      } else {
        zeroFpsStreak = 0;
        stallLoggedForCycle = false;
      }

      bytesWindow = 0;
      jpegFramesWindow = 0;
      lastMetricTick = now;
    }, 1000);

    const unsubscribe = nvrStreamClient.subscribe(camera.id, effectiveQuality, {
      onJpegFrame: (jpegBlob, byteLength) => {
        if (disposed) return;
        bytesWindow += byteLength;
        jpegFramesWindow += 1;
        if (mediaSource) {
          cleanupMse();
        }
        setRenderMode('jpeg');
        const nextUrl = URL.createObjectURL(jpegBlob);
        const prevUrl = objectUrlRef.current;
        objectUrlRef.current = nextUrl;
        setFrameUrl(nextUrl);
        if (prevUrl) {
          window.setTimeout(() => URL.revokeObjectURL(prevUrl), 250);
        }
      },
      onMp4Chunk: (chunk, isInit, isKeyframe, byteLength) => {
        if (disposed) return;
        bytesWindow += byteLength;
        if (isInit) {
          const detectedMime =
            extractMimeFromMp4Init(chunk) ||
            latestMimeCodec ||
            statusRef.current.mimeCodec ||
            'video/mp4; codecs="avc1.42E01E"';
          initMsePipeline(detectedMime, chunk);
          return;
        }
        if (!mediaSource) return;

        mp4Queue.push({ data: chunk, isKeyframe });

        // GOP-safe media queue pruning: init segment is isolated in `pendingInitChunk` so it can NEVER be pruned.
        // Allow up to 120 chunks (~20s GOP) without IDR so Hikvision Smart H.264+ streams never false-resync!
        if (mp4Queue.length > 36) {
          let lastKeyIdx = -1;
          for (let i = mp4Queue.length - 1; i >= 0; i--) {
            if (mp4Queue[i].isKeyframe) {
              lastKeyIdx = i;
              break;
            }
          }
          if (lastKeyIdx > 0) {
            mp4Queue.splice(0, lastKeyIdx);
          } else if (mp4Queue.length > 120) {
            clientLog('WARN', 'PLAYER', `Переполнение очереди fMP4 (${mp4Queue.length} чанков без IDR) — resync`, {
              camera: camTag,
            });
            triggerLocalResync('queue_overflow');
            return;
          }
        }

        flushMp4Queue();
      },
      onStatus: (status) => {
        if (disposed) return;
        if (status.mimeCodec) {
          latestMimeCodec = status.mimeCodec;
        }
        setStreamStatus(status);
        if (status.width && status.height) {
          setResolution((prev) =>
            prev.w > 0 && prev.h > 0 ? prev : { w: status.width!, h: status.height! }
          );
        }
        if (status.state !== 'live') {
          setLiveFps(0);
          setLiveBitrateKbps(0);
        }
      },
    });

    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.clearInterval(maintenanceInterval);
      unsubscribe();
      cleanupMse();
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
        objectUrlRef.current = null;
      }
      setFrameUrl(null);
      setRenderMode('none');
      setResolution({ w: 0, h: 0 });
      setLiveFps(0);
      setLiveBitrateKbps(0);
    };
  }, [camera.id, effectiveQuality, camera.streamTransport]);

  const captureCurrentFrame = (): string | null => {
    try {
      const vid = videoRef.current;
      if (renderMode === 'mse' && vid && vid.videoWidth > 0 && vid.videoHeight > 0) {
        const canvas = document.createElement('canvas');
        canvas.width = vid.videoWidth;
        canvas.height = vid.videoHeight;
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;
        ctx.drawImage(vid, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL('image/png');
      }
      const img = imgRef.current;
      if (img && frameUrl && img.naturalWidth > 0) {
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth || 1280;
        canvas.height = img.naturalHeight || 720;
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL('image/png');
      }
      return null;
    } catch {
      return null;
    }
  };

  useImperativeHandle(ref, () => ({
    captureSnapshot: captureCurrentFrame,
  }));

  const hasLiveVisual = (renderMode === 'mse' && mseHasVideo) || (renderMode === 'jpeg' && Boolean(frameUrl));

  // Real lightweight 64x48 offscreen canvas motion detector mapped to the camera's 8x6 zone grid
  useEffect(() => {
    if (playbackMode || !hasLiveVisual || !camera.motion.enabled || !onMotionRef.current) {
      return;
    }

    const W = 64;
    const H = 48;
    const probeCanvas = document.createElement('canvas');
    probeCanvas.width = W;
    probeCanvas.height = H;
    const probeCtx = probeCanvas.getContext('2d', { willReadFrequently: true });
    if (!probeCtx) return;

    let prevLuma: Uint8Array | null = null;
    let consecutiveHits = 0;
    let lastTriggerAt = 0;
    let flashTimeout: number | null = null;

    const timer = window.setInterval(() => {
      if (document.hidden || !onMotionRef.current) return;
      const cam = cameraRef.current;
      if (!cam.motion.enabled) return;

      const sourceEl: HTMLVideoElement | HTMLImageElement | null =
        renderMode === 'mse' ? videoRef.current : imgRef.current;
      if (!sourceEl) return;
      if (sourceEl instanceof HTMLVideoElement && (sourceEl.readyState < 2 || sourceEl.videoWidth === 0)) {
        return;
      }
      if (sourceEl instanceof HTMLImageElement && sourceEl.naturalWidth === 0) {
        return;
      }

      try {
        probeCtx.drawImage(sourceEl, 0, 0, W, H);
        const data = probeCtx.getImageData(0, 0, W, H).data;
        const curLuma = new Uint8Array(W * H);
        for (let i = 0, p = 0; i < curLuma.length; i++, p += 4) {
          curLuma[i] = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
        }

        if (!prevLuma) {
          prevLuma = curLuma;
          return;
        }

        // Sensitivity 10..100 -> pixel delta threshold 38..10
        const sens = Math.max(10, Math.min(100, cam.motion.sensitivity || 65));
        const pixelDiffThreshold = Math.round(42 - (sens / 100) * 30);
        const zones = cam.motion.zones;
        let activePixels = 0;
        let changedPixels = 0;

        for (let y = 0; y < H; y++) {
          const row = y >> 3; // 0..5
          for (let x = 0; x < W; x++) {
            const col = x >> 3; // 0..7
            const zoneIdx = row * 8 + col;
            if (!zones[zoneIdx]) continue;
            activePixels += 1;
            const idx = y * W + x;
            if (Math.abs(curLuma[idx] - prevLuma[idx]) >= pixelDiffThreshold) {
              changedPixels += 1;
            }
          }
        }

        prevLuma = curLuma;
        if (activePixels === 0) return;

        const changedRatio = changedPixels / activePixels;
        const minChangedRatio = Math.max(0.015, 0.095 - (sens / 100) * 0.075);

        if (changedRatio >= minChangedRatio) {
          consecutiveHits += 1;
          const now = Date.now();
          if (consecutiveHits >= 2 && now - lastTriggerAt >= 15_000) {
            lastTriggerAt = now;
            consecutiveHits = 0;
            setMotionFlash(true);
            if (flashTimeout) window.clearTimeout(flashTimeout);
            flashTimeout = window.setTimeout(() => setMotionFlash(false), 3200);
            const snap = captureCurrentFrame() || undefined;
            onMotionRef.current?.(cam, snap);
          }
        } else {
          consecutiveHits = 0;
        }
      } catch {
        // ignore transient canvas read error
      }
    }, 1500);

    return () => {
      window.clearInterval(timer);
      if (flashTimeout) window.clearTimeout(flashTimeout);
    };
  }, [playbackMode, hasLiveVisual, renderMode, camera.id, camera.motion.enabled]);

  const zoom = Math.max(1, camera.ptz.zoom);
  const tx = -(camera.ptz.pan / 100) * ((zoom - 1) * 30);
  const ty = (camera.ptz.tilt / 100) * ((zoom - 1) * 30);

  const displayedFps = liveFps || streamStatus.fps || 0;
  const displayedBitrate = formatBitrate(liveBitrateKbps || streamStatus.bitrateKbps || 0);
  const resText = resolution.w > 0 && resolution.h > 0 ? `${resolution.w}×${resolution.h}` : '';

  const objectFitClass =
    videoFitMode === 'cover'
      ? 'object-cover'
      : videoFitMode === 'contain'
      ? 'object-contain'
      : isAnamorphicDvrFrame(resolution.w, resolution.h) || (camera.deviceKind === 'dvr' && resolution.w === 0)
      ? 'object-fill'
      : 'object-contain';

  return (
    <div
      className={`relative w-full h-full bg-[#080B10] overflow-hidden ${
        motionFlash ? 'ring-2 ring-inset ring-[#F59E0B]' : ''
      } ${className}`}
    >
      {/* Hardware-accelerated native H.264 / H.265 MSE Video Player */}
      <video
        ref={videoRef}
        autoPlay
        muted
        playsInline
        onLoadedData={() => {
          const v = videoRef.current;
          if (v && v.videoWidth > 0) {
            setResolution({ w: v.videoWidth, h: v.videoHeight });
            setMseHasVideo(true);
          }
        }}
        onError={() => {
          const v = videoRef.current;
          // Ignore spurious MEDIA_ERR_SRC_NOT_SUPPORTED when src was intentionally cleared during cleanup
          if (!v || !v.getAttribute('src')) return;
          const err = v.error;
          clientLog('ERROR', 'PLAYER', `Ошибка HTML5 <video> (code=${err?.code ?? 'unknown'})`, {
            camera: `${camera.name} (${effectiveQuality})`,
            detail: err?.message || `readyState=${v.readyState} networkState=${v.networkState}`,
          });
        }}
        style={{
          transform: `scale(${zoom}) translate(${tx}%, ${ty}%)`,
        }}
        className={`w-full h-full ${objectFitClass} transition-transform duration-150 ${
          renderMode === 'mse' ? 'block' : 'hidden'
        } ${camera.irNightMode ? 'grayscale contrast-125' : ''}`}
      />

      {/* Fallback Turbo ISAPI / JPEG Image Renderer */}
      {renderMode === 'jpeg' && frameUrl && (
        <img
          ref={imgRef}
          src={frameUrl}
          alt={camera.name}
          style={{
            transform: `scale(${zoom}) translate(${tx}%, ${ty}%)`,
          }}
          className={`w-full h-full ${objectFitClass} transition-transform duration-150 ${
            camera.irNightMode ? 'grayscale contrast-125' : ''
          }`}
        />
      )}

      {/* Connecting / Error Overlay */}
      {!hasLiveVisual && (
        <div className="absolute inset-0 flex flex-col items-center justify-center p-3 text-center bg-[#0D1118]">
          {streamStatus.state === 'error' ? (
            <VideoOff className="w-5 h-5 text-[#EF4444] mb-2" />
          ) : (
            <Loader2 className="w-5 h-5 text-[#60A5FA] animate-spin mb-2" />
          )}

          <p className="text-xs font-semibold text-[#E2E8F0] truncate max-w-full">{camera.name}</p>
          <p className="text-[11px] font-mono tabular-nums text-[#94A3B8] mt-0.5">
            {camera.ip}:{camera.port}
            {camera.deviceKind === 'dvr' && camera.channelNumber ? ` · Кан. ${camera.channelNumber}` : ''}
          </p>

          <p
            className={`text-[11px] mt-1.5 max-w-[260px] leading-snug ${
              streamStatus.state === 'error' ? 'text-[#FCA5A5]' : 'text-[#94A3B8]'
            }`}
          >
            {streamStatus.detail}
          </p>

          {streamStatus.state === 'error' && (
            <div className="mt-2.5 flex flex-wrap items-center justify-center gap-1.5">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  nvrStreamClient.restart(camera.id, effectiveQuality);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-[#171E2B] hover:bg-[#1F293B] border border-[#263246] rounded text-[#E2E8F0] transition-colors"
              >
                <RefreshCw className="w-3 h-3" />
                Повторить
              </button>
              {onSwitchTransport && camera.streamTransport !== 'isapi_http' && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSwitchTransport(camera.id, 'isapi_http');
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-[#2563EB]/20 hover:bg-[#2563EB]/30 border border-[#2563EB]/50 rounded text-[#93C5FD] transition-colors"
                >
                  <Zap className="w-3 h-3" />
                  ISAPI :80
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Optional 8x6 Motion Zones Overlay */}
      {showMotionZones && (
        <div className="pointer-events-none absolute inset-0 grid grid-cols-8 grid-rows-6">
          {camera.motion.zones.map((active, idx) => (
            <div
              key={idx}
              className={`border ${
                active ? 'bg-[#2563EB]/20 border-[#3B82F6]/50' : 'border-white/10'
              }`}
            />
          ))}
        </div>
      )}

      {/* Always-Visible Crisp OSD Telemetry (FPS, Bitrate, Resolution, Protocol on EVERY grid & Fullscreen!) */}
      {showOsd && (
        <>
          <div
            className={`pointer-events-none absolute inset-x-0 top-0 bg-gradient-to-b from-black/85 via-black/45 to-transparent flex items-center justify-between gap-2 ${
              compact ? 'px-2 py-1 text-[10px]' : 'px-3 py-1.5 text-[11px]'
            }`}
          >
            <span className="font-semibold text-white truncate">{camera.name}</span>
            <span className="font-mono tabular-nums text-[#E2E8F0] shrink-0">{clockText}</span>
          </div>

          <div
            className={`absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/55 to-transparent flex items-center justify-between gap-1.5 font-mono tabular-nums ${
              compact ? 'px-2 py-1 text-[9.5px]' : 'px-3 py-1.5 text-[10.5px]'
            }`}
          >
            <div className="pointer-events-none flex items-center gap-1.5 min-w-0 truncate text-[#CBD5E1]">
              <span className="text-[#93C5FD] font-semibold shrink-0">
                {formatTransportBadge(streamStatus.transport, streamStatus.sourceCodec)}
              </span>

              {displayedFps > 0 && (
                <span className={`font-bold shrink-0 ${fpsColorClass(displayedFps)}`}>
                  {displayedFps} fps
                </span>
              )}

              {displayedBitrate && (
                <span className="text-[#E2E8F0] shrink-0">{displayedBitrate}</span>
              )}

              {!compact && resText && (
                <span className="text-[#94A3B8] shrink-0">{resText}</span>
              )}

              {!compact && (
                <span className="text-[#64748B] truncate">
                  {streamStatus.detail?.includes('Sub (авто)')
                    ? 'Доп. (авто)'
                    : effectiveQuality === 'sub'
                    ? 'Доп.'
                    : 'Осн.'}
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {motionFlash && (
                <span className="text-[#FBBF24] font-bold">ДВИЖ</span>
              )}

              {camera.isRecording && !playbackMode && (
                <span className="text-[#F87171] font-bold">REC</span>
              )}

              {streamStatus.fallbackReason && (
                <span
                  title={streamStatus.fallbackReason}
                  className="inline-flex items-center text-[#FBBF24] cursor-help"
                >
                  <AlertTriangle className="w-3 h-3" />
                </span>
              )}

              {playbackMode ? (
                <span className="text-[#60A5FA] font-semibold">АРХИВ {playbackSpeed}x</span>
              ) : hasLiveVisual ? (
                <span className="text-[#4ADE80] font-semibold">LIVE</span>
              ) : streamStatus.state === 'error' ? (
                <span className="text-[#EF4444] font-semibold">ERR</span>
              ) : (
                <span className="text-[#F59E0B] font-semibold">SYNC</span>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
});
