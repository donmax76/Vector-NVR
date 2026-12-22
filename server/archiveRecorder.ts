import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { ARCHIVE_DIR, CLIPS_DIR, nvrStore } from './store.ts';
import { nvrLog } from './logger.ts';
import type {
  ArchiveStorageStats,
  RecordingSegment,
  SavedClip,
  StreamQuality,
} from '../src/types/nvr.ts';

interface FfmpegInfo {
  bin: string;
  available: boolean;
  bundled: boolean;
}

interface ActiveSegmentBuffer {
  cameraId: string;
  quality: StreamQuality;
  initSeg: Buffer;
  fragments: Buffer[];
  totalBytes: number;
  startedAtMs: number;
  lastChunkAtMs: number;
  segmentType: 'continuous' | 'motion' | 'alarm';
}

function formatLocalDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function minuteOfDayFromDate(d: Date): number {
  return d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60;
}

function sanitizeIdForFile(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48);
}

/**
 * Real cyclic MP4 archive recorder & ring-buffer manager.
 *
 * Design:
 * - Taps directly into the single active RTSP StreamWorker's fMP4 stream (ZERO extra RTSP connections to the DVR!).
 * - Accumulates IDR-aligned fragments for `segmentDurationSec` (default 15s) and remuxes each closed segment
 *   with FFmpeg (`-c copy -movflags +faststart`, ~15ms, 0% video transcode) into a standard playable `.mp4`
 *   with 0-based timestamps so HTML5 `<video>`, VLC, and Windows Media Player seek cleanly.
 * - Continuously enforces rolling retention by TIME (e.g., strictly last 5 minutes), STORAGE SPACE (e.g., 250 MB / 50 GB),
 *   or BOTH, deleting oldest `.mp4` segments automatically without touching protected exported clips.
 */
export class NvrArchiveRecorder {
  private resolveFfmpeg: () => FfmpegInfo;
  private buffers = new Map<string, ActiveSegmentBuffer>();
  private flushingKeys = new Set<string>();
  private maintenanceTimer: ReturnType<typeof setInterval> | null = null;
  private pendingMotionType = new Map<string, { type: 'motion' | 'alarm'; expiresAt: number }>();

  constructor(resolveFfmpeg: () => FfmpegInfo) {
    this.resolveFfmpeg = resolveFfmpeg;
    this.ensureDirs();
    this.reconcileDiskOnStartup();
    this.maintenanceTimer = setInterval(() => {
      void this.flushAgedBuffers();
      this.enforceRetention();
    }, 10_000);
    if (this.maintenanceTimer.unref) this.maintenanceTimer.unref();
  }

  private ensureDirs() {
    for (const dir of [ARCHIVE_DIR, CLIPS_DIR]) {
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
    }
  }

  private reconcileDiskOnStartup() {
    try {
      const knownFiles = new Set(
        nvrStore
          .getPublicState()
          .recordings.map((r) => r.filename)
          .filter((f): f is string => Boolean(f))
      );
      // Clean orphaned temp or untracked files older than 2 minutes in archive dir
      const entries = fs.readdirSync(ARCHIVE_DIR);
      const now = Date.now();
      for (const name of entries) {
        if (name.endsWith('.tmp.fmp4') || name.endsWith('.concat.txt')) {
          const full = path.join(ARCHIVE_DIR, name);
          try {
            const st = fs.statSync(full);
            if (now - st.mtimeMs > 120_000) {
              fs.unlinkSync(full);
            }
          } catch {
            // ignore
          }
        } else if (name.endsWith('.mp4') && !knownFiles.has(name)) {
          const full = path.join(ARCHIVE_DIR, name);
          try {
            const st = fs.statSync(full);
            if (now - st.mtimeMs > 120_000) {
              fs.unlinkSync(full);
            }
          } catch {
            // ignore
          }
        }
      }
      this.enforceRetention();
    } catch {
      // ignore startup reconcile errors
    }
  }

