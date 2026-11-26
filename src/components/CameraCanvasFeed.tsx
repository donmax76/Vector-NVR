import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { RefreshCw, VideoOff } from 'lucide-react';
import type { Camera } from '../types/nvr';

export interface CameraFeedHandle {
  captureSnapshot: () => string | null;
}

interface CameraCanvasFeedProps {
  camera: Camera;
  showOsd?: boolean;
  showMotionZones?: boolean;
  compact?: boolean;
  playbackMode?: boolean;
  playbackDate?: string;
  playbackMinute?: number;
  playbackPlaying?: boolean;
  playbackSpeed?: number;
  onMotionDetected?: (camera: Camera, snapshotDataUrl?: string) => void;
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

export const CameraCanvasFeed = forwardRef<CameraFeedHandle, CameraCanvasFeedProps>(function CameraCanvasFeed(
  {
    camera,
    showOsd = true,
    showMotionZones = false,
    compact = false,
    playbackMode = false,
    playbackDate,
    playbackMinute,
    playbackSpeed = 1,
    className = '',
  },
  ref
) {
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [streamError, setStreamError] = useState(false);
  const [nonce, setNonce] = useState(0);
  const [clockText, setClockText] = useState(() => formatClock(playbackMode, playbackDate, playbackMinute));

  useEffect(() => {
    setClockText(formatClock(playbackMode, playbackDate, playbackMinute));
    if (playbackMode) return;
    const id = window.setInterval(() => {
      setClockText(formatClock(false));
    }, 1000);
    return () => window.clearInterval(id);
  }, [playbackMode, playbackDate, playbackMinute]);

  useImperativeHandle(ref, () => ({
    captureSnapshot: () => {
      const img = imgRef.current;
      if (!img || streamError || img.naturalWidth === 0) return null;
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

  const streamSrc = `/api/stream/${encodeURIComponent(camera.id)}/mjpeg?quality=${camera.streamQuality}&n=${nonce}`;
  const zoom = Math.max(1, camera.ptz.zoom);
  const tx = -(camera.ptz.pan / 100) * ((zoom - 1) * 30);
  const ty = (camera.ptz.tilt / 100) * ((zoom - 1) * 30);

  return (
    <div className={`relative w-full h-full bg-[#090C11] overflow-hidden ${className}`}>
      {!streamError ? (
        <img
          ref={imgRef}
          src={streamSrc}
          alt={camera.name}
          referrerPolicy="no-referrer"
          onError={() => setStreamError(true)}
          style={{
            transform: `scale(${zoom}) translate(${tx}%, ${ty}%)`,
          }}
          className={`w-full h-full object-cover transition-transform duration-150 ${
            camera.irNightMode ? 'grayscale contrast-125' : ''
          }`}
        />
      ) : (
        <div className="w-full h-full flex flex-col items-center justify-center p-4 text-center bg-[#0D1118]">
          <VideoOff className="w-6 h-6 text-[#64748B] mb-2" />
          <p className="text-xs font-semibold text-[#E2E8F0] truncate max-w-full">{camera.name}</p>
          <p className="text-[11px] font-mono tabular-nums text-[#94A3B8] mt-1">
            {camera.ip}:{camera.port}
            {camera.deviceKind === 'dvr' && camera.channelNumber ? ` · DVR Кан. ${camera.channelNumber}` : ''}
          </p>
          <p className="text-[11px] text-[#64748B] mt-1.5 max-w-[260px]">
            Ожидание реального RTSP-потока. Убедитесь, что устройство доступно в вашей сети LAN/Wi-Fi и запущен локальный FFmpeg (Windows .exe).
          </p>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setStreamError(false);
              setNonce((n) => n + 1);
            }}
            className="mt-3 inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#171E2B] hover:bg-[#1F293B] border border-[#263246] rounded text-[#E2E8F0] transition-colors"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Переподключить
          </button>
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
              {camera.ip} · {camera.protocol}
              {!compact ? ` · ${camera.codec} · ${camera.streamQuality === 'sub' ? 'Доп. поток' : 'Основной'}` : ''}
            </span>
            {playbackMode ? (
              <span className="text-[#60A5FA] font-semibold shrink-0">АРХИВ {playbackSpeed}x</span>
            ) : camera.isRecording ? (
              <span className="text-[#EF4444] font-semibold shrink-0">REC</span>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
});
