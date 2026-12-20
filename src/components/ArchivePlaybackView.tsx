import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera as CameraIcon,
  Clock,
  Download,
  FastForward,
  Film,
  HardDrive,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Rewind,
  Save,
  Trash2,
  VideoOff,
} from 'lucide-react';
import type {
  ArchiveStorageStats,
  Camera,
  NvrSystemSettings,
  RecordingSegment,
  RetentionMode,
  SavedClip,
  ScheduleCellState,
  ScheduleMatrix,
} from '../types/nvr';

interface ArchivePlaybackViewProps {
  cameras: Camera[];
  recordings: RecordingSegment[];
  clips: SavedClip[];
  settings: NvrSystemSettings | null;
  archiveStats: ArchiveStorageStats | null;
  schedules: Record<string, ScheduleMatrix>;
  initialCameraId?: string | null;
  initialMinute?: number | null;
  onSaveSchedule: (cameraId: string, matrix: ScheduleMatrix) => void;
  onSaveSettings: (patch: Partial<NvrSystemSettings>) => Promise<void>;
  onExportClip: (camera: Camera, minutes?: number) => Promise<void>;
  onDeleteClip: (clipId: string) => Promise<void>;
  onClearArchive: (cameraId?: string) => Promise<void>;
  onRefreshArchive: () => Promise<void>;
  onUpdateCamera: (id: string, patch: Partial<Camera>) => void;
  onCaptureSnapshot: (camera: Camera, dataUrl: string) => void;
  onNotify: (msg: string) => void;
}

const DAY_LABELS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const SPEED_OPTIONS = [0.5, 1, 2, 4];

const TIME_PRESETS = [
  { minutes: 5, label: '5 мин' },
  { minutes: 15, label: '15 мин' },
  { minutes: 30, label: '30 мин' },
  { minutes: 60, label: '1 час' },
  { minutes: 360, label: '6 ч' },
  { minutes: 1440, label: '24 ч' },
  { minutes: 10080, label: '7 дн' },
];