  /**
   * Check whether a camera should currently record based on its `isRecording` flag,
   * recordingMode, and 7x24 schedule matrix.
   */
  shouldRecordCamera(cameraId: string): boolean {
    const cam = nvrStore.getCameraById(cameraId);
    if (!cam || !cam.isRecording || cam.recordingMode === 'off') {
      return false;
    }
    if (cam.recordingMode === 'scheduled') {
      const matrix = nvrStore.getPublicState().schedules[cameraId];
      if (matrix && matrix.length === 7) {
        const now = new Date();
        // JS getDay(): 0=Sun -> index 6; 1=Mon -> index 0
        const dayIdx = (now.getDay() + 6) % 7;
        const hour = now.getHours();
        const cell = matrix[dayIdx]?.[hour] ?? 1;
        if (cell === 0) return false;
        if (cell === 2) {
          const activeMotion = this.pendingMotionType.get(cameraId);
          return Boolean(activeMotion && activeMotion.expiresAt > Date.now());
        }
      }
    }
    if (cam.recordingMode === 'motion') {
      const activeMotion = this.pendingMotionType.get(cameraId);
      return Boolean(activeMotion && activeMotion.expiresAt > Date.now());
    }
    return true;
  }

  /**
   * Called when motion or alarm triggers on a camera so active/next segments are tagged
   * and motion-only recording wakes up for 45 seconds.
   */
  notifyMotionEvent(cameraId: string, type: 'motion' | 'alarm') {
    const expiresAt = Date.now() + 45_000;
    const prev = this.pendingMotionType.get(cameraId);
    const mergedType: 'motion' | 'alarm' =
      prev && prev.expiresAt > Date.now() && prev.type === 'alarm' ? 'alarm' : type;
    this.pendingMotionType.set(cameraId, { type: mergedType, expiresAt });

    for (const buf of this.buffers.values()) {
      if (buf.cameraId === cameraId && buf.segmentType !== 'alarm') {
        buf.segmentType = mergedType;
      }
    }
    nvrStore.markRecentSegmentsType(cameraId, mergedType, 30_000);
  }

  /**
   * Feed an fMP4 fragment directly from StreamWorker (zero extra RTSP connection!).
   */
  ingestMp4Fragment(
    cameraId: string,
    quality: StreamQuality,
    initSeg: Buffer,
    frag: Buffer,
    isKeyframe: boolean
  ) {
    const settings = nvrStore.getPublicState().settings;
    // Record only from the configured recording quality, OR fall back if only one stream is running
    if (!this.shouldRecordCamera(cameraId)) {
      const key = `${cameraId}::${quality}`;
      if (this.buffers.has(key)) {
        void this.finalizeBuffer(key);
      }
      return;
    }

    // Prefer recording the configured quality stream if both main & sub are active
    const key = `${cameraId}::${quality}`;
    const otherKey = `${cameraId}::${quality === 'main' ? 'sub' : 'main'}`;
    if (quality !== settings.recordingQuality && this.buffers.has(otherKey)) {
      return;
    }

    const now = Date.now();
    const targetDurationMs = Math.max(10, Math.min(60, settings.segmentDurationSec || 15)) * 1000;
    const maxSegmentBytes = 28 * 1024 * 1024; // 28 MB safety cap per segment

    let buf = this.buffers.get(key);
    if (!buf) {
      // Wait for an IDR keyframe to start a clean playable segment
      if (!isKeyframe) return;
      const motionTag = this.pendingMotionType.get(cameraId);
      const segType: 'continuous' | 'motion' | 'alarm' =
        motionTag && motionTag.expiresAt > now ? motionTag.type : 'continuous';
      buf = {
        cameraId,
        quality,
        initSeg: Buffer.from(initSeg),
        fragments: [Buffer.from(frag)],
        totalBytes: initSeg.length + frag.length,
        startedAtMs: now,
        lastChunkAtMs: now,
        segmentType: segType,
      };
      this.buffers.set(key, buf);
      return;
    }

    // Rotate cleanly on IDR keyframe once target segment duration (e.g. 15s) or max size is reached
    const elapsedMs = now - buf.startedAtMs;
    if ((isKeyframe && elapsedMs >= targetDurationMs) || buf.totalBytes >= maxSegmentBytes) {
      const completed = buf;
      const motionTag = this.pendingMotionType.get(cameraId);
      const nextSegType: 'continuous' | 'motion' | 'alarm' =
        motionTag && motionTag.expiresAt > now ? motionTag.type : 'continuous';

      // Immediately start the next segment anchored on this IDR keyframe (0 frame gap!)
      this.buffers.set(key, {
        cameraId,
        quality,
        initSeg: Buffer.from(initSeg),
        fragments: [Buffer.from(frag)],
        totalBytes: initSeg.length + frag.length,
        startedAtMs: now,
        lastChunkAtMs: now,
        segmentType: nextSegType,
      });

      void this.persistCompletedSegment(completed, now);
      return;
    }

    buf.fragments.push(Buffer.from(frag));
    buf.totalBytes += frag.length;
    buf.lastChunkAtMs = now;
  }

