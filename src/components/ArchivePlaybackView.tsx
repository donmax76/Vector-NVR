import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Calendar,
  Camera as CameraIcon,
  Download,
  FastForward,
  Grid2x2,
  Pause,
  Play,
  Rewind,
  Save,
  Square,
} from 'lucide-react';
import type { Camera, RecordingSegment, ScheduleCellState, ScheduleMatrix } from '../types/nvr';
import { CameraCanvasFeed, type CameraFeedHandle } from './CameraCanvasFeed';

interface ArchivePlaybackViewProps {
  cameras: Camera[];
  recordings: RecordingSegment[];
  schedules: Record<string, ScheduleMatrix>;
  initialCameraId?: string | null;
  initialMinute?: number | null;
  onSaveSchedule: (cameraId: string, matrix: ScheduleMatrix) => void;
  onCaptureSnapshot: (camera: Camera, dataUrl: string) => void;
  onNotify: (msg: string) => void;
}

const DAY_LABELS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const SPEED_OPTIONS = [0.5, 1, 2, 4, 8];

function formatMinuteToTime(minute: number): string {
  const clamped = Math.max(0, Math.min(1439, Math.floor(minute)));
  const hh = String(Math.floor(clamped / 60)).padStart(2, '0');
  const mm = String(clamped % 60).padStart(2, '0');
  return `${hh}:${mm}:00`;
}