const STORAGE_PRESETS = [
  { mb: 250, label: '250 МБ' },
  { mb: 1024, label: '1 ГБ' },
  { mb: 5120, label: '5 ГБ' },
  { mb: 51200, label: '50 ГБ' },
  { mb: 256000, label: '250 ГБ' },
];

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 МБ';
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} ГБ`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}

function formatIsoTime(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function formatIsoDateTime(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return `${d.toLocaleDateString('ru-RU')} ${d.toLocaleTimeString('ru-RU', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })}`;
}

function formatDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return m > 0 ? `${m}м ${String(rem).padStart(2, '0')}с` : `${rem}с`;
}

function formatMinuteOfDay(min: number): string {
  const clamped = Math.max(0, Math.min(1439, Math.floor(min)));
  const hh = String(Math.floor(clamped / 60)).padStart(2, '0');
  const mm = String(clamped % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

export const ArchivePlaybackView: React.FC<ArchivePlaybackViewProps> = ({
  cameras,
  recordings,
  clips,
  settings,
  archiveStats,
  schedules,
  initialCameraId,
  initialMinute,
  onSaveSchedule,
  onSaveSettings,
  onExportClip,
  onDeleteClip,
  onClearArchive,
  onRefreshArchive,
  onUpdateCamera,
  onCaptureSnapshot,
  onNotify,
}) => {
  const [subMode, setSubMode] = useState<'playback' | 'clips' | 'schedule'>('playback');
  const [selectedCameraId, setSelectedCameraId] = useState<string>(initialCameraId || cameras[0]?.id || '');
  const [activeSegmentId, setActiveSegmentId] = useState<string | null>(null);
  const [activeClipId, setActiveClipId] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(true);
  const [speed, setSpeed] = useState<number>(1);
  const [videoTimeSec, setVideoTimeSec] = useState(0);
  const [videoDurationSec, setVideoDurationSec] = useState(0);
  const [timelineZoom, setTimelineZoom] = useState<'15m' | '1h' | '6h' | '24h'>('15m');
  const [exporting, setExporting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [customMinutes, setCustomMinutes] = useState(String(settings?.retentionMinutes ?? 5));
  const [customStorageMb, setCustomStorageMb] = useState(String(settings?.maxStorageMb ?? 51200));

  // Schedule editor state
  const [brushMode, setBrushMode] = useState<ScheduleCellState>(1);
  const [isPainting, setIsPainting] = useState(false);
  const [draftSchedule, setDraftSchedule] = useState<ScheduleMatrix | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const timelineRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (settings) {
      setCustomMinutes(String(settings.retentionMinutes));
      setCustomStorageMb(String(settings.maxStorageMb));
    }
  }, [settings?.retentionMinutes, settings?.maxStorageMb]);

  useEffect(() => {
    if (initialCameraId) setSelectedCameraId(initialCameraId);
  }, [initialCameraId]);

  const activeCamera = useMemo(
    () => cameras.find((c) => c.id === selectedCameraId) || cameras[0] || null,
    [cameras, selectedCameraId]
  );

  // Segments for the selected camera, sorted oldest -> newest
  const cameraSegments = useMemo(() => {
    if (!activeCamera) return [];
    return recordings
      .filter((r) => r.cameraId === activeCamera.id && Boolean(r.filename))
      .sort((a, b) => (Date.parse(a.startedAt || '0') || 0) - (Date.parse(b.startedAt || '0') || 0));
  }, [recordings, activeCamera]);

  // Auto-select matching or newest segment when switching cameras or receiving first segment
  useEffect(() => {
    if (cameraSegments.length === 0) {
      setActiveSegmentId(null);
      return;
    }
    if (activeSegmentId && cameraSegments.some((s) => s.id === activeSegmentId)) {
      return;
    }
    if (typeof initialMinute === 'number') {
      const closest = cameraSegments.reduce((best, cur) =>
        Math.abs(cur.startMinute - initialMinute) < Math.abs(best.startMinute - initialMinute) ? cur : best
      );
      setActiveSegmentId(closest.id);
      return;
    }
    setActiveSegmentId(cameraSegments[cameraSegments.length - 1].id);
  }, [cameraSegments, activeSegmentId, initialMinute]);

  // Auto-select newest saved clip when opening clips tab
  useEffect(() => {
    if (subMode === 'clips' && clips.length > 0 && (!activeClipId || !clips.some((c) => c.id === activeClipId))) {
      setActiveClipId(clips[0].id);
    }
  }, [subMode, clips, activeClipId]);

  const activeSegment = useMemo(
    () => cameraSegments.find((s) => s.id === activeSegmentId) || null,
    [cameraSegments, activeSegmentId]
  );

  const activeClip = useMemo(
    () => clips.find((c) => c.id === activeClipId) || null,
    [clips, activeClipId]
  );

  // Sync playbackRate onto HTML5 <video>
  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = speed;
    }
  }, [speed, activeSegmentId, activeClipId, subMode]);

  // Load schedule matrix for active camera
  useEffect(() => {
    if (!activeCamera) return;
    const saved = schedules[activeCamera.id];
    if (saved) {
      setDraftSchedule(saved.map((row) => [...row]));
    } else {
      setDraftSchedule(Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 1 as ScheduleCellState)));
    }
  }, [activeCamera, schedules]);

  const mediaSrc =
    subMode === 'clips'
      ? activeClip
        ? `/api/archive/clips/${encodeURIComponent(activeClip.id)}/stream`
        : null
      : activeSegment
      ? `/api/archive/segments/${encodeURIComponent(activeSegment.id)}/stream`
      : null;

  const handleStepSegment = (delta: -1 | 1) => {
    if (cameraSegments.length === 0 || !activeSegment) return;
    const idx = cameraSegments.findIndex((s) => s.id === activeSegment.id);
    const nextIdx = Math.max(0, Math.min(cameraSegments.length - 1, idx + delta));
    if (nextIdx !== idx) {
      setActiveSegmentId(cameraSegments[nextIdx].id);
      setIsPlaying(true);
    }
  };

  const handleVideoEnded = () => {
    if (subMode !== 'playback' || !activeSegment) return;
    const idx = cameraSegments.findIndex((s) => s.id === activeSegment.id);
    if (idx >= 0 && idx < cameraSegments.length - 1) {
      setActiveSegmentId(cameraSegments[idx + 1].id);
    } else {
      setIsPlaying(false);
    }
  };

  const handleTogglePlay = () => {
    const vid = videoRef.current;
    if (!vid) return;
    if (vid.paused) {
      vid.play().catch(() => {});
      setIsPlaying(true);
    } else {
      vid.pause();
      setIsPlaying(false);
    }
  };

  const handleSnapshotFromArchive = () => {
    const vid = videoRef.current;
    if (!vid || vid.videoWidth === 0 || !activeCamera) {
      onNotify('Сначала откройте записанный видеосегмент для захвата кадра');
      return;
    }
    try {
      const canvas = document.createElement('canvas');
      canvas.width = vid.videoWidth;
      canvas.height = vid.videoHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(vid, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/png');
      onCaptureSnapshot(activeCamera, dataUrl);
    } catch {
      onNotify('Не удалось захватить кадр из видеофайла');
    }
  };

  const handleExportLastNMinutes = async () => {
    if (!activeCamera || exporting) return;
    setExporting(true);
    try {
      await onExportClip(activeCamera, settings?.retentionMinutes || 5);
    } finally {
      setExporting(false);
    }
  };

  // Timeline window anchored around current active segment or "now"
  const windowSpanMinutes =
    timelineZoom === '15m' ? 15 : timelineZoom === '1h' ? 60 : timelineZoom === '6h' ? 360 : 1440;
  const playheadMinute = useMemo(() => {
    if (activeSegment) {
      return activeSegment.startMinute + videoTimeSec / 60;
    }
    const now = new Date();
    return now.getHours() * 60 + now.getMinutes();
  }, [activeSegment, videoTimeSec]);

  const windowStart = useMemo(() => {
    if (timelineZoom === '24h') return 0;
    const anchor = activeSegment ? activeSegment.endMinute : playheadMinute;
    const end = Math.min(1440, Math.max(windowSpanMinutes, anchor + windowSpanMinutes * 0.1));
    return Math.max(0, end - windowSpanMinutes);
  }, [timelineZoom, windowSpanMinutes, activeSegment, playheadMinute]);

  const handleTimelineClick = (clientX: number) => {
    const el = timelineRef.current;
    if (!el || cameraSegments.length === 0) return;
    const rect = el.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const targetMin = windowStart + ratio * windowSpanMinutes;

    // Pick segment covering targetMin or nearest to it
    const direct = cameraSegments.find((s) => targetMin >= s.startMinute && targetMin <= s.endMinute);
    const chosen =
      direct ||
      cameraSegments.reduce((best, cur) =>
        Math.abs(cur.startMinute - targetMin) < Math.abs(best.startMinute - targetMin) ? cur : best
      );
    setActiveSegmentId(chosen.id);
    setIsPlaying(true);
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
        return day < 5 && hour >= 8 && hour < 20 ? 1 : 2;
      })
    );
    setDraftSchedule(next);
  };

  const usedBytes = archiveStats?.usedBytes || 0;
  const maxBytes = Math.max(50, settings?.maxStorageMb || 51200) * 1024 * 1024;
  const storagePct = Math.min(100, Math.round((usedBytes / maxBytes) * 100));

  if (!activeCamera) {
    return (
      <div className="flex-1 flex items-center justify-center p-8 text-center bg-[#080B10]">
        <div>
          <p className="text-sm font-semibold text-white">Нет подключённых камер для просмотра архива</p>
          <p className="text-xs text-[#8B9BB4] mt-1">Подключите хотя бы одну камеру или DVR в разделе «Камеры».</p>
        </div>
      </div>
    );
  }

  return (
    <div
      className="flex flex-1 min-h-0 overflow-hidden bg-[#080B10]"
      onMouseUp={() => setIsPainting(false)}
    >
      {/* Left Sidebar: Sub-mode, Channel list, and Saved Clips */}
      <aside className="w-[272px] shrink-0 bg-[#0F141D] border-r border-[#1F2A3C] flex flex-col min-h-0">
        <div className="p-3 border-b border-[#1F2A3C]">
          <div className="grid grid-cols-3 gap-1 p-0.5 bg-[#080B10] border border-[#1F2A3C] rounded-md">
            {(
              [
                { id: 'playback', label: 'Архив' },
                { id: 'clips', label: `Клипы (${clips.length})` },
                { id: 'schedule', label: '7×24' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSubMode(tab.id)}
                className={`py-1.5 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
                  subMode === tab.id ? 'bg-[#2563EB] text-white' : 'text-[#8B9BB4] hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {/* Disk Usage Summary */}
        <div className="p-3 border-b border-[#1F2A3C] space-y-2">
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-[#8B9BB4]">Кольцевой архив</span>
            <span className="font-mono tabular-nums text-white">
              {formatBytes(usedBytes)} / {formatBytes(maxBytes)}
            </span>
          </div>
          <div className="h-1.5 bg-[#080B10] border border-[#1F2A3C] rounded-full overflow-hidden">
            <div style={{ width: `${storagePct}%` }} className="h-full bg-[#2563EB] transition-all" />
          </div>
          <div className="flex items-center justify-between text-[11px] text-[#8B9BB4]">
            <span className="font-mono tabular-nums">{archiveStats?.segmentCount || recordings.length} сегм. MP4</span>
            <button
              type="button"
              disabled={refreshing}
              onClick={async () => {
                setRefreshing(true);
                try {
                  await onRefreshArchive();
                } finally {
                  setRefreshing(false);
                }
              }}
              className="inline-flex items-center gap-1 text-[#60A5FA] hover:text-white"
            >
              <RefreshCw className={`w-3 h-3 ${refreshing ? 'animate-spin' : ''}`} />
              Обновить
            </button>
          </div>
        </div>

        {/* Camera Channels List */}
        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          <div className="px-2 py-1 text-xs font-semibold text-[#8B9BB4]">Каналы записи</div>
          {cameras.map((cam) => {
            const camSegs = recordings.filter((r) => r.cameraId === cam.id && Boolean(r.filename));
            const camBytes = camSegs.reduce((sum, s) => sum + (s.sizeBytes || 0), 0);
            const isSel = cam.id === activeCamera.id;
            const isWriting = archiveStats?.activeRecorderCameraIds?.includes(cam.id);

            return (
              <div
                key={cam.id}
                onClick={() => {
                  setSelectedCameraId(cam.id);
                  setActiveSegmentId(null);
                  if (subMode === 'clips') setSubMode('playback');
                }}
                className={`w-full text-left px-2.5 py-2 rounded border cursor-pointer transition-colors ${
                  isSel && subMode !== 'clips'
                    ? 'bg-[#151C28] border-[#2563EB]/60 text-white'
                    : 'border-transparent text-[#CBD5E1] hover:bg-[#131A26]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold truncate">{cam.name}</span>
                  <button
                    type="button"
                    title={cam.isRecording ? 'Остановить запись канала' : 'Включить запись канала'}
                    onClick={(e) => {
                      e.stopPropagation();
                      onUpdateCamera(cam.id, {
                        isRecording: !cam.isRecording,
                        recordingMode: !cam.isRecording && cam.recordingMode === 'off' ? 'continuous' : cam.recordingMode,
                      });
                    }}
                    className={`font-mono text-[10px] font-bold px-1.5 py-0.5 rounded shrink-0 ${
                      cam.isRecording
                        ? 'text-[#F87171] bg-[#7F1D1D]/40 hover:bg-[#991B1B]/60'
                        : 'text-[#64748B] bg-[#080B10] hover:text-white'
                    }`}
                  >
                    {cam.isRecording ? (isWriting ? 'REC●' : 'REC') : 'OFF'}
                  </button>
                </div>
                <div className="mt-0.5 text-[11px] text-[#8B9BB4] flex items-center justify-between gap-1 font-mono tabular-nums">
                  <span>{camSegs.length} сегм.</span>
                  <span>{formatBytes(camBytes)}</span>
                </div>
              </div>
            );
          })}
        </div>
      </aside>

      {/* Main Content Area */}
      {subMode === 'schedule' ? (
        <main className="flex-1 overflow-y-auto p-6">
          <div className="max-w-5xl mx-auto">
            <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
              <div>
                <h2 className="text-lg font-semibold text-white">
                  Расписание записи 7×24 — {activeCamera.name}
                </h2>
                <p className="text-xs text-[#8B9BB4] mt-1">
                  Выберите кисть и отметьте часы недели для непрерывной записи или записи только по движению.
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

            <div className="flex flex-wrap items-center justify-between gap-4 p-4 bg-[#0F141D] border border-[#1F2A3C] rounded-lg mb-4">
              <div className="flex items-center gap-2">
                <span className="text-xs text-[#8B9BB4] mr-1">Кисть:</span>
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
                        ? 'bg-[#151C28] border-[#60A5FA] text-white'
                        : 'bg-[#080B10] border-[#1F2A3C] text-[#8B9BB4] hover:text-white'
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
                  className="px-2.5 py-1 bg-[#151C28] hover:bg-[#1F2A3C] border border-[#243247] rounded text-[#CBD5E1]"
                >
                  24/7
                </button>
                <button
                  type="button"
                  onClick={() => applySchedulePreset('workday')}
                  className="px-2.5 py-1 bg-[#151C28] hover:bg-[#1F2A3C] border border-[#243247] rounded text-[#CBD5E1]"
                >
                  День / Ночь движение
                </button>
                <button
                  type="button"
                  onClick={() => applySchedulePreset('motion')}
                  className="px-2.5 py-1 bg-[#151C28] hover:bg-[#1F2A3C] border border-[#243247] rounded text-[#CBD5E1]"
                >
                  Только движение
                </button>
                <button
                  type="button"
                  onClick={() => applySchedulePreset('clear')}
                  className="px-2.5 py-1 bg-[#151C28] hover:bg-[#1F2A3C] border border-[#243247] rounded text-[#8B9BB4]"
                >
                  Очистить
                </button>
              </div>
            </div>

            {draftSchedule && (
              <div className="bg-[#0F141D] border border-[#1F2A3C] rounded-lg p-4 overflow-x-auto select-none">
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
                                : 'bg-[#080B10] border-[#1F2A3C] hover:border-[#334155]'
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
      ) : (
        <main className="flex-1 flex flex-col min-w-0 min-h-0">
          {/* Top Cyclic Ring-Buffer Policy Strip */}
          {settings && (
            <div className="shrink-0 bg-[#0F141D] border-b border-[#1F2A3C] px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="text-xs font-semibold text-white whitespace-nowrap">
                  Циклическое хранение:
                </span>

                {/* Retention Mode Switcher */}
                <div className="flex items-center gap-0.5 p-0.5 bg-[#080B10] border border-[#1F2A3C] rounded">
                  {(
                    [
                      { id: 'time', label: 'По времени', icon: Clock },
                      { id: 'storage', label: 'По объёму', icon: HardDrive },
                      { id: 'both', label: 'Оба лимита', icon: Save },
                    ] as Array<{ id: RetentionMode; label: string; icon: typeof Clock }>
                  ).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        void onSaveSettings({ retentionMode: item.id, cyclicOverwrite: true });
                        onNotify(`Политика кольцевого буфера: ${item.label}`);
                      }}
                      className={`px-2.5 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
                        settings.retentionMode === item.id
                          ? 'bg-[#2563EB] text-white'
                          : 'text-[#8B9BB4] hover:text-white'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>

                {/* Time Presets + Custom Input */}
                {(settings.retentionMode === 'time' || settings.retentionMode === 'both') && (
                  <div className="flex items-center gap-1 flex-wrap">
                    {TIME_PRESETS.map((p) => (
                      <button
                        key={p.minutes}
                        type="button"
                        onClick={() => {
                          void onSaveSettings({ retentionMinutes: p.minutes, cyclicOverwrite: true });
                          onNotify(`Хранить только последние ${p.label} — старые сегменты удаляются автоматически`);
                        }}
                        className={`px-2 py-1 text-[11px] font-mono tabular-nums rounded border transition-colors whitespace-nowrap ${
                          settings.retentionMinutes === p.minutes
                            ? 'bg-[#1E3A8A]/60 border-[#3B82F6] text-white'
                            : 'bg-[#151C28] border-[#243247] text-[#CBD5E1] hover:text-white'
                        }`}
                      >
                        {p.label}
                      </button>
                    ))}
                    <div className="inline-flex items-center gap-1 ml-1">
                      <input
                        type="number"
                        min={1}
                        max={43200}
                        value={customMinutes}
                        onChange={(e) => setCustomMinutes(e.target.value)}
                        onBlur={() => {
                          const val = Math.max(1, Math.min(43200, Math.round(Number(customMinutes) || 5)));
                          if (val !== settings.retentionMinutes) {
                            void onSaveSettings({ retentionMinutes: val, cyclicOverwrite: true });
                            onNotify(`Глубина кольцевого архива: ${val} мин`);
                          }
                        }}
                        aria-label="Своё время хранения в минутах"
                        className="w-16 bg-[#080B10] border border-[#243247] rounded px-2 py-1 text-[11px] font-mono tabular-nums text-white"
                      />
                      <span className="text-[11px] text-[#64748B]">мин</span>
                    </div>
                  </div>
                )}

                {/* Storage Space Presets + Custom Input */}
                {(settings.retentionMode === 'storage' || settings.retentionMode === 'both') && (
                  <div className="flex items-center gap-1 flex-wrap">
                    {STORAGE_PRESETS.map((p) => (
                      <button
                        key={p.mb}
                        type="button"
                        onClick={() => {
                          void onSaveSettings({ maxStorageMb: p.mb, cyclicOverwrite: true });
                          onNotify(`Квота диска архива: ${p.label}`);
                        }}
                        className={`px-2 py-1 text-[11px] font-mono tabular-nums rounded border transition-colors whitespace-nowrap ${
                          settings.maxStorageMb === p.mb
                            ? 'bg-[#1E3A8A]/60 border-[#3B82F6] text-white'
                            : 'bg-[#151C28] border-[#243247] text-[#CBD5E1] hover:text-white'
                        }`}
                      >
                        {p.label}
                      </button>
                    ))}
                    <div className="inline-flex items-center gap-1 ml-1">
                      <input
                        type="number"
                        min={50}
                        max={32000000}
                        value={customStorageMb}
                        onChange={(e) => setCustomStorageMb(e.target.value)}
                        onBlur={() => {
                          const val = Math.max(50, Math.round(Number(customStorageMb) || 1024));
                          if (val !== settings.maxStorageMb) {
                            void onSaveSettings({ maxStorageMb: val, cyclicOverwrite: true });
                            onNotify(`Квота диска архива: ${val} МБ`);
                          }
                        }}
                        aria-label="Свой лимит хранилища в МБ"
                        className="w-20 bg-[#080B10] border border-[#243247] rounded px-2 py-1 text-[11px] font-mono tabular-nums text-white"
                      />
                      <span className="text-[11px] text-[#64748B]">МБ</span>
                    </div>
                  </div>
                )}
              </div>

              {/* Instant Save Last N Minutes MP4 Clip CTA */}
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={exporting || cameraSegments.length === 0}
                  onClick={handleExportLastNMinutes}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white rounded transition-colors whitespace-nowrap shrink-0"
                >
                  {exporting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Film className="w-3.5 h-3.5" />}
                  Сохранить последние {settings.retentionMinutes} мин (.mp4)
                </button>
              </div>
            </div>
          )}

          {/* Player + Segment/Clip List Split */}
          <div className="flex-1 min-h-0 flex overflow-hidden">
            {/* Center Real HTML5 MP4 Player */}
            <div className="flex-1 min-w-0 flex flex-col p-3 gap-2">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="text-sm font-semibold text-white truncate">
                    {subMode === 'clips'
                      ? activeClip
                        ? `Клип: ${activeClip.cameraName} · ${activeClip.label}`
                        : 'Сохранённые клипы (.mp4)'
                      : `Архив MP4: ${activeCamera.name}`}
                  </h2>
                  <p className="text-xs font-mono tabular-nums text-[#8B9BB4]">
                    {subMode === 'clips'
                      ? activeClip
                        ? `${formatIsoDateTime(activeClip.startedAt)} · ${formatDuration(activeClip.durationSec)} · ${formatBytes(
                            activeClip.sizeBytes
                          )}`
                        : 'Защищённые клипы не удаляются циклической перезаписью'
                      : activeSegment
                      ? `${formatIsoDateTime(activeSegment.startedAt)} — ${formatIsoTime(activeSegment.endedAt)} · ${formatDuration(
                          activeSegment.durationSec || 15
                        )} · ${formatBytes(activeSegment.sizeBytes || 0)}`
                      : activeCamera.isRecording
                      ? 'Идёт запись первого 15-секундного сегмента MP4…'
                      : 'Запись для этой камеры выключена (нажмите REC слева)'}
                  </p>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={!mediaSrc}
                    onClick={handleSnapshotFromArchive}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#151C28] hover:bg-[#1F2A3C] border border-[#243247] disabled:opacity-40 text-[#E2E8F0] rounded whitespace-nowrap shrink-0"
                  >
                    <CameraIcon className="w-3.5 h-3.5" />
                    Снимок кадра
                  </button>

                  {subMode === 'clips' && activeClip && (
                    <a
                      href={`/api/archive/clips/${encodeURIComponent(activeClip.id)}/download`}
                      download={activeClip.filename}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded whitespace-nowrap shrink-0"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Скачать MP4
                    </a>
                  )}

                  {subMode === 'playback' && activeSegment && (
                    <a
                      href={`/api/archive/segments/${encodeURIComponent(activeSegment.id)}/download`}
                      download={activeSegment.filename}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#151C28] hover:bg-[#1F2A3C] border border-[#243247] text-[#E2E8F0] rounded whitespace-nowrap shrink-0"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Скачать сегмент
                    </a>
                  )}
                </div>
              </div>

              {/* Real Disk MP4 Video Element */}
              <div className="relative flex-1 min-h-0 bg-[#05070B] border border-[#1F2A3C] rounded overflow-hidden flex items-center justify-center">
                {mediaSrc ? (
                  <video
                    key={mediaSrc}
                    ref={videoRef}
                    src={mediaSrc}
                    autoPlay={isPlaying}
                    controls
                    playsInline
                    onPlay={() => setIsPlaying(true)}
                    onPause={() => setIsPlaying(false)}
                    onLoadedMetadata={(e) => {
                      const v = e.currentTarget;
                      v.playbackRate = speed;
                      setVideoDurationSec(v.duration || 0);
                    }}
                    onTimeUpdate={(e) => setVideoTimeSec(e.currentTarget.currentTime || 0)}
                    onEnded={handleVideoEnded}
                    className="w-full h-full object-contain bg-black"
                  />
                ) : (
                  <div className="text-center p-8 max-w-md">
                    <VideoOff className="w-8 h-8 text-[#475569] mx-auto mb-3" />
                    <p className="text-sm font-semibold text-white">
                      {subMode === 'clips'
                        ? 'Нет сохранённых клипов MP4'
                        : `Нет записанных MP4-сегментов для «${activeCamera.name}»`}
                    </p>
                    <p className="text-xs text-[#8B9BB4] mt-1.5 leading-relaxed">
                      {subMode === 'clips'
                        ? 'Нажмите «Сохранить последние N мин (.mp4)» в архиве или кнопку клипа на ячейке видеостены, чтобы защитить фрагмент от перезаписи.'
                        : activeCamera.isRecording
                        ? 'Сегменты пишутся в реальном времени по 15 секунд напрямую с RTSP-потока без перекодирования. Как только камера отдаст видео, первый файл появится здесь автоматически.'
                        : 'Включите запись (кнопка REC рядом с камерой слева или на видеостене), чтобы начать циклическую запись MP4 на диск.'}
                    </p>
                    {subMode === 'playback' && !activeCamera.isRecording && (
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateCamera(activeCamera.id, { isRecording: true, recordingMode: 'continuous' })
                        }
                        className="mt-4 inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-[#DC2626] hover:bg-[#B91C1C] text-white rounded"
                      >
                        Включить циклическую запись
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Right Rail: Segment List (Playback) OR Saved Clips Library */}
            <aside className="w-[290px] shrink-0 bg-[#0F141D] border-l border-[#1F2A3C] flex flex-col min-h-0">
              {subMode === 'clips' ? (
                <>
                  <div className="px-3.5 py-2.5 border-b border-[#1F2A3C] flex items-center justify-between">
                    <span className="text-xs font-semibold text-white">
                      Защищённые клипы ({clips.length})
                    </span>
                    <span className="font-mono text-[11px] tabular-nums text-[#8B9BB4]">
                      {formatBytes(archiveStats?.clipsBytes || 0)}
                    </span>
                  </div>
                  <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
                    {clips.length === 0 ? (
                      <p className="text-xs text-[#64748B] p-4 text-center">Список клипов пуст</p>
                    ) : (
                      clips.map((clip) => {
                        const isSel = activeClip?.id === clip.id;
                        return (
                          <div
                            key={clip.id}
                            onClick={() => setActiveClipId(clip.id)}
                            className={`p-2.5 rounded border cursor-pointer transition-colors ${
                              isSel
                                ? 'bg-[#151C28] border-[#2563EB]/70'
                                : 'bg-[#0B0F17] border-[#1F2A3C] hover:border-[#334563]'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <p className="text-xs font-semibold text-white truncate">{clip.cameraName}</p>
                                <p className="text-[11px] text-[#93C5FD] truncate">{clip.label}</p>
                              </div>
                              <div className="flex items-center gap-1 shrink-0">
                                <a
                                  href={`/api/archive/clips/${encodeURIComponent(clip.id)}/download`}
                                  download={clip.filename}
                                  onClick={(e) => e.stopPropagation()}
                                  title="Скачать .mp4"
                                  className="p-1 text-[#8B9BB4] hover:text-white rounded hover:bg-[#1E293B]"
                                >
                                  <Download className="w-3.5 h-3.5" />
                                </a>
                                <button
                                  type="button"
                                  title="Удалить клип"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void onDeleteClip(clip.id);
                                  }}
                                  className="p-1 text-[#8B9BB4] hover:text-[#EF4444] rounded hover:bg-[#1E293B]"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>
                            <div className="mt-1.5 flex items-center justify-between text-[10.5px] font-mono tabular-nums text-[#64748B]">
                              <span>{formatIsoDateTime(clip.createdAt)}</span>
                              <span>
                                {formatDuration(clip.durationSec)} · {formatBytes(clip.sizeBytes)}
                              </span>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </>
              ) : (
                <>
                  <div className="px-3.5 py-2.5 border-b border-[#1F2A3C] flex items-center justify-between">
                    <span className="text-xs font-semibold text-white">
                      Сегменты ({cameraSegments.length})
                    </span>
                    {cameraSegments.length > 0 && (
                      <button
                        type="button"
                        onClick={() => void onClearArchive(activeCamera.id)}
                        className="text-[11px] text-[#8B9BB4] hover:text-[#F87171] transition-colors"
                      >
                        Очистить канал
                      </button>
                    )}
                  </div>
                  <div className="flex-1 overflow-y-auto p-2 space-y-1">
                    {cameraSegments.length === 0 ? (
                      <p className="text-xs text-[#64748B] p-4 text-center">
                        Ожидание записи первого MP4-сегмента…
                      </p>
                    ) : (
                      [...cameraSegments].reverse().map((seg) => {
                        const isSel = activeSegment?.id === seg.id;
                        const typeColor =
                          seg.type === 'alarm'
                            ? 'text-[#F87171]'
                            : seg.type === 'motion'
                            ? 'text-[#FBBF24]'
                            : 'text-[#60A5FA]';
                        const typeLabel =
                          seg.type === 'alarm' ? 'Тревога' : seg.type === 'motion' ? 'Движение' : 'Непрер.';
                        return (
                          <button
                            key={seg.id}
                            type="button"
                            onClick={() => {
                              setActiveSegmentId(seg.id);
                              setIsPlaying(true);
                            }}
                            className={`w-full text-left px-2.5 py-2 rounded border transition-colors ${
                              isSel
                                ? 'bg-[#151C28] border-[#2563EB]/70 text-white'
                                : 'bg-transparent border-transparent hover:bg-[#131A26] text-[#CBD5E1]'
                            }`}
                          >
                            <div className="flex items-center justify-between text-xs font-mono tabular-nums">
                              <span>
                                {formatIsoTime(seg.startedAt)} – {formatIsoTime(seg.endedAt)}
                              </span>
                              <span className={`text-[10px] font-semibold ${typeColor}`}>{typeLabel}</span>
                            </div>
                            <div className="mt-0.5 flex items-center justify-between text-[10.5px] font-mono tabular-nums text-[#64748B]">
                              <span>{formatDuration(seg.durationSec || 15)}</span>
                              <span>{formatBytes(seg.sizeBytes || 0)}</span>
                            </div>
                          </button>
                        );
                      })
                    )}
                  </div>
                </>
              )}
            </aside>
          </div>

          {/* Bottom Timeline & Transport Controls (Playback Mode) */}
          {subMode === 'playback' && (
            <div className="shrink-0 bg-[#0F141D] border-t border-[#1F2A3C] p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-3 mb-2.5">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    title="Предыдущий сегмент"
                    disabled={cameraSegments.length === 0}
                    onClick={() => handleStepSegment(-1)}
                    className="p-2 bg-[#151C28] hover:bg-[#1F2A3C] border border-[#243247] disabled:opacity-40 rounded text-[#E2E8F0]"
                  >
                    <Rewind className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    disabled={!mediaSrc}
                    onClick={handleTogglePlay}
                    className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-40 text-white text-xs font-semibold rounded"
                  >
                    {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                    {isPlaying ? 'Пауза' : 'Воспроизвести'}
                  </button>
                  <button
                    type="button"
                    title="Следующий сегмент"
                    disabled={cameraSegments.length === 0}
                    onClick={() => handleStepSegment(1)}
                    className="p-2 bg-[#151C28] hover:bg-[#1F2A3C] border border-[#243247] disabled:opacity-40 rounded text-[#E2E8F0]"
                  >
                    <FastForward className="w-4 h-4" />
                  </button>

                  <div className="ml-1 flex items-center gap-0.5 p-0.5 bg-[#080B10] border border-[#1F2A3C] rounded">
                    {SPEED_OPTIONS.map((sp) => (
                      <button
                        key={sp}
                        type="button"
                        onClick={() => setSpeed(sp)}
                        className={`px-2 py-1 text-xs font-mono tabular-nums rounded ${
                          speed === sp ? 'bg-[#2563EB] text-white' : 'text-[#8B9BB4] hover:text-white'
                        }`}
                      >
                        {sp}x
                      </button>
                    ))}
                  </div>

                  {videoDurationSec > 0 && (
                    <span className="ml-2 text-xs font-mono tabular-nums text-[#8B9BB4]">
                      {formatDuration(videoTimeSec)} / {formatDuration(videoDurationSec)}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-4 text-xs">
                  <div className="hidden sm:flex items-center gap-3 text-[#8B9BB4]">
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

                  <div className="flex items-center gap-0.5 p-0.5 bg-[#080B10] border border-[#1F2A3C] rounded">
                    {(
                      [
                        { id: '15m', label: '15 м' },
                        { id: '1h', label: '1 ч' },
                        { id: '6h', label: '6 ч' },
                        { id: '24h', label: '24 ч' },
                      ] as const
                    ).map((z) => (
                      <button
                        key={z.id}
                        type="button"
                        onClick={() => setTimelineZoom(z.id)}
                        className={`px-2 py-1 text-xs font-mono rounded ${
                          timelineZoom === z.id ? 'bg-[#151C28] text-white' : 'text-[#64748B] hover:text-[#CBD5E1]'
                        }`}
                      >
                        {z.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Interactive Real Segment Timeline */}
              <div
                ref={timelineRef}
                onClick={(e) => handleTimelineClick(e.clientX)}
                className="relative h-12 bg-[#080B10] border border-[#1F2A3C] rounded cursor-pointer select-none overflow-hidden"
              >
                {cameraSegments.map((seg) => {
                  const startPct = ((seg.startMinute - windowStart) / windowSpanMinutes) * 100;
                  const endPct = ((seg.endMinute - windowStart) / windowSpanMinutes) * 100;
                  if (endPct <= 0 || startPct >= 100) return null;
                  const left = Math.max(0, startPct);
                  const width = Math.max(0.6, Math.min(100, endPct) - left);
                  const isCurrent = activeSegment?.id === seg.id;
                  const colorClass =
                    seg.type === 'alarm'
                      ? 'bg-[#DC2626] top-1 bottom-4 z-20'
                      : seg.type === 'motion'
                      ? 'bg-[#D97706] top-1.5 bottom-4 z-10'
                      : 'bg-[#2563EB]/85 top-2 bottom-4 z-0';
                  return (
                    <div
                      key={seg.id}
                      style={{ left: `${left}%`, width: `${width}%` }}
                      className={`absolute rounded-[1px] ${colorClass} ${
                        isCurrent ? 'ring-1 ring-white z-30' : ''
                      }`}
                    />
                  );
                })}

                {/* Tick Marks */}
                <div className="absolute inset-x-0 bottom-0 h-4 border-t border-[#1F2A3C] bg-[#0B0F17] flex justify-between px-2 items-center font-mono text-[10px] tabular-nums text-[#64748B]">
                  {Array.from({ length: 7 }, (_, i) => {
                    const m = windowStart + (windowSpanMinutes / 6) * i;
                    return <span key={i}>{formatMinuteOfDay(m)}</span>;
                  })}
                </div>

                {/* Playhead */}
                {activeSegment && (
                  <div
                    style={{
                      left: `${Math.max(0, Math.min(100, ((playheadMinute - windowStart) / windowSpanMinutes) * 100))}%`,
                    }}
                    className="absolute top-0 bottom-0 w-0.5 bg-white z-30 pointer-events-none"
                  />
                )}
              </div>
            </div>
          )}
        </main>
      )}
    </div>
  );
};