  /**
   * Flush any open segment buffer for a camera (e.g. when recording stops or worker closes).
   */
  async finalizeCamera(cameraId: string) {
    const keys = Array.from(this.buffers.keys()).filter((k) => k.startsWith(`${cameraId}::`));
    for (const key of keys) {
      await this.finalizeBuffer(key);
    }
  }

  private async finalizeBuffer(key: string) {
    const buf = this.buffers.get(key);
    if (!buf) return;
    this.buffers.delete(key);
    const endedAt = Math.max(buf.lastChunkAtMs, buf.startedAtMs + 1000);
    if (endedAt - buf.startedAtMs >= 1500 && buf.fragments.length >= 2) {
      await this.persistCompletedSegment(buf, endedAt);
    }
  }

  private async flushAgedBuffers() {
    const now = Date.now();
    for (const [key, buf] of this.buffers.entries()) {
      // If no chunks arrived for 12s (e.g., stream paused/reconnecting), flush what we have
      if (now - buf.lastChunkAtMs > 12_000) {
        await this.finalizeBuffer(key);
      }
    }
  }

  private async persistCompletedSegment(buf: ActiveSegmentBuffer, endedAtMs: number) {
    const lockKey = `${buf.cameraId}-${buf.startedAtMs}`;
    if (this.flushingKeys.has(lockKey)) return;
    this.flushingKeys.add(lockKey);

    try {
      this.ensureDirs();
      const segId = `seg-${crypto.randomUUID().slice(0, 10)}`;
      const safeCam = sanitizeIdForFile(buf.cameraId);
      const startDt = new Date(buf.startedAtMs);
      const endDt = new Date(endedAtMs);
      const stamp = `${startDt.getFullYear()}${String(startDt.getMonth() + 1).padStart(2, '0')}${String(
        startDt.getDate()
      ).padStart(2, '0')}_${String(startDt.getHours()).padStart(2, '0')}${String(
        startDt.getMinutes()
      ).padStart(2, '0')}${String(startDt.getSeconds()).padStart(2, '0')}`;

      const finalFilename = `${safeCam}_${stamp}_${segId}.mp4`;
      const finalPath = path.resolve(ARCHIVE_DIR, finalFilename);
      if (!finalPath.startsWith(ARCHIVE_DIR + path.sep)) return;

      const rawFmp4 = Buffer.concat([buf.initSeg, ...buf.fragments]);
      const ff = this.resolveFfmpeg();

      let written = false;
      if (ff.available) {
        const tmpIn = path.resolve(ARCHIVE_DIR, `${segId}.tmp.fmp4`);
        try {
          fs.writeFileSync(tmpIn, rawFmp4);
          const remuxOk = await this.runFfmpegArgs(ff.bin, [
            '-hide_banner',
            '-loglevel',
            'error',
            '-y',
            '-i',
            tmpIn,
            '-c:v',
            'copy',
            '-an',
            '-avoid_negative_ts',
            'make_zero',
            '-movflags',
            '+faststart',
            finalPath,
          ]);
          if (remuxOk && fs.existsSync(finalPath) && fs.statSync(finalPath).size > 1024) {
            written = true;
          }
        } finally {
          try {
            if (fs.existsSync(tmpIn)) fs.unlinkSync(tmpIn);
          } catch {
            // ignore
          }
        }
      }

      if (!written) {
        // Fallback: write raw fMP4 directly if FFmpeg remux fails (still playable in Chromium)
        fs.writeFileSync(finalPath, rawFmp4);
      }

      const stat = fs.statSync(finalPath);
      const durationSec = Math.max(1, Math.round((endedAtMs - buf.startedAtMs) / 1000));
      const startMin = Number(minuteOfDayFromDate(startDt).toFixed(2));
      const endMin = Math.min(1440, Number((startMin + durationSec / 60).toFixed(2)));

      const segment: RecordingSegment = {
        id: segId,
        cameraId: buf.cameraId,
        date: formatLocalDate(startDt),
        startMinute: startMin,
        endMinute: Math.max(startMin + 0.05, endMin),
        type: buf.segmentType,
        sizeMb: Number((stat.size / (1024 * 1024)).toFixed(2)),
        filename: finalFilename,
        startedAt: startDt.toISOString(),
        endedAt: endDt.toISOString(),
        durationSec,
        sizeBytes: stat.size,
        quality: buf.quality,
      };

      nvrStore.addRecordingSegment(segment);
      this.enforceRetention();
    } catch (err) {
      nvrLog.error('SERVER', `Ошибка сохранения MP4-сегмента архива: ${String(err)}`, {
        camera: buf.cameraId,
      });
    } finally {
      this.flushingKeys.delete(lockKey);
    }
  }

