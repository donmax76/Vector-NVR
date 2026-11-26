import React, { useState } from 'react';
import {
  Check,
  Copy,
  Cpu,
  GitBranch,
  HardDrive,
  Monitor,
  Package,
  Save,
  ShieldCheck,
  Tag,
  Terminal,
} from 'lucide-react';
import type { NvrSystemSettings } from '../types/nvr';

interface SystemWindowsViewProps {
  settings: NvrSystemSettings;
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
  onNotify: (msg: string) => void;
}

export const SystemWindowsView: React.FC<SystemWindowsViewProps> = ({
  settings,
  runtime,
  cameraCount,
  screenCount,
  onSaveSettings,
  onNotify,
}) => {
  const [draft, setDraft] = useState<NvrSystemSettings>(settings);
  const [saving, setSaving] = useState(false);
  const [copiedId, setCopiedId] = useState<'push' | 'tag' | null>(null);

  const usedPercent = Math.min(100, Math.round((draft.usedStorageGb / Math.max(1, draft.maxStorageGb)) * 100));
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
      onNotify('Системные настройки NVR сохранены');
    } finally {
      setSaving(false);
    }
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
      ? 'Готов к трансляции'
      : 'Встраивается в .exe при сборке';

  return (
    <div className="flex-1 overflow-y-auto bg-[#0A0D12] p-6">
      <div className="max-w-5xl mx-auto space-y-6">
        {/* GitHub Actions Windows .exe Cloud Packaging & Versioning */}
        <section className="bg-[#11161F] border border-[#222C3D] rounded-lg p-6">
          <div className="flex flex-wrap items-start justify-between gap-4 pb-5 border-b border-[#222C3D]">
            <div>
              <h1 className="text-lg font-semibold text-white">
                Сборка Windows (.exe) на GitHub и версионность
              </h1>
              <p className="text-xs text-[#94A3B8] mt-1 max-w-2xl">
                Проект настроен для автоматической облачной компиляции через GitHub Actions на Windows. После отправки кода в репозиторий GitHub сам соберёт и опубликует в разделе <span className="text-[#E2E8F0] font-medium">Releases</span> два готовых файла со встроенным FFmpeg — скачивать проект или ставить Node.js на компьютер не нужно.
              </p>
            </div>
            <div className="text-right shrink-0">
              <div className="text-[11px] text-[#94A3B8]">Текущая версия</div>
              <div className="mt-0.5 text-base font-mono tabular-nums font-semibold text-white">
                v{version}
              </div>
            </div>
          </div>

          {/* Environment Summary Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-4 py-5 border-b border-[#222C3D]">
            <div>
              <div className="text-[11px] text-[#94A3B8]">Среда запуска</div>
              <div className="mt-1 text-sm font-semibold text-white">
                {runtime.isElectron ? `Windows Desktop v${version}` : 'Веб-превью + локальный сервер'}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-[#94A3B8]">Движок RTSP (FFmpeg)</div>
              <div className={`mt-1 text-sm font-semibold ${runtime.ffmpegAvailable ? 'text-[#16A34A]' : 'text-[#F59E0B]'}`}>
                {ffmpegStatusText}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-[#94A3B8]">Активных камер / Экранов</div>
              <div className="mt-1 text-sm font-mono tabular-nums font-semibold text-white">
                {cameraCount} кам. · {screenCount} экр.
              </div>
            </div>
            <div>
              <div className="text-[11px] text-[#94A3B8]">Файлы в GitHub Releases</div>
              <div className="mt-1 text-sm font-mono font-semibold text-white">
                Setup + Portable (.exe)
              </div>
            </div>
          </div>

          {/* Output Exe Files Preview */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mt-5">
            <div className="bg-[#0A0D12] border border-[#222C3D] rounded-md p-3.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-white">
                <Package className="w-3.5 h-3.5 text-[#60A5FA]" />
                <span className="font-mono">Vektor-NVR-Setup-{version}.exe</span>
              </div>
              <p className="text-[11px] text-[#94A3B8] mt-1">
                Классический установщик Windows (NSIS x64) с выбором папки, ярлыком на рабочем столе и в меню «Пуск».
              </p>
            </div>
            <div className="bg-[#0A0D12] border border-[#222C3D] rounded-md p-3.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-white">
                <Package className="w-3.5 h-3.5 text-[#16A34A]" />
                <span className="font-mono">Vektor-NVR-Portable-{version}.exe</span>
              </div>
              <p className="text-[11px] text-[#94A3B8] mt-1">
                Один автономный запускаемый файл: скачайте на любой ПК с Windows 10/11 и сразу запускайте без установки.
              </p>
            </div>
          </div>

          {/* GitHub Push & Auto-Build Command */}
          <div className="mt-5 space-y-4">
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs gap-2">
                <span className="font-semibold text-[#E2E8F0] flex items-center gap-1.5">
                  <Terminal className="w-3.5 h-3.5 text-[#60A5FA]" />
                  1. Отправка проекта в GitHub (запустит автосборку .exe)
                </span>
                <button
                  type="button"
                  onClick={() => handleCopy('push', githubPushCommand, 'Команда отправки в GitHub')}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs bg-[#171E2B] hover:bg-[#222E42] border border-[#263246] rounded text-[#E2E8F0] shrink-0"
                >
                  {copiedId === 'push' ? <Check className="w-3.5 h-3.5 text-[#16A34A]" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedId === 'push' ? 'Скопировано' : 'Копировать'}
                </button>
              </div>
              <pre className="bg-[#0A0D12] border border-[#222C3D] rounded-md px-3.5 py-3 text-xs font-mono text-[#93C5FD] overflow-x-auto leading-relaxed">
                {githubPushCommand}
              </pre>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs gap-2">
                <span className="font-semibold text-[#E2E8F0] flex items-center gap-1.5">
                  <Tag className="w-3.5 h-3.5 text-[#60A5FA]" />
                  2. Выпуск конкретной версии (SemVer тег)
                </span>
                <button
                  type="button"
                  onClick={() => handleCopy('tag', releaseTagCommand, 'Команда выпуска версии')}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs bg-[#171E2B] hover:bg-[#222E42] border border-[#263246] rounded text-[#E2E8F0] shrink-0"
                >
                  {copiedId === 'tag' ? <Check className="w-3.5 h-3.5 text-[#16A34A]" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedId === 'tag' ? 'Скопировано' : 'Копировать'}
                </button>
              </div>
              <div className="bg-[#0A0D12] border border-[#222C3D] rounded-md px-3.5 py-2.5 text-xs font-mono text-[#93C5FD] overflow-x-auto">
                {releaseTagCommand}
              </div>
              <p className="text-xs text-[#94A3B8] flex items-start gap-2 pt-1">
                <GitBranch className="w-3.5 h-3.5 text-[#64748B] shrink-0 mt-0.5" />
                <span>
                  Также можно задать любой номер версии прямо на сайте GitHub без терминала: откройте <span className="text-[#CBD5E1]">Actions → Build Windows EXE (Vektor NVR) → Run workflow</span> и введите нужную версию (например, <span className="font-mono text-[#CBD5E1]">1.0.2</span>). Готовые <span className="font-mono text-[#CBD5E1]">.exe</span> появятся во вкладке <span className="text-[#CBD5E1]">Releases</span> через 2–4 минуты.
                </span>
              </p>
            </div>
          </div>
        </section>

        {/* Storage, Recording & Hardware Settings Form */}
        <form onSubmit={handleSave} className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Local Archive Storage */}
          <section className="bg-[#11161F] border border-[#222C3D] rounded-lg p-5 space-y-4">
            <div className="flex items-center gap-2 pb-3 border-b border-[#222C3D]">
              <HardDrive className="w-4 h-4 text-[#60A5FA]" />
              <h2 className="text-sm font-semibold text-white">Хранилище архива (Диск Windows)</h2>
            </div>

            <div>
              <div className="flex justify-between text-xs mb-1.5">
                <span className="text-[#94A3B8]">Занято на диске</span>
                <span className="font-mono tabular-nums text-white">
                  {draft.usedStorageGb.toFixed(1)} ГБ / {draft.maxStorageGb} ГБ ({usedPercent}%)
                </span>
              </div>
              <div className="h-2 bg-[#0A0D12] border border-[#222C3D] rounded-full overflow-hidden">
                <div
                  style={{ width: `${usedPercent}%` }}
                  className="h-full bg-[#2563EB] transition-all"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs text-[#94A3B8] mb-1">Папка хранения записей (Windows)</label>
              <input
                type="text"
                value={draft.storagePathWindows}
                onChange={(e) => setDraft({ ...draft, storagePathWindows: e.target.value })}
                className="w-full bg-[#0A0D12] border border-[#222C3D] rounded px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-[#2563EB]"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-[#94A3B8] mb-1">Квота диска (ГБ)</label>
                <input
                  type="number"
                  min={50}
                  max={32000}
                  value={draft.maxStorageGb}
                  onChange={(e) => setDraft({ ...draft, maxStorageGb: Number(e.target.value) })}
                  className="w-full bg-[#0A0D12] border border-[#222C3D] rounded px-3 py-2 text-xs font-mono tabular-nums text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-[#94A3B8] mb-1">Глубина архива (дней)</label>
                <input
                  type="number"
                  min={1}
                  max={365}
                  value={draft.retentionDays}
                  onChange={(e) => setDraft({ ...draft, retentionDays: Number(e.target.value) })}
                  className="w-full bg-[#0A0D12] border border-[#222C3D] rounded px-3 py-2 text-xs font-mono tabular-nums text-white"
                />
              </div>
            </div>

            <label className="flex items-center justify-between gap-3 pt-1 cursor-pointer">
              <div>
                <div className="text-xs font-medium text-white">Циклическая перезапись архива</div>
                <div className="text-[11px] text-[#94A3B8]">
                  Автоматически удалять самые старые сегменты при заполнении квоты
                </div>
              </div>
              <input
                type="checkbox"
                checked={draft.cyclicOverwrite}
                onChange={(e) => setDraft({ ...draft, cyclicOverwrite: e.target.checked })}
                className="w-4 h-4 accent-[#2563EB]"
              />
            </label>
          </section>

          {/* Hardware Acceleration & Windows Integration */}
          <section className="bg-[#11161F] border border-[#222C3D] rounded-lg p-5 space-y-4">
            <div className="flex items-center gap-2 pb-3 border-b border-[#222C3D]">
              <Cpu className="w-4 h-4 text-[#60A5FA]" />
              <h2 className="text-sm font-semibold text-white">Производительность и запуск Windows</h2>
            </div>

            <div>
              <label className="block text-xs text-[#94A3B8] mb-1">Имя NVR-сервера в сети</label>
              <input
                type="text"
                value={draft.serverName}
                onChange={(e) => setDraft({ ...draft, serverName: e.target.value })}
                className="w-full bg-[#0A0D12] border border-[#222C3D] rounded px-3 py-2 text-xs font-mono text-white"
              />
            </div>

            <div>
              <label className="block text-xs text-[#94A3B8] mb-1">Аппаратное декодирование видеопотоков</label>
              <select
                value={draft.hardwareAcceleration}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    hardwareAcceleration: e.target.value as NvrSystemSettings['hardwareAcceleration'],
                  })
                }
                className="w-full bg-[#0A0D12] border border-[#222C3D] rounded px-3 py-2 text-xs text-white"
              >
                <option value="d3d11va">Direct3D 11 (D3D11VA — Windows 10/11, рекомендуется)</option>
                <option value="dxva2">DXVA2 (Встроенная графика Intel / AMD)</option>
                <option value="cuda">NVIDIA NVDEC / CUDA</option>
                <option value="cpu">Программное декодирование (CPU)</option>
              </select>
            </div>

            <div>
              <label className="block text-xs text-[#94A3B8] mb-1">Путь к FFmpeg на Windows (по умолчанию встроенный)</label>
              <input
                type="text"
                value={draft.ffmpegPath}
                onChange={(e) => setDraft({ ...draft, ffmpegPath: e.target.value })}
                className="w-full bg-[#0A0D12] border border-[#222C3D] rounded px-3 py-2 text-xs font-mono text-white"
              />
            </div>

            <div className="space-y-3 pt-1">
              <label className="flex items-center justify-between gap-3 cursor-pointer">
                <div>
                  <div className="text-xs font-medium text-white">Автозапуск вместе с Windows</div>
                  <div className="text-[11px] text-[#94A3B8]">Стартовать NVR и запись архива при входе в систему</div>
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
                  <Monitor className="w-3.5 h-3.5 text-[#94A3B8]" />
                  <div>
                    <div className="text-xs font-medium text-white">Восстанавливать окна на всех мониторах</div>
                    <div className="text-[11px] text-[#94A3B8]">Автоматически открывать Экран 1..N на своих дисплеях</div>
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

            <div className="pt-3 border-t border-[#1E2736] flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-[11px] text-[#94A3B8]">
                <ShieldCheck className="w-3.5 h-3.5 text-[#16A34A]" />
                Vektor NVR v{version} · Автономная работа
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
      </div>
    </div>
  );
};
