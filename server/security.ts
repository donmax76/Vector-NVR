import fs from 'node:fs';
import path from 'node:path';
import type http from 'node:http';
import type express from 'express';
import { isPrivateLanIpv4 } from './digestAuth.ts';

/**
 * Determines whether an incoming HTTP/WS request originates directly from
 * localhost or the local private LAN (RFC 1918), without traversing a reverse
 * proxy or public tunnel (Cloudflare Tunnel, nginx, etc.).
 */
export function isLocalLanRequest(req: http.IncomingMessage): boolean {
  if (
    req.headers['cf-connecting-ip'] ||
    req.headers['x-forwarded-for'] ||
    req.headers['x-real-ip'] ||
    req.headers.forwarded
  ) {
    return false;
  }
  const raw = String(req.socket?.remoteAddress || '').trim();
  const normalized = raw.startsWith('::ffff:') ? raw.slice(7) : raw;
  if (normalized === '127.0.0.1' || normalized === '::1') return true;
  return isPrivateLanIpv4(normalized);
}

/**
 * Extracts a normalized client identifier for rate limiting.
 */
export function getClientRateLimitKey(req: http.IncomingMessage): string {
  const cfIp = req.headers['cf-connecting-ip'];
  if (typeof cfIp === 'string' && cfIp.trim()) {
    return `cf:${cfIp.trim().slice(0, 64)}`;
  }
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    const first = xff.split(',')[0]?.trim();
    if (first) return `xff:${first.slice(0, 64)}`;
  }
  const raw = String(req.socket?.remoteAddress || 'unknown').trim();
  return `sock:${raw.slice(0, 64)}`;
}

/**
 * Express middleware that restricts administrative NVR routes strictly to
 * direct local/LAN clients so exposing port 3000 through Cloudflare Tunnel
 * for Lampa TV never exposes the NVR admin panel, live feeds, or settings.
 */
export const requireLocalLanAccess: express.RequestHandler = (req, res, next) => {
  if (isLocalLanRequest(req)) {
    next();
    return;
  }
  res.status(403).json({
    ok: false,
    error: 'Административный API Vektor NVR доступен только из локальной сети (LAN/localhost)',
  });
};

/**
 * Adds baseline defensive HTTP headers to responses.
 */
export const applySecurityHeaders: express.RequestHandler = (_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
};

/**
 * Sliding-window brute-force rate limiter for failed authentication attempts.
 */
export class AuthRateLimiter {
  private readonly maxFailures: number;
  private readonly windowMs: number;
  private readonly maxEntries: number;
  private records = new Map<string, { failures: number; resetAt: number }>();

  constructor(opts?: { maxFailures?: number; windowMs?: number; maxEntries?: number }) {
    this.maxFailures = opts?.maxFailures ?? 10;
    this.windowMs = opts?.windowMs ?? 5 * 60 * 1000;
    this.maxEntries = opts?.maxEntries ?? 1024;
  }

  check(key: string): { allowed: boolean; retryAfterSec: number } {
    const now = Date.now();
    const rec = this.records.get(key);
    if (!rec) return { allowed: true, retryAfterSec: 0 };
    if (now >= rec.resetAt) {
      this.records.delete(key);
      return { allowed: true, retryAfterSec: 0 };
    }
    if (rec.failures >= this.maxFailures) {
      return {
        allowed: false,
        retryAfterSec: Math.max(1, Math.ceil((rec.resetAt - now) / 1000)),
      };
    }
    return { allowed: true, retryAfterSec: 0 };
  }

  recordFailure(key: string): void {
    const now = Date.now();
    const rec = this.records.get(key);
    if (!rec || now >= rec.resetAt) {
      if (this.records.size >= this.maxEntries) {
        const firstKey = this.records.keys().next().value;
        if (firstKey) this.records.delete(firstKey);
      }
      this.records.set(key, { failures: 1, resetAt: now + this.windowMs });
      return;
    }
    rec.failures += 1;
  }

  recordSuccess(key: string): void {
    this.records.delete(key);
  }
}

/**
 * Validates that a user-configured FFmpeg path points strictly to an `ffmpeg`
 * or `ffmpeg.exe` binary (preventing arbitrary binary execution via settings).
 */
export function isAllowedFfmpegBinaryPath(rawPath: string): boolean {
  const trimmed = String(rawPath || '').trim();
  if (!trimmed || trimmed.length > 512) return false;
  if (/[\0\r\n]/.test(trimmed)) return false;

  const base = path.basename(trimmed.replace(/\\/g, '/')).toLowerCase();
  if (base !== 'ffmpeg' && base !== 'ffmpeg.exe') {
    return false;
  }
  return true;
}

/**
 * Verifies that a validated FFmpeg path exists on disk and is a regular file.
 */
export function isExistingAllowedFfmpegFile(rawPath: string): boolean {
  if (!isAllowedFfmpegBinaryPath(rawPath)) return false;
  try {
    const st = fs.statSync(rawPath);
    return st.isFile();
  } catch {
    return false;
  }
}

/**
 * Validates image data URLs strictly to safe raster formats (PNG, JPEG, WebP),
 * rejecting SVG or other active content types to prevent stored XSS.
 */
export function isValidRasterImageDataUrl(value: unknown, maxLength = 6 * 1024 * 1024): value is string {
  if (typeof value !== 'string') return false;
  if (value.length < 32 || value.length > maxLength) return false;
  return /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(value);
}

/**
 * Checks whether a string contains ASCII control characters (including CR/LF/NUL).
 */
export function hasControlChars(value: string): boolean {
  return /[\x00-\x1f\x7f]/.test(value);
}

/**
 * Proper XML entity escaping for SOAP / Hikvision ISAPI payloads.
 */
export function escapeXml(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}