  private runFfmpegArgs(bin: string, args: string[], timeoutMs = 20_000): Promise<boolean> {
    return new Promise((resolve) => {
      let settled = false;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        resolve(ok);
      };
      try {
        const proc = spawn(bin, args, {
          shell: false,
          stdio: ['ignore', 'ignore', 'pipe'],
          windowsHide: true,
        });
        const timer = setTimeout(() => {
          try {
            proc.kill('SIGKILL');
          } catch {
            // ignore
          }
          done(false);
        }, timeoutMs);
        proc.on('error', () => {
          clearTimeout(timer);
          done(false);
        });
        proc.on('close', (code) => {
          clearTimeout(timer);
          done(code === 0);
        });
      } catch {
        done(false);
      }
    });
  }

  /**
   * Enforces the user's chosen rolling retention policy:
   * - `time`: keeps only segments within the last `retentionMinutes` (e.g., strictly last 5 minutes).
   * - `storage`: keeps newest segments up to `maxStorageMb` total disk usage.
   * - `both`: enforces BOTH time window AND disk quota.
   */
  enforceRetention(): { deletedCount: number; usedBytes: number } {
    const state = nvrStore.getPublicState();
    const settings = state.settings;
    const allSegments = [...state.recordings];

    // Sort oldest -> newest by endedAt / startedAt
    allSegments.sort((a, b) => {
      const ta = Date.parse(a.endedAt || a.startedAt || '0') || 0;
      const tb = Date.parse(b.endedAt || b.startedAt || '0') || 0;
      return ta - tb;
    });

    const kept: RecordingSegment[] = [];
    const toDelete: RecordingSegment[] = [];

    const now = Date.now();
    const retentionMs = Math.max(1, settings.retentionMinutes || 5) * 60 * 1000;
    const maxBytes = Math.max(50, settings.maxStorageMb || 51200) * 1024 * 1024;
    const enforceTime =
      settings.cyclicOverwrite && (settings.retentionMode === 'time' || settings.retentionMode === 'both');
    const enforceStorage =
      settings.cyclicOverwrite && (settings.retentionMode === 'storage' || settings.retentionMode === 'both');

    // Pass 1: filter missing files and expired time-window segments
    for (const seg of allSegments) {
      if (!seg.filename) {
        toDelete.push(seg);
        continue;
      }
      const fullPath = path.resolve(ARCHIVE_DIR, seg.filename);
      if (!fullPath.startsWith(ARCHIVE_DIR + path.sep) || !fs.existsSync(fullPath)) {
        toDelete.push(seg);
        continue;
      }
      let sizeBytes = seg.sizeBytes || 0;
      if (!sizeBytes) {
        try {
          sizeBytes = fs.statSync(fullPath).size;
          seg.sizeBytes = sizeBytes;
          seg.sizeMb = Number((sizeBytes / (1024 * 1024)).toFixed(2));
        } catch {
          toDelete.push(seg);
          continue;
        }
      }

      const endMs = Date.parse(seg.endedAt || seg.startedAt || '') || now;
      // Keep a small 1-segment cushion so a 5-minute window always covers >= full 5 minutes
      const cushionMs = Math.max(15, settings.segmentDurationSec || 15) * 1000;
      if (enforceTime && now - endMs > retentionMs + cushionMs) {
        toDelete.push(seg);
        continue;
      }
      kept.push(seg);
    }

    // Pass 2: enforce disk quota by evicting oldest segments first
    let usedBytes = kept.reduce((sum, s) => sum + (s.sizeBytes || 0), 0);
    if (enforceStorage && usedBytes > maxBytes) {
      while (kept.length > 0 && usedBytes > maxBytes) {
        const oldest = kept.shift()!;
        usedBytes -= oldest.sizeBytes || 0;
        toDelete.push(oldest);
      }
    }

    // Delete evicted files from disk
    let deletedCount = 0;
    for (const seg of toDelete) {
      if (seg.filename) {
        const fullPath = path.resolve(ARCHIVE_DIR, seg.filename);
        if (fullPath.startsWith(ARCHIVE_DIR + path.sep)) {
          try {
            if (fs.existsSync(fullPath)) {
              fs.unlinkSync(fullPath);
            }
          } catch {
            // ignore unlink errors
          }
        }
      }
      deletedCount += 1;
    }

    if (deletedCount > 0 || state.settings.usedStorageGb !== Number((usedBytes / (1024 * 1024 * 1024)).toFixed(3))) {
      nvrStore.setRecordings(kept, usedBytes);
      if (deletedCount > 0) {
        nvrLog.info(
          'SERVER',
          `Кольцевой буфер архива: удалено устаревших сегментов: ${deletedCount} (занято ${(
            usedBytes /
            (1024 * 1024)
          ).toFixed(1)} МБ)`
        );
      }
    }

    return { deletedCount, usedBytes };
  }

  /**
   * Merges the last N minutes (or a custom time range) of recorded MP4 segments for a camera
   * into a permanent protected `.mp4` clip without re-encoding (`-c copy -movflags +faststart`).
   */
  async exportClip(opts: {
    cameraId: string;
    minutes?: number;
    startIso?: string;
    endIso?: string;
    label?: string;
  }): Promise<{ ok: true; clip: SavedClip } | { ok: false; error: string }> {
    const cam = nvrStore.getCameraById(opts.cameraId);
    if (!cam) {
      return { ok: false, error: 'Камера не найдена' };
    }

    // Flush the active in-progress buffer first so the most recent seconds are included in the clip!
    await this.finalizeCamera(opts.cameraId);

    const now = Date.now();
    const minutes = Math.max(1, Math.min(1440, Number(opts.minutes) || 5));
    const rangeEndMs = opts.endIso ? Date.parse(opts.endIso) || now : now;
    const rangeStartMs = opts.startIso
      ? Date.parse(opts.startIso) || rangeEndMs - minutes * 60 * 1000
      : rangeEndMs - minutes * 60 * 1000;

    const matching = nvrStore
      .getPublicState()
      .recordings.filter((seg) => {
        if (seg.cameraId !== opts.cameraId || !seg.filename) return false;
        const sMs = Date.parse(seg.startedAt || '') || 0;
        const eMs = Date.parse(seg.endedAt || '') || sMs;
        return eMs >= rangeStartMs && sMs <= rangeEndMs;
      })
      .sort((a, b) => (Date.parse(a.startedAt || '0') || 0) - (Date.parse(b.startedAt || '0') || 0));

    const validFiles: Array<{ seg: RecordingSegment; fullPath: string }> = [];
    for (const seg of matching) {
      const fullPath = path.resolve(ARCHIVE_DIR, seg.filename!);
      if (fullPath.startsWith(ARCHIVE_DIR + path.sep) && fs.existsSync(fullPath)) {
        validFiles.push({ seg, fullPath });
      }
    }

    if (validFiles.length === 0) {
      return {
        ok: false,
        error: `За выбранный период (${minutes} мин) пока нет записанных MP4-сегментов для «${cam.name}». Включите запись и подождите ~15 секунд.`,
      };
    }

    this.ensureDirs();
    const clipId = `clip-${crypto.randomUUID().slice(0, 8)}`;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const filename = `${sanitizeIdForFile(cam.id)}_${stamp}_${clipId}.mp4`;
    const outPath = path.resolve(CLIPS_DIR, filename);
    if (!outPath.startsWith(CLIPS_DIR + path.sep)) {
      return { ok: false, error: 'Недопустимый путь сохранения клипа' };
    }

    const ff = this.resolveFfmpeg();
    if (validFiles.length === 1 || !ff.available) {
      // Single segment -> instant lossless file copy
      fs.copyFileSync(validFiles[validFiles.length - 1].fullPath, outPath);
    } else {
      const concatListPath = path.resolve(ARCHIVE_DIR, `${clipId}.concat.txt`);
      const listContent = validFiles
        .map((f) => `file '${f.fullPath.replace(/'/g, "'\\''")}'`)
        .join('\n');
      try {
        fs.writeFileSync(concatListPath, listContent, 'utf8');
        const ok = await this.runFfmpegArgs(
          ff.bin,
          [
            '-hide_banner',
            '-loglevel',
            'error',
            '-y',
            '-f',
            'concat',
            '-safe',
            '0',
            '-i',
            concatListPath,
            '-c',
            'copy',
            '-movflags',
            '+faststart',
            outPath,
          ],
          45_000
        );
        if (!ok || !fs.existsSync(outPath) || fs.statSync(outPath).size < 1024) {
          // Fallback to copying the latest valid segment if concat failed due to codec/resolution change mid-stream
          fs.copyFileSync(validFiles[validFiles.length - 1].fullPath, outPath);
        }
      } finally {
        try {
          if (fs.existsSync(concatListPath)) fs.unlinkSync(concatListPath);
        } catch {
          // ignore
        }
      }
    }

    const stat = fs.statSync(outPath);
    const firstSeg = validFiles[0].seg;
    const lastSeg = validFiles[validFiles.length - 1].seg;
    const totalDurationSec = validFiles.reduce((acc, f) => acc + (f.seg.durationSec || 15), 0);

    const clip: SavedClip = {
      id: clipId,
      cameraId: cam.id,
      cameraName: cam.name,
      filename,
      createdAt: new Date().toISOString(),
      startedAt: firstSeg.startedAt || new Date(rangeStartMs).toISOString(),
      endedAt: lastSeg.endedAt || new Date(rangeEndMs).toISOString(),
      durationSec: totalDurationSec,
      sizeBytes: stat.size,
      label: opts.label || `Последние ${minutes} мин`,
    };

    nvrStore.addSavedClip(clip);
    nvrLog.info(
      'SERVER',
      `Экспортирован клип ${filename} (${totalDurationSec}с, ${(stat.size / (1024 * 1024)).toFixed(2)} МБ)`,
      { camera: cam.name }
    );
    return { ok: true, clip };
  }

  deleteClip(clipId: string): boolean {
    const removed = nvrStore.deleteSavedClip(clipId);
    if (!removed) return false;
    const fullPath = path.resolve(CLIPS_DIR, removed.filename);
    if (fullPath.startsWith(CLIPS_DIR + path.sep) && fs.existsSync(fullPath)) {
      try {
        fs.unlinkSync(fullPath);
      } catch {
        // ignore
      }
    }
    return true;
  }

  clearAllSegments(cameraId?: string): { deletedCount: number } {
    const state = nvrStore.getPublicState();
    const kept: RecordingSegment[] = [];
    let deletedCount = 0;

    for (const seg of state.recordings) {
      if (cameraId && seg.cameraId !== cameraId) {
        kept.push(seg);
        continue;
      }
      if (seg.filename) {
        const fullPath = path.resolve(ARCHIVE_DIR, seg.filename);
        if (fullPath.startsWith(ARCHIVE_DIR + path.sep) && fs.existsSync(fullPath)) {
          try {
            fs.unlinkSync(fullPath);
          } catch {
            // ignore
          }
        }
      }
      deletedCount += 1;
    }

    const usedBytes = kept.reduce((s, r) => s + (r.sizeBytes || 0), 0);
    nvrStore.setRecordings(kept, usedBytes);
    return { deletedCount };
  }

  getStorageStats(): ArchiveStorageStats {
    const state = nvrStore.getPublicState();
    const settings = state.settings;
    let usedBytes = 0;
    let oldest: string | null = null;
    let newest: string | null = null;

    for (const seg of state.recordings) {
      usedBytes += seg.sizeBytes || 0;
      if (seg.startedAt) {
        if (!oldest || seg.startedAt < oldest) oldest = seg.startedAt;
      }
      const endTs = seg.endedAt || seg.startedAt;
      if (endTs) {
        if (!newest || endTs > newest) newest = endTs;
      }
    }

    const clipsBytes = state.clips.reduce((s, c) => s + (c.sizeBytes || 0), 0);
    const activeRecorderCameraIds = Array.from(
      new Set(Array.from(this.buffers.values()).map((b) => b.cameraId))
    );

    return {
      archiveDir: ARCHIVE_DIR,
      clipsDir: CLIPS_DIR,
      usedBytes,
      clipsBytes,
      segmentCount: state.recordings.length,
      clipCount: state.clips.length,
      oldestTimestamp: oldest,
      newestTimestamp: newest,
      activeRecorderCameraIds,
      retentionMode: settings.retentionMode,
      retentionMinutes: settings.retentionMinutes,
      maxStorageMb: settings.maxStorageMb,
    };
  }

  resolveSegmentFilePath(segmentId: string): string | null {
    const seg = nvrStore.getRecordingSegmentById(segmentId);
    if (!seg?.filename) return null;
    const resolved = path.resolve(ARCHIVE_DIR, seg.filename);
    if (!resolved.startsWith(ARCHIVE_DIR + path.sep) || !fs.existsSync(resolved)) {
      return null;
    }
    return resolved;
  }

  resolveClipFilePath(clipId: string): { fullPath: string; filename: string } | null {
    const clip = nvrStore.getSavedClipById(clipId);
    if (!clip?.filename) return null;
    const resolved = path.resolve(CLIPS_DIR, clip.filename);
    if (!resolved.startsWith(CLIPS_DIR + path.sep) || !fs.existsSync(resolved)) {
      return null;
    }
    return { fullPath: resolved, filename: clip.filename };
  }

  async shutdown() {
    if (this.maintenanceTimer) {
      clearInterval(this.maintenanceTimer);
      this.maintenanceTimer = null;
    }
    const keys = Array.from(this.buffers.keys());
    for (const key of keys) {
      await this.finalizeBuffer(key);
    }
  }
}
