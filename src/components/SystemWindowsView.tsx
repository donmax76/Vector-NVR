import React, { useEffect, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Cpu,
  FolderOpen,
  GitBranch,
  HardDrive,
  Monitor,
  Package,
  Save,
  ShieldCheck,
  Tag,
  Terminal,
  Trash2,
  Tv,
} from 'lucide-react';
import type { ArchiveStorageStats, Camera, NetworkInterfaceInfo, NvrSystemSettings, RetentionMode } from '../types/nvr';
import { LampaTvPluginView } from './LampaTvPluginView';

interface SystemWindowsViewProps {
  settings: NvrSystemSettings;
  archiveStats: ArchiveStorageStats | null;
  cameras: Camera[];
  interfaces: NetworkInterfaceInfo[];
  runtime: {
    version: string;
    platform: string;
    ffmpegAvailable: boolean;
    ffmpegBundled?: boolean;
    nodeVersion: string;
    isElectron: boolean;
  };
  cameraCount: number;
  screenCount: number;
  onSaveSettings: (patch: Partial<NvrSystemSettings>) => Promise<void>;
  onClearArchive: () => Promise<void>;
  onNotify: (msg: string) => void;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 МБ';
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} ГБ`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}

export const SystemWindowsView: React.FC<SystemWindowsViewProps> = ({
  settings,
  archiveStats,
  cameras,
  interfaces,
  runtime,
  cameraCount,
  screenCount,
  onSaveSettings,
  onClearArchive,
  onNotify,
}) => {
  const [subTab, setSubTab] = useState<'lampa' | 'storage'>('lampa');
  const [draft, setDraft] = useState<NvrSystemSettings>(settings);
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [showPackagingGuide, setShowPackagingGuide] = useState(false);
  const [copiedId, setCopiedId] = useState<'push' | 'tag' | null>(null);

  useEffect(() => {
    setDraft(settings);
  }, [settings]);

  const usedBytes = archiveStats?.usedBytes ?? Math.round(draft.usedStorageGb * 1024 * 1024 * 1024);
  const maxBytes = Math.max(50, draft.maxStorageMb || 51200) * 1024 * 1024;
  const usedPercent = Math.min(100, Math.round((usedBytes / maxBytes) * 100));
  const version = runtime.version || '1.0.0';

  const githubPushCommand = [
    'git init',
    'git add .',
    `git commit -m "Release v${version}"`,
    'git branch -M main',
    'git remote add origin https://github.com/ВАШ_ЛОГИН/ВАШ_РЕПОЗИТОРИЙ.git',
    'git push -u origin main',
  ].join('\n');

  const releaseTagCommand = `git tag v${version} && git push origin v${version}`;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onSaveSettings(draft);
      onNotify('Настройки хранилища и системы NVR сохранены');
    } finally {
      setSaving(false);
    }
  };

  const handleOpenArchiveFolder = async () => {
    const desktop = (
      window as unknown as {
        vektorDesktop?: {
          openArchiveFolder?: () => Promise<{ ok: boolean; path?: string }>;
        };
      }
    ).vektorDesktop;

    if (desktop?.openArchiveFolder) {
      const res = await desktop.openArchiveFolder();
      if (res.ok) {
        onNotify(`Открыта папка архива: ${res.path || ''}`);
        return;
      }
    }
    onNotify(`Папка архива на диске: ${archiveStats?.archiveDir || draft.storagePathWindows}`);
  };

  const handleCopy = (id: 'push' | 'tag', text: string, label: string) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedId(id);
    onNotify(`${label} скопирована в буфер обмена`);
    setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 2000);
  };

  const ffmpegStatusText = runtime.ffmpegBundled
    ? 'Встроенный (Windows .exe)'
    : runtime.ffmpegAvailable
    ? 'Готов к трансляции и записи'
    : 'Не найден (установите FFmpeg или используйте .exe)';

  return (
    <div className="flex-1 overflow-y-auto bg-[#080B10] p-6">
      <div className="max-w-5xl mx-auto space-y-6">
        {/* Top System Telemetry Strip */}
        <section className="bg-[#0F141D] border border-[#1F2A3C] rounded-lg p-5">
          <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-[#1F2A3C]">
            <div>
              <h1 className="text-lg font-semibold text-white">Система и хранилище Vektor NVR</h1>
              <p className="text-xs text-[#8B9BB4] mt-0.5">
                Циклическая запись MP4 на локальный диск, аппаратное ускорение и параметры сервера
              </p>
            </div>
            <div className="text-right shrink-0">
              <div className="text-[11px] text-[#8B9BB4]">Версия</div>
              <div className="text-base font-mono tabular-nums font-semibold text-white">v{version}</div>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pt-4">
            <div>
              <div className="text-[11px] text-[#8B9BB4]">Среда запуска</div>
              <div className="mt-1 text-sm font-semibold text-white">
                {runtime.isElectron ? 'Windows Desktop' : 'Локальный NVR-сервер'}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-[#8B9BB4]">Движок RTSP / MP4</div>
              <div className={`mt-1 text-sm font-semibold ${runtime.ffmpegAvailable ? 'text-[#4ADE80]' : 'text-[#F59E0B]'}`}>
                {ffmpegStatusText}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-[#8B9BB4]">Камер / Экранов</div>
              <div className="mt-1 text-sm font-mono tabular-nums font-semibold text-white">
                {cameraCount} кам. · {screenCount} экр.
              </div>
            </div>
            <div>
              <div className="text-[11px] text-[#8B9BB4]">Файлы архива на диске</div>
              <div className="mt-1 text-sm font-mono tabular-nums font-semibold text-white">
                {archiveStats?.segmentCount ?? 0} сегм. · {archiveStats?.clipCount ?? 0} клип.
              </div>
            </div>
          </div>
        </section>

        {/* Sub-navigation inside System: Lampa TV Plugin vs Storage & Windows Runtime */}
        <div className="inline-flex items-center gap-1 p-1 bg-[#0F141D] border border-[#1F2A3C] rounded-md">
          <button
            type="button"
            onClick={() => setSubTab('lampa')}
            className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold rounded transition-colors whitespace-nowrap ${
              subTab === 'lampa'
                ? 'bg-[#2563EB] text-white'
                : 'text-[#8B9BB4] hover:text-white'
            }`}
          >
            <Tv className="w-3.5 h-3.5" />
            Lampa TV (Плагин)
          </button>
          <button
            type="button"
            onClick={() => setSubTab('storage')}
            className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold rounded transition-colors whitespace-nowrap ${
              subTab === 'storage'
                ? 'bg-[#2563EB] text-white'
                : 'text-[#8B9BB4] hover:text-white'
            }`}
          >
            <HardDrive className="w-3.5 h-3.5" />
            Хранилище и система
          </button>
        </div>

        {subTab === 'lampa' ? (
          <LampaTvPluginView cameras={cameras} interfaces={interfaces} onNotify={onNotify} />
        ) : (
        <>
        {/* Primary Settings Form: Cyclic Storage + Hardware/Runtime */}
        <form onSubmit={handleSave} className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Cyclic MP4 Archive & Retention Policy */}
          <section className="bg-[#0F141D] border border-[#1F2A3C] rounded-lg p-5 space-y-4">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#1F2A3C]">
              <div className="flex items-center gap-2">
                <HardDrive className="w-4 h-4 text-[#60A5FA]" />
                <h2 className="text-sm font-semibold text-white">Хранилище и циклическая запись</h2>
              </div>
              <button
                type="button"
                onClick={handleOpenArchiveFolder}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium bg-[#151C28] hover:bg-[#1F2A3C] border border-[#243247] rounded text-[#CBD5E1]"
              >
                <FolderOpen className="w-3.5 h-3.5 text-[#60A5FA]" />
                Папка архива
              </button>
            </div>

            {/* Real Disk Usage Bar */}
            <div>
              <div className="flex justify-between text-xs mb-1.5">
                <span className="text-[#8B9BB4]">Занято кольцевым буфером</span>
                <span className="font-mono tabular-nums text-white">
                  {formatBytes(usedBytes)} / {formatBytes(maxBytes)} ({usedPercent}%)
                </span>
              </div>
              <div className="h-2 bg-[#080B10] border border-[#1F2A3C] rounded-full overflow-hidden">
                <div style={{ width: `${usedPercent}%` }} className="h-full bg-[#2563EB] transition-all" />
              </div>
              {archiveStats?.archiveDir && (
                <p className="mt-1.5 text-[11px] font-mono text-[#64748B] truncate" title={archiveStats.archiveDir}>
                  {archiveStats.archiveDir}
                </p>
              )}
            </div>

            {/* Retention Policy Mode Selector */}
            <div>
              <label className="block text-xs text-[#8B9BB4] mb-1.5">Ограничение хранения записей</label>
              <div className="grid grid-cols-3 gap-1 p-0.5 bg-[#080B10] border border-[#1F2A3C] rounded-md">
                {(
                  [
                    { id: 'time', label: 'По времени' },
                    { id: 'storage', label: 'По объёму' },
                    { id: 'both', label: 'Оба лимита' },
                  ] as Array<{ id: RetentionMode; label: string }>
                ).map((mode) => (
                  <button
                    key={mode.id}
                    type="button"
                    onClick={() => setDraft({ ...draft, retentionMode: mode.id, cyclicOverwrite: true })}
                    className={`py-1.5 text-xs font-medium rounded transition-colors ${
                      draft.retentionMode === mode.id
                        ? 'bg-[#2563EB] text-white'
                        : 'text-[#8B9BB4] hover:text-white'
                    }`}
                  >
                    {mode.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Time Retention Input + Quick Presets */}
            {(draft.retentionMode === 'time' || draft.retentionMode === 'both') && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs text-[#8B9BB4] flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5 text-[#60A5FA]" />
                    Хранить последние (минут)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={43200}
                    value={draft.retentionMinutes}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        retentionMinutes: Math.max(1, Number(e.target.value) || 5),
                      })
                    }
                    className="w-24 bg-[#080B10] border border-[#243247] rounded px-2.5 py-1 text-xs font-mono tabular-nums text-white text-right"
                  />
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {[
                    { m: 5, label: '5 мин' },
                    { m: 15, label: '15 мин' },
                    { m: 30, label: '30 мин' },
                    { m: 60, label: '1 ч' },
                    { m: 360, label: '6 ч' },
                    { m: 1440, label: '24 ч' },
                    { m: 10080, label: '7 дн' },
                  ].map((p) => (
                    <button
                      key={p.m}
                      type="button"
                      onClick={() => setDraft({ ...draft, retentionMinutes: p.m })}
                      className={`px-2 py-1 text-[11px] font-mono tabular-nums rounded border transition-colors ${
                        draft.retentionMinutes === p.m
                          ? 'bg-[#1E3A8A]/60 border-[#3B82F6] text-white'
                          : 'bg-[#151C28] border-[#243247] text-[#CBD5E1] hover:text-white'
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Storage Quota Input + Quick Presets */}
            {(draft.retentionMode === 'storage' || draft.retentionMode === 'both') && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs text-[#8B9BB4]">Максимальный объём архива (МБ)</label>
                  <input
                    type="number"
                    min={50}
                    max={32000000}
                    value={draft.maxStorageMb}
                    onChange={(e) => {
                      const mb = Math.max(50, Number(e.target.value) || 1024);
                      setDraft({ ...draft, maxStorageMb: mb, maxStorageGb: Number((mb / 1024).toFixed(2)) });
                    }}
                    className="w-28 bg-[#080B10] border border-[#243247] rounded px-2.5 py-1 text-xs font-mono tabular-nums text-white text-right"
                  />
                </div>
                <div className="flex flex-wrap gap-1.5">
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
                      onClick={() =>
                        setDraft({ ...draft, maxStorageMb: p.mb, maxStorageGb: Number((p.mb / 1024).toFixed(2)) })
                      }
                      className={`px-2 py-1 text-[11px] font-mono tabular-nums rounded border transition-colors ${
                        draft.maxStorageMb === p.mb
                          ? 'bg-[#1E3A8A]/60 border-[#3B82F6] text-white'
                          : 'bg-[#151C28] border-[#243247] text-[#CBD5E1] hover:text-white'
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Segment Duration & Recording Quality */}
            <div className="grid grid-cols-2 gap-3 pt-1">
              <div>
                <label className="block text-xs text-[#8B9BB4] mb-1">Длина сегмента MP4</label>
                <select
                  value={draft.segmentDurationSec}
                  onChange={(e) => setDraft({ ...draft, segmentDurationSec: Number(e.target.value) })}
                  className="w-full bg-[#080B10] border border-[#1F2A3C] rounded px-2.5 py-1.5 text-xs font-mono text-white"
                >
                  <option value={10}>10 сек (макс. точность)</option>
                  <option value={15}>15 сек (рекомендуется)</option>
                  <option value={30}>30 сек</option>
                  <option value={60}>60 сек</option>
                </select>
              </div>
              <div>
                <label className="block text-xs text-[#8B9BB4] mb-1">Поток для записи</label>
                <select
                  value={draft.recordingQuality}
                  onChange={(e) =>
                    setDraft({ ...draft, recordingQuality: e.target.value === 'sub' ? 'sub' : 'main' })
                  }
                  className="w-full bg-[#080B10] border border-[#1F2A3C] rounded px-2.5 py-1.5 text-xs text-white"
                >
                  <option value="main">Основной поток (HD)</option>
                  <option value="sub">Дополнительный (SD)</option>
                </select>
              </div>
            </div>

            <label className="flex items-center justify-between gap-3 pt-1 cursor-pointer">
              <div>
                <div className="text-xs font-medium text-white">Автоочистка старых сегментов (кольцо)</div>
                <div className="text-[11px] text-[#8B9BB4]">
                  Удалять устаревшие файлы по выбранному лимиту (сохранённые клипы не трогаются)
                </div>
              </div>
              <input
                type="checkbox"
                checked={draft.cyclicOverwrite}
                onChange={(e) => setDraft({ ...draft, cyclicOverwrite: e.target.checked })}
                className="w-4 h-4 accent-[#2563EB]"
              />
            </label>

            <div className="pt-2 border-t border-[#1F2A3C] flex items-center justify-between">
              <button
                type="button"
                disabled={clearing || (archiveStats?.segmentCount ?? 0) === 0}
                onClick={async () => {
                  setClearing(true);
                  try {
                    await onClearArchive();
                  } finally {
                    setClearing(false);
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#1A1114] hover:bg-[#2A1215] border border-[#7F1D1D]/70 disabled:opacity-40 text-[#FCA5A5] rounded"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Очистить кольцевой архив
              </button>
              <span className="text-[11px] text-[#64748B] font-mono tabular-nums">
                Запись без перекодирования (0% CPU)
              </span>
            </div>
          </section>

          {/* Hardware Acceleration & Windows Integration */}
          <section className="bg-[#0F141D] border border-[#1F2A3C] rounded-lg p-5 space-y-4">
            <div className="flex items-center gap-2 pb-3 border-b border-[#1F2A3C]">
              <Cpu className="w-4 h-4 text-[#60A5FA]" />
              <h2 className="text-sm font-semibold text-white">Производительность и запуск Windows</h2>
            </div>

            <div>
              <label className="block text-xs text-[#8B9BB4] mb-1">Имя NVR-сервера в сети</label>
              <input
                type="text"
                value={draft.serverName}
                onChange={(e) => setDraft({ ...draft, serverName: e.target.value })}
                className="w-full bg-[#080B10] border border-[#1F2A3C] rounded px-3 py-2 text-xs font-mono text-white"
              />
            </div>

            <div>
              <label className="block text-xs text-[#8B9BB4] mb-1">Аппаратное декодирование видеопотоков</label>
              <select
                value={draft.hardwareAcceleration}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    hardwareAcceleration: e.target.value as NvrSystemSettings['hardwareAcceleration'],
                  })
                }
                className="w-full bg-[#080B10] border border-[#1F2A3C] rounded px-3 py-2 text-xs text-white"
              >
                <option value="d3d11va">Direct3D 11 (D3D11VA — Windows 10/11, рекомендуется)</option>
                <option value="dxva2">DXVA2 (Встроенная графика Intel / AMD)</option>
                <option value="cuda">NVIDIA NVDEC / CUDA</option>
                <option value="cpu">Программное декодирование (CPU)</option>
              </select>
            </div>

            <div>
              <label className="block text-xs text-[#8B9BB4] mb-1">Путь к FFmpeg на Windows (по умолчанию встроенный)</label>
              <input
                type="text"
                value={draft.ffmpegPath}
                onChange={(e) => setDraft({ ...draft, ffmpegPath: e.target.value })}
                className="w-full bg-[#080B10] border border-[#1F2A3C] rounded px-3 py-2 text-xs font-mono text-white"
              />
            </div>

            <div>
              <label className="block text-xs text-[#8B9BB4] mb-1">Подсеть автопоиска по умолчанию</label>
              <input
                type="text"
                value={draft.scanSubnetDefault}
                onChange={(e) => setDraft({ ...draft, scanSubnetDefault: e.target.value })}
                className="w-full bg-[#080B10] border border-[#1F2A3C] rounded px-3 py-2 text-xs font-mono text-white"
              />
            </div>

            <div className="space-y-3 pt-1">
              <label className="flex items-center justify-between gap-3 cursor-pointer">
                <div>
                  <div className="text-xs font-medium text-white">Автозапуск вместе с Windows</div>
                  <div className="text-[11px] text-[#8B9BB4]">Стартовать NVR и запись архива при входе в систему</div>
                </div>
                <input
                  type="checkbox"
                  checked={draft.autoStartWindows}
                  onChange={(e) => setDraft({ ...draft, autoStartWindows: e.target.checked })}
                  className="w-4 h-4 accent-[#2563EB]"
                />
              </label>

              <label className="flex items-center justify-between gap-3 cursor-pointer">
                <div className="flex items-center gap-2">
                  <Monitor className="w-3.5 h-3.5 text-[#8B9BB4]" />
                  <div>
                    <div className="text-xs font-medium text-white">Восстанавливать окна на всех мониторах</div>
                    <div className="text-[11px] text-[#8B9BB4]">Автоматически открывать Экран 1..N на своих дисплеях</div>
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={draft.multiMonitorAutoLaunch}
                  onChange={(e) => setDraft({ ...draft, multiMonitorAutoLaunch: e.target.checked })}
                  className="w-4 h-4 accent-[#2563EB]"
                />
              </label>
            </div>

            <div className="pt-3 border-t border-[#1F2A3C] flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-[11px] text-[#8B9BB4]">
                <ShieldCheck className="w-3.5 h-3.5 text-[#4ADE80]" />
                Vektor NVR v{version} · Локальная работа
              </span>
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 text-white rounded-md"
              >
                <Save className="w-3.5 h-3.5" />
                {saving ? 'Сохранение…' : 'Сохранить настройки'}
              </button>
            </div>
          </section>
        </form>

        {/* Collapsible Windows .exe Packaging & GitHub Actions Guide */}
        <section className="bg-[#0F141D] border border-[#1F2A3C] rounded-lg overflow-hidden">
          <button
            type="button"
            onClick={() => setShowPackagingGuide((v) => !v)}
            className="w-full px-5 py-4 flex items-center justify-between gap-4 text-left hover:bg-[#151C28]/60 transition-colors"
          >
            <div className="flex items-center gap-2.5">
              <Package className="w-4 h-4 text-[#60A5FA] shrink-0" />
              <div>
                <div className="text-sm font-semibold text-white">
                  Сборка Windows (.exe) через GitHub Actions
                </div>
                <div className="text-xs text-[#8B9BB4]">
                  Setup + Portable .exe со встроенным FFmpeg · инструкции для выпуска релизов
                </div>
              </div>
            </div>
            {showPackagingGuide ? (
              <ChevronUp className="w-4 h-4 text-[#8B9BB4] shrink-0" />
            ) : (
              <ChevronDown className="w-4 h-4 text-[#8B9BB4] shrink-0" />
            )}
          </button>

          {showPackagingGuide && (
            <div className="px-5 pb-5 pt-2 border-t border-[#1F2A3C] space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="bg-[#080B10] border border-[#1F2A3C] rounded-md p-3.5">
                  <div className="flex items-center gap-2 text-xs font-semibold text-white">
                    <Package className="w-3.5 h-3.5 text-[#60A5FA]" />
                    <span className="font-mono">Vektor-NVR-Setup-{version}.exe</span>
                  </div>
                  <p className="text-[11px] text-[#8B9BB4] mt-1">
                    Установщик Windows (NSIS x64) с ярлыком на рабочем столе и в меню «Пуск».
                  </p>
                </div>
                <div className="bg-[#080B10] border border-[#1F2A3C] rounded-md p-3.5">
                  <div className="flex items-center gap-2 text-xs font-semibold text-white">
                    <Package className="w-3.5 h-3.5 text-[#4ADE80]" />
                    <span className="font-mono">Vektor-NVR-Portable-{version}.exe</span>
                  </div>
                  <p className="text-[11px] text-[#8B9BB4] mt-1">
                    Автономный файл для Windows 10/11 без установки со встроенным FFmpeg.
                  </p>
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs gap-2">
                  <span className="font-semibold text-[#E2E8F0] flex items-center gap-1.5">
                    <Terminal className="w-3.5 h-3.5 text-[#60A5FA]" />
                    1. Отправка проекта в GitHub
                  </span>
                  <button
                    type="button"
                    onClick={() => handleCopy('push', githubPushCommand, 'Команда отправки в GitHub')}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs bg-[#151C28] hover:bg-[#1F2A3C] border border-[#243247] rounded text-[#E2E8F0] shrink-0"
                  >
                    {copiedId === 'push' ? <Check className="w-3.5 h-3.5 text-[#4ADE80]" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedId === 'push' ? 'Скопировано' : 'Копировать'}
                  </button>
                </div>
                <pre className="bg-[#080B10] border border-[#1F2A3C] rounded-md px-3.5 py-3 text-xs font-mono text-[#93C5FD] overflow-x-auto leading-relaxed">
                  {githubPushCommand}
                </pre>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs gap-2">
                  <span className="font-semibold text-[#E2E8F0] flex items-center gap-1.5">
                    <Tag className="w-3.5 h-3.5 text-[#60A5FA]" />
                    2. Выпуск версии по тегу
                  </span>
                  <button
                    type="button"
                    onClick={() => handleCopy('tag', releaseTagCommand, 'Команда выпуска версии')}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs bg-[#151C28] hover:bg-[#1F2A3C] border border-[#243247] rounded text-[#E2E8F0] shrink-0"
                  >
                    {copiedId === 'tag' ? <Check className="w-3.5 h-3.5 text-[#4ADE80]" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedId === 'tag' ? 'Скопировано' : 'Копировать'}
                  </button>
                </div>
                <div className="bg-[#080B10] border border-[#1F2A3C] rounded-md px-3.5 py-2.5 text-xs font-mono text-[#93C5FD] overflow-x-auto">
                  {releaseTagCommand}
                </div>
                <p className="text-xs text-[#8B9BB4] flex items-start gap-2 pt-1">
                  <GitBranch className="w-3.5 h-3.5 text-[#64748B] shrink-0 mt-0.5" />
                  <span>
                    Запуск без терминала: <span className="text-[#CBD5E1]">Actions → Build Windows EXE (Vektor NVR) → Run workflow</span>.
                  </span>
                </p>
              </div>
            </div>
          )}
        </section>
        </>
        )}
      </div>
    </div>
  );
};
