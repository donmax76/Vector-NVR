import fs from 'node:fs';
import path from 'node:path';
import { maskCredentialsInText } from './digestAuth.ts';

export type LogLevel = 'INFO' | 'WARN' | 'ERROR';
export type LogSource = 'SERVER' | 'RTSP' | 'FFMPEG' | 'PLAYER' | 'WS' | 'DIAG';

export interface DiagnosticLogEntry {
  id: number;
  ts: string;
  level: LogLevel;
  source: LogSource;
  camera?: string;
  message: string;
  detail?: string;
}

const DATA_DIR = process.env.VEKTOR_DATA_DIR
  ? path.resolve(process.env.VEKTOR_DATA_DIR)
  : path.resolve(process.cwd(), 'data');

export const LOG_FILE_PATH = path.join(DATA_DIR, 'vektor-nvr.log');
const PREV_LOG_FILE_PATH = path.join(DATA_DIR, 'vektor-nvr.prev.log');
const MAX_LOG_FILE_BYTES = 5 * 1024 * 1024;
const MAX_MEMORY_ENTRIES = 1500;

function sanitizeLogText(raw: string): string {
  if (!raw) return '';
  let clean = maskCredentialsInText(String(raw));
  // Extra safety: mask any inline JSON/query password fields
  clean = clean.replace(/("password"\s*:\s*")([^"]*)(")/gi, '$1***$3');
  clean = clean.replace(/(password=)([^&\s]+)/gi, '$1***');
  return clean.replace(/\r?\n/g, ' | ').trim();
}

function formatLine(entry: DiagnosticLogEntry): string {
  const camPart = entry.camera ? ` [${entry.camera}]` : '';
  const detailPart = entry.detail ? ` — ${entry.detail}` : '';
  return `[${entry.ts}] [${entry.level.padEnd(5, ' ')}] [${entry.source.padEnd(6, ' ')}]${camPart} ${entry.message}${detailPart}`;
}

class DiagnosticLogger {
  private entries: DiagnosticLogEntry[] = [];
  private nextId = 1;

  constructor() {
    this.ensureDir();
  }

  private ensureDir() {
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
    } catch {
      // ignore read-only FS
    }
  }

  private rotateIfNeeded() {
    try {
      if (fs.existsSync(LOG_FILE_PATH)) {
        const stat = fs.statSync(LOG_FILE_PATH);
        if (stat.size >= MAX_LOG_FILE_BYTES) {
          try {
            if (fs.existsSync(PREV_LOG_FILE_PATH)) {
              fs.unlinkSync(PREV_LOG_FILE_PATH);
            }
            fs.renameSync(LOG_FILE_PATH, PREV_LOG_FILE_PATH);
          } catch {
            fs.writeFileSync(LOG_FILE_PATH, '', 'utf8');
          }
        }
      }
    } catch {
      // ignore
    }
  }

  log(
    level: LogLevel,
    source: LogSource,
    message: string,
    opts?: { camera?: string; detail?: string; ts?: string }
  ): DiagnosticLogEntry {
    const entry: DiagnosticLogEntry = {
      id: this.nextId++,
      ts: opts?.ts && /^\d{4}-\d{2}-\d{2}T/.test(opts.ts) ? opts.ts : new Date().toISOString(),
      level,
      source,
      camera: opts?.camera ? sanitizeLogText(opts.camera).slice(0, 64) : undefined,
      message: sanitizeLogText(message).slice(0, 1200),
      detail: opts?.detail ? sanitizeLogText(opts.detail).slice(0, 2000) : undefined,
    };

    this.entries.push(entry);
    if (this.entries.length > MAX_MEMORY_ENTRIES) {
      this.entries.splice(0, this.entries.length - MAX_MEMORY_ENTRIES);
    }

    try {
      this.ensureDir();
      this.rotateIfNeeded();
      fs.appendFileSync(LOG_FILE_PATH, `${formatLine(entry)}\n`, 'utf8');
    } catch {
      // ignore disk write failures
    }

    return entry;
  }

  info(source: LogSource, message: string, opts?: { camera?: string; detail?: string }) {
    return this.log('INFO', source, message, opts);
  }

  warn(source: LogSource, message: string, opts?: { camera?: string; detail?: string }) {
    return this.log('WARN', source, message, opts);
  }

  error(source: LogSource, message: string, opts?: { camera?: string; detail?: string }) {
    return this.log('ERROR', source, message, opts);
  }

  getEntries(limit = 500): DiagnosticLogEntry[] {
    const capped = Math.max(1, Math.min(MAX_MEMORY_ENTRIES, limit));
    return this.entries.slice(-capped);
  }

  getErrorCount(): number {
    let count = 0;
    for (const e of this.entries) {
      if (e.level === 'ERROR') count += 1;
    }
    return count;
  }

  getFileSizeBytes(): number {
    try {
      if (fs.existsSync(LOG_FILE_PATH)) {
        return fs.statSync(LOG_FILE_PATH).size;
      }
    } catch {
      // ignore
    }
    return 0;
  }

  clear() {
    this.entries = [];
    try {
      this.ensureDir();
      fs.writeFileSync(LOG_FILE_PATH, '', 'utf8');
    } catch {
      // ignore
    }
    this.info('SERVER', 'Лог-файл очищен пользователем');
  }

  buildExportText(header: {
    appVersion: string;
    platform: string;
    nodeVersion: string;
    isElectron: boolean;
    ffmpegBin: string;
    ffmpegAvailable: boolean;
    ffmpegVersion: string;
    camerasSummary: Array<{
      name: string;
      ip: string;
      port: number;
      channel?: number;
      quality: string;
      transport: string;
      brand: string;
    }>;
  }): string {
    const lines: string[] = [
      '========================================================================',
      `Vektor NVR Diagnostic Log — exported ${new Date().toISOString()}`,
      `App: v${header.appVersion} | Platform: ${header.platform} | Node: ${header.nodeVersion} | Electron: ${header.isElectron}`,
      `FFmpeg: ${header.ffmpegBin} (available=${header.ffmpegAvailable}) | ${header.ffmpegVersion}`,
      `Log file: ${LOG_FILE_PATH}`,
      `Cameras (${header.camerasSummary.length}):`,
      ...header.camerasSummary.map(
        (c) =>
          `  - ${c.name} | ${c.ip}:${c.port}${c.channel ? ` (ch ${c.channel})` : ''} | brand=${c.brand} | quality=${c.quality} | transport=${c.transport}`
      ),
      '========================================================================',
      '',
    ];

    // Prefer full disk file tail (up to last 250 KB) if available so multi-session errors are preserved
    try {
      if (fs.existsSync(LOG_FILE_PATH)) {
        const raw = fs.readFileSync(LOG_FILE_PATH, 'utf8');
        if (raw.trim().length > 0) {
          const tail = raw.length > 250_000 ? `... [обрезаны старые записи] ...\n${raw.slice(-250_000)}` : raw;
          lines.push(tail.trimEnd());
          return `${lines.join('\n')}\n`;
        }
      }
    } catch {
      // fallback to memory entries
    }

    for (const entry of this.entries) {
      lines.push(formatLine(entry));
    }
    return `${lines.join('\n')}\n`;
  }
}

export const nvrLog = new DiagnosticLogger();