export const ArchivePlaybackView: React.FC<ArchivePlaybackViewProps> = ({
  cameras,
  recordings,
  schedules,
  initialCameraId,
  initialMinute,
  onSaveSchedule,
  onCaptureSnapshot,
  onNotify,
}) => {
  const todayStr = useMemo(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }, []);

  const [subMode, setSubMode] = useState<'playback' | 'schedule'>('playback');
  const [selectedCameraId, setSelectedCameraId] = useState<string>(initialCameraId || cameras[0]?.id || '');
  const [quadMode, setQuadMode] = useState(false);
  const [selectedDate, setSelectedDate] = useState(todayStr);
  const [currentMinute, setCurrentMinute] = useState<number>(
    typeof initialMinute === 'number' ? initialMinute : Math.max(60, new Date().getHours() * 60 + new Date().getMinutes() - 25)
  );
  const [isPlaying, setIsPlaying] = useState(true);
  const [speed, setSpeed] = useState<number>(1);
  const [timelineZoom, setTimelineZoom] = useState<'24h' | '6h' | '1h'>('24h');

  // Schedule editor state
  const [brushMode, setBrushMode] = useState<ScheduleCellState>(1);
  const [isPainting, setIsPainting] = useState(false);
  const [draftSchedule, setDraftSchedule] = useState<ScheduleMatrix | null>(null);

  const primaryFeedRef = useRef<CameraFeedHandle | null>(null);
  const timelineRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (initialCameraId) setSelectedCameraId(initialCameraId);
    if (typeof initialMinute === 'number') setCurrentMinute(initialMinute);
  }, [initialCameraId, initialMinute]);

  const activeCamera = useMemo(
    () => cameras.find((c) => c.id === selectedCameraId) || cameras[0] || null,
    [cameras, selectedCameraId]
  );

  useEffect(() => {
    if (!activeCamera) return;
    const saved = schedules[activeCamera.id];
    if (saved) {
      setDraftSchedule(saved.map((row) => [...row]));
    } else {
      setDraftSchedule(Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 1 as ScheduleCellState)));
    }
  }, [activeCamera, schedules]);

  // Advance playhead smoothly when playing
  useEffect(() => {
    if (!isPlaying || subMode !== 'playback') return;
    const interval = setInterval(() => {
      setCurrentMinute((prev) => {
        const next = prev + 0.05 * speed;
        return next >= 1439 ? 0 : next;
      });
    }, 500);
    return () => clearInterval(interval);
  }, [isPlaying, speed, subMode]);

  const cameraSegments = useMemo(() => {
    if (!activeCamera) return [];
    return recordings.filter((r) => r.cameraId === activeCamera.id);
  }, [recordings, activeCamera]);

  // Timeline visible window based on zoom
  const windowSpanMinutes = timelineZoom === '24h' ? 1440 : timelineZoom === '6h' ? 360 : 60;
  const windowStart = useMemo(() => {
    if (timelineZoom === '24h') return 0;
    const half = windowSpanMinutes / 2;
    return Math.max(0, Math.min(1440 - windowSpanMinutes, currentMinute - half));
  }, [timelineZoom, windowSpanMinutes, currentMinute]);

  const handleTimelineScrub = (clientX: number) => {
    const el = timelineRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const nextMin = windowStart + ratio * windowSpanMinutes;
    setCurrentMinute(Math.max(0, Math.min(1439, nextMin)));
  };

  const handleExportClip = () => {
    if (!activeCamera) return;
    const snap = primaryFeedRef.current?.captureSnapshot();
    const startStr = formatMinuteToTime(Math.max(0, currentMinute - 2));
    const endStr = formatMinuteToTime(Math.min(1439, currentMinute + 3));

    if (snap) {
      const a = document.createElement('a');
      a.href = snap;
      a.download = `VektorNVR_${activeCamera.id}_${selectedDate}_${startStr.replace(/:/g, '-')}.png`;
      a.click();
    }
    onNotify(`Экспортирован фрагмент архива ${activeCamera.name} (${startStr} – ${endStr})`);
  };

  const paintCell = (dayIdx: number, hourIdx: number) => {
    setDraftSchedule((prev) => {
      if (!prev) return prev;
      const copy = prev.map((r) => [...r]);
      copy[dayIdx][hourIdx] = brushMode;
      return copy;
    });
  };

  const applySchedulePreset = (mode: '247' | 'motion' | 'workday' | 'clear') => {
    const next: ScheduleMatrix = Array.from({ length: 7 }, (_, day) =>
      Array.from({ length: 24 }, (_, hour) => {
        if (mode === '247') return 1;
        if (mode === 'motion') return 2;
        if (mode === 'clear') return 0;
        // workday: 08-20 continuous Mon-Fri, motion otherwise
        return day < 5 && hour >= 8 && hour < 20 ? 1 : 2;
      })
    );
    setDraftSchedule(next);
  };

  const quadCameras = useMemo(() => {
    if (!activeCamera) return [];
    const rest = cameras.filter((c) => c.id !== activeCamera.id).slice(0, 3);
    return [activeCamera, ...rest];
  }, [cameras, activeCamera]);

  if (!activeCamera) {
    return (
      <div className="flex-1 flex items-center justify-center p-8 text-center">
        <div>
          <p className="text-sm font-semibold text-white">Нет подключённых камер для просмотра архива</p>
          <p className="text-xs text-[#94A3B8] mt-1">Подключите хотя бы одну камеру в разделе «Камеры».</p>
        </div>
      </div>
    );
  }

  return (
    <div
      className="flex flex-1 min-h-0 overflow-hidden bg-[#0A0D12]"
      onMouseUp={() => setIsPainting(false)}
    >
      {/* Left Sidebar: Camera List & Date Selection */}
      <aside className="w-[268px] shrink-0 bg-[#11161F] border-r border-[#222C3D] flex flex-col min-h-0">
        <div className="p-3 border-b border-[#222C3D]">
          <div className="grid grid-cols-2 gap-1 p-0.5 bg-[#0A0D12] border border-[#222C3D] rounded-md">
            <button
              type="button"
              onClick={() => setSubMode('playback')}
              className={`py-1.5 text-xs font-medium rounded transition-colors ${
                subMode === 'playback' ? 'bg-[#2563EB] text-white' : 'text-[#94A3B8] hover:text-white'
              }`}
            >
              Воспроизведение
            </button>
            <button
              type="button"
              onClick={() => setSubMode('schedule')}
              className={`py-1.5 text-xs font-medium rounded transition-colors ${
                subMode === 'schedule' ? 'bg-[#2563EB] text-white' : 'text-[#94A3B8] hover:text-white'
              }`}
            >
              Расписание 7×24
            </button>
          </div>
        </div>

        <div className="p-3 border-b border-[#222C3D]">
          <label className="block text-xs font-semibold text-[#94A3B8] mb-1.5">Дата архива</label>
          <div className="relative">
            <Calendar className="w-3.5 h-3.5 text-[#64748B] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="date"
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value)}
              className="w-full bg-[#0A0D12] border border-[#222C3D] rounded pl-8 pr-2.5 py-1.5 text-xs font-mono tabular-nums text-white focus:outline-none focus:border-[#2563EB]"
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          <div className="px-2 py-1 text-xs font-semibold text-[#94A3B8]">Каналы записи</div>
          {cameras.map((cam) => {
            const segCount = recordings.filter((r) => r.cameraId === cam.id).length;
            const isSel = cam.id === activeCamera.id;
            return (
              <button
                key={cam.id}
                type="button"
                onClick={() => setSelectedCameraId(cam.id)}
                className={`w-full text-left px-2.5 py-2 rounded border transition-colors ${
                  isSel
                    ? 'bg-[#171E2B] border-[#2563EB]/60 text-white'
                    : 'border-transparent text-[#CBD5E1] hover:bg-[#151C27]'
                }`}
              >
                <div className="text-xs font-semibold truncate">{cam.name}</div>
                <div className="mt-0.5 text-[11px] text-[#94A3B8] flex items-center gap-1.5">
                  <span className="font-mono tabular-nums">{segCount} сегм.</span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {cam.recordingMode === 'continuous'
                      ? 'Непрерывно'
                      : cam.recordingMode === 'motion'
                      ? 'По движению'
                      : 'По расписанию'}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </aside>

      {/* Main Content */}
      {subMode === 'playback' ? (
        <main className="flex-1 flex flex-col min-w-0 min-h-0">
          {/* Archive Video Viewport */}
          <div className="flex-1 min-h-0 p-3 flex flex-col gap-2">
            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0">
                <h2 className="text-sm font-semibold text-white truncate">
                  {quadMode ? 'Синхронный просмотр архива (4 канала)' : `Архив: ${activeCamera.name}`}
                </h2>
                <p className="text-xs font-mono tabular-nums text-[#94A3B8]">
                  {selectedDate} · {formatMinuteToTime(currentMinute)} · Скорость {speed}x
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setQuadMode((v) => !v)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded border transition-colors whitespace-nowrap shrink-0 ${
                    quadMode
                      ? 'bg-[#2563EB] border-[#2563EB] text-white'
                      : 'bg-[#171E2B] border-[#263246] text-[#CBD5E1] hover:text-white'
                  }`}
                >
                  {quadMode ? <Square className="w-3.5 h-3.5" /> : <Grid2x2 className="w-3.5 h-3.5" />}
                  {quadMode ? '1 канал' : '4 канала синхронно'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const dataUrl = primaryFeedRef.current?.captureSnapshot();
                    if (dataUrl) onCaptureSnapshot(activeCamera, dataUrl);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#171E2B] hover:bg-[#222E42] border border-[#263246] text-[#E2E8F0] rounded whitespace-nowrap shrink-0"
                >
                  <CameraIcon className="w-3.5 h-3.5" />
                  Снимок кадра
                </button>
                <button
                  type="button"
                  onClick={handleExportClip}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded whitespace-nowrap shrink-0"
                >
                  <Download className="w-3.5 h-3.5" />
                  Экспорт фрагмента
                </button>
              </div>
            </div>

            <div
              className={`flex-1 min-h-0 grid gap-1.5 ${
                quadMode ? 'grid-cols-2 grid-rows-2' : 'grid-cols-1 grid-rows-1'
              }`}
            >
              {(quadMode ? quadCameras : [activeCamera]).map((cam, idx) => (
                <div
                  key={cam.id}
                  className="relative min-h-0 bg-[#0D1118] border border-[#222C3D] rounded overflow-hidden"
                >
                  <CameraCanvasFeed
                    ref={idx === 0 ? primaryFeedRef : undefined}
                    camera={cam}
                    showOsd
                    compact={quadMode}
                    playbackMode
                    playbackDate={selectedDate}
                    playbackMinute={currentMinute}
                    playbackPlaying={isPlaying}
                    playbackSpeed={speed}
                  />
                </div>
              ))}
            </div>
          </div>

          {/* 24-Hour Precision Timeline Scrubber */}
          <div className="shrink-0 bg-[#11161F] border-t border-[#222C3D] p-4">
            {/* Transport Bar */}
            <div className="flex flex-wrap items-center justify-between gap-4 mb-3">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  title="Назад на 5 минут"
                  onClick={() => setCurrentMinute((m) => Math.max(0, m - 5))}
                  className="p-2 bg-[#171E2B] hover:bg-[#222E42] border border-[#263246] rounded text-[#E2E8F0]"
                >
                  <Rewind className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setIsPlaying((p) => !p)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-semibold rounded"
                >
                  {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                  {isPlaying ? 'Пауза' : 'Воспроизвести'}
                </button>
                <button
                  type="button"
                  title="Вперёд на 5 минут"
                  onClick={() => setCurrentMinute((m) => Math.min(1439, m + 5))}
                  className="p-2 bg-[#171E2B] hover:bg-[#222E42] border border-[#263246] rounded text-[#E2E8F0]"
                >
                  <FastForward className="w-4 h-4" />
                </button>

                {/* Playback Speed */}
                <div className="ml-2 flex items-center gap-0.5 p-0.5 bg-[#0A0D12] border border-[#222C3D] rounded">
                  {SPEED_OPTIONS.map((sp) => (
                    <button
                      key={sp}
                      type="button"
                      onClick={() => setSpeed(sp)}
                      className={`px-2 py-1 text-xs font-mono tabular-nums rounded ${
                        speed === sp ? 'bg-[#2563EB] text-white' : 'text-[#94A3B8] hover:text-white'
                      }`}
                    >
                      {sp}x
                    </button>
                  ))}
                </div>
              </div>

              {/* Legend (explicit text + color) & Timeline Zoom */}
              <div className="flex items-center gap-4 text-xs">
                <div className="flex items-center gap-3 text-[#94A3B8]">
                  <span className="flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-xs bg-[#2563EB]" />
                    Непрерывная
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-xs bg-[#D97706]" />
                    Движение
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-xs bg-[#DC2626]" />
                    Тревога
                  </span>
                </div>

                <div className="flex items-center gap-0.5 p-0.5 bg-[#0A0D12] border border-[#222C3D] rounded">
                  {(['24h', '6h', '1h'] as const).map((z) => (
                    <button
                      key={z}
                      type="button"
                      onClick={() => setTimelineZoom(z)}
                      className={`px-2 py-1 text-xs font-mono rounded ${
                        timelineZoom === z ? 'bg-[#171E2B] text-white' : 'text-[#64748B] hover:text-[#CBD5E1]'
                      }`}
                    >
                      {z === '24h' ? '24 ч' : z === '6h' ? '6 ч' : '1 ч'}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Interactive Timeline Track */}
            <div
              ref={timelineRef}
              onClick={(e) => handleTimelineScrub(e.clientX)}
              onMouseMove={(e) => {
                if (e.buttons === 1) handleTimelineScrub(e.clientX);
              }}
              className="relative h-14 bg-[#0A0D12] border border-[#222C3D] rounded cursor-pointer select-none overflow-hidden"
            >
              {/* Recording Segments */}
              {cameraSegments.map((seg) => {
                const startPct = ((seg.startMinute - windowStart) / windowSpanMinutes) * 100;
                const endPct = ((seg.endMinute - windowStart) / windowSpanMinutes) * 100;
                if (endPct <= 0 || startPct >= 100) return null;
                const left = Math.max(0, startPct);
                const width = Math.max(0.4, Math.min(100, endPct) - left);
                const colorClass =
                  seg.type === 'alarm'
                    ? 'bg-[#DC2626] top-1 bottom-5 z-20'
                    : seg.type === 'motion'
                    ? 'bg-[#D97706] top-2 bottom-5 z-10'
                    : 'bg-[#2563EB]/75 top-3 bottom-5 z-0';
                return (
                  <div
                    key={seg.id}
                    style={{ left: `${left}%`, width: `${width}%` }}
                    className={`absolute rounded-[1px] ${colorClass}`}
                  />
                );
              })}

              {/* Hour tick marks */}
              <div className="absolute inset-x-0 bottom-0 h-5 border-t border-[#1E2736] bg-[#0D121A] flex justify-between px-2 items-center font-mono text-[10px] tabular-nums text-[#64748B]">
                {Array.from({ length: 9 }, (_, i) => {
                  const m = windowStart + (windowSpanMinutes / 8) * i;
                  const hh = String(Math.floor(m / 60) % 24).padStart(2, '0');
                  const mm = String(Math.floor(m % 60)).padStart(2, '0');
                  return <span key={i}>{`${hh}:${mm}`}</span>;
                })}
              </div>

              {/* Current Playhead */}
              <div
                style={{
                  left: `${Math.max(0, Math.min(100, ((currentMinute - windowStart) / windowSpanMinutes) * 100))}%`,
                }}
                className="absolute top-0 bottom-0 w-0.5 bg-white z-30 pointer-events-none"
              >
                <div className="absolute -top-0.5 -translate-x-1/2 px-1.5 py-0.5 bg-white text-[#0A0D12] font-mono text-[10px] font-semibold tabular-nums rounded-xs whitespace-nowrap">
                  {formatMinuteToTime(currentMinute).slice(0, 5)}
                </div>
              </div>
            </div>
          </div>
        </main>
      ) : (
        /* 7x24 Visual Recording Schedule Editor */
        <main className="flex-1 overflow-y-auto p-6">
          <div className="max-w-5xl mx-auto">
            <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
              <div>
                <h2 className="text-lg font-semibold text-white">
                  Расписание записи 7×24 — {activeCamera.name}
                </h2>
                <p className="text-xs text-[#94A3B8] mt-1">
                  Выберите режим кисти и проведите мышью по часам недели, чтобы задать политику записи в локальный архив.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (draftSchedule) {
                    onSaveSchedule(activeCamera.id, draftSchedule);
                  }
                }}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-md whitespace-nowrap shrink-0"
              >
                <Save className="w-3.5 h-3.5" />
                Сохранить расписание
              </button>
            </div>

            {/* Brush selector & Quick Presets */}
            <div className="flex flex-wrap items-center justify-between gap-4 p-4 bg-[#11161F] border border-[#222C3D] rounded-lg mb-4">
              <div className="flex items-center gap-2">
                <span className="text-xs text-[#94A3B8] mr-1">Режим кисти:</span>
                {(
                  [
                    { val: 1 as ScheduleCellState, label: 'Непрерывно', color: 'bg-[#2563EB]' },
                    { val: 2 as ScheduleCellState, label: 'По движению', color: 'bg-[#D97706]' },
                    { val: 0 as ScheduleCellState, label: 'Не записывать', color: 'bg-[#1E293B]' },
                  ]
                ).map((item) => (
                  <button
                    key={item.val}
                    type="button"
                    onClick={() => setBrushMode(item.val)}
                    className={`inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium rounded border transition-colors ${
                      brushMode === item.val
                        ? 'bg-[#171E2B] border-[#60A5FA] text-white'
                        : 'bg-[#0A0D12] border-[#222C3D] text-[#94A3B8] hover:text-white'
                    }`}
                  >
                    <span className={`w-2.5 h-2.5 rounded-xs ${item.color}`} />
                    {item.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2 text-xs">
                <span className="text-[#64748B]">Шаблоны:</span>
                <button
                  type="button"
                  onClick={() => applySchedulePreset('247')}
                  className="px-2.5 py-1 bg-[#171E2B] hover:bg-[#222E42] border border-[#263246] rounded text-[#CBD5E1]"
                >
                  24/7
                </button>
                <button
                  type="button"
                  onClick={() => applySchedulePreset('workday')}
                  className="px-2.5 py-1 bg-[#171E2B] hover:bg-[#222E42] border border-[#263246] rounded text-[#CBD5E1]"
                >
                  День / Ночь движение
                </button>
                <button
                  type="button"
                  onClick={() => applySchedulePreset('motion')}
                  className="px-2.5 py-1 bg-[#171E2B] hover:bg-[#222E42] border border-[#263246] rounded text-[#CBD5E1]"
                >
                  Только движение
                </button>
                <button
                  type="button"
                  onClick={() => applySchedulePreset('clear')}
                  className="px-2.5 py-1 bg-[#171E2B] hover:bg-[#222E42] border border-[#263246] rounded text-[#94A3B8]"
                >
                  Очистить
                </button>
              </div>
            </div>

            {/* 7x24 Matrix */}
            {draftSchedule && (
              <div className="bg-[#11161F] border border-[#222C3D] rounded-lg p-4 overflow-x-auto select-none">
                <div className="min-w-[740px]">
                  <div className="grid grid-cols-[44px_repeat(24,1fr)] gap-1 mb-2">
                    <div />
                    {Array.from({ length: 24 }, (_, h) => (
                      <div key={h} className="text-center font-mono text-[11px] tabular-nums text-[#64748B]">
                        {String(h).padStart(2, '0')}
                      </div>
                    ))}
                  </div>
                  <div className="space-y-1.5">
                    {DAY_LABELS.map((dayName, dayIdx) => (
                      <div key={dayName} className="grid grid-cols-[44px_repeat(24,1fr)] gap-1 items-center">
                        <span className="text-xs font-medium text-[#CBD5E1]">{dayName}</span>
                        {draftSchedule[dayIdx].map((cellVal, hourIdx) => (
                          <button
                            key={hourIdx}
                            type="button"
                            onMouseDown={() => {
                              setIsPainting(true);
                              paintCell(dayIdx, hourIdx);
                            }}
                            onMouseEnter={() => {
                              if (isPainting) paintCell(dayIdx, hourIdx);
                            }}
                            title={`${dayName} ${String(hourIdx).padStart(2, '0')}:00`}
                            className={`h-8 rounded-xs border transition-colors ${
                              cellVal === 1
                                ? 'bg-[#2563EB] border-[#3B82F6]/60'
                                : cellVal === 2
                                ? 'bg-[#D97706] border-[#F59E0B]/60'
                                : 'bg-[#0A0D12] border-[#1E2736] hover:border-[#334155]'
                            }`}
                          />
                        ))}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        </main>
      )}
    </div>
  );
};
