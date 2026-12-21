/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import type {
  ArchiveStorageStats,
  Camera,
  NetworkInterfaceInfo,
  NvrBootstrapResponse,
  NvrSystemSettings,
  RecordingSegment,
  SavedClip,
  ScheduleMatrix,
  ScreenWorkspace,
  SecurityEvent,
  SnapshotItem,
} from './types/nvr';
import { TopBar, type NavTabId } from './components/TopBar';
import { LiveMonitorView } from './components/LiveMonitorView';
import { ArchivePlaybackView } from './components/ArchivePlaybackView';
import { EventsMotionView } from './components/EventsMotionView';
import { CameraDiscoveryView } from './components/CameraDiscoveryView';
import { SystemWindowsView } from './components/SystemWindowsView';
import { DetachedMonitorView } from './components/DetachedMonitorView';
import { nvrAudio } from './utils/audioSynth';

export default function App() {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<NavTabId>('live');

  const [cameras, setCameras] = useState<Camera[]>([]);
  const [screens, setScreens] = useState<ScreenWorkspace[]>([]);
  const [activeScreenId, setActiveScreenId] = useState<string>('screen-1');
  const [schedules, setSchedules] = useState<Record<string, ScheduleMatrix>>({});
  const [recordings, setRecordings] = useState<RecordingSegment[]>([]);
  const [clips, setClips] = useState<SavedClip[]>([]);
  const [archiveStats, setArchiveStats] = useState<ArchiveStorageStats | null>(null);
  const [events, setEvents] = useState<SecurityEvent[]>([]);
  const [snapshots, setSnapshots] = useState<SnapshotItem[]>([]);
  const [settings, setSettings] = useState<NvrSystemSettings | null>(null);
  const [interfaces, setInterfaces] = useState<NetworkInterfaceInfo[]>([]);
  const [runtime, setRuntime] = useState<NvrBootstrapResponse['runtime']>({
    version: '1.0.0',
    platform: 'win32',
    ffmpegAvailable: false,
    ffmpegBundled: false,
    nodeVersion: '',
    isElectron: false,
  });

  // Archive jump state
  const [archiveTarget, setArchiveTarget] = useState<{ cameraId: string; minute: number } | null>(null);
  const [openManualOnCamerasTab, setOpenManualOnCamerasTab] = useState(false);

  // Monitor fullscreen state (synced with Electron OS fullscreen + Web Fullscreen API)
  const [isMonitorFullscreen, setIsMonitorFullscreen] = useState(false);

  // Toast feedback
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  // Check if opened as a dedicated secondary Electron monitor window (?monitor=screen-2)
  const detachedMonitorId = useMemo(() => {
    if (typeof window === 'undefined') return null;
    return new URLSearchParams(window.location.search).get('monitor');
  }, []);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 4000);
  }, []);

  const broadcastSync = useCallback(() => {
    try {
      const ch = new BroadcastChannel('vektor-nvr-sync');
      ch.postMessage({ type: 'refresh' });
      ch.close();
    } catch {
      // BroadcastChannel unsupported
    }
  }, []);

  const fetchArchiveStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/archive/status');
      if (!res.ok) return;
      const data = (await res.json()) as {
        recordings?: RecordingSegment[];
        clips?: SavedClip[];
        settings?: NvrSystemSettings;
        archiveStats?: ArchiveStorageStats;
      };
      if (Array.isArray(data.recordings)) setRecordings(data.recordings);
      if (Array.isArray(data.clips)) setClips(data.clips);
      if (data.settings) setSettings(data.settings);
      if (data.archiveStats) setArchiveStats(data.archiveStats);
    } catch {
      // silent background refresh
    }
  }, []);

  const fetchBootstrap = useCallback(async () => {
    try {
      setLoadError(null);
      const res = await fetch('/api/bootstrap');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as NvrBootstrapResponse;
      setCameras(data.cameras || []);
      setScreens(data.screens || []);
      setActiveScreenId((prev) =>
        data.screens?.some((s) => s.id === prev) ? prev : data.screens?.[0]?.id || 'screen-1'
      );
      setSchedules(data.schedules || {});
      setRecordings(data.recordings || []);
      setClips(data.clips || []);
      setArchiveStats(data.archiveStats || null);
      setEvents(data.events || []);
      setSnapshots(data.snapshots || []);
      setSettings(data.settings);
      setInterfaces(data.interfaces || []);
      setRuntime({
        ...data.runtime,
        isElectron:
          data.runtime.isElectron ||
          Boolean((window as unknown as { vektorDesktop?: { isElectron?: boolean } }).vektorDesktop?.isElectron),
      });
    } catch (err) {
      setLoadError(`Не удалось подключиться к локальному серверу NVR: ${String(err)}`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchBootstrap();
    let ch: BroadcastChannel | null = null;
    try {
      ch = new BroadcastChannel('vektor-nvr-sync');
      ch.onmessage = (ev) => {
        if (ev.data?.type === 'refresh') {
          void fetchBootstrap();
        }
      };
    } catch {
      // ignore
    }
    return () => {
      nvrAudio.stopAll();
      ch?.close();
    };
  }, [fetchBootstrap]);

  // Periodically refresh real disk archive segments & storage metrics while recording or inspecting archive/system
  useEffect(() => {
    if (detachedMonitorId) return;
    const anyRec = cameras.some((c) => c.isRecording);
    if (!anyRec && activeTab !== 'archive' && activeTab !== 'system') return;

    if (activeTab === 'archive' || activeTab === 'system') {
      void fetchArchiveStatus();
    }
    const interval = window.setInterval(() => {
      void fetchArchiveStatus();
    }, activeTab === 'archive' ? 6000 : 12000);
    return () => window.clearInterval(interval);
  }, [activeTab, cameras, detachedMonitorId, fetchArchiveStatus]);

  const setMonitorFullscreen = useCallback(async (next: boolean) => {
    setIsMonitorFullscreen(next);
    const desktop = (
      window as unknown as {
        vektorDesktop?: {
          isElectron?: boolean;
          setFullscreen?: (flag: boolean) => Promise<boolean>;
        };
      }
    ).vektorDesktop;

    if (desktop?.isElectron && typeof desktop.setFullscreen === 'function') {
      try {
        await desktop.setFullscreen(next);
      } catch {
        // ignore
      }
      return;
    }

    try {
      if (next && !document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else if (!next && document.fullscreenElement) {
        await document.exitFullscreen();
      }
    } catch {
      // Browser preview iframe may restrict OS fullscreen; UI still switches to edge-to-edge full viewport
    }
  }, []);

  useEffect(() => {
    if (detachedMonitorId) return;
    const desktop = (
      window as unknown as {
        vektorDesktop?: {
          onFullscreenChange?: (cb: (isFs: boolean) => void) => () => void;
        };
      }
    ).vektorDesktop;

    const unsubElectron = desktop?.onFullscreenChange?.((isFs) => {
      setIsMonitorFullscreen(isFs);
    });

    const onDocFsChange = () => {
      if (!document.fullscreenElement) {
        setIsMonitorFullscreen(false);
      }
    };
    document.addEventListener('fullscreenchange', onDocFsChange);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F11' && activeTab === 'live') {
        e.preventDefault();
        void setMonitorFullscreen(!isMonitorFullscreen);
      } else if (e.key === 'Escape' && isMonitorFullscreen) {
        e.preventDefault();
        void setMonitorFullscreen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      unsubElectron?.();
      document.removeEventListener('fullscreenchange', onDocFsChange);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [activeTab, detachedMonitorId, isMonitorFullscreen, setMonitorFullscreen]);

  const handleUpdateScreens = async (nextScreens: ScreenWorkspace[]) => {
    setScreens(nextScreens);
    try {
      await fetch('/api/screens', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ screens: nextScreens }),
      });
      broadcastSync();
    } catch {
      notify('Ошибка сохранения раскладки экранов');
    }
  };

  const handleUpdateCamera = async (id: string, patch: Partial<Camera> & { password?: string }) => {
    setCameras((prev) => prev.map((c) => (c.id === id ? { ...c, ...patch } : c)));
    try {
      const res = await fetch(`/api/cameras/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (res.ok) {
        const data = await res.json();
        if (data.camera) {
          setCameras((prev) => prev.map((c) => (c.id === id ? data.camera : c)));
        }
        if (data.archiveStats) {
          setArchiveStats(data.archiveStats);
        }
        broadcastSync();
      }
    } catch {
      notify('Не удалось обновить параметры камеры');
    }
  };

  const handleToggleAllRecording = async (enabled: boolean) => {
    try {
      const res = await fetch('/api/recording/toggle-all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled }),
      });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.cameras)) setCameras(data.cameras);
        if (data.archiveStats) setArchiveStats(data.archiveStats);
        broadcastSync();
        notify(
          enabled
            ? `Циклическая запись MP4 запущена по всем камерам`
            : 'Циклическая запись приостановлена по всем камерам'
        );
      }
    } catch {
      notify('Не удалось переключить запись');
    }
  };

  const handleExportClip = async (camera: Camera, minutes?: number) => {
    try {
      const res = await fetch('/api/archive/export-clip', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cameraId: camera.id,
          minutes: minutes || settings?.retentionMinutes || 5,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        notify(String(data?.error || 'Не удалось экспортировать клип MP4'));
        return;
      }
      if (Array.isArray(data.clips)) setClips(data.clips);
      if (Array.isArray(data.recordings)) setRecordings(data.recordings);
      if (data.archiveStats) setArchiveStats(data.archiveStats);
      notify(`Сохранён клип MP4: ${camera.name} (${data.clip?.label || ''}) — доступен в «Архив → Клипы»`);
    } catch {
      notify('Ошибка экспорта MP4-клипа');
    }
  };

  const handleDeleteClip = async (clipId: string) => {
    try {
      const res = await fetch(`/api/archive/clips/${encodeURIComponent(clipId)}`, { method: 'DELETE' });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.clips)) setClips(data.clips);
        if (data.archiveStats) setArchiveStats(data.archiveStats);
        notify('Клип удалён с диска');
      }
    } catch {
      notify('Ошибка удаления клипа');
    }
  };

  const handleClearArchive = async (cameraId?: string) => {
    try {
      const url = cameraId
        ? `/api/archive/segments?cameraId=${encodeURIComponent(cameraId)}`
        : '/api/archive/segments';
      const res = await fetch(url, { method: 'DELETE' });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.recordings)) setRecordings(data.recordings);
        if (data.settings) setSettings(data.settings);
        if (data.archiveStats) setArchiveStats(data.archiveStats);
        notify(`Очищено MP4-сегментов: ${data.deletedCount ?? 0}`);
      }
    } catch {
      notify('Ошибка очистки архива');
    }
  };

  const handlePtzCommand = async (id: string, ptzPatch: Partial<Camera['ptz']>) => {
    setCameras((prev) =>
      prev.map((c) => (c.id === id ? { ...c, ptz: { ...c.ptz, ...ptzPatch } } : c))
    );
    try {
      await fetch(`/api/cameras/${encodeURIComponent(id)}/ptz`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(ptzPatch),
      });
      broadcastSync();
    } catch {
      // keep optimistic PTZ state
    }
  };

  const handleDeleteCamera = async (id: string) => {
    const cam = cameras.find((c) => c.id === id);
    try {
      const res = await fetch(`/api/cameras/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!res.ok) throw new Error('Delete failed');
      const data = await res.json();
      setCameras((prev) => prev.filter((c) => c.id !== id));
      if (data.screens) setScreens(data.screens);
      nvrAudio.setCameraAudio(id, false, 0);
      broadcastSync();
      notify(`Камера «${cam?.name || id}» удалена`);
    } catch {
      notify('Ошибка при удалении камеры');
    }
  };

  const handleCaptureSnapshot = async (camera: Camera, dataUrl: string) => {
    try {
      const res = await fetch('/api/snapshots', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cameraId: camera.id,
          cameraName: camera.name,
          dataUrl,
          resolution: camera.resolution,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data.snapshot) setSnapshots((prev) => [data.snapshot, ...prev]);
        if (data.events) setEvents(data.events);
        notify(`Снимок сохранён: ${camera.name} (доступен в галерее «События»)`);
      }
    } catch {
      notify('Не удалось сохранить снимок');
    }
  };

  const handleLogMotion = useCallback(
    async (camera: Camera, isAlarm = false, thumbnailUrl?: string) => {
      if (camera.motion.alarmSound || isAlarm) {
        nvrAudio.playAlarmChime();
      }
      try {
        const res = await fetch('/api/events', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            cameraId: camera.id,
            cameraName: camera.name,
            type: isAlarm ? 'alarm' : 'motion',
            severity: isAlarm ? 'critical' : 'warning',
            message: isAlarm
              ? `Тестовая тревога детекции движения (${camera.name})`
              : `Обнаружено движение в активной зоне (чувств. ${camera.motion.sensitivity}%)`,
            thumbnailUrl,
          }),
        });
        if (res.ok) {
          const data = await res.json();
          if (data.event) setEvents((prev) => [data.event, ...prev]);
          if (data.recordings) setRecordings(data.recordings);
          if (data.archiveStats) setArchiveStats(data.archiveStats);
        }
      } catch {
        // silent background event error
      }
    },
    []
  );

  const handleSaveSchedule = async (cameraId: string, matrix: ScheduleMatrix) => {
    setSchedules((prev) => ({ ...prev, [cameraId]: matrix }));
    try {
      await fetch(`/api/schedules/${encodeURIComponent(cameraId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ matrix }),
      });
      notify('Расписание записи 7×24 сохранено');
    } catch {
      notify('Ошибка сохранения расписания');
    }
  };

  const handleAckEvent = async (id: string) => {
    setEvents((prev) => prev.map((e) => (e.id === id ? { ...e, acknowledged: true } : e)));
    await fetch(`/api/events/${encodeURIComponent(id)}/ack`, { method: 'POST' }).catch(() => {});
  };

  const handleClearEvents = async () => {
    setEvents([]);
    await fetch('/api/events', { method: 'DELETE' }).catch(() => {});
    notify('Журнал событий очищен');
  };

  const handleSaveSettings = async (patch: Partial<NvrSystemSettings>) => {
    const res = await fetch('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (res.ok) {
      const data = await res.json();
      if (data.settings) setSettings(data.settings);
      if (Array.isArray(data.recordings)) setRecordings(data.recordings);
      if (data.archiveStats) setArchiveStats(data.archiveStats);
    }
  };

  const unacknowledgedCount = useMemo(
    () => events.filter((e) => !e.acknowledged && (e.type === 'motion' || e.type === 'alarm')).length,
    [events]
  );

  if (loading) {
    return (
      <div className="h-screen w-screen bg-[#080B10] flex items-center justify-center">
        <div className="flex items-center gap-3 text-sm text-[#CBD5E1]">
          <Loader2 className="w-5 h-5 animate-spin text-[#2563EB]" />
          <span>Запуск Vektor NVR…</span>
        </div>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="h-screen w-screen bg-[#080B10] flex items-center justify-center p-6">
        <div className="max-w-md bg-[#0F141D] border border-[#1F2A3C] rounded-lg p-6 text-center">
          <h1 className="text-base font-semibold text-white">Ошибка подключения к серверу NVR</h1>
          <p className="text-xs text-[#8B9BB4] mt-2">{loadError}</p>
          <button
            type="button"
            onClick={fetchBootstrap}
            className="mt-4 inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Повторить подключение
          </button>
        </div>
      </div>
    );
  }

  // Dedicated secondary Electron physical monitor view
  if (detachedMonitorId) {
    const targetScreen = screens.find((s) => s.id === detachedMonitorId) || screens[0];
    if (targetScreen) {
      return <DetachedMonitorView screen={targetScreen} cameras={cameras} />;
    }
  }

  return (
    <div className="h-screen w-screen flex flex-col bg-[#080B10] text-[#E6ECF5] overflow-hidden">
      {!isMonitorFullscreen && (
        <TopBar
          activeTab={activeTab}
          onSelectTab={(tab) => {
            setOpenManualOnCamerasTab(false);
            setActiveTab(tab);
          }}
          onOpenScanner={() => {
            setOpenManualOnCamerasTab(false);
            setActiveTab('cameras');
          }}
          unacknowledgedCount={unacknowledgedCount}
        />
      )}

      {screens.length > 0 && (
        <div className={activeTab === 'live' ? 'flex flex-1 min-h-0 overflow-hidden' : 'hidden'}>
          <LiveMonitorView
            cameras={cameras}
            screens={screens}
            activeScreenId={activeScreenId}
            settings={settings}
            archiveStats={archiveStats}
            isMonitorFullscreen={isMonitorFullscreen}
            onToggleMonitorFullscreen={(next) => {
              const target = typeof next === 'boolean' ? next : !isMonitorFullscreen;
              void setMonitorFullscreen(target);
            }}
            onSelectScreen={setActiveScreenId}
            onUpdateScreens={handleUpdateScreens}
            onUpdateCamera={handleUpdateCamera}
            onCamerasUpdated={(nextCameras) => {
              setCameras(nextCameras);
              broadcastSync();
            }}
            onPtzCommand={handlePtzCommand}
            onCaptureSnapshot={handleCaptureSnapshot}
            onMotionDetected={(cam, snap) => void handleLogMotion(cam, false, snap)}
            onSaveSettings={handleSaveSettings}
            onToggleAllRecording={handleToggleAllRecording}
            onExportClip={handleExportClip}
            onOpenScanner={() => {
              void setMonitorFullscreen(false);
              setOpenManualOnCamerasTab(false);
              setActiveTab('cameras');
            }}
            onOpenManualAdd={() => {
              void setMonitorFullscreen(false);
              setOpenManualOnCamerasTab(true);
              setActiveTab('cameras');
            }}
            onNotify={notify}
          />
        </div>
      )}

      {activeTab === 'archive' && (
        <ArchivePlaybackView
          cameras={cameras}
          recordings={recordings}
          clips={clips}
          settings={settings}
          archiveStats={archiveStats}
          schedules={schedules}
          initialCameraId={archiveTarget?.cameraId}
          initialMinute={archiveTarget?.minute}
          onSaveSchedule={handleSaveSchedule}
          onSaveSettings={handleSaveSettings}
          onExportClip={handleExportClip}
          onDeleteClip={handleDeleteClip}
          onClearArchive={handleClearArchive}
          onRefreshArchive={fetchArchiveStatus}
          onUpdateCamera={handleUpdateCamera}
          onCaptureSnapshot={handleCaptureSnapshot}
          onNotify={notify}
        />
      )}

      {activeTab === 'events' && (
        <EventsMotionView
          cameras={cameras}
          events={events}
          snapshots={snapshots}
          onUpdateCamera={handleUpdateCamera}
          onAcknowledgeEvent={handleAckEvent}
          onClearEvents={handleClearEvents}
          onTriggerTestAlarm={(cam) => {
            void handleLogMotion(cam, true);
            notify(`Тревога зарегистрирована: ${cam.name}`);
          }}
          onJumpToArchive={(cameraId, minute) => {
            setArchiveTarget({ cameraId, minute });
            setActiveTab('archive');
          }}
          onNotify={notify}
        />
      )}

      {activeTab === 'cameras' && (
        <CameraDiscoveryView
          cameras={cameras}
          interfaces={interfaces}
          defaultSubnet={settings?.scanSubnetDefault || '192.168.1.0/24'}
          scanAllInterfacesDefault={settings?.scanAllInterfaces ?? true}
          initialOpenManual={openManualOnCamerasTab}
          onCameraAdded={(cam, nextScreens) => {
            setCameras((prev) => [...prev, cam]);
            setScreens(nextScreens);
            broadcastSync();
          }}
          onBatchConnected={(nextCameras, nextScreens) => {
            setCameras(nextCameras);
            setScreens(nextScreens);
            broadcastSync();
          }}
          onUpdateCamera={handleUpdateCamera}
          onDeleteCamera={handleDeleteCamera}
          onNotify={notify}
        />
      )}

      {activeTab === 'system' && settings && (
        <SystemWindowsView
          settings={settings}
          archiveStats={archiveStats}
          cameras={cameras}
          interfaces={interfaces}
          runtime={runtime}
          cameraCount={cameras.length}
          screenCount={screens.length}
          onSaveSettings={handleSaveSettings}
          onClearArchive={() => handleClearArchive()}
          onNotify={notify}
        />
      )}

      {/* Non-intrusive notification toast */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-4 right-4 z-50 max-w-md px-4 py-2.5 bg-[#151C28] border border-[#2563EB]/70 rounded-md text-xs font-medium text-white shadow-lg"
        >
          {toast}
        </div>
      )}
    </div>
  );
}
