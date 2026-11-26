import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Camera as CameraIcon,
  Check,
  Download,
  ExternalLink,
  Search,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import type { Camera, SecurityEvent, SecurityEventType, SnapshotItem } from '../types/nvr';
import { CameraCanvasFeed } from './CameraCanvasFeed';
import { nvrAudio } from '../utils/audioSynth';

interface EventsMotionViewProps {
  cameras: Camera[];
  events: SecurityEvent[];
  snapshots: SnapshotItem[];
  onUpdateCamera: (id: string, patch: Partial<Camera>) => void;
  onAcknowledgeEvent: (id: string) => void;
  onClearEvents: () => void;
  onTriggerTestAlarm: (camera: Camera) => void;
  onJumpToArchive: (cameraId: string, minuteOfDay: number) => void;
  onNotify: (msg: string) => void;
}

const EVENT_TYPE_LABELS: Record<SecurityEventType, string> = {
  motion: 'Движение',
  alarm: 'Тревога',
  connection: 'Подключение',
  snapshot: 'Снимок',
  offline: 'Потеря сигнала',
};

export const EventsMotionView: React.FC<EventsMotionViewProps> = ({
  cameras,
  events,
  snapshots,
  onUpdateCamera,
  onAcknowledgeEvent,
  onClearEvents,
  onTriggerTestAlarm,
  onJumpToArchive,
  onNotify,
}) => {
  const [subTab, setSubTab] = useState<'events' | 'zones' | 'snapshots'>('events');
  const [filterCameraId, setFilterCameraId] = useState<string>('all');
  const [filterType, setFilterType] = useState<string>('all');
  const [searchText, setSearchText] = useState('');
  const [zoneCameraId, setZoneCameraId] = useState<string>(cameras[0]?.id || '');
  const [isDraggingZone, setIsDraggingZone] = useState<boolean | null>(null);
  const [previewSnapshot, setPreviewSnapshot] = useState<string | null>(null);

  const zoneCamera = useMemo(
    () => cameras.find((c) => c.id === zoneCameraId) || cameras[0] || null,
    [cameras, zoneCameraId]
  );

  const filteredEvents = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return events.filter((e) => {
      if (filterCameraId !== 'all' && e.cameraId !== filterCameraId) return false;
      if (filterType !== 'all' && e.type !== filterType) return false;
      if (q && !e.message.toLowerCase().includes(q) && !e.cameraName.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [events, filterCameraId, filterType, searchText]);

  const setZoneCell = (idx: number, val: boolean) => {
    if (!zoneCamera) return;
    const nextZones = [...zoneCamera.motion.zones];
    nextZones[idx] = val;
    onUpdateCamera(zoneCamera.id, {
      motion: { ...zoneCamera.motion, zones: nextZones },
    });
  };

  const setAllZones = (val: boolean) => {
    if (!zoneCamera) return;
    onUpdateCamera(zoneCamera.id, {
      motion: { ...zoneCamera.motion, zones: new Array<boolean>(48).fill(val) },
    });
  };

  return (
    <div
      className="flex-1 flex flex-col min-h-0 bg-[#0A0D12] overflow-hidden"
      onMouseUp={() => setIsDraggingZone(null)}
    >
      {/* Sub-navigation bar */}
      <div className="h-12 shrink-0 bg-[#11161F] border-b border-[#222C3D] px-6 flex items-center justify-between gap-4">
        <div className="flex items-center gap-1 p-0.5 bg-[#0A0D12] border border-[#222C3D] rounded-md">
          <button
            type="button"
            onClick={() => setSubTab('events')}
            className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
              subTab === 'events' ? 'bg-[#2563EB] text-white' : 'text-[#94A3B8] hover:text-white'
            }`}
          >
            Журнал событий ({events.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('zones')}
            className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
              subTab === 'zones' ? 'bg-[#2563EB] text-white' : 'text-[#94A3B8] hover:text-white'
            }`}
          >
            Зоны детекции движения
          </button>
          <button
            type="button"
            onClick={() => setSubTab('snapshots')}
            className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap ${
              subTab === 'snapshots' ? 'bg-[#2563EB] text-white' : 'text-[#94A3B8] hover:text-white'
            }`}
          >
            Галерея снимков ({snapshots.length})
          </button>
        </div>

        {subTab === 'events' && events.length > 0 && (
          <button
            type="button"
            onClick={onClearEvents}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#171E2B] hover:bg-[#222E42] border border-[#263246] text-[#CBD5E1] rounded whitespace-nowrap shrink-0"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Очистить журнал
          </button>
        )}
      </div>

      {/* TAB 1: Event Log Table */}
      {subTab === 'events' && (
        <div className="flex-1 flex flex-col min-h-0 p-6 overflow-hidden">
          <div className="max-w-6xl w-full mx-auto flex flex-col flex-1 min-h-0">
            {/* Filter Controls */}
            <div className="flex flex-wrap items-center gap-3 mb-4 shrink-0">
              <div className="relative flex-1 min-w-[220px]">
                <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  placeholder="Поиск по тексту события или названию камеры…"
                  className="w-full bg-[#11161F] border border-[#222C3D] rounded-md pl-9 pr-3 py-2 text-xs text-white placeholder:text-[#64748B] focus:outline-none focus:border-[#2563EB]"
                />
              </div>

              <select
                value={filterCameraId}
                onChange={(e) => setFilterCameraId(e.target.value)}
                className="bg-[#11161F] border border-[#222C3D] rounded-md px-3 py-2 text-xs text-[#E2E8F0] focus:outline-none focus:border-[#2563EB]"
              >
                <option value="all">Все камеры</option>
                {cameras.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>

              <select
                value={filterType}
                onChange={(e) => setFilterType(e.target.value)}
                className="bg-[#11161F] border border-[#222C3D] rounded-md px-3 py-2 text-xs text-[#E2E8F0] focus:outline-none focus:border-[#2563EB]"
              >
                <option value="all">Все типы</option>
                <option value="motion">Движение</option>
                <option value="alarm">Тревога</option>
                <option value="snapshot">Снимок</option>
                <option value="connection">Подключение</option>
              </select>
            </div>

            {/* High-density Event Table */}
            <div className="flex-1 min-h-0 bg-[#11161F] border border-[#222C3D] rounded-lg overflow-auto">
              {filteredEvents.length === 0 ? (
                <div className="p-12 text-center">
                  <Bell className="w-6 h-6 text-[#475569] mx-auto mb-2" />
                  <p className="text-sm font-medium text-[#E2E8F0]">Событий по фильтру не найдено</p>
                  <p className="text-xs text-[#64748B] mt-1">
                    При срабатывании детекции движения или захвате снимка записи появятся здесь автоматически.
                  </p>
                </div>
              ) : (
                <table className="w-full text-left border-collapse">
                  <thead className="sticky top-0 bg-[#141A24] border-b border-[#222C3D] text-[11px] font-semibold text-[#94A3B8]">
                    <tr>
                      <th className="py-2.5 px-4 w-40">Время</th>
                      <th className="py-2.5 px-4 w-44">Камера</th>
                      <th className="py-2.5 px-4 w-32">Тип</th>
                      <th className="py-2.5 px-4">Описание события</th>
                      <th className="py-2.5 px-4 w-48 text-right">Действия</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1D2534] text-xs">
                    {filteredEvents.map((evt) => {
                      const dt = new Date(evt.timestamp);
                      const timeStr = `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}:${String(dt.getSeconds()).padStart(2, '0')}`;
                      const dateStr = `${String(dt.getDate()).padStart(2, '0')}.${String(dt.getMonth() + 1).padStart(2, '0')}`;
                      const typeColor =
                        evt.severity === 'critical'
                          ? 'text-[#EF4444]'
                          : evt.severity === 'warning'
                          ? 'text-[#F59E0B]'
                          : 'text-[#60A5FA]';
                      return (
                        <tr key={evt.id} className="hover:bg-[#171E2B]/70 transition-colors">
                          <td className="py-2.5 px-4 font-mono tabular-nums text-[#CBD5E1] whitespace-nowrap">
                            {dateStr} {timeStr}
                          </td>
                          <td className="py-2.5 px-4 font-medium text-white truncate max-w-[180px]">
                            {evt.cameraName}
                          </td>
                          <td className={`py-2.5 px-4 font-medium whitespace-nowrap ${typeColor}`}>
                            {EVENT_TYPE_LABELS[evt.type]}
                          </td>
                          <td className="py-2.5 px-4 text-[#CBD5E1]">
                            <div className="flex items-center gap-3">
                              {evt.thumbnailUrl && (
                                <button
                                  type="button"
                                  onClick={() => setPreviewSnapshot(evt.thumbnailUrl || null)}
                                  className="shrink-0 w-12 h-7 rounded overflow-hidden border border-[#263246] hover:border-[#60A5FA]"
                                >
                                  <img
                                    src={evt.thumbnailUrl}
                                    alt="Миниатюра"
                                    referrerPolicy="no-referrer"
                                    className="w-full h-full object-cover"
                                  />
                                </button>
                              )}
                              <span>{evt.message}</span>
                            </div>
                          </td>
                          <td className="py-2.5 px-4 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => onJumpToArchive(evt.cameraId, evt.minuteOfDay)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-[#171E2B] hover:bg-[#222E42] border border-[#263246] rounded text-[#E2E8F0]"
                              >
                                <ExternalLink className="w-3 h-3" />
                                В архив
                              </button>
                              {!evt.acknowledged && (
                                <button
                                  type="button"
                                  title="Подтвердить событие"
                                  onClick={() => onAcknowledgeEvent(evt.id)}
                                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium bg-[#14532D]/40 hover:bg-[#166534]/60 border border-[#16A34A]/50 rounded text-[#86EFAC]"
                                >
                                  <Check className="w-3 h-3" />
                                  Ок
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: Interactive 8x6 Motion Detection Zone Editor */}
      {subTab === 'zones' && !zoneCamera && (
        <div className="flex-1 flex items-center justify-center p-8 text-center">
          <div className="max-w-md bg-[#11161F] border border-[#222C3D] rounded-lg p-6">
            <p className="text-sm font-semibold text-white">Нет подключённых камер для настройки зон</p>
            <p className="text-xs text-[#94A3B8] mt-1">
              Выполните поиск реальных камер или подключите DVR в разделе «Камеры», чтобы настроить сетку детекции движения 8×6.
            </p>
          </div>
        </div>
      )}

      {subTab === 'zones' && zoneCamera && (
        <div className="flex-1 overflow-y-auto p-6">
          <div className="max-w-6xl mx-auto grid grid-cols-1 lg:grid-cols-[1fr_320px] gap-6 items-start">
            {/* Live Canvas with Interactive 8x6 Cell Mask */}
            <div className="bg-[#11161F] border border-[#222C3D] rounded-lg p-4">
              <div className="flex items-center justify-between gap-4 mb-3">
                <div>
                  <h2 className="text-sm font-semibold text-white">
                    Редактор зоны детекции (8×6) — {zoneCamera.name}
                  </h2>
                  <p className="text-xs text-[#94A3B8] mt-0.5">
                    Кликайте или ведите мышью по ячейкам поверх видео, чтобы включить или исключить область контроля.
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setAllZones(true)}
                    className="px-2.5 py-1 text-xs bg-[#171E2B] hover:bg-[#222E42] border border-[#263246] rounded text-[#E2E8F0]"
                  >
                    Выбрать всё
                  </button>
                  <button
                    type="button"
                    onClick={() => setAllZones(false)}
                    className="px-2.5 py-1 text-xs bg-[#171E2B] hover:bg-[#222E42] border border-[#263246] rounded text-[#94A3B8]"
                  >
                    Сбросить
                  </button>
                </div>
              </div>

              <div className="relative aspect-video bg-[#090C11] rounded overflow-hidden border border-[#222C3D] select-none">
                <CameraCanvasFeed camera={zoneCamera} showOsd showMotionZones={false} />
                {/* Interactive 8x6 Grid Overlay */}
                <div className="absolute inset-0 grid grid-cols-8 grid-rows-6">
                  {zoneCamera.motion.zones.map((active, idx) => (
                    <button
                      key={idx}
                      type="button"
                      aria-label={`Ячейка зоны ${idx + 1}`}
                      onMouseDown={() => {
                        const nextVal = !active;
                        setIsDraggingZone(nextVal);
                        setZoneCell(idx, nextVal);
                      }}
                      onMouseEnter={() => {
                        if (isDraggingZone !== null) {
                          setZoneCell(idx, isDraggingZone);
                        }
                      }}
                      className={`border transition-colors ${
                        active
                          ? 'bg-[#2563EB]/25 border-[#3B82F6]/60 hover:bg-[#2563EB]/35'
                          : 'bg-transparent border-white/10 hover:bg-white/5'
                      }`}
                    />
                  ))}
                </div>
              </div>
            </div>

            {/* Settings Panel */}
            <div className="bg-[#11161F] border border-[#222C3D] rounded-lg p-5 space-y-5">
              <div>
                <label className="block text-xs font-semibold text-[#94A3B8] mb-1.5">Камера</label>
                <select
                  value={zoneCamera.id}
                  onChange={(e) => setZoneCameraId(e.target.value)}
                  className="w-full bg-[#0A0D12] border border-[#222C3D] rounded px-3 py-2 text-xs text-white focus:outline-none focus:border-[#2563EB]"
                >
                  {cameras.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.ip})
                    </option>
                  ))}
                </select>
              </div>

              <label className="flex items-center justify-between gap-3 cursor-pointer">
                <div>
                  <div className="text-xs font-semibold text-white">Детектор движения активен</div>
                  <div className="text-[11px] text-[#94A3B8]">Фиксировать движение и писать события</div>
                </div>
                <input
                  type="checkbox"
                  checked={zoneCamera.motion.enabled}
                  onChange={(e) =>
                    onUpdateCamera(zoneCamera.id, {
                      motion: { ...zoneCamera.motion, enabled: e.target.checked },
                    })
                  }
                  className="w-4 h-4 accent-[#2563EB]"
                />
              </label>

              <div>
                <div className="flex items-center justify-between text-xs mb-1.5">
                  <span className="font-semibold text-white">Чувствительность</span>
                  <span className="font-mono tabular-nums text-[#60A5FA]">
                    {zoneCamera.motion.sensitivity}%
                  </span>
                </div>
                <input
                  type="range"
                  min={10}
                  max={100}
                  value={zoneCamera.motion.sensitivity}
                  onChange={(e) =>
                    onUpdateCamera(zoneCamera.id, {
                      motion: { ...zoneCamera.motion, sensitivity: Number(e.target.value) },
                    })
                  }
                  className="w-full cursor-pointer"
                />
                <div className="flex justify-between text-[11px] text-[#64748B] mt-1">
                  <span>Низкая</span>
                  <span>Высокая</span>
                </div>
              </div>

              <label className="flex items-center justify-between gap-3 cursor-pointer">
                <div className="flex items-center gap-2">
                  <Volume2 className="w-4 h-4 text-[#94A3B8]" />
                  <div>
                    <div className="text-xs font-semibold text-white">Звуковой сигнал тревоги</div>
                    <div className="text-[11px] text-[#94A3B8]">Оповещение в динамиках оператора</div>
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={zoneCamera.motion.alarmSound}
                  onChange={(e) =>
                    onUpdateCamera(zoneCamera.id, {
                      motion: { ...zoneCamera.motion, alarmSound: e.target.checked },
                    })
                  }
                  className="w-4 h-4 accent-[#2563EB]"
                />
              </label>

              <div className="pt-3 border-t border-[#222C3D] flex flex-col gap-2">
                <div className="flex items-center justify-between text-xs text-[#94A3B8]">
                  <span>Активных ячеек сетки</span>
                  <span className="font-mono tabular-nums text-white">
                    {zoneCamera.motion.zones.filter(Boolean).length} / 48
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    nvrAudio.playAlarmChime();
                    onTriggerTestAlarm(zoneCamera);
                  }}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold bg-[#D97706] hover:bg-[#B45309] text-white rounded-md transition-colors"
                >
                  <AlertTriangle className="w-3.5 h-3.5" />
                  Проверить срабатывание тревоги
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: Snapshots Gallery */}
      {subTab === 'snapshots' && (
        <div className="flex-1 overflow-y-auto p-6">
          <div className="max-w-6xl mx-auto">
            {snapshots.length === 0 ? (
              <div className="bg-[#11161F] border border-[#222C3D] rounded-lg p-12 text-center">
                <CameraIcon className="w-7 h-7 text-[#475569] mx-auto mb-2" />
                <p className="text-sm font-semibold text-white">Снимков пока нет</p>
                <p className="text-xs text-[#94A3B8] mt-1">
                  Нажмите на иконку фотоаппарата на любой камере в разделе «Наблюдение» или «Архив», чтобы сохранить PNG-кадр.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {snapshots.map((snap) => (
                  <div
                    key={snap.id}
                    className="bg-[#11161F] border border-[#222C3D] rounded-lg overflow-hidden"
                  >
                    <button
                      type="button"
                      onClick={() => setPreviewSnapshot(snap.dataUrl)}
                      className="block w-full aspect-video bg-[#090C11] overflow-hidden"
                    >
                      <img
                        src={snap.dataUrl}
                        alt={snap.cameraName}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover hover:scale-[1.02] transition-transform duration-150"
                      />
                    </button>
                    <div className="p-3 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-white truncate">{snap.cameraName}</p>
                        <p className="text-[11px] font-mono tabular-nums text-[#94A3B8]">
                          {new Date(snap.timestamp).toLocaleString('ru-RU')} · {snap.resolution}
                        </p>
                      </div>
                      <a
                        href={snap.dataUrl}
                        download={snap.filename}
                        onClick={() => onNotify(`Снимок ${snap.filename} скачан`)}
                        className="p-2 bg-[#171E2B] hover:bg-[#2563EB] border border-[#263246] rounded text-[#E2E8F0] hover:text-white shrink-0"
                        title="Скачать PNG"
                      >
                        <Download className="w-3.5 h-3.5" />
                      </a>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Fullscreen Snapshot Lightbox Modal */}
      {previewSnapshot && (
        <div
          onClick={() => setPreviewSnapshot(null)}
          className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-6"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative max-w-4xl w-full bg-[#11161F] border border-[#263246] rounded-lg overflow-hidden"
          >
            <button
              type="button"
              onClick={() => setPreviewSnapshot(null)}
              className="absolute top-3 right-3 p-1.5 bg-[#0A0D12]/90 border border-[#263246] rounded text-white hover:bg-[#1E293B]"
            >
              <X className="w-4 h-4" />
            </button>
            <img
              src={previewSnapshot}
              alt="Просмотр снимка"
              referrerPolicy="no-referrer"
              className="w-full max-h-[80vh] object-contain bg-black"
            />
          </div>
        </div>
      )}
    </div>
  );
};
