import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  FileText,
  FolderOpen,
  Loader2,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';

interface LogEntryDto {
  id: number;
  ts: string;
  level: 'INFO' | 'WARN' | 'ERROR';
  source: 'SERVER' | 'RTSP' | 'FFMPEG' | 'PLAYER' | 'WS' | 'DIAG';
  camera?: string;
  message: string;
  detail?: string;
}

interface LogsApiResponse {
  logFilePath: string;
  sizeBytes: number;
  totalEntries: number;
  errorCount: number;
  ffmpegVersion: string;
  entries: LogEntryDto[];
  text: string;
}

type LogFilterTab = 'all' | 'errors' | 'rtsp' | 'player';

interface DiagnosticLogModalProps {
  open: boolean;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 Б';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} МБ`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} КБ`;
  return `${bytes} Б`;
}

function formatTime(iso: string): string {
  const idx = iso.indexOf('T');
  if (idx >= 0) {
    return iso.slice(idx + 1, idx + 13);
  }
  return iso.slice(0, 12);
}

export const DiagnosticLogModal: React.FC<DiagnosticLogModalProps> = ({ open, onClose, onNotify }) => {
  const [data, setData] = useState<LogsApiResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filterTab, setFilterTab] = useState<LogFilterTab>('all');
  const [copied, setCopied] = useState(false);
  const [clearing, setClearing] = useState(false);

  const desktopApi = (
    window as unknown as {
      vektorDesktop?: {
        isElectron?: boolean;
        openLogFolder?: () => Promise<{ opened: boolean; path?: string }>;
      };
    }
  ).vektorDesktop;

  const fetchLogs = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await fetch('/api/logs?limit=600');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as LogsApiResponse;
      setData(json);
      setError(null);
    } catch (err) {
      if (!silent) setError(`Не удалось загрузить журнал: ${String(err)}`);
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void fetchLogs(false);
    const timer = window.setInterval(() => {
      void fetchLogs(true);
    }, 2500);
    return () => window.clearInterval(timer);
  }, [open, fetchLogs]);

  const filteredEntries = useMemo(() => {
    const list = data?.entries || [];
    const reversed = [...list].reverse();
    switch (filterTab) {
      case 'errors':
        return reversed.filter((e) => e.level === 'ERROR' || e.level === 'WARN');
      case 'rtsp':
        return reversed.filter(
          (e) => e.source === 'RTSP' || e.source === 'FFMPEG' || e.source === 'DIAG' || e.source === 'SERVER'
        );
      case 'player':
        return reversed.filter((e) => e.source === 'PLAYER' || e.source === 'WS');
      default:
        return reversed;
    }
  }, [data, filterTab]);

  if (!open) return null;

  const handleDownload = () => {
    const link = document.createElement('a');
    link.href = '/api/logs/download';
    link.download = 'vektor-nvr.log';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    onNotify('Лог-файл vektor-nvr.log сохранён — отправьте его для точного разбора проблемы');
  };

  const handleCopyAll = async () => {
    const textToCopy = data?.text || '';
    if (!textToCopy) return;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(textToCopy);
      } else {
        const ta = document.createElement('textarea');
        ta.value = textToCopy;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setCopied(true);
      onNotify('Полный диагностический лог скопирован в буфер обмена (пароли скрыты)');
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      onNotify('Не удалось скопировать в буфер — используйте кнопку «Скачать .log»');
    }
  };

  const handleOpenFolder = async () => {
    if (!desktopApi?.openLogFolder) return;
    try {
      await desktopApi.openLogFolder();
    } catch {
      onNotify('Не удалось открыть папку с логами');
    }
  };

  const handleClearLogs = async () => {
    if (clearing) return;
    setClearing(true);
    try {
      await fetch('/api/logs', { method: 'DELETE' });
      await fetchLogs(false);
      onNotify('Лог-файл очищен');
    } catch (err) {
      onNotify(`Не удалось очистить лог: ${String(err)}`);
    } finally {
      setClearing(false);
    }
  };

  const tabs: Array<{ id: LogFilterTab; label: string }> = [
    { id: 'all', label: `Все (${data?.entries.length || 0})` },
    { id: 'errors', label: `Ошибки и предупреждения (${data?.errorCount || 0})` },
    { id: 'rtsp', label: 'RTSP / FFmpeg' },
    { id: 'player', label: 'Видеоплеер / WS' },
  ];

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-4xl h-[84vh] flex flex-col bg-[#11161F] border border-[#263246] rounded-lg shadow-2xl overflow-hidden"
      >
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-[#222C3D] flex items-center justify-between gap-3 bg-[#0D121A]">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-white flex items-center gap-2">
              <FileText className="w-4 h-4 text-[#60A5FA] shrink-0" />
              Единый диагностический лог Vektor NVR
              {data && data.errorCount > 0 && (
                <span className="px-1.5 py-0.5 text-[10px] font-mono font-semibold bg-[#7F1D1D]/70 border border-[#EF4444]/60 text-[#FECACA] rounded">
                  Ошибок: {data.errorCount}
                </span>
              )}
            </h2>
            <p className="text-[11px] font-mono text-[#94A3B8] mt-0.5 truncate">
              {data ? `${data.logFilePath} · ${formatBytes(data.sizeBytes)} · пароли автоматически скрыты (***)` : 'Загрузка…'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-[#94A3B8] hover:text-white hover:bg-[#1E293B] rounded transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Action & Filter Toolbar */}
        <div className="px-5 py-2.5 border-b border-[#222C3D] bg-[#0F141D] flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1 flex-wrap">
            {tabs.map((tab) => {
              const active = filterTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilterTab(tab.id)}
                  className={`px-2.5 py-1 text-xs font-medium rounded border transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-[#1E3A8A]/50 border-[#2563EB] text-white'
                      : 'bg-[#0A0D12] border-[#222C3D] text-[#94A3B8] hover:text-white hover:border-[#334155]'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              type="button"
              onClick={handleDownload}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              Скачать .log
            </button>

            <button
              type="button"
              onClick={() => void handleCopyAll()}
              disabled={!data?.text}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium bg-[#171E2B] hover:bg-[#222E42] border border-[#263246] text-[#E2E8F0] rounded transition-colors whitespace-nowrap disabled:opacity-50"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-[#4ADE80]" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? 'Скопировано' : 'Копировать всё'}
            </button>

            {desktopApi?.openLogFolder && (
              <button
                type="button"
                onClick={() => void handleOpenFolder()}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium bg-[#171E2B] hover:bg-[#222E42] border border-[#263246] text-[#CBD5E1] hover:text-white rounded transition-colors whitespace-nowrap"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                Открыть папку
              </button>
            )}

            <button
              type="button"
              title="Обновить лог"
              onClick={() => void fetchLogs(false)}
              className="p-1.5 bg-[#171E2B] hover:bg-[#222E42] border border-[#263246] text-[#CBD5E1] hover:text-white rounded transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>

            <button
              type="button"
              title="Очистить лог-файл"
              disabled={clearing}
              onClick={() => void handleClearLogs()}
              className="p-1.5 bg-[#171E2B] hover:bg-[#2A1215] border border-[#263246] hover:border-[#7F1D1D] text-[#94A3B8] hover:text-[#FCA5A5] rounded transition-colors disabled:opacity-50"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* System / FFmpeg Meta Strip */}
        {data && (
          <div className="px-5 py-1.5 bg-[#0A0D12] border-b border-[#1E2736] flex items-center justify-between gap-3 text-[11px] font-mono text-[#64748B]">
            <span className="truncate">FFmpeg: {data.ffmpegVersion}</span>
            <span className="shrink-0">Автообновление каждые 2.5с · новые записи сверху</span>
          </div>
        )}

        {/* Log Entries */}
        <div className="flex-1 min-h-0 overflow-y-auto bg-[#090C11] p-3 font-mono text-[11px] leading-relaxed">
          {loading && !data && (
            <div className="py-12 flex items-center justify-center gap-2 text-[#94A3B8]">
              <Loader2 className="w-4 h-4 animate-spin text-[#2563EB]" />
              Загрузка диагностического журнала…
            </div>
          )}

          {error && (
            <div className="p-3 bg-[#2A1215] border border-[#7F1D1D] rounded text-[#FCA5A5] flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              {error}
            </div>
          )}

          {!error && data && filteredEntries.length === 0 && (
            <div className="py-12 text-center text-[#64748B]">
              В выбранной категории пока нет записей.
            </div>
          )}

          {filteredEntries.length > 0 && (
            <div className="space-y-1">
              {filteredEntries.map((entry) => {
                const levelStyle =
                  entry.level === 'ERROR'
                    ? 'text-[#FCA5A5] bg-[#2A1215]/70 border-[#7F1D1D]/70'
                    : entry.level === 'WARN'
                    ? 'text-[#FDE68A] bg-[#291B0C]/60 border-[#78350F]/60'
                    : 'text-[#CBD5E1] bg-[#0D121A] border-[#1A2230]';

                const badgeColor =
                  entry.level === 'ERROR'
                    ? 'text-[#F87171]'
                    : entry.level === 'WARN'
                    ? 'text-[#FBBF24]'
                    : 'text-[#60A5FA]';

                return (
                  <div
                    key={entry.id}
                    className={`px-2.5 py-1.5 rounded border ${levelStyle}`}
                  >
                    <div className="flex items-start gap-2">
                      <span className="text-[#64748B] shrink-0 tabular-nums">{formatTime(entry.ts)}</span>
                      <span className={`font-bold shrink-0 w-11 ${badgeColor}`}>{entry.level}</span>
                      <span className="text-[#93C5FD] shrink-0 w-14">[{entry.source}]</span>
                      <div className="min-w-0 flex-1 break-words">
                        {entry.camera && (
                          <span className="text-[#E2E8F0] font-semibold mr-1.5">[{entry.camera}]</span>
                        )}
                        <span>{entry.message}</span>
                        {entry.detail && (
                          <div className="mt-0.5 text-[10.5px] text-[#94A3B8] break-all">
                            {entry.detail}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
