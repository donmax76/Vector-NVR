import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Camera as CameraIcon,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Circle,
  Columns2,
  Crosshair,
  Eye,
  EyeOff,
  FileText,
  Film,
  Grid2x2,
  HardDrive,
  Home,
  Info,
  KeyRound,
  Loader2,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  Minus,
  Monitor,
  Moon,
  Plus,
  Radar,
  Radio,
  RefreshCw,
  Search,
  Trash2,
  Volume2,
  VolumeX,
  Wifi,
  Network,
  Wrench,
  XCircle,
  ZoomIn,
  ZoomOut,
  X,
  Scan,
  Clock,
} from 'lucide-react';
import type {
  ArchiveStorageStats,
  Camera,
  DeviceDiagnosticReport,
  GridLayoutId,
  NvrSystemSettings,
  RetentionMode,
  ScreenWorkspace,
  StreamQuality,
  StreamTransportMode,
} from '../types/nvr';
import { CameraCanvasFeed, formatBitrate, type CameraFeedHandle, type VideoFitMode } from './CameraCanvasFeed';
import { DiagnosticLogModal } from './DiagnosticLogModal';
import { nvrAudio } from '../utils/audioSynth';
import { nvrStreamClient, type AggregateStreamStats } from '../utils/streamClient';

interface LiveMonitorViewProps {
  cameras: Camera[];
  screens: ScreenWorkspace[];
  activeScreenId: string;
  settings?: NvrSystemSettings | null;
  archiveStats?: ArchiveStorageStats | null;
  isMonitorFullscreen?: boolean;
  onToggleMonitorFullscreen?: (next?: boolean) => void;
  onSelectScreen: (id: string) => void;
  onUpdateScreens: (screens: ScreenWorkspace[]) => void;
  onUpdateCamera: (id: string, patch: Partial<Camera>) => void;
  onCamerasUpdated?: (nextCameras: Camera[]) => void;
  onPtzCommand: (id: string, ptzPatch: Partial<Camera['ptz']>) => void;
  onCaptureSnapshot: (camera: Camera, dataUrl: string) => void;
  onMotionDetected: (camera: Camera, snapshotDataUrl?: string) => void;
  onSaveSettings?: (patch: Partial<NvrSystemSettings>) => Promise<void> | void;
  onToggleAllRecording?: (enabled: boolean) => Promise<void> | void;
  onExportClip?: (camera: Camera, minutes?: number) => Promise<void> | void;
  onOpenScanner: () => void;
  onOpenManualAdd: () => void;
  onNotify: (msg: string) => void;
}

const LAYOUT_STEPS: GridLayoutId[] = ['1', '4', '6', '8', '9', '12', '16'];

