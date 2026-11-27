import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Activity, Maximize2, Minimize2, Monitor } from 'lucide-react';
import type { Camera, GridLayoutId, ScreenWorkspace } from '../types/nvr';
import { CameraCanvasFeed, formatBitrate } from './CameraCanvasFeed';
import { nvrStreamClient, type AggregateStreamStats } from '../utils/streamClient';

interface DetachedMonitorViewProps {
  screen: ScreenWorkspace;
  cameras: Camera[];
}

function getGridClasses(layout: GridLayoutId): string {
  switch (layout) {
    case '1':
      return 'grid-cols-1 grid-rows-1';
    case '4':
      return 'grid-cols-2 grid-rows-2';
    case '6':
      return 'grid-cols-3 grid-rows-3';
    case '8':
      return 'grid-cols-4 grid-rows-4';
    case '9':
      return 'grid-cols-3 grid-rows-3';
    case '12':
      return 'grid-cols-4 grid-rows-3';
    case '16':
      return 'grid-cols-4 grid-rows-4';
  }
}

export const DetachedMonitorView: React.FC<DetachedMonitorViewProps> = ({ screen, cameras }) => {
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [soloCameraId, setSoloCameraId] = useState<string | null>(null);
  const [aggStats, setAggStats] = useState<AggregateStreamStats>({
    totalBitrateKbps: 0,
    liveCount: 0,
    errorCount: 0,
    totalSubscribed: 0,
    avgFps: 0,
    isapiFallbackCount: 0,
    fallbackReason: null,
    hevcTip: null,
  });

  useEffect(() => nvrStreamClient.subscribeAggregateStats(setAggStats), []);

  const toggleFullscreen = useCallback(async (next: boolean) => {
    setIsFullscreen(next);
    const desktop = (
      window as unknown as {
        vektorDesktop?: { isElectron?: boolean; setFullscreen?: (flag: boolean) => Promise<boolean> };
      }
    ).vektorDesktop;
    if (desktop?.isElectron && typeof desktop.setFullscreen === 'function') {
      await desktop.setFullscreen(next).catch(() => {});
      return;
    }
    try {
      if (next && !document.fullscreenElement) await document.documentElement.requestFullscreen();
      else if (!next && document.fullscreenElement) await document.exitFullscreen();
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    const desktop = (
      window as unknown as {
        vektorDesktop?: { onFullscreenChange?: (cb: (fs: boolean) => void) => () => void };
      }
    ).vektorDesktop;
    const unsub = desktop?.onFullscreenChange?.((fs) => setIsFullscreen(fs));
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'F11') {
        e.preventDefault();
        void toggleFullscreen(!isFullscreen);
      } else if (e.key === 'Escape' && isFullscreen) {
        e.preventDefault();
        void toggleFullscreen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      unsub?.();
      window.removeEventListener('keydown', onKey);
    };
  }, [isFullscreen, toggleFullscreen]);

  const camMap = useMemo(() => {
    const m = new Map<string, Camera>();
    for (const c of cameras) m.set(c.id, c);
    return m;
  }, [cameras]);

  const count = Number(screen.layout);
  const soloCam = soloCameraId ? camMap.get(soloCameraId) || null : null;
  const slots = Array.from({ length: count }, (_, idx) => screen.slots[idx] ?? null);

  return (
    <div className="h-screen w-screen flex flex-col bg-[#0A0D12] overflow-hidden">
      {!isFullscreen && (
        <div className="h-9 shrink-0 bg-[#11161F] border-b border-[#222C3D] px-4 flex items-center justify-between text-xs">
          <span className="font-semibold text-white flex items-center gap-2">
            <Monitor className="w-3.5 h-3.5 text-[#60A5FA]" />
            Vektor NVR · {screen.name}
          </span>
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1.5 font-mono tabular-nums text-[11px] text-[#CBD5E1]">
              <Activity className="w-3 h-3 text-[#4ADE80]" />
              {formatBitrate(aggStats.totalBitrateKbps) || '0 Кбит/с'}
              {aggStats.avgFps > 0 ? ` · ${aggStats.avgFps} fps` : ''}
            </span>
            <span className="font-mono tabular-nums text-[#94A3B8]">
              Монитор {screen.monitorIndex + 1} · Сетка {screen.layout}
            </span>
            <button
              type="button"
              onClick={() => void toggleFullscreen(true)}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-[11px] font-medium"
            >
              <Maximize2 className="w-3 h-3" />
              На весь экран
            </button>
          </div>
        </div>
      )}

      {isFullscreen && (
        <button
          type="button"
          onClick={() => void toggleFullscreen(false)}
          className="fixed top-2 right-2 z-50 inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#0D121A]/85 hover:bg-[#2563EB] border border-[#263246] text-white text-[11px] opacity-30 hover:opacity-100 transition-opacity"
        >
          <Minimize2 className="w-3 h-3" />
          Выйти (Esc)
        </button>
      )}

      {soloCam && (
        <div
          onDoubleClick={() => setSoloCameraId(null)}
          className={`flex-1 min-h-0 ${isFullscreen ? 'p-0.5' : 'p-1.5'}`}
        >
          <div className="w-full h-full bg-[#0D1118] border border-[#2563EB] rounded overflow-hidden">
            <CameraCanvasFeed camera={soloCam} showOsd compact={false} forceMainStream qualityOverride="main" />
          </div>
        </div>
      )}

      <div
        className={`flex-1 min-h-0 ${soloCam ? 'hidden' : 'grid'} ${
          isFullscreen ? 'p-0.5 gap-0.5' : 'p-1.5 gap-1.5'
        } ${getGridClasses(screen.layout)}`}
      >
        {slots.map((camId, idx) => {
          const cam = camId ? camMap.get(camId) || null : null;
          const spanClass =
            screen.layout === '6' && idx === 0
              ? 'col-span-2 row-span-2'
              : screen.layout === '8' && idx === 0
              ? 'col-span-3 row-span-3'
              : '';
          return (
            <div
              key={idx}
              onDoubleClick={() => {
                if (!cam) return;
                setSoloCameraId((prev) => (prev === cam.id ? null : cam.id));
              }}
              className={`min-h-0 bg-[#0D1118] border border-[#1E2736] rounded overflow-hidden ${spanClass}`}
            >
              {cam ? (
                <CameraCanvasFeed
                  camera={cam}
                  showOsd
                  compact={count >= 9}
                  forceMainStream={screen.layout === '1'}
                  qualityOverride={count > 1 ? 'sub' : 'main'}
                />
              ) : (
                <div className="w-full h-full flex items-center justify-center text-xs font-mono text-[#475569]">
                  Канал {idx + 1}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
