import React, { useMemo } from 'react';
import { Monitor } from 'lucide-react';
import type { Camera, GridLayoutId, ScreenWorkspace } from '../types/nvr';
import { CameraCanvasFeed } from './CameraCanvasFeed';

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
  const camMap = useMemo(() => {
    const m = new Map<string, Camera>();
    for (const c of cameras) m.set(c.id, c);
    return m;
  }, [cameras]);

  const count = Number(screen.layout);
  const slots = Array.from({ length: count }, (_, idx) => screen.slots[idx] ?? null);

  return (
    <div className="h-screen w-screen flex flex-col bg-[#0A0D12] overflow-hidden">
      <div className="h-9 shrink-0 bg-[#11161F] border-b border-[#222C3D] px-4 flex items-center justify-between text-xs">
        <span className="font-semibold text-white flex items-center gap-2">
          <Monitor className="w-3.5 h-3.5 text-[#60A5FA]" />
          Vektor NVR · {screen.name}
        </span>
        <span className="font-mono tabular-nums text-[#94A3B8]">
          Монитор {screen.monitorIndex + 1} · Сетка {screen.layout}
        </span>
      </div>
      <div className={`flex-1 min-h-0 p-1.5 grid gap-1.5 ${getGridClasses(screen.layout)}`}>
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
              className={`min-h-0 bg-[#0D1118] border border-[#1E2736] rounded overflow-hidden ${spanClass}`}
            >
              {cam ? (
                <CameraCanvasFeed
                  camera={cam}
                  showOsd
                  compact={count >= 9}
                  forceMainStream={screen.layout === '1'}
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
