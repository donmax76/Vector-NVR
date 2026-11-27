import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Loader2, RefreshCw, VideoOff, Zap } from 'lucide-react';
import type { Camera, StreamTransportMode } from '../types/nvr';
import { nvrStreamClient, type LiveStreamStatus } from '../utils/streamClient';

export interface CameraFeedHandle {
  captureSnapshot: () => string | null;
}

interface CameraCanvasFeedProps {
  camera: Camera;
  showOsd?: boolean;
  showMotionZones?: boolean;
  compact?: boolean;
  forceMainStream?: boolean;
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

function formatTransportBadge(transport: LiveStreamStatus['transport']): string {
  switch (transport) {
    case 'rtsp_tcp':
      return 'RTSP TCP';
    case 'rtsp_udp':
      return 'RTSP UDP';
    case 'isapi_http':
      return 'ISAPI :80';
    default:
      return 'RTSP';
  }
}

export const CameraCanvasFeed = forwardRef<CameraFeedHandle, CameraCanvasFeedProps>(function CameraCanvasFeed(
  {
    camera,
    showOsd = true,
    showMotionZones = false,
    compact = false,
    forceMainStream = false,
    playbackMode = false,
    playbackDate,
    playbackMinute,
    playbackSpeed = 1,
    onSwitchTransport,
    className = '',
  },
  ref
) {
  const imgRef = useRef<HTMLImageElement | null>(null);
  const objectUrlRef = useRef<string | null>(null);
  const [frameUrl, setFrameUrl] = useState<string | null>(null);
  const [streamStatus, setStreamStatus] = useState<LiveStreamStatus>({
    cameraId: camera.id,
    quality: forceMainStream ? 'main' : camera.streamQuality,
    state: 'connecting',
    transport: 'none',
    detail: 'Подключение к устройству…',
  });
  const [clockText, setClockText] = useState(() => formatClock(playbackMode, playbackDate, playbackMinute));

  const effectiveQuality = forceMainStream ? 'main' : camera.streamQuality;

  useEffect(() => {
    setClockText(formatClock(playbackMode, playbackDate, playbackMinute));
    if (playbackMode) return;
    const id = window.setInterval(() => {
      setClockText(formatClock(false));
    }, 1000);
    return () => window.clearInterval(id);
  }, [playbackMode, playbackDate, playbackMinute]);

  // Subscribe to multiplexed WebSocket stream (1 single WS for all 1..16 tiles!)
  useEffect(() => {
    const unsubscribe = nvrStreamClient.subscribe(camera.id, effectiveQuality, {
      onFrame: (jpegBlob) => {
        const nextUrl = URL.createObjectURL(jpegBlob);
        const prevUrl = objectUrlRef.current;
        objectUrlRef.current = nextUrl;
        setFrameUrl(nextUrl);
        if (prevUrl) {
          // Revoke previous frame after browser paints the new one
          window.setTimeout(() => URL.revokeObjectURL(prevUrl), 250);
        }
      },
      onStatus: (status) => {
        setStreamStatus(status);
      },
    });

    return () => {
      unsubscribe();
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
        objectUrlRef.current = null;
      }
      setFrameUrl(null);
    };
  }, [camera.id, effectiveQuality, camera.streamTransport]);

  useImperativeHandle(ref, () => ({
    captureSnapshot: () => {
      const img = imgRef.current;
      if (!img || !frameUrl || img.naturalWidth === 0) return null;
      try {
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth || 1280;
        canvas.height = img.naturalHeight || 720;
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL('image/png');
      } catch {
        return null;
      }
    },
  }));

  const zoom = Math.max(1, camera.ptz.zoom);
  const tx = -(camera.ptz.pan / 100) * ((zoom - 1) * 30);
  const ty = (camera.ptz.tilt / 100) * ((zoom - 1) * 30);

  return (
    <div className={`relative w-full h-full bg-[#090C11] overflow-hidden ${className}`}>
      {frameUrl ? (
        <img
          ref={imgRef}
          src={frameUrl}
          alt={camera.name}
          style={{
            transform: `scale(${zoom}) translate(${tx}%, ${ty}%)`,
          }}
          className={`w-full h-full object-cover transition-transform duration-150 ${
            camera.irNightMode ? 'grayscale contrast-125' : ''
          }`}
        />
      ) : (
        <div className="w-full h-full flex flex-col items-center justify-center p-3 text-center bg-[#0D1118]">
          {streamStatus.state === 'connecting' ? (
            <Loader2 className="w-5 h-5 text-[#60A5FA] animate-spin mb-2" />
          ) : (
            <VideoOff className="w-5 h-5 text-[#EF4444] mb-2" />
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

      {/* Crisp OSD Top & Bottom Scrims */}
      {showOsd && (
        <>
          <div className="pointer-events-none absolute inset-x-0 top-0 px-3 py-1.5 bg-gradient-to-b from-black/85 via-black/40 to-transparent flex items-center justify-between gap-2 text-[11px]">
            <span className="font-semibold text-white truncate">{camera.name}</span>
            <span className="font-mono tabular-nums text-[#E2E8F0] shrink-0">{clockText}</span>
          </div>
          <div className="pointer-events-none absolute inset-x-0 bottom-0 px-3 py-1.5 bg-gradient-to-t from-black/85 via-black/40 to-transparent flex items-center justify-between gap-2 text-[10px] font-mono tabular-nums">
            <span className="text-[#CBD5E1] truncate">
              {camera.ip} · {formatTransportBadge(streamStatus.transport)}
              {!compact
                ? ` · ${effectiveQuality === 'sub' ? 'Доп. поток' : 'Основной'}${
                    streamStatus.fps ? ` · ${streamStatus.fps} fps` : ''
                  }`
                : ''}
            </span>
            {playbackMode ? (
              <span className="text-[#60A5FA] font-semibold shrink-0">АРХИВ {playbackSpeed}x</span>
            ) : frameUrl ? (
              <span className="text-[#16A34A] font-semibold shrink-0">LIVE</span>
            ) : streamStatus.state === 'error' ? (
              <span className="text-[#EF4444] font-semibold shrink-0">ERR</span>
            ) : (
              <span className="text-[#F59E0B] font-semibold shrink-0">SYNC</span>
            )}
          </div>
        </>
      )}
    </div>
  );
});
