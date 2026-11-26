import React from 'react';
import { Radar } from 'lucide-react';

export type NavTabId = 'live' | 'archive' | 'events' | 'cameras' | 'system';

interface TopBarProps {
  activeTab: NavTabId;
  onSelectTab: (tab: NavTabId) => void;
  onOpenScanner: () => void;
  unacknowledgedCount: number;
}

const NAV_ITEMS: { id: NavTabId; label: string }[] = [
  { id: 'live', label: 'Наблюдение' },
  { id: 'archive', label: 'Архив' },
  { id: 'events', label: 'События' },
  { id: 'cameras', label: 'Камеры' },
  { id: 'system', label: 'Система' },
];

export const TopBar: React.FC<TopBarProps> = ({
  activeTab,
  onSelectTab,
  onOpenScanner,
  unacknowledgedCount,
}) => {
  return (
    <header className="h-14 shrink-0 bg-[#11161F] border-b border-[#222C3D] px-6 flex items-center justify-between gap-8">
      {/* Zone 1: Single text element wordmark */}
      <button
        type="button"
        onClick={() => onSelectTab('live')}
        className="text-base font-bold tracking-tight text-white whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] rounded"
      >
        Vektor NVR
      </button>

      {/* Zone 2: 5 clean single-line text navigation links */}
      <nav aria-label="Основная навигация" className="flex items-center gap-6 overflow-x-auto">
        {NAV_ITEMS.map((item) => {
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectTab(item.id)}
              className={`relative py-4 text-sm font-medium whitespace-nowrap shrink-0 transition-colors focus-visible:outline-none focus-visible:text-white ${
                isActive ? 'text-white' : 'text-[#94A3B8] hover:text-[#E2E8F0]'
              }`}
            >
              <span>{item.label}</span>
              {item.id === 'events' && unacknowledgedCount > 0 && (
                <span className="ml-1.5 font-mono text-xs tabular-nums text-[#F59E0B]">
                  {unacknowledgedCount}
                </span>
              )}
              {isActive && (
                <span className="absolute inset-x-0 bottom-0 h-[2px] bg-[#2563EB]" aria-hidden="true" />
              )}
            </button>
          );
        })}
      </nav>

      {/* Zone 3: 1 primary CTA button */}
      <div className="shrink-0">
        <button
          type="button"
          onClick={onOpenScanner}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-md transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#60A5FA]"
        >
          <Radar className="w-3.5 h-3.5" />
          Поиск камер
        </button>
      </div>
    </header>
  );
};