function getSlotCount(layout: GridLayoutId): number {
  return Number(layout);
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

function getSlotSpanClass(layout: GridLayoutId, slotIdx: number): string {
  // Asymmetric VMS focus layouts for 6 (1+5) and 8 (1+7)
  if (layout === '6' && slotIdx === 0) return 'col-span-2 row-span-2';
  if (layout === '8' && slotIdx === 0) return 'col-span-3 row-span-3';
  return '';
}

function formatRetentionShort(settings?: NvrSystemSettings | null): string {
  if (!settings) return '5 мин';
  const mins = settings.retentionMinutes || 5;
  const timeLabel =
    mins < 60
      ? `${mins} мин`
      : mins < 1440
      ? `${Math.round((mins / 60) * 10) / 10} ч`
      : `${Math.round(mins / 1440)} дн`;
  const mb = settings.maxStorageMb || 51200;
  const sizeLabel = mb >= 1024 ? `${(mb / 1024).toFixed(mb % 1024 === 0 ? 0 : 1)} ГБ` : `${mb} МБ`;
  if (settings.retentionMode === 'storage') return sizeLabel;
  if (settings.retentionMode === 'both') return `${timeLabel} · ${sizeLabel}`;
  return timeLabel;
}

function formatBytesShort(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} ГБ`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}

export const LiveMonitorView: React.FC<LiveMonitorViewProps> = ({
  cameras,
  screens,
  activeScreenId,
  settings,
  archiveStats,
  isMonitorFullscreen = false,
  onToggleMonitorFullscreen,
  onSelectScreen,
  onUpdateScreens,
  onUpdateCamera,
  onCamerasUpdated,
  onPtzCommand,
  onCaptureSnapshot,
  onMotionDetected,
  onSaveSettings,
  onToggleAllRecording,
  onExportClip,
  onOpenScanner,
  onOpenManualAdd,
  onNotify,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedSlotIdx, setSelectedSlotIdx] = useState<number>(0);
  const [soloCameraId, setSoloCameraId] = useState<string | null>(null);
  const [showOsd, setShowOsd] = useState(true);
  const [showMotionZones, setShowMotionZones] = useState(false);
  const [videoFitMode, setVideoFitMode] = useState<VideoFitMode>('auto16x9');
  // Default to 'adaptive' (Sub in multi-camera grids to prevent 8-ch DVR overload, instant Main HD in Solo / 1x1)
  const [gridQualityMode, setGridQualityMode] = useState<'adaptive' | 'main' | 'sub'>(() => {
    try {
      const saved = window.localStorage.getItem('vektor_grid_quality_mode_v2');
      if (saved === 'main' || saved === 'sub' || saved === 'adaptive') return saved;
    } catch {
      // ignore
    }
    return 'adaptive';
  });
  const [cellQualityOverrides, setCellQualityOverrides] = useState<Record<string, StreamQuality>>({});
  const [dualScreenMode, setDualScreenMode] = useState(false);
  const [talkbackCameraId, setTalkbackCameraId] = useState<string | null>(null);
  const [dragCameraId, setDragCameraId] = useState<string | null>(null);
  const [newPresetName, setNewPresetName] = useState('');
  const [fsOverlayVisible, setFsOverlayVisible] = useState(true);
  const [logModalOpen, setLogModalOpen] = useState(false);
  const [logErrorCount, setLogErrorCount] = useState(0);
  const [recMenuOpen, setRecMenuOpen] = useState(false);
  const [exportingCamId, setExportingCamId] = useState<string | null>(null);
  const [diagOpen, setDiagOpen] = useState(false);
  const [diagLoading, setDiagLoading] = useState(false);
  const [diagApplying, setDiagApplying] = useState(false);
  const [diagTargetCamera, setDiagTargetCamera] = useState<Camera | null>(null);
  const [diagReport, setDiagReport] = useState<DeviceDiagnosticReport | null>(null);
  const [diagError, setDiagError] = useState<string | null>(null);
  const [dvrActionBusy, setDvrActionBusy] = useState<'substreams' | 'encryption' | null>(null);
  const [dvrActionResult, setDvrActionResult] = useState<{
    ok: boolean;
    message: string;
    manualSteps?: string[];
  } | null>(null);
  const [credPanelOpen, setCredPanelOpen] = useState(false);
  const [credIp, setCredIp] = useState('');
  const [credUsername, setCredUsername] = useState('admin');
  const [credPassword, setCredPassword] = useState('');
  const [credShowPassword, setCredShowPassword] = useState(false);
  const [credBusy, setCredBusy] = useState(false);
  const [healBusy, setHealBusy] = useState(false);
  const [credResult, setCredResult] = useState<{ ok: boolean; message: string } | null>(null);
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

  const feedRefs = useRef<Record<string, CameraFeedHandle | null>>({});
  const fsHideTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return nvrStreamClient.subscribeAggregateStats(setAggStats);
  }, []);

  useEffect(() => {
    let active = true;
    const syncLogErrorCount = async () => {
      try {
        const res = await fetch('/api/logs?limit=50');
        if (!res.ok) return;
        const json = (await res.json()) as { errorCount?: number };
        if (active && typeof json.errorCount === 'number') {
          setLogErrorCount(json.errorCount);
        }
      } catch {
        // silent
      }
    };
    void syncLogErrorCount();
    const timer = window.setInterval(() => void syncLogErrorCount(), 8000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [aggStats.errorCount, logModalOpen]);

  // Auto-hide floating fullscreen controls after 3s of mouse inactivity
  useEffect(() => {
    if (!isMonitorFullscreen) {
      if (fsHideTimerRef.current) window.clearTimeout(fsHideTimerRef.current);
      setFsOverlayVisible(true);
      return;
    }
    const showBar = () => {
      setFsOverlayVisible(true);
      if (fsHideTimerRef.current) window.clearTimeout(fsHideTimerRef.current);
      fsHideTimerRef.current = window.setTimeout(() => {
        setFsOverlayVisible(false);
      }, 3000);
    };
    showBar();
    window.addEventListener('mousemove', showBar);
    return () => {
      window.removeEventListener('mousemove', showBar);
      if (fsHideTimerRef.current) window.clearTimeout(fsHideTimerRef.current);
    };
  }, [isMonitorFullscreen]);

  const activeScreen = useMemo(
    () => screens.find((s) => s.id === activeScreenId) || screens[0],
    [screens, activeScreenId]
  );

  const secondaryScreen = useMemo(
    () => screens.find((s) => s.id !== activeScreen?.id) || null,
    [screens, activeScreen]
  );

  const cameraMap = useMemo(() => {
    const map = new Map<string, Camera>();
    for (const c of cameras) map.set(c.id, c);
    return map;
  }, [cameras]);

  const filteredCameras = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return cameras;
    return cameras.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.ip.includes(q) ||
        c.brandLabel.toLowerCase().includes(q) ||
        c.location.toLowerCase().includes(q)
    );
  }, [cameras, searchQuery]);

  const activeCameraId = soloCameraId || activeScreen?.slots[selectedSlotIdx] || cameras[0]?.id || null;
  const activeCamera = activeCameraId ? cameraMap.get(activeCameraId) || null : null;

  const handleCycleGridQualityMode = () => {
    const nextMode: 'adaptive' | 'main' | 'sub' =
      gridQualityMode === 'adaptive' ? 'main' : gridQualityMode === 'main' ? 'sub' : 'adaptive';
    setGridQualityMode(nextMode);
    setCellQualityOverrides({});
    try {
      window.localStorage.setItem('vektor_grid_quality_mode_v2', nextMode);
    } catch {
      // ignore
    }
    onNotify(
      nextMode === 'adaptive'
        ? 'Режим Hik-Connect (Авто SD→HD): в сетке лёгкий доп. поток, при двойном клике — Основной HD'
        : nextMode === 'main'
        ? 'Все камеры переключены на Основной поток (HD)'
        : 'Все камеры переключены на Дополнительный поток (SD)'
    );
  };

  const runCameraDiagnostic = async (target: Camera, openCredForm = false) => {
    setDiagTargetCamera(target);
    setDiagOpen(true);
    setDiagLoading(true);
    setDiagError(null);
    setDiagReport(null);
    setDvrActionResult(null);
    setCredResult(null);
    setCredIp(target.ip);
    setCredUsername(target.username || 'admin');
    setCredPassword('');
    setCredPanelOpen(openCredForm);
    try {
      const res = await fetch(`/api/cameras/${encodeURIComponent(target.id)}/diagnose`, {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      const report = data as DeviceDiagnosticReport;
      setDiagReport(report);
      const hasAuthIssue =
        Boolean(report.authLocked) ||
        report.openPorts.length === 0 ||
        report.steps.some((s) => s.id === 'isapi-info' && s.status === 'error');
      if (hasAuthIssue || openCredForm) {
        setCredPanelOpen(true);
      }
    } catch (err) {
      setDiagError(`Ошибка диагностики: ${String(err)}`);
    } finally {
      setDiagLoading(false);
    }
  };

  const handleUpdateDvrAccess = async () => {
    if (!diagTargetCamera || credBusy) return;
    setCredBusy(true);
    setCredResult(null);
    try {
      const res = await fetch(`/api/cameras/${encodeURIComponent(diagTargetCamera.id)}/dvr/update-access`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ip: credIp.trim(),
          username: credUsername.trim() || 'admin',
          password: credPassword,
          macAddress: diagReport?.detectedMac || diagTargetCamera.macAddress,
          verifyFirst: true,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setCredResult({
          ok: false,
          message: String(data?.error || 'Не удалось подтвердить логин/пароль на регистраторе'),
        });
        return;
      }

      setCredResult({
        ok: true,
        message: String(data.message || 'Реквизиты DVR обновлены для всех каналов'),
      });
      setCredPassword('');

      let nextTarget = diagTargetCamera;
      if (Array.isArray(data.cameras)) {
        onCamerasUpdated?.(data.cameras);
        const found = (data.cameras as Camera[]).find((c) => c.id === diagTargetCamera.id);
        if (found) {
          nextTarget = found;
          setDiagTargetCamera(found);
        }
      }
      nvrStreamClient.retryRtspAll();
      onNotify(String(data.message || 'Доступ к DVR обновлён — перезапускаем камеры'));
      // Immediately refresh diagnostic report with the newly verified credentials
      void runCameraDiagnostic(nextTarget, false);
    } catch (err) {
      setCredResult({ ok: false, message: `Ошибка обновления: ${String(err)}` });
    } finally {
      setCredBusy(false);
    }
  };

  const handleHealDvrIpByMac = async () => {
    if (!diagTargetCamera || healBusy) return;
    setHealBusy(true);
    setCredResult(null);
    try {
      const res = await fetch(`/api/cameras/${encodeURIComponent(diagTargetCamera.id)}/dvr/heal-ip`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          macAddress: diagReport?.detectedMac || diagTargetCamera.macAddress,
        }),
      });
      const data = await res.json();
      setCredResult({
        ok: Boolean(data?.ok),
        message: String(data?.message || data?.error || 'Проверка SADP завершена'),
      });
      if (data?.ip) {
        setCredIp(String(data.ip));
      }
      if (data?.ok && Array.isArray(data.cameras)) {
        onCamerasUpdated?.(data.cameras);
        const updated = (data.cameras as Camera[]).find((c) => c.id === diagTargetCamera.id);
        if (updated) {
          setDiagTargetCamera(updated);
          if (data.changed) {
            nvrStreamClient.retryRtspAll();
            onNotify(String(data.message));
            void runCameraDiagnostic(updated, false);
          }
        }
      }
    } catch (err) {
      setCredResult({ ok: false, message: `Ошибка SADP: ${String(err)}` });
    } finally {
      setHealBusy(false);
    }
  };

  const handleSwitchSubStreamsH264 = async () => {
    if (!diagTargetCamera || dvrActionBusy) return;
    setDvrActionBusy('substreams');
    setDvrActionResult(null);
    try {
      const res = await fetch(`/api/cameras/${encodeURIComponent(diagTargetCamera.id)}/dvr/substreams-h264`, {
        method: 'POST',
      });
      const data = await res.json();
      setDvrActionResult({
        ok: Boolean(data?.ok),
        message: String(data?.message || (data?.ok ? 'Доп. потоки переключены на H.264' : 'Не удалось изменить кодек')),
      });
      if (data?.ok) {
        nvrStreamClient.retryRtspAll();
        onNotify(String(data.message || 'Доп. потоки переведены на H.264 — перезапускаем RTSP'));
      }
    } catch (err) {
      setDvrActionResult({ ok: false, message: `Ошибка ISAPI: ${String(err)}` });
    } finally {
      setDvrActionBusy(null);
    }
  };

  const handleDisableStreamEncryption = async () => {
    if (!diagTargetCamera || dvrActionBusy) return;
    setDvrActionBusy('encryption');
    setDvrActionResult(null);
    try {
      const res = await fetch(`/api/cameras/${encodeURIComponent(diagTargetCamera.id)}/dvr/disable-encryption`, {
        method: 'POST',
      });
      const data = await res.json();
      setDvrActionResult({
        ok: Boolean(data?.disabled),
        message: String(data?.message || 'Проверьте настройки на DVR'),
        manualSteps: Array.isArray(data?.manualSteps) ? data.manualSteps : undefined,
      });
      if (data?.disabled) {
        nvrStreamClient.retryRtspAll();
        onNotify('Stream Encryption отключён на DVR — перезапускаем RTSP на всех каналах');
      }
    } catch (err) {
      setDvrActionResult({ ok: false, message: `Ошибка ISAPI: ${String(err)}` });
    } finally {
      setDvrActionBusy(null);
    }
  };

  const handleApplyDiagnosticRtsp = async () => {
    if (!diagTargetCamera || !diagReport || diagApplying) return;
    setDiagApplying(true);
    try {
      const res = await fetch(`/api/cameras/${encodeURIComponent(diagTargetCamera.id)}/apply-rtsp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          brandId: diagReport.detectedBrandId,
          streamTransport: diagReport.recommendedTransport,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      if (Array.isArray(data.cameras)) {
        onCamerasUpdated?.(data.cameras);
      }
      nvrStreamClient.retryRtspAll();
      setDiagOpen(false);
      onNotify(
        `Обновлены RTSP-настройки (${data.updatedCount || 1} кан. на ${diagTargetCamera.ip}) и перезапущены потоки`
      );
    } catch (err) {
      onNotify(`Не удалось применить настройки RTSP: ${String(err)}`);
    } finally {
      setDiagApplying(false);
    }
  };

  const updateActiveScreen = (updater: (scr: ScreenWorkspace) => ScreenWorkspace) => {
    const next = screens.map((s) => (s.id === activeScreen.id ? updater(s) : s));
    onUpdateScreens(next);
  };

  const handleSetLayout = (layout: GridLayoutId) => {
    setSoloCameraId(null);
    const count = getSlotCount(layout);
    updateActiveScreen((scr) => {
      const validIds = new Set(cameras.map((c) => c.id));
      const used = new Set<string>();
      const nextSlots: (string | null)[] = Array.from({ length: count }, (_, idx) => {
        const existing = idx < scr.slots.length ? scr.slots[idx] : null;
        if (existing && validIds.has(existing) && !used.has(existing)) {
          used.add(existing);
          return existing;
        }
        return null;
      });
      // Auto-fill newly added or deduplicated cells with unassigned cameras in order (Channel 1..N)
      for (let i = 0; i < nextSlots.length; i++) {
        if (nextSlots[i] === null) {
          const unused = cameras.find((c) => !used.has(c.id));
          if (unused) {
            used.add(unused.id);
            nextSlots[i] = unused.id;
          }
        }
      }
      return { ...scr, layout, slots: nextSlots };
    });
  };

  const handleStepLayout = (delta: -1 | 1) => {
    const curIdx = LAYOUT_STEPS.indexOf(activeScreen.layout);
    const nextIdx = Math.max(0, Math.min(LAYOUT_STEPS.length - 1, curIdx + delta));
    if (nextIdx !== curIdx) {
      handleSetLayout(LAYOUT_STEPS[nextIdx]);
    }
  };

  const handleAssignCameraToSlot = (screenId: string, slotIdx: number, camId: string | null) => {
    const next = screens.map((scr) => {
      if (scr.id !== screenId) return scr;
      const count = getSlotCount(scr.layout);
      const slots = Array.from({ length: count }, (_, i) => scr.slots[i] ?? null);
      if (camId) {
        const existingIdx = slots.indexOf(camId);
        if (existingIdx !== -1 && existingIdx !== slotIdx) {
          // Swap cleanly instead of duplicating the same camera in two cells
          slots[existingIdx] = slots[slotIdx];
        }
      }
      slots[slotIdx] = camId;
      return { ...scr, slots };
    });
    onUpdateScreens(next);
  };

  const handleAddScreen = () => {
    const idx = screens.length + 1;
    const newScreen: ScreenWorkspace = {
      id: `screen-${Date.now().toString(36)}`,
      name: `Экран ${idx}`,
      layout: '4',
      monitorIndex: idx - 1,
      slots: cameras.slice(0, 4).map((c) => c.id),
    };
    onUpdateScreens([...screens, newScreen]);
    onSelectScreen(newScreen.id);
    onNotify(`Создан ${newScreen.name} (сетка 4 камеры)`);
  };

  const handleDeleteScreen = (screenId: string) => {
    if (screens.length <= 1) return;
    const remaining = screens.filter((s) => s.id !== screenId);
    onUpdateScreens(remaining);
    if (activeScreenId === screenId) {
      onSelectScreen(remaining[0].id);
    }
    if (remaining.length < 2) setDualScreenMode(false);
  };

  const handleDetachToMonitor = async (screen: ScreenWorkspace) => {
    const desktop = (
      window as unknown as {
        vektorDesktop?: {
          isElectron: boolean;
          openMonitorWindow: (id: string, monitorIdx: number, title: string) => Promise<{ opened: boolean }>;
        };
      }
    ).vektorDesktop;

    if (desktop?.isElectron) {
      await desktop.openMonitorWindow(screen.id, screen.monitorIndex, `Vektor NVR — ${screen.name}`);
      onNotify(`Открыто окно на мониторе ${screen.monitorIndex + 1}: ${screen.name}`);
      return;
    }

    // In browser preview (iframe-safe, no window.open), toggle Dual-Screen split mode
    if (screens.length < 2) {
      handleAddScreen();
    }
    setDualScreenMode((prev) => !prev);
    onNotify(
      !dualScreenMode
        ? 'Включён двухэкранный режим в превью (в Windows .exe открывается на физическом мониторе 2)'
        : 'Возврат к одному экрану'
    );
  };

  const handleToggleAudio = (cam: Camera) => {
    const nextMuted = !cam.audioMuted;
    onUpdateCamera(cam.id, { audioMuted: nextMuted });
    nvrAudio.setCameraAudio(cam.id, !nextMuted, cam.audioVolume);
  };

  const handleVolumeChange = (cam: Camera, vol: number) => {
    onUpdateCamera(cam.id, { audioVolume: vol, audioMuted: vol === 0 });
    nvrAudio.setCameraAudio(cam.id, vol > 0, vol);
  };

  const handleToggleTalkback = (cam: Camera) => {
    const next = talkbackCameraId === cam.id ? null : cam.id;
    setTalkbackCameraId(next);
    nvrAudio.playTalkbackCue(Boolean(next));
    onNotify(next ? `Двусторонняя связь активна: ${cam.name}` : `Микрофон отключён: ${cam.name}`);
  };

  const handleTakeSnapshot = (cam: Camera, refKey: string) => {
    const handle = feedRefs.current[refKey];
    const dataUrl = handle?.captureSnapshot();
    if (!dataUrl) {
      onNotify('Не удалось захватить кадр с камеры');
      return;
    }
    onCaptureSnapshot(cam, dataUrl);
  };

  const handlePtzNudge = (dPan: number, dTilt: number, dZoom = 0) => {
    if (!activeCamera || !activeCamera.ptz.supported) return;
    const nextZoom = Math.max(1, Math.min(4, Number((activeCamera.ptz.zoom + dZoom).toFixed(2))));
    onPtzCommand(activeCamera.id, {
      pan: Math.max(-100, Math.min(100, activeCamera.ptz.pan + dPan)),
      tilt: Math.max(-100, Math.min(100, activeCamera.ptz.tilt + dTilt)),
      zoom: nextZoom,
      patrolling: false,
    });
  };

  const handleSavePreset = () => {
    if (!activeCamera || !newPresetName.trim()) return;
    const preset = {
      id: `p-${Date.now().toString(36)}`,
      name: newPresetName.trim().slice(0, 28),
      pan: activeCamera.ptz.pan,
      tilt: activeCamera.ptz.tilt,
      zoom: activeCamera.ptz.zoom,
    };
    onPtzCommand(activeCamera.id, {
      presets: [...activeCamera.ptz.presets, preset],
    });
    setNewPresetName('');
    onNotify(`Пресет PTZ «${preset.name}» сохранён`);
  };

  const renderGridForScreen = (screen: ScreenWorkspace, isPrimary: boolean) => {
    const slotCount = getSlotCount(screen.layout);
    const isSolo = isPrimary && soloCameraId !== null;
    const soloCam = isSolo && soloCameraId ? cameraMap.get(soloCameraId) || null : null;
    const slotsToRender = Array.from({ length: slotCount }, (_, i) => screen.slots[i] ?? null);

    const resolveCellQuality = (cam: Camera): StreamQuality => {
      if (screen.layout === '1') return 'main';
      if (cellQualityOverrides[cam.id]) return cellQualityOverrides[cam.id];
      if (gridQualityMode === 'adaptive') return 'sub';
      return gridQualityMode;
    };

    return (
      <div className="relative flex-1 min-h-0 flex flex-col">
        {/* Zero-Unmount Solo HD Overlay: opens Main HD immediately while keeping all grid streams warm underneath! */}
        {isSolo && soloCam && (
          <div
            onDoubleClick={() => setSoloCameraId(null)}
            className="group relative flex-1 min-h-0 bg-[#0D1118] border border-[#2563EB] ring-1 ring-[#2563EB]/60 rounded overflow-hidden select-none"
          >
            <CameraCanvasFeed
              ref={(el) => {
                feedRefs.current[`${screen.id}-solo-${soloCam.id}`] = el;
              }}
              camera={soloCam}
              showOsd={showOsd}
              showMotionZones={showMotionZones}
              compact={false}
              forceMainStream
              qualityOverride="main"
              videoFitMode={videoFitMode}
              onMotionDetected={onMotionDetected}
              onSwitchTransport={(id, transport) => {
                onUpdateCamera(id, { streamTransport: transport });
                onNotify(`Транспорт потока переключён: ${transport === 'isapi_http' ? 'HTTP ISAPI (порт 80)' : transport}`);
              }}
            />

            <div className="absolute top-8 right-2 flex items-center gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity duration-150 bg-[#080B10]/90 border border-[#1F2A3C] rounded px-1.5 py-1">
              {onExportClip && (
                <button
                  type="button"
                  disabled={exportingCamId === soloCam.id}
                  title={`Сохранить последние ${settings?.retentionMinutes || 5} мин в MP4`}
                  onClick={async (e) => {
                    e.stopPropagation();
                    setExportingCamId(soloCam.id);
                    try {
                      await onExportClip(soloCam, settings?.retentionMinutes || 5);
                    } finally {
                      setExportingCamId(null);
                    }
                  }}
                  className="inline-flex items-center gap-1 px-1.5 py-1 text-[11px] font-medium text-[#93C5FD] hover:text-white hover:bg-[#1E293B] rounded transition-colors disabled:opacity-50"
                >
                  {exportingCamId === soloCam.id ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Film className="w-3.5 h-3.5" />
                  )}
                  <span className="font-mono text-[10px]">MP4</span>
                </button>
              )}
              <button
                type="button"
                title="Сделать снимок PNG"
                onClick={(e) => {
                  e.stopPropagation();
                  handleTakeSnapshot(soloCam, `${screen.id}-solo-${soloCam.id}`);
                }}
                className="p-1 text-[#CBD5E1] hover:text-white hover:bg-[#1E293B] rounded transition-colors"
              >
                <CameraIcon className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                title="Вернуться в сетку (мгновенно)"
                onClick={(e) => {
                  e.stopPropagation();
                  setSoloCameraId(null);
                }}
                className="p-1 text-[#CBD5E1] hover:text-white hover:bg-[#1E293B] rounded transition-colors"
              >
                <Minimize2 className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Strict 1-RTSP-per-camera Multi-Camera Grid: unmounts while Solo Main HD is active so DVR never hits 2x RTSP limit */}
        {!isSolo && (
          <div
            className={`grid flex-1 min-h-0 ${
              isMonitorFullscreen ? 'gap-0.5' : 'gap-1.5'
            } ${getGridClasses(screen.layout)}`}
          >
          {slotsToRender.map((camId, slotIdx) => {
            const cam = camId ? cameraMap.get(camId) || null : null;
            const isSelected = isPrimary && !isSolo && selectedSlotIdx === slotIdx;
            const spanClass = getSlotSpanClass(screen.layout, slotIdx);
            const refKey = `${screen.id}-${slotIdx}-${camId || 'empty'}`;
            const effectiveCellQuality = cam ? resolveCellQuality(cam) : 'sub';

            return (
              <div
                key={`${screen.id}-slot-${slotIdx}`}
                onClick={() => {
                  if (isPrimary) setSelectedSlotIdx(slotIdx);
                }}
                onDoubleClick={() => {
                  if (!cam || !isPrimary) return;
                  setSoloCameraId((prev) => (prev === cam.id ? null : cam.id));
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'copy';
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  const droppedId = e.dataTransfer.getData('text/plain') || dragCameraId;
                  if (droppedId && cameraMap.has(droppedId)) {
                    handleAssignCameraToSlot(screen.id, slotIdx, droppedId);
                    setDragCameraId(null);
                    if (isPrimary) setSelectedSlotIdx(slotIdx);
                  }
                }}
                className={`group relative min-h-0 bg-[#0D1118] border rounded overflow-hidden select-none transition-colors ${spanClass} ${
                  isSelected ? 'border-[#2563EB] ring-1 ring-[#2563EB]/60' : 'border-[#1E2736] hover:border-[#314059]'
                }`}
              >
                {cam ? (
                  <>
                    <CameraCanvasFeed
                      ref={(el) => {
                        feedRefs.current[refKey] = el;
                      }}
                      camera={cam}
                      showOsd={showOsd}
                      showMotionZones={showMotionZones}
                      compact={slotCount >= 9}
                      forceMainStream={screen.layout === '1'}
                      qualityOverride={effectiveCellQuality}
                      videoFitMode={videoFitMode}
                      onMotionDetected={onMotionDetected}
                      onSwitchTransport={(id, transport) => {
                        onUpdateCamera(id, { streamTransport: transport });
                        onNotify(`Транспорт потока переключён: ${transport === 'isapi_http' ? 'HTTP ISAPI (порт 80)' : transport}`);
                      }}
                    />

                    {/* Per-cell interactive toolbar revealed cleanly on hover/focus */}
                    <div className="absolute top-8 right-2 flex items-center gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity duration-150 bg-[#080B10]/90 border border-[#1F2A3C] rounded px-1.5 py-1">
                      {onExportClip && (
                        <button
                          type="button"
                          disabled={exportingCamId === cam.id}
                          title={`Сохранить последние ${settings?.retentionMinutes || 5} мин в MP4`}
                          onClick={async (e) => {
                            e.stopPropagation();
                            setExportingCamId(cam.id);
                            try {
                              await onExportClip(cam, settings?.retentionMinutes || 5);
                            } finally {
                              setExportingCamId(null);
                            }
                          }}
                          className="p-1 text-[#93C5FD] hover:text-white hover:bg-[#1E293B] rounded transition-colors disabled:opacity-50"
                        >
                          {exportingCamId === cam.id ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Film className="w-3.5 h-3.5" />
                          )}
                        </button>
                      )}

                      <button
                        type="button"
                        title="Сделать снимок PNG"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleTakeSnapshot(cam, refKey);
                        }}
                        className="p-1 text-[#CBD5E1] hover:text-white hover:bg-[#1E293B] rounded transition-colors"
                      >
                        <CameraIcon className="w-3.5 h-3.5" />
                      </button>

                      {cam.audioEnabled && (
                        <button
                          type="button"
                          title={cam.audioMuted ? 'Включить звук' : 'Отключить звук'}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleToggleAudio(cam);
                          }}
                          className={`p-1 rounded transition-colors ${
                            !cam.audioMuted
                              ? 'text-[#60A5FA] bg-[#1E3A8A]/40'
                              : 'text-[#CBD5E1] hover:text-white hover:bg-[#1E293B]'
                          }`}
                        >
                          {cam.audioMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                        </button>
                      )}

                      {cam.talkbackSupported && (
                        <button
                          type="button"
                          title="Двусторонняя голосовая связь"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleToggleTalkback(cam);
                          }}
                          className={`p-1 rounded transition-colors ${
                            talkbackCameraId === cam.id
                              ? 'text-[#F59E0B] bg-[#78350F]/40'
                              : 'text-[#CBD5E1] hover:text-white hover:bg-[#1E293B]'
                          }`}
                        >
                          {talkbackCameraId === cam.id ? <Mic className="w-3.5 h-3.5" /> : <MicOff className="w-3.5 h-3.5" />}
                        </button>
                      )}

                      <button
                        type="button"
                        title={cam.isRecording ? 'Остановить запись' : 'Начать запись'}
                        onClick={(e) => {
                          e.stopPropagation();
                          const nextRec = !cam.isRecording;
                          onUpdateCamera(cam.id, {
                            isRecording: nextRec,
                            recordingMode: nextRec && cam.recordingMode === 'off' ? 'continuous' : cam.recordingMode,
                          });
                        }}
                        className={`p-1 rounded transition-colors ${
                          cam.isRecording ? 'text-[#EF4444]' : 'text-[#94A3B8] hover:text-white'
                        }`}
                      >
                        <Circle className="w-3.5 h-3.5 fill-current" />
                      </button>

                      <button
                        type="button"
                        title="Ночной ИК-режим"
                        onClick={(e) => {
                          e.stopPropagation();
                          onUpdateCamera(cam.id, { irNightMode: !cam.irNightMode });
                        }}
                        className={`p-1 rounded transition-colors ${
                          cam.irNightMode ? 'text-[#60A5FA]' : 'text-[#CBD5E1] hover:text-white'
                        }`}
                      >
                        <Moon className="w-3.5 h-3.5" />
                      </button>

                      <button
                        type="button"
                        title="Переключить Основной (HD) / Доп. поток (SD) для этой камеры"
                        onClick={(e) => {
                          e.stopPropagation();
                          const nextQ: StreamQuality = effectiveCellQuality === 'main' ? 'sub' : 'main';
                          setCellQualityOverrides((prev) => ({ ...prev, [cam.id]: nextQ }));
                        }}
                        className="px-1.5 py-0.5 text-[10px] font-mono font-semibold text-[#CBD5E1] hover:text-white hover:bg-[#1E293B] rounded"
                      >
                        {effectiveCellQuality === 'main' ? 'HD' : 'SD'}
                      </button>

                      {isPrimary && (
                        <button
                          type="button"
                          title="Раскрыть в HD на весь экран"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSoloCameraId(cam.id);
                          }}
                          className="p-1 text-[#CBD5E1] hover:text-white hover:bg-[#1E293B] rounded transition-colors"
                        >
                          <Maximize2 className="w-3.5 h-3.5" />
                        </button>
                      )}

                      <button
                        type="button"
                        title="Очистить ячейку"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleAssignCameraToSlot(screen.id, slotIdx, null);
                        }}
                        className="p-1 text-[#94A3B8] hover:text-[#EF4444] hover:bg-[#1E293B] rounded transition-colors"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </>
                ) : (
                  <div className="w-full h-full flex flex-col items-center justify-center p-3 text-center">
                    <span className="text-xs font-mono text-[#475569] tabular-nums">Канал {slotIdx + 1}</span>
                    <p className="text-[11px] text-[#64748B] mt-1">Перетащите камеру из списка слева</p>
                    {cameras.length > 0 && (
                      <select
                        aria-label={`Выбрать камеру для ячейки ${slotIdx + 1}`}
                        value=""
                        onChange={(e) => {
                          if (e.target.value) handleAssignCameraToSlot(screen.id, slotIdx, e.target.value);
                        }}
                        className="mt-2 bg-[#11161F] border border-[#222C3D] text-[#CBD5E1] text-xs rounded px-2 py-1 focus:outline-none focus:border-[#2563EB]"
                      >
                        <option value="">Назначить камеру…</option>
                        {cameras.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name} ({c.ip})
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                )}
              </div>
            );
          })}
          </div>
        )}
      </div>
    );
  };

  const anyRecording = cameras.some((c) => c.isRecording);

  return (
    <div className="relative flex flex-1 min-h-0 overflow-hidden bg-[#080B10]">
      {/* Left Sidebar (264px) — hidden in Monitor Fullscreen */}
      {!isMonitorFullscreen && (
        <aside className="w-[264px] shrink-0 bg-[#0F141D] border-r border-[#1F2A3C] flex flex-col min-h-0">
        {/* Multi-screen workspace selector */}
        <div className="p-3 border-b border-[#222C3D]">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-semibold text-[#94A3B8]">Экраны и мониторы</span>
            <button
              type="button"
              onClick={handleAddScreen}
              title="Добавить новый экран"
              className="inline-flex items-center gap-1 text-xs font-medium text-[#60A5FA] hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              Новый экран
            </button>
          </div>
          <div className="space-y-1">
            {screens.map((scr) => {
              const isCurrent = scr.id === activeScreen.id;
              return (
                <div
                  key={scr.id}
                  className={`flex items-center justify-between gap-1 px-2.5 py-1.5 rounded text-xs transition-colors ${
                    isCurrent
                      ? 'bg-[#171E2B] text-white border border-[#2563EB]/60'
                      : 'text-[#94A3B8] hover:bg-[#151C27] hover:text-[#E2E8F0] border border-transparent'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      onSelectScreen(scr.id);
                      setSoloCameraId(null);
                    }}
                    className="flex items-center gap-2 min-w-0 flex-1 text-left"
                  >
                    <Monitor className="w-3.5 h-3.5 shrink-0 text-[#60A5FA]" />
                    <span className="truncate font-medium">{scr.name}</span>
                  </button>
                  <span className="font-mono text-[11px] tabular-nums text-[#64748B] shrink-0">
                    {scr.layout}
                  </span>
                  {screens.length > 1 && (
                    <button
                      type="button"
                      title="Удалить экран"
                      onClick={() => handleDeleteScreen(scr.id)}
                      className="p-0.5 text-[#64748B] hover:text-[#EF4444] shrink-0"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Camera Tree */}
        <div className="p-3 border-b border-[#222C3D]">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-semibold text-[#94A3B8]">
              Камеры · <span className="font-mono tabular-nums text-[#E2E8F0]">{cameras.length}</span>
            </span>
            <button
              type="button"
              onClick={onOpenScanner}
              className="text-xs text-[#60A5FA] hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Добавить
            </button>
          </div>
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Фильтр по имени, IP, бренду…"
              className="w-full bg-[#0A0D12] border border-[#222C3D] rounded pl-8 pr-2.5 py-1.5 text-xs text-[#E2E8F0] placeholder:text-[#64748B] focus:outline-none focus:border-[#2563EB]"
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {filteredCameras.length === 0 ? (
            <div className="p-4 text-center">
              <p className="text-xs text-[#94A3B8]">Камеры не найдены</p>
              <button
                type="button"
                onClick={onOpenScanner}
                className="mt-2 px-3 py-1.5 text-xs font-medium bg-[#2563EB] text-white rounded hover:bg-[#1D4ED8]"
              >
                Сканировать сеть
              </button>
            </div>
          ) : (
            filteredCameras.map((cam) => {
              const isSelectedCam = activeCamera?.id === cam.id;
              return (
                <div
                  key={cam.id}
                  draggable
                  onDragStart={(e) => {
                    setDragCameraId(cam.id);
                    e.dataTransfer.setData('text/plain', cam.id);
                  }}
                  onClick={() => {
                    const existingIdx = activeScreen.slots.indexOf(cam.id);
                    if (existingIdx >= 0) {
                      setSelectedSlotIdx(existingIdx);
                      setSoloCameraId(null);
                    } else {
                      handleAssignCameraToSlot(activeScreen.id, selectedSlotIdx, cam.id);
                    }
                  }}
                  onDoubleClick={() => setSoloCameraId(cam.id)}
                  className={`px-2.5 py-2 rounded cursor-pointer transition-colors border ${
                    isSelectedCam
                      ? 'bg-[#171E2B] border-[#2563EB]/60'
                      : 'bg-transparent border-transparent hover:bg-[#151C27]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#F1F5F9] truncate">{cam.name}</span>
                    {cam.connectionType === 'Wi-Fi' ? (
                      <Wifi className="w-3 h-3 text-[#64748B] shrink-0" />
                    ) : (
                      <Network className="w-3 h-3 text-[#64748B] shrink-0" />
                    )}
                  </div>
                  <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[#94A3B8] truncate">
                    <span className="font-mono tabular-nums">{cam.ip}</span>
                    <span aria-hidden="true">·</span>
                    <span className="truncate">
                      {cam.deviceKind === 'dvr' && cam.channelNumber ? `DVR Кан. ${cam.channelNumber}` : cam.brandLabel}
                    </span>
                    {cam.isRecording && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono text-[#EF4444]">REC</span>
                      </>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Active Camera PTZ & Audio Control Dock */}
        {activeCamera && (
          <div className="p-3 border-t border-[#222C3D] bg-[#0D121A] shrink-0">
            <div className="flex items-center justify-between mb-2">
              <div className="min-w-0">
                <p className="text-xs font-semibold text-white truncate">{activeCamera.name}</p>
                <p className="text-[11px] font-mono tabular-nums text-[#64748B]">
                  {activeCamera.ptz.supported
                    ? `${activeCamera.deviceKind === 'dvr' ? 'Цифровой ePTZ' : 'PTZ'} · Z ${activeCamera.ptz.zoom.toFixed(1)}x`
                    : 'Фиксированный объектив'}
                </p>
              </div>
              {activeCamera.ptz.supported && (
                <button
                  type="button"
                  onClick={() =>
                    onPtzCommand(activeCamera.id, { patrolling: !activeCamera.ptz.patrolling })
                  }
                  className={`px-2 py-1 text-[11px] font-medium rounded border transition-colors whitespace-nowrap shrink-0 ${
                    activeCamera.ptz.patrolling
                      ? 'bg-[#2563EB] text-white border-[#2563EB]'
                      : 'bg-[#171E2B] text-[#CBD5E1] border-[#263246] hover:text-white'
                  }`}
                >
                  {activeCamera.ptz.patrolling ? 'Патруль вкл' : 'Патруль'}
                </button>
              )}
            </div>

            {activeCamera.ptz.supported ? (
              <>
                <div className="flex items-center justify-between gap-2">
                  {/* 4-way PTZ D-Pad + Home */}
                  <div className="grid grid-cols-3 gap-1 w-[108px]">
                    <div />
                    <button
                      type="button"
                      title="Наклон вверх"
                      onClick={() => handlePtzNudge(0, 18)}
                      className="h-8 flex items-center justify-center bg-[#171E2B] hover:bg-[#222E42] border border-[#263246] rounded text-[#E2E8F0]"
                    >
                      <ChevronUp className="w-4 h-4" />
                    </button>
                    <div />
                    <button
                      type="button"
                      title="Поворот влево"
                      onClick={() => handlePtzNudge(-22, 0)}
                      className="h-8 flex items-center justify-center bg-[#171E2B] hover:bg-[#222E42] border border-[#263246] rounded text-[#E2E8F0]"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      title="Исходная позиция"
                      onClick={() =>
                        onPtzCommand(activeCamera.id, { pan: 0, tilt: 0, zoom: 1, patrolling: false })
                      }
                      className="h-8 flex items-center justify-center bg-[#171E2B] hover:bg-[#222E42] border border-[#263246] rounded text-[#60A5FA]"
                    >
                      <Home className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      title="Поворот вправо"
                      onClick={() => handlePtzNudge(22, 0)}
                      className="h-8 flex items-center justify-center bg-[#171E2B] hover:bg-[#222E42] border border-[#263246] rounded text-[#E2E8F0]"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                    <div />
                    <button
                      type="button"
                      title="Наклон вниз"
                      onClick={() => handlePtzNudge(0, -18)}
                      className="h-8 flex items-center justify-center bg-[#171E2B] hover:bg-[#222E42] border border-[#263246] rounded text-[#E2E8F0]"
                    >
                      <ChevronDown className="w-4 h-4" />
                    </button>
                    <div />
                  </div>

                  {/* Optical/Digital Zoom + Presets */}
                  <div className="flex-1 flex flex-col gap-1.5">
                    <div className="grid grid-cols-2 gap-1">
                      <button
                        type="button"
                        onClick={() => handlePtzNudge(0, 0, 0.35)}
                        className="h-8 flex items-center justify-center gap-1 bg-[#171E2B] hover:bg-[#222E42] border border-[#263246] rounded text-xs text-[#E2E8F0]"
                      >
                        <ZoomIn className="w-3.5 h-3.5" />
                        Зум +
                      </button>
                      <button
                        type="button"
                        onClick={() => handlePtzNudge(0, 0, -0.35)}
                        className="h-8 flex items-center justify-center gap-1 bg-[#171E2B] hover:bg-[#222E42] border border-[#263246] rounded text-xs text-[#E2E8F0]"
                      >
                        <ZoomOut className="w-3.5 h-3.5" />
                        Зум −
                      </button>
                    </div>

                    {/* Presets list */}
                    <div className="flex flex-wrap gap-1 max-h-14 overflow-y-auto">
                      {activeCamera.ptz.presets.map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() =>
                            onPtzCommand(activeCamera.id, {
                              pan: preset.pan,
                              tilt: preset.tilt,
                              zoom: preset.zoom,
                              patrolling: false,
                            })
                          }
                          className="px-2 py-1 text-[11px] bg-[#141B26] hover:bg-[#1E2A3D] border border-[#232F42] rounded text-[#CBD5E1] truncate max-w-full"
                        >
                          {preset.name}
                        </button>
                      ))}
                    </div>

                    <div className="flex items-center gap-1">
                      <input
                        type="text"
                        value={newPresetName}
                        onChange={(e) => setNewPresetName(e.target.value)}
                        placeholder="Новый пресет…"
                        className="flex-1 min-w-0 bg-[#0A0D12] border border-[#222C3D] rounded px-2 py-1 text-[11px] text-white placeholder:text-[#64748B] focus:outline-none focus:border-[#2563EB]"
                      />
                      <button
                        type="button"
                        onClick={handleSavePreset}
                        title="Сохранить пресет"
                        className="px-2 py-1 bg-[#171E2B] hover:bg-[#2563EB] border border-[#263246] rounded text-[11px] text-white shrink-0"
                      >
                        <Crosshair className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                </div>
              </>
            ) : (
              <p className="text-[11px] text-[#64748B]">
                Выберите камеру с поддержкой PTZ / ePTZ для цифрового приближения и панорамирования.
              </p>
            )}

            {/* Audio volume slider for selected camera */}
            {activeCamera.audioEnabled && (
              <div className="mt-2.5 pt-2 border-t border-[#1E2736] flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleToggleAudio(activeCamera)}
                  className="text-[#94A3B8] hover:text-white shrink-0"
                >
                  {activeCamera.audioMuted ? (
                    <VolumeX className="w-3.5 h-3.5" />
                  ) : (
                    <Volume2 className="w-3.5 h-3.5 text-[#60A5FA]" />
                  )}
                </button>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={activeCamera.audioMuted ? 0 : activeCamera.audioVolume}
                  onChange={(e) => handleVolumeChange(activeCamera, Number(e.target.value))}
                  aria-label="Громкость камеры"
                  className="flex-1 h-1.5 cursor-pointer"
                />
                <span className="font-mono text-[11px] tabular-nums text-[#94A3B8] w-7 text-right">
                  {activeCamera.audioMuted ? '0%' : `${activeCamera.audioVolume}%`}
                </span>
              </div>
            )}

            {/* Stream transport mode selector (Auto / RTSP TCP / RTSP UDP / HTTP ISAPI :80) */}
            <div className="mt-2.5 pt-2 border-t border-[#1E2736] space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-[#94A3B8]">Транспорт видео</span>
                {activeCamera.deviceKind === 'dvr' && activeCamera.parentDeviceIp && (
                  <button
                    type="button"
                    onClick={() => {
                      const mode: StreamTransportMode = activeCamera.streamTransport || 'auto';
                      cameras
                        .filter((c) => c.parentDeviceIp === activeCamera.parentDeviceIp)
                        .forEach((c) => onUpdateCamera(c.id, { streamTransport: mode }));
                      onNotify(`Режим «${mode}» применён ко всем каналам DVR (${activeCamera.parentDeviceIp})`);
                    }}
                    className="text-[10px] text-[#60A5FA] hover:text-white transition-colors"
                  >
                    Ко всем кан. DVR
                  </button>
                )}
              </div>
              <select
                value={activeCamera.streamTransport || 'auto'}
                onChange={(e) => {
                  const nextMode = e.target.value as StreamTransportMode;
                  onUpdateCamera(activeCamera.id, { streamTransport: nextMode });
                }}
                className="w-full bg-[#0A0D12] border border-[#222C3D] rounded px-2 py-1 text-[11px] text-[#E2E8F0] focus:outline-none focus:border-[#2563EB]"
              >
                <option value="auto">Авто (Прямой RTSP :554)</option>
                <option value="rtsp_tcp">RTSP TCP (порт {activeCamera.port})</option>
                <option value="rtsp_udp">RTSP UDP (порт {activeCamera.port})</option>
                <option value="isapi_http">HTTP ISAPI :{activeCamera.httpPort || 80} (ручной резерв)</option>
              </select>
            </div>
          </div>
        )}
        </aside>
      )}

      {/* Main Live Grid Viewport */}
      <main className="relative flex-1 flex flex-col min-w-0 min-h-0">
        {/* Auto-hiding Floating Control Bar in Monitor Fullscreen */}
        {isMonitorFullscreen && (
          <div
            className={`fixed top-3 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[#0D121A]/90 backdrop-blur-md border border-[#263246] shadow-2xl transition-opacity duration-200 ${
              fsOverlayVisible ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
            }`}
          >
            <div className="flex items-center gap-0.5 p-0.5 bg-[#0A0D12] border border-[#222C3D] rounded">
              {LAYOUT_STEPS.map((layout) => {
                const isActive = !soloCameraId && activeScreen.layout === layout;
                return (
                  <button
                    key={layout}
                    type="button"
                    onClick={() => handleSetLayout(layout)}
                    className={`px-2 py-0.5 text-[11px] font-mono tabular-nums rounded transition-colors ${
                      isActive
                        ? 'bg-[#2563EB] text-white font-semibold'
                        : 'text-[#94A3B8] hover:text-white hover:bg-[#171E2B]'
                    }`}
                  >
                    {layout}
                  </button>
                );
              })}
            </div>

            {soloCameraId && (
              <button
                type="button"
                onClick={() => setSoloCameraId(null)}
                className="px-2 py-1 text-[11px] font-medium bg-[#1E3A8A]/50 border border-[#2563EB]/60 text-[#93C5FD] hover:text-white rounded whitespace-nowrap"
              >
                Сетка ({activeScreen.layout})
              </button>
            )}

            <button
              type="button"
              onClick={() => setShowOsd((v) => !v)}
              className={`px-2 py-1 text-[11px] font-medium rounded border transition-colors ${
                showOsd
                  ? 'bg-[#171E2B] border-[#334155] text-white'
                  : 'bg-transparent border-[#222C3D] text-[#94A3B8] hover:text-white'
              }`}
            >
              OSD
            </button>

            <button
              type="button"
              title="Режим пропорций кадра (16:9 для 960×1080 1080p Lite / Вписать / Обрезать)"
              onClick={() =>
                setVideoFitMode((m) => (m === 'auto16x9' ? 'contain' : m === 'contain' ? 'cover' : 'auto16x9'))
              }
              className="px-2 py-1 text-[11px] font-medium rounded border bg-[#171E2B] border-[#334155] text-[#CBD5E1] hover:text-white whitespace-nowrap"
            >
              {videoFitMode === 'auto16x9' ? '16:9' : videoFitMode === 'contain' ? 'Вписать' : 'Обрезать'}
            </button>

            <div className="flex items-center gap-1.5 px-2 py-1 rounded bg-[#0A0D12] border border-[#1E2736] text-[11px] font-mono tabular-nums text-[#CBD5E1] whitespace-nowrap">
              <Activity className="w-3 h-3 text-[#4ADE80]" />
              <span>{formatBitrate(aggStats.totalBitrateKbps) || '0 Кбит/с'}</span>
              {aggStats.avgFps > 0 && <span className="text-[#4ADE80]">· {aggStats.avgFps} fps</span>}
              <span className="text-[#94A3B8]">
                · {aggStats.liveCount}/{aggStats.totalSubscribed}
              </span>
            </div>

            <button
              type="button"
              onClick={() => onToggleMonitorFullscreen?.(false)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-semibold bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded whitespace-nowrap"
            >
              <Minimize2 className="w-3.5 h-3.5" />
              Выйти (Esc)
            </button>
          </div>
        )}

        {/* Regular Grid & Screen Control Toolbar (hidden in Fullscreen) */}
        {!isMonitorFullscreen && (
          <div className="relative h-12 shrink-0 bg-[#0F141D] border-b border-[#1F2A3C] px-4 flex items-center justify-between gap-3">
            {/* Left: Flexible grid selector + step +/- */}
            <div className="flex items-center gap-2 shrink-0">
              <span className="text-xs text-[#8B9BB4] flex items-center gap-1.5 whitespace-nowrap shrink-0">
                <Grid2x2 className="w-3.5 h-3.5" />
                Сетка:
              </span>
              <div className="flex items-center gap-0.5 p-0.5 bg-[#080B10] border border-[#1F2A3C] rounded-md">
                {LAYOUT_STEPS.map((layout) => {
                  const isActive = !soloCameraId && activeScreen.layout === layout;
                  return (
                    <button
                      key={layout}
                      type="button"
                      onClick={() => handleSetLayout(layout)}
                      className={`px-2 py-1 text-xs font-mono tabular-nums rounded transition-colors whitespace-nowrap shrink-0 ${
                        isActive
                          ? 'bg-[#2563EB] text-white font-semibold'
                          : 'text-[#8B9BB4] hover:text-white hover:bg-[#151C28]'
                      }`}
                    >
                      {layout}
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  title="Уменьшить число камер в сетке"
                  onClick={() => handleStepLayout(-1)}
                  className="p-1.5 bg-[#151C28] hover:bg-[#1F2A3C] border border-[#243247] rounded text-[#CBD5E1] hover:text-white"
                >
                  <Minus className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  title="Нарастить число камер в сетке"
                  onClick={() => handleStepLayout(1)}
                  className="p-1.5 bg-[#151C28] hover:bg-[#1F2A3C] border border-[#243247] rounded text-[#CBD5E1] hover:text-white"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </div>

              {soloCameraId && (
                <button
                  type="button"
                  onClick={() => setSoloCameraId(null)}
                  className="ml-1 px-2.5 py-1 text-xs font-medium bg-[#1E3A8A]/40 border border-[#2563EB]/60 text-[#93C5FD] hover:text-white rounded whitespace-nowrap shrink-0"
                >
                  Сетка ({activeScreen.layout})
                </button>
              )}
            </div>

            {/* Right: Cyclic REC Control, Live Telemetry, Quality, Diagnostics, Log, Fullscreen */}
            <div className="flex items-center gap-2 shrink-0 overflow-x-auto">
              {/* Cyclic Recording Master Switch + Quick Ring-Buffer Policy Selector */}
              {cameras.length > 0 && (
                <div className="flex items-center rounded border border-[#243247] bg-[#080B10] shrink-0">
                  <button
                    type="button"
                    title={anyRecording ? 'Остановить циклическую запись по всем камерам' : 'Запустить циклическую запись MP4 по всем камерам'}
                    onClick={() => onToggleAllRecording?.(!anyRecording)}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 rounded-l ${
                      anyRecording
                        ? 'bg-[#7F1D1D]/60 text-[#FECACA] hover:bg-[#991B1B]/70'
                        : 'text-[#8B9BB4] hover:text-white hover:bg-[#151C28]'
                    }`}
                  >
                    <Circle className={`w-2.5 h-2.5 ${anyRecording ? 'fill-[#EF4444] text-[#EF4444]' : 'text-[#64748B]'}`} />
                    {anyRecording ? 'REC' : 'Запись'}
                  </button>
                  <button
                    type="button"
                    title="Настроить глубину кольцевого буфера (по времени или по объёму диска)"
                    onClick={() => setRecMenuOpen((v) => !v)}
                    className="inline-flex items-center gap-1 px-2 py-1.5 text-[11px] font-mono tabular-nums text-[#CBD5E1] hover:text-white hover:bg-[#151C28] border-l border-[#243247] rounded-r whitespace-nowrap shrink-0"
                  >
                    {settings?.retentionMode === 'storage' ? (
                      <HardDrive className="w-3 h-3 text-[#60A5FA]" />
                    ) : (
                      <Clock className="w-3 h-3 text-[#60A5FA]" />
                    )}
                    <span>{formatRetentionShort(settings)}</span>
                  </button>
                </div>
              )}

              {aggStats.totalSubscribed > 0 && (
                <div
                  title="Суммарная скорость приёма видеопотоков в локальной сети"
                  className="hidden xl:inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-[#080B10] border border-[#1F2A3C] rounded text-[11px] font-mono tabular-nums text-[#CBD5E1] whitespace-nowrap shrink-0"
                >
                  <Activity className="w-3.5 h-3.5 text-[#4ADE80]" />
                  <span>{formatBitrate(aggStats.totalBitrateKbps) || '0 Кбит/с'}</span>
                  {aggStats.avgFps > 0 && (
                    <span className={aggStats.avgFps >= 15 ? 'text-[#4ADE80]' : 'text-[#FBBF24]'}>
                      · {aggStats.avgFps} fps
                    </span>
                  )}
                  <span className="text-[#64748B]">
                    · {aggStats.liveCount}/{aggStats.totalSubscribed}
                  </span>
                </div>
              )}

              {cameras.length > 0 && (
                <>
                  <button
                    type="button"
                    title={
                      gridQualityMode === 'adaptive'
                        ? 'Режим Hik-Connect: лёгкий доп. поток в сетке, Основной HD при двойном клике (нажмите для смены)'
                        : gridQualityMode === 'main'
                        ? 'Все камеры в Основном H.264 HD-потоке (нажмите для переключения на Все: SD)'
                        : 'Все камеры в Доп. SD-потоке (нажмите для режима Авто SD→HD)'
                    }
                    onClick={handleCycleGridQualityMode}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-mono font-semibold rounded border transition-colors whitespace-nowrap shrink-0 ${
                      gridQualityMode === 'main' || gridQualityMode === 'adaptive'
                        ? 'bg-[#1E3A8A]/40 border-[#2563EB] text-[#93C5FD] hover:text-white'
                        : 'bg-[#151C28] border-[#243247] text-[#CBD5E1] hover:text-white'
                    }`}
                  >
                    {gridQualityMode === 'adaptive'
                      ? 'Авто SD→HD'
                      : gridQualityMode === 'main'
                      ? 'Все: HD'
                      : 'Все: SD'}
                  </button>

                  <button
                    type="button"
                    title="Проверить ONVIF, ISAPI, RTSP-порт 554 и кодеки регистратора"
                    onClick={() => {
                      const target = activeCamera || cameras[0];
                      if (target) void runCameraDiagnostic(target);
                    }}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded border bg-[#151C28] border-[#243247] text-[#CBD5E1] hover:text-white hover:bg-[#1F2A3C] transition-colors whitespace-nowrap shrink-0"
                  >
                    <Wrench className="w-3.5 h-3.5 text-[#60A5FA]" />
                    Диагностика
                  </button>
                </>
              )}

              <button
                type="button"
                title="Открыть единый диагностический лог-файл (RTSP, FFmpeg и видеоплеер) — скачать или скопировать"
                onClick={() => setLogModalOpen(true)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded border transition-colors whitespace-nowrap shrink-0 ${
                  logErrorCount > 0
                    ? 'bg-[#2A1215] border-[#991B1B] text-[#FECACA] hover:bg-[#3B171B]'
                    : 'bg-[#171E2B] border-[#263246] text-[#CBD5E1] hover:text-white hover:bg-[#1F2A3C]'
                }`}
              >
                <FileText className={`w-3.5 h-3.5 ${logErrorCount > 0 ? 'text-[#F87171]' : 'text-[#94A3B8]'}`} />
                Лог
                {logErrorCount > 0 && (
                  <span className="font-mono text-[10px] font-bold text-[#FCA5A5]">{logErrorCount}</span>
                )}
              </button>

              <button
                type="button"
                title="Пропорции кадра в ячейках: 16:9 Авто (без обрезки для 960×1080) / Вписать / Обрезать"
                onClick={() =>
                  setVideoFitMode((m) => (m === 'auto16x9' ? 'contain' : m === 'contain' ? 'cover' : 'auto16x9'))
                }
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded border transition-colors whitespace-nowrap shrink-0 ${
                  videoFitMode === 'auto16x9'
                    ? 'bg-[#171E2B] border-[#334155] text-white'
                    : 'bg-[#171E2B] border-[#263246] text-[#CBD5E1] hover:text-white'
                }`}
              >
                {videoFitMode === 'auto16x9' ? '16:9 Авто' : videoFitMode === 'contain' ? 'Вписать' : 'Обрезать'}
              </button>

              <button
                type="button"
                onClick={() => setShowOsd((v) => !v)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded border transition-colors whitespace-nowrap shrink-0 ${
                  showOsd
                    ? 'bg-[#171E2B] border-[#334155] text-white'
                    : 'bg-transparent border-[#222C3D] text-[#94A3B8] hover:text-white'
                }`}
              >
                <Eye className="w-3.5 h-3.5" />
                OSD
              </button>

              <button
                type="button"
                onClick={() => setShowMotionZones((v) => !v)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded border transition-colors whitespace-nowrap shrink-0 ${
                  showMotionZones
                    ? 'bg-[#1E3A8A]/40 border-[#2563EB] text-[#93C5FD]'
                    : 'bg-transparent border-[#222C3D] text-[#94A3B8] hover:text-white'
                }`}
              >
                <Scan className="w-3.5 h-3.5" />
                Зоны
              </button>

              <button
                type="button"
                title="Развернуть видеостену на весь монитор (F11)"
                onClick={() => onToggleMonitorFullscreen?.(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded border bg-[#2563EB] hover:bg-[#1D4ED8] border-[#2563EB] text-white transition-colors whitespace-nowrap shrink-0"
              >
                <Maximize2 className="w-3.5 h-3.5" />
                На весь экран
              </button>

              <button
                type="button"
                onClick={() => handleDetachToMonitor(secondaryScreen || activeScreen)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded border transition-colors whitespace-nowrap shrink-0 ${
                  dualScreenMode
                    ? 'bg-[#1E3A8A]/50 border-[#2563EB] text-white'
                    : 'bg-[#151C28] border-[#243247] text-[#E2E8F0] hover:bg-[#1F2A3C]'
                }`}
              >
                <Columns2 className="w-3.5 h-3.5" />
                2-й монитор
              </button>
            </div>

            {/* Quick Cyclic Recording Policy Popover */}
            {recMenuOpen && settings && onSaveSettings && (
              <div className="absolute right-4 top-13 z-40 w-[330px] bg-[#0F141D] border border-[#263246] rounded-lg shadow-2xl p-3.5 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-white">Циклическая запись MP4</span>
                  <button
                    type="button"
                    onClick={() => setRecMenuOpen(false)}
                    className="text-[#8B9BB4] hover:text-white"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>

                {/* Retention mode tabs */}
                <div className="grid grid-cols-3 gap-1 p-0.5 bg-[#080B10] border border-[#1F2A3C] rounded">
                  {(
                    [
                      { id: 'time', label: 'По времени' },
                      { id: 'storage', label: 'По диску' },
                      { id: 'both', label: 'Оба' },
                    ] as Array<{ id: RetentionMode; label: string }>
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => {
                        void onSaveSettings({ retentionMode: m.id, cyclicOverwrite: true });
                        onNotify(`Режим хранения архива: ${m.label}`);
                      }}
                      className={`py-1 text-[11px] font-medium rounded transition-colors ${
                        settings.retentionMode === m.id
                          ? 'bg-[#2563EB] text-white'
                          : 'text-[#8B9BB4] hover:text-white'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>

                {(settings.retentionMode === 'time' || settings.retentionMode === 'both') && (
                  <div className="space-y-1.5">
                    <span className="text-[11px] text-[#8B9BB4]">Хранить последние:</span>
                    <div className="flex flex-wrap gap-1">
                      {[
                        { m: 5, label: '5 мин' },
                        { m: 15, label: '15 мин' },
                        { m: 30, label: '30 мин' },
                        { m: 60, label: '1 ч' },
                        { m: 360, label: '6 ч' },
                        { m: 1440, label: '24 ч' },
                      ].map((p) => (
                        <button
                          key={p.m}
                          type="button"
                          onClick={() => {
                            void onSaveSettings({ retentionMinutes: p.m, cyclicOverwrite: true });
                            onNotify(`Кольцевой архив настроен: хранить только последние ${p.label}`);
                          }}
                          className={`px-2 py-1 text-[11px] font-mono tabular-nums rounded border transition-colors ${
                            settings.retentionMinutes === p.m
                              ? 'bg-[#2563EB] border-[#3B82F6] text-white'
                              : 'bg-[#151C28] border-[#243247] text-[#CBD5E1] hover:text-white'
                          }`}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {(settings.retentionMode === 'storage' || settings.retentionMode === 'both') && (
                  <div className="space-y-1.5">
                    <span className="text-[11px] text-[#8B9BB4]">Лимит диска архива:</span>
                    <div className="flex flex-wrap gap-1">
                      {[
                        { mb: 250, label: '250 МБ' },
                        { mb: 1024, label: '1 ГБ' },
                        { mb: 5120, label: '5 ГБ' },
                        { mb: 51200, label: '50 ГБ' },
                        { mb: 256000, label: '250 ГБ' },
                      ].map((p) => (
                        <button
                          key={p.mb}
                          type="button"
                          onClick={() => {
                            void onSaveSettings({ maxStorageMb: p.mb, cyclicOverwrite: true });
                            onNotify(`Лимит хранилища архива: ${p.label}`);
                          }}
                          className={`px-2 py-1 text-[11px] font-mono tabular-nums rounded border transition-colors ${
                            settings.maxStorageMb === p.mb
                              ? 'bg-[#2563EB] border-[#3B82F6] text-white'
                              : 'bg-[#151C28] border-[#243247] text-[#CBD5E1] hover:text-white'
                          }`}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div className="pt-2 border-t border-[#1F2A3C] flex items-center justify-between text-[11px] text-[#8B9BB4]">
                  <span className="font-mono tabular-nums">
                    Занято: <strong className="text-white">{formatBytesShort(archiveStats?.usedBytes || 0)}</strong> ·{' '}
                    {archiveStats?.segmentCount || 0} сегм.
                  </span>
                  {activeCamera && onExportClip && (
                    <button
                      type="button"
                      onClick={() => {
                        setRecMenuOpen(false);
                        void onExportClip(activeCamera, settings.retentionMinutes || 5);
                      }}
                      className="text-[#60A5FA] hover:text-white font-medium"
                    >
                      Сохранить клип →
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Actionable RTSP fallback / H.265 optimization bar */}
        {!isMonitorFullscreen && (aggStats.fallbackReason || aggStats.hevcTip) && (
          <div className="shrink-0 px-4 py-1.5 bg-[#1C1917] border-b border-[#78350F]/60 flex items-center justify-between gap-3 text-[11px]">
            <div className="flex items-center gap-2 text-[#FDE68A] min-w-0">
              <AlertTriangle className="w-3.5 h-3.5 text-[#F59E0B] shrink-0" />
              <span className="truncate">
                {aggStats.fallbackReason
                  ? aggStats.isapiFallbackCount > 0
                    ? `Резервный ISAPI :80 (${aggStats.isapiFallbackCount} кан.): ${aggStats.fallbackReason}`
                    : `Нет видео (${aggStats.errorCount} кан.): ${aggStats.fallbackReason}`
                  : aggStats.hevcTip}
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {cameras.length > 0 &&
                aggStats.fallbackReason &&
                /401|блокировк|неверный логин|авторизац/i.test(aggStats.fallbackReason) && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = activeCamera || cameras[0];
                      if (target) void runCameraDiagnostic(target, true);
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#B45309] hover:bg-[#92400E] border border-[#F59E0B] rounded text-white font-semibold whitespace-nowrap shrink-0 transition-colors"
                  >
                    <KeyRound className="w-3 h-3" />
                    Сменить пароль / IP
                  </button>
                )}
              {cameras.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    const target = activeCamera || cameras[0];
                    if (target) void runCameraDiagnostic(target);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#1E3A8A]/60 hover:bg-[#1D4ED8] border border-[#3B82F6]/60 rounded text-[#DBEAFE] font-medium whitespace-nowrap shrink-0 transition-colors"
                >
                  <Wrench className="w-3 h-3" />
                  Диагностика RTSP
                </button>
              )}
              <button
                type="button"
                onClick={() => setLogModalOpen(true)}
                className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#2A1215] hover:bg-[#3B171B] border border-[#991B1B] rounded text-[#FECACA] font-medium whitespace-nowrap shrink-0 transition-colors"
              >
                <FileText className="w-3 h-3" />
                Лог-файл
              </button>
              <button
                type="button"
                onClick={() => {
                  nvrStreamClient.retryRtspAll();
                  onNotify('Повторная попытка подключения всех камер по нативному RTSP…');
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#292524] hover:bg-[#44403C] border border-[#92400E] rounded text-[#FDE68A] font-medium whitespace-nowrap shrink-0 transition-colors"
              >
                <RefreshCw className="w-3 h-3" />
                Повторить RTSP
              </button>
            </div>
          </div>
        )}

        {/* Video Grid Area (Single Screen, Dual-Monitor Split, Fullscreen, or Empty State) */}
        {cameras.length === 0 ? (
          <div className="flex-1 min-h-0 p-6 flex items-center justify-center">
            <div className="max-w-lg w-full bg-[#11161F] border border-[#222C3D] rounded-lg p-8 text-center">
              <Radar className="w-8 h-8 text-[#2563EB] mx-auto mb-3" />
              <h2 className="text-base font-semibold text-white">
                Реальные камеры и DVR пока не подключены
              </h2>
              <p className="text-xs text-[#94A3B8] mt-2 leading-relaxed">
                Запустите автопоиск по всем адаптерам Wi-Fi и LAN (<span className="font-mono text-[#CBD5E1]">1–254 + Hikvision SADP + ONVIF</span>), чтобы найти реальные IP-камеры и многоканальные DVR/NVR, или добавьте устройство вручную по IP-адресу.
              </p>
              <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={onOpenScanner}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-md transition-colors whitespace-nowrap shrink-0"
                >
                  <Radar className="w-3.5 h-3.5" />
                  Сканировать сеть (Wi-Fi / LAN)
                </button>
                <button
                  type="button"
                  onClick={onOpenManualAdd}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium bg-[#171E2B] hover:bg-[#222E42] border border-[#263246] text-[#E2E8F0] rounded-md transition-colors whitespace-nowrap shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Добавить камеру / DVR вручную
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div
            className={`flex-1 min-h-0 flex overflow-hidden ${
              isMonitorFullscreen ? 'p-0.5 gap-0.5' : 'p-2 gap-2'
            }`}
          >
            <div className="flex-1 min-w-0 flex flex-col min-h-0">
              {dualScreenMode && !isMonitorFullscreen && (
                <div className="mb-1 flex items-center justify-between px-1 text-xs text-[#94A3B8]">
                  <span className="font-medium text-[#E2E8F0]">{activeScreen.name}</span>
                  <span className="font-mono tabular-nums">Монитор 1 · Сетка {activeScreen.layout}</span>
                </div>
              )}
              {renderGridForScreen(activeScreen, true)}
            </div>

            {dualScreenMode && secondaryScreen && !isMonitorFullscreen && (
              <div className="flex-1 min-w-0 flex flex-col min-h-0 border-l border-[#222C3D] pl-2">
                <div className="mb-1 flex items-center justify-between px-1 text-xs text-[#94A3B8]">
                  <span className="font-medium text-[#E2E8F0] flex items-center gap-1.5">
                    <Radio className="w-3 h-3 text-[#16A34A]" />
                    {secondaryScreen.name}
                  </span>
                  <span className="font-mono tabular-nums">Монитор 2 · Сетка {secondaryScreen.layout}</span>
                </div>
                {renderGridForScreen(secondaryScreen, false)}
              </div>
            )}
          </div>
        )}
      </main>

      {/* In-Monitor 1-Click RTSP / ONVIF Diagnostic Modal */}
      {diagOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setDiagOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl max-h-[86vh] flex flex-col bg-[#11161F] border border-[#263246] rounded-lg shadow-2xl overflow-hidden"
          >
            {/* Header */}
            <div className="px-5 py-3.5 border-b border-[#222C3D] flex items-center justify-between gap-3 bg-[#0D121A]">
              <div className="min-w-0">
                <h2 className="text-sm font-semibold text-white flex items-center gap-2">
                  <Wrench className="w-4 h-4 text-[#60A5FA] shrink-0" />
                  Диагностика RTSP / ONVIF —{' '}
                  <span className="font-mono text-[#93C5FD]">{diagTargetCamera?.ip || ''}</span>
                </h2>
                <p className="text-[11px] text-[#94A3B8] mt-0.5 truncate">
                  {diagTargetCamera?.name} · проверка ONVIF GetStreamUri, ISAPI кодеков, RTSP Digest :554 и декодирования FFmpeg
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDiagOpen(false)}
                className="p-1.5 text-[#94A3B8] hover:text-white hover:bg-[#1E293B] rounded transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {diagLoading && (
                <div className="py-10 flex flex-col items-center justify-center text-center gap-3">
                  <Loader2 className="w-7 h-7 animate-spin text-[#2563EB]" />
                  <div>
                    <p className="text-xs font-medium text-white">
                      Выполняется проверка {diagTargetCamera?.ip} (до 10 секунд)…
                    </p>
                    <p className="text-[11px] text-[#94A3B8] mt-1">
                      Опрос портов, ONVIF SOAP GetStreamUri, ISAPI-каналов и захват RTSP-кадра через FFmpeg
                    </p>
                  </div>
                </div>
              )}

              {!diagLoading && diagError && (
                <div className="p-4 bg-[#2A1215] border border-[#7F1D1D] rounded-md text-xs text-[#FCA5A5]">
                  {diagError}
                </div>
              )}

              {!diagLoading && diagReport && (
                <>
                  {/* Summary Box */}
                  <div
                    className={`p-3.5 rounded-md border text-xs leading-relaxed ${
                      diagReport.ffmpegFrameOk
                        ? 'bg-[#052E16]/50 border-[#166534] text-[#BBF7D0]'
                        : diagReport.authLocked
                        ? 'bg-[#2A1215] border-[#991B1B] text-[#FECACA]'
                        : diagReport.streamEncryptionSuspected
                        ? 'bg-[#451A03]/50 border-[#B45309] text-[#FDE68A]'
                        : 'bg-[#171E2B] border-[#263246] text-[#E2E8F0]'
                    }`}
                  >
                    <div className="font-semibold mb-1 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span>
                        {diagReport.detectedModel} · {diagReport.detectedChannels} кан. · Рекомендуемый транспорт:{' '}
                        <span className="font-mono">{diagReport.recommendedTransport}</span>
                      </span>
                      {diagReport.httpAuthMethod === 'websession' && (
                        <span className="font-mono text-[11px] text-[#4ADE80]">· WebSession Cookie</span>
                      )}
                      {diagReport.detectedMac && (
                        <span className="font-mono text-[11px] text-[#94A3B8]">· MAC {diagReport.detectedMac}</span>
                      )}
                      {diagReport.sdpSummary ? (
                        <span className="font-mono text-[#93C5FD]">· SDP: {diagReport.sdpSummary}</span>
                      ) : null}
                    </div>
                    <p>{diagReport.summary}</p>
                  </div>

                  {/* 1-Click DVR IP / Login / Password Updater + SADP MAC->IP Healing */}
                  <div className="p-3.5 bg-[#0D121A] border border-[#263246] rounded-md space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => setCredPanelOpen((v) => !v)}
                        className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#E2E8F0] hover:text-white"
                      >
                        <KeyRound className="w-3.5 h-3.5 text-[#60A5FA]" />
                        Обновить IP / логин / пароль для всего DVR (все каналы)
                      </button>
                      <button
                        type="button"
                        disabled={healBusy}
                        onClick={handleHealDvrIpByMac}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium bg-[#171E2B] hover:bg-[#222E42] border border-[#263246] rounded text-[#93C5FD] disabled:opacity-50"
                      >
                        {healBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Radar className="w-3 h-3" />}
                        Найти IP по MAC (SADP)
                      </button>
                    </div>

                    {credPanelOpen && (
                      <div className="space-y-2.5 pt-1">
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                          <div>
                            <label className="block text-[10px] text-[#94A3B8] mb-1">IP-адрес DVR</label>
                            <input
                              type="text"
                              value={credIp}
                              onChange={(e) => setCredIp(e.target.value)}
                              placeholder="192.168.1.9"
                              className="w-full bg-[#0A0D12] border border-[#263246] rounded px-2.5 py-1.5 text-xs font-mono text-white focus:outline-none focus:border-[#2563EB]"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] text-[#94A3B8] mb-1">Логин (как в браузере)</label>
                            <input
                              type="text"
                              value={credUsername}
                              onChange={(e) => setCredUsername(e.target.value)}
                              placeholder="admin"
                              className="w-full bg-[#0A0D12] border border-[#263246] rounded px-2.5 py-1.5 text-xs font-mono text-white focus:outline-none focus:border-[#2563EB]"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] text-[#94A3B8] mb-1">Пароль (как в браузере)</label>
                            <div className="relative">
                              <input
                                type={credShowPassword ? 'text' : 'password'}
                                value={credPassword}
                                onChange={(e) => setCredPassword(e.target.value)}
                                placeholder="Оставьте пустым, чтобы не менять"
                                className="w-full bg-[#0A0D12] border border-[#263246] rounded pl-2.5 pr-8 py-1.5 text-xs font-mono text-white placeholder:text-[#64748B] focus:outline-none focus:border-[#2563EB]"
                              />
                              <button
                                type="button"
                                onClick={() => setCredShowPassword((v) => !v)}
                                title={credShowPassword ? 'Скрыть пароль' : 'Показать пароль'}
                                className="absolute right-2 top-1/2 -translate-y-1/2 text-[#64748B] hover:text-white"
                              >
                                {credShowPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                              </button>
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[11px] text-[#64748B]">
                            Сначала выполнит 1 безопасную проверку входа (Digest + WebSession), затем обновит все каналы DVR.
                          </span>
                          <button
                            type="button"
                            disabled={credBusy || !credIp.trim()}
                            onClick={handleUpdateDvrAccess}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded disabled:opacity-50"
                          >
                            {credBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <KeyRound className="w-3.5 h-3.5" />}
                            Проверить и применить ко всем каналам
                          </button>
                        </div>
                      </div>
                    )}

                    {credResult && (
                      <div
                        className={`p-2.5 rounded border text-[11px] leading-relaxed ${
                          credResult.ok
                            ? 'bg-[#052E16]/50 border-[#166534] text-[#BBF7D0]'
                            : 'bg-[#2A1215] border-[#7F1D1D] text-[#FCA5A5]'
                        }`}
                      >
                        {credResult.message}
                      </div>
                    )}
                  </div>

                  {/* Raw FFmpeg Error Detail (100% transparent output, credentials strictly masked) */}
                  {diagReport.rawFfmpegError && (
                    <div className="p-3 bg-[#1A1114] border border-[#7F1D1D]/70 rounded-md">
                      <p className="text-[11px] font-semibold text-[#FCA5A5] mb-1">
                        Точный ответ FFmpeg (порт 554):
                      </p>
                      <p className="font-mono text-[11px] text-[#FECACA] break-all leading-snug">
                        {diagReport.rawFfmpegError}
                      </p>
                    </div>
                  )}

                  {/* 1-Click Hikvision DVR Optimization Panel via already-authenticated ISAPI :80 */}
                  {(diagReport.isapiPictureOk || diagReport.detectedBrandId === 'hikvision') && (
                    <div className="p-3.5 bg-[#0D1320] border border-[#2563EB]/45 rounded-md space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-xs font-semibold text-[#DBEAFE]">
                          Прямая оптимизация DVR через ISAPI (порт 80)
                        </p>
                        <span className="text-[10px] font-mono text-[#60A5FA]">Hik-Connect на телефоне сохранится</span>
                      </div>

                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={dvrActionBusy !== null}
                          onClick={handleSwitchSubStreamsH264}
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded border transition-colors disabled:opacity-50 ${
                            (diagReport.subStreamHevcCount || 0) > 0
                              ? 'bg-[#2563EB] hover:bg-[#1D4ED8] border-[#3B82F6] text-white'
                              : 'bg-[#171E2B] hover:bg-[#222E42] border-[#263246] text-[#CBD5E1]'
                          }`}
                        >
                          {dvrActionBusy === 'substreams' ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Wrench className="w-3.5 h-3.5" />
                          )}
                          Перевести доп. поток (102–802) на H.264
                          {(diagReport.subStreamHevcCount || 0) > 0 ? ` (${diagReport.subStreamHevcCount} кан.)` : ''}
                        </button>

                        <button
                          type="button"
                          disabled={dvrActionBusy !== null}
                          onClick={handleDisableStreamEncryption}
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded border transition-colors disabled:opacity-50 ${
                            diagReport.streamEncryptionSuspected || diagReport.ezvizStatus?.streamEncryption === true
                              ? 'bg-[#B45309] hover:bg-[#92400E] border-[#F59E0B] text-white'
                              : 'bg-[#171E2B] hover:bg-[#222E42] border-[#263246] text-[#CBD5E1]'
                          }`}
                        >
                          {dvrActionBusy === 'encryption' ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <AlertTriangle className="w-3.5 h-3.5" />
                          )}
                          Отключить Stream Encryption
                        </button>
                      </div>

                      {dvrActionResult && (
                        <div
                          className={`p-2.5 rounded border text-[11px] leading-relaxed ${
                            dvrActionResult.ok
                              ? 'bg-[#052E16]/50 border-[#166534] text-[#BBF7D0]'
                              : 'bg-[#291B0C] border-[#B45309]/80 text-[#FDE68A]'
                          }`}
                        >
                          <p className="font-medium">{dvrActionResult.message}</p>
                          {!dvrActionResult.ok && dvrActionResult.manualSteps && dvrActionResult.manualSteps.length > 0 && (
                            <ol className="mt-2 ml-4 list-decimal space-y-1 text-[#FEF3C7]">
                              {dvrActionResult.manualSteps.map((st, idx) => (
                                <li key={idx}>{st}</li>
                              ))}
                            </ol>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {/* ONVIF discovered URIs */}
                  {diagReport.onvifStreamUris && diagReport.onvifStreamUris.length > 0 && (
                    <div className="p-3 bg-[#0A0D12] border border-[#222C3D] rounded-md">
                      <p className="text-[11px] font-semibold text-[#93C5FD] mb-1.5">
                        Найденные RTSP-пути через ONVIF GetStreamUri:
                      </p>
                      <div className="space-y-1 font-mono text-[11px] text-[#CBD5E1]">
                        {diagReport.onvifStreamUris.map((uri, idx) => (
                          <div key={idx} className="truncate">
                            {uri}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Step-by-step table */}
                  <div className="space-y-2">
                    {diagReport.steps.map((step) => (
                      <div
                        key={step.id}
                        className="p-3 bg-[#0D121A] border border-[#1E2736] rounded-md flex items-start gap-2.5"
                      >
                        {step.status === 'ok' && (
                          <CheckCircle2 className="w-4 h-4 text-[#4ADE80] shrink-0 mt-0.5" />
                        )}
                        {step.status === 'warn' && (
                          <AlertTriangle className="w-4 h-4 text-[#F59E0B] shrink-0 mt-0.5" />
                        )}
                        {step.status === 'error' && (
                          <XCircle className="w-4 h-4 text-[#EF4444] shrink-0 mt-0.5" />
                        )}
                        {step.status === 'info' && (
                          <Info className="w-4 h-4 text-[#60A5FA] shrink-0 mt-0.5" />
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-semibold text-[#F1F5F9]">{step.label}</div>
                          <div className="text-[11px] text-[#94A3B8] mt-0.5 break-words">{step.detail}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>

            {/* Footer Actions */}
            <div className="px-5 py-3 border-t border-[#222C3D] bg-[#0D121A] flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={diagLoading || !diagTargetCamera}
                  onClick={() => {
                    if (diagTargetCamera) void runCameraDiagnostic(diagTargetCamera);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#171E2B] hover:bg-[#222E42] border border-[#263246] rounded text-[#E2E8F0] disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${diagLoading ? 'animate-spin' : ''}`} />
                  Повторить тест
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDiagOpen(false);
                    setLogModalOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#171E2B] hover:bg-[#222E42] border border-[#263246] rounded text-[#CBD5E1] hover:text-white"
                >
                  <FileText className="w-3.5 h-3.5 text-[#60A5FA]" />
                  Открыть лог-файл
                </button>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setDiagOpen(false)}
                  className="px-3 py-1.5 text-xs font-medium text-[#94A3B8] hover:text-white"
                >
                  Закрыть
                </button>
                {diagReport && (
                  <button
                    type="button"
                    disabled={diagApplying}
                    onClick={handleApplyDiagnosticRtsp}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded disabled:opacity-50"
                  >
                    {diagApplying ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="w-3.5 h-3.5" />
                    )}
                    Применить и перезапустить RTSP
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      <DiagnosticLogModal
        open={logModalOpen}
        onClose={() => setLogModalOpen(false)}
        onNotify={onNotify}
      />
    </div>
  );
};
