import crypto from 'node:crypto';
import http from 'node:http';
import { escapeXml } from './security.ts';

export interface DigestChallenge {
  realm: string;
  nonce: string;
  qop?: string;
  opaque?: string;
  algorithm?: string;
}

export interface HikvisionStreamChannelProfile {
  id: number;
  channelNumber: number;
  quality: 'main' | 'sub';
  codec: 'H.264' | 'H.265' | 'MJPEG' | 'UNKNOWN';
  rawCodec: string;
  width: number;
  height: number;
  maxFrameRate: number;
  smartCodec?: boolean;
}

// Persistent HTTP Keep-Alive agent for high-FPS ISAPI polling and fast metadata checks
const lanKeepAliveAgent = new http.Agent({
  keepAlive: true,
  keepAliveMsecs: 15000,
  maxSockets: 32,
  maxFreeSockets: 16,
});

interface CachedDigestEntry {
  challenge: DigestChallenge;
  nc: number;
  updatedAt: number;
}

interface CachedWebSessionEntry {
  cookie: string;
  ip: string;
  port: number;
  updatedAt: number;
}

const digestCache = new Map<string, CachedDigestEntry>();
const webSessionCache = new Map<string, CachedWebSessionEntry>();
const inFlightWebLogins = new Map<string, Promise<{
  ok: boolean;
  cookie?: string;
  statusCode: number;
  lockStatus?: string;
  unlockTimeSec?: number;
  retryLoginTime?: number;
  error?: string;
}>>();
const picturePathCache = new Map<string, string>();
const channelProfileCache = new Map<
  string,
  { profiles: HikvisionStreamChannelProfile[]; fetchedAt: number }
>();

export interface OnvifProfileStream {
  token: string;
  name: string;
  channelNumber: number;
  quality: 'main' | 'sub';
  codec: 'H.264' | 'H.265' | 'MJPEG' | 'UNKNOWN';
  width: number;
  height: number;
  rtspUri: string;
  maskedUri: string;
}

const onvifUriCache = new Map<
  string,
  { streams: OnvifProfileStream[]; mediaPath?: string; error?: string; fetchedAt: number }
>();

export function isPrivateLanIpv4(ip: string): boolean {
  const parts = String(ip || '').trim().split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b] = parts;
  if (a === 127 || a === 0 || (a === 169 && b === 254)) return false;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

export function encodeRtspCredential(value: string): string {
  // Full RFC-3986 encoding including ! ' ( ) * so special-character passwords never confuse FFmpeg URL parsers
  return encodeURIComponent(value || '').replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

export function maskCredentialsInText(text: string): string {
  if (!text) return '';
  return text.replace(
    /((?:rtsp|http|https):\/\/[^:\s/@]+):([^@\s]+)@/gi,
    '$1:••••••@'
  );
}

export function clearHostAuthCaches(ip: string) {
  const prefix = `${ip}:`;
  for (const key of digestCache.keys()) {
    if (key.startsWith(prefix)) digestCache.delete(key);
  }
  for (const key of webSessionCache.keys()) {
    if (key.startsWith(prefix)) webSessionCache.delete(key);
  }
  for (const key of picturePathCache.keys()) {
    if (key.startsWith(prefix)) picturePathCache.delete(key);
  }
  for (const key of channelProfileCache.keys()) {
    if (key.startsWith(prefix)) channelProfileCache.delete(key);
  }
  for (const key of onvifUriCache.keys()) {
    if (key.startsWith(prefix)) onvifUriCache.delete(key);
  }
}

function md5Hex(input: string): string {
  return crypto.createHash('md5').update(input).digest('hex');
}

function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function shortPasswordFingerprint(password: string): string {
  return sha256Hex(password || '').slice(0, 10);
}

export function parseDigestChallenge(wwwAuthHeader: string): DigestChallenge | null {
  if (!wwwAuthHeader || !/digest/i.test(wwwAuthHeader)) return null;
  const idx = wwwAuthHeader.search(/digest\s+/i);
  const body = idx >= 0 ? wwwAuthHeader.slice(idx + 7) : wwwAuthHeader;

  const params: Record<string, string> = {};
  const regex = /([a-zA-Z0-9_-]+)\s*=\s*(?:"([^"]*)"|([^,\s]+))/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(body)) !== null) {
    const key = match[1].toLowerCase();
    const val = match[2] !== undefined ? match[2] : match[3];
    params[key] = val;
  }

  if (!params.realm || !params.nonce) return null;
  return {
    realm: params.realm,
    nonce: params.nonce,
    qop: params.qop,
    opaque: params.opaque,
    algorithm: params.algorithm,
  };
}

export function buildDigestAuthHeader(params: {
  method: string;
  uri: string;
  username: string;
  password: string;
  challenge: DigestChallenge;
  nc?: string;
  cnonce?: string;
}): string {
  const { method, uri, username, password, challenge } = params;
  const algUpper = (challenge.algorithm || 'MD5').toUpperCase();
  const hashFn = algUpper.startsWith('SHA-256') ? sha256Hex : md5Hex;

  const ha1 = hashFn(`${username}:${challenge.realm}:${password}`);
  const ha2 = hashFn(`${method.toUpperCase()}:${uri}`);

  const nc = params.nc || '00000001';
  const cnonce = params.cnonce || crypto.randomBytes(8).toString('hex');

  const qopList = (challenge.qop || '')
    .split(',')
    .map((q) => q.trim().toLowerCase())
    .filter(Boolean);
  const useAuthQop = qopList.includes('auth');

  let response: string;
  if (useAuthQop) {
    response = hashFn(`${ha1}:${challenge.nonce}:${nc}:${cnonce}:auth:${ha2}`);
  } else {
    response = hashFn(`${ha1}:${challenge.nonce}:${ha2}`);
  }

  const parts = [
    `username="${username.replace(/"/g, '')}"`,
    `realm="${challenge.realm}"`,
    `nonce="${challenge.nonce}"`,
    `uri="${uri}"`,
    `response="${response}"`,
  ];

  if (useAuthQop) {
    parts.push(`qop=auth`, `nc=${nc}`, `cnonce="${cnonce}"`);
  }
  if (challenge.opaque) {
    parts.push(`opaque="${challenge.opaque}"`);
  }
  if (challenge.algorithm) {
    parts.push(`algorithm=${challenge.algorithm}`);
  }

  return `Digest ${parts.join(', ')}`;
}

export interface HikvisionAuthLockInfo {
  lockStatus?: string;
  unlockTimeSec?: number;
  retryLoginTime?: number;
}

export function parseHikvisionAuthLockXml(xml: string): HikvisionAuthLockInfo {
  if (!xml) return {};
  const lockMatch = xml.match(/<lockStatus[^>]*>([^<]+)<\/lockStatus>/i);
  const unlockMatch = xml.match(/<unlockTime[^>]*>(\d+)<\/unlockTime>/i);
  const retryMatch = xml.match(/<retryLoginTime[^>]*>(\d+)<\/retryLoginTime>/i);
  const info: HikvisionAuthLockInfo = {};
  if (lockMatch?.[1]) info.lockStatus = lockMatch[1].trim().toLowerCase();
  if (unlockMatch?.[1]) info.unlockTimeSec = Number(unlockMatch[1]);
  if (retryMatch?.[1]) info.retryLoginTime = Number(retryMatch[1]);
  return info;
}

export function computeHikvisionSessionPasswordHash(params: {
  username: string;
  password: string;
  challenge: string;
  iterations: number;
  salt?: string;
  isIrreversible?: boolean;
}): string {
  const iterations = Math.max(1, Math.min(5000, Math.floor(params.iterations || 100)));
  if (params.isIrreversible && params.salt) {
    let hash = sha256Hex(`${params.username}${params.salt}${params.password}`);
    hash = sha256Hex(`${hash}${params.challenge}`);
    for (let i = 2; i < iterations; i++) {
      hash = sha256Hex(hash);
    }
    return hash;
  }
  let hash = sha256Hex(params.password) + params.challenge;
  hash = sha256Hex(hash);
  for (let i = 1; i < iterations; i++) {
    hash = sha256Hex(hash);
  }
  return hash;
}

export interface HttpDigestResponse {
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
  authUsed: 'none' | 'digest' | 'basic' | 'websession';
  wwwAuthenticate?: string;
  lockStatus?: string;
  unlockTimeSec?: number;
  retryLoginTime?: number;
  error?: string;
}

function sendRawHttp(options: {
  ip: string;
  port: number;
  reqPath: string;
  method: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs: number;
  keepAlive?: boolean;
}): Promise<{ statusCode: number; headers: http.IncomingHttpHeaders; body: Buffer; error?: string }> {
  return new Promise((resolve) => {
    if (!isPrivateLanIpv4(options.ip)) {
      resolve({ statusCode: 0, headers: {}, body: Buffer.alloc(0), error: 'Non-LAN IP blocked' });
      return;
    }

    let settled = false;
    const done = (res: { statusCode: number; headers: http.IncomingHttpHeaders; body: Buffer; error?: string }) => {
      if (settled) return;
      settled = true;
      resolve(res);
    };

    const bodyBuf = options.body ? Buffer.from(options.body, 'utf8') : null;
    const reqHeaders: Record<string, string> = {
      'User-Agent': 'VektorNVR/1.2',
      Connection: options.keepAlive ? 'keep-alive' : 'close',
      ...(options.headers || {}),
    };
    if (bodyBuf) {
      reqHeaders['Content-Length'] = String(bodyBuf.length);
    }

    const req = http.request(
      {
        host: options.ip,
        port: options.port,
        path: options.reqPath,
        method: options.method,
        agent: options.keepAlive ? lanKeepAliveAgent : undefined,
        headers: reqHeaders,
        timeout: options.timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let total = 0;
        const maxBytes = 4 * 1024 * 1024;
        res.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total <= maxBytes) {
            chunks.push(chunk);
          }
        });
        res.on('end', () => {
          done({
            statusCode: res.statusCode || 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
      }
    );

    req.on('timeout', () => {
      req.destroy();
      done({ statusCode: 0, headers: {}, body: Buffer.alloc(0), error: 'HTTP timeout' });
    });

    req.on('error', (err) => {
      done({ statusCode: 0, headers: {}, body: Buffer.alloc(0), error: err.message });
    });

    if (bodyBuf) {
      req.write(bodyBuf);
    }
    req.end();
  });
}

function extractSetCookiePair(headers: http.IncomingHttpHeaders): string | null {
  const raw = headers['set-cookie'];
  if (!raw) return null;
  const list = Array.isArray(raw) ? raw : [raw];
  const pairs: string[] = [];
  for (const item of list) {
    const firstPart = String(item).split(';')[0]?.trim();
    if (firstPart && firstPart.includes('=')) {
      pairs.push(firstPart);
    }
  }
  return pairs.length > 0 ? pairs.join('; ') : null;
}

export async function releaseHostWebSessions(ip: string): Promise<void> {
  const prefix = `${ip}:`;
  const toLogout: Array<{ key: string; entry: CachedWebSessionEntry }> = [];
  for (const [key, entry] of webSessionCache.entries()) {
    if (key.startsWith(prefix)) {
      toLogout.push({ key, entry });
    }
  }
  for (const { key, entry } of toLogout) {
    webSessionCache.delete(key);
    try {
      await sendRawHttp({
        ip: entry.ip,
        port: entry.port,
        reqPath: '/ISAPI/Security/sessionLogout',
        method: 'PUT',
        headers: {
          Cookie: entry.cookie,
          'X-Requested-With': 'XMLHttpRequest',
        },
        timeoutMs: 1200,
        keepAlive: false,
      });
    } catch {
      // best-effort logout
    }
  }
}

export async function loginHikvisionWebSession(params: {
  ip: string;
  port: number;
  username: string;
  password: string;
  timeoutMs?: number;
}): Promise<{
  ok: boolean;
  cookie?: string;
  statusCode: number;
  lockStatus?: string;
  unlockTimeSec?: number;
  retryLoginTime?: number;
  error?: string;
}> {
  const cacheKey = `${params.ip}:${params.port}:${params.username}:${shortPasswordFingerprint(params.password)}`;
  const existingInFlight = inFlightWebLogins.get(cacheKey);
  if (existingInFlight) {
    return existingInFlight;
  }

  const promise = (async () => {
    const timeoutMs = params.timeoutMs || 2800;
    const capRes = await sendRawHttp({
      ip: params.ip,
      port: params.port,
      reqPath: `/ISAPI/Security/sessionLogin/capabilities?username=${encodeURIComponent(params.username)}`,
      method: 'GET',
      timeoutMs,
      keepAlive: false,
    });

    if (capRes.statusCode !== 200) {
      return {
        ok: false,
        statusCode: capRes.statusCode,
        error: capRes.error || `sessionLogin/capabilities HTTP ${capRes.statusCode}`,
      };
    }

    const capXml = capRes.body.toString('utf8');
    const sessionID = extractXmlTag(capXml, 'sessionID');
    const challenge = extractXmlTag(capXml, 'challenge');
    const iterations = Number(extractXmlTag(capXml, 'iterations')) || 100;
    const salt = extractXmlTag(capXml, 'salt');
    const isIrreversibleRaw = extractXmlTag(capXml, 'isIrreversible')?.toLowerCase();
    const isIrreversible = isIrreversibleRaw === 'true' || isIrreversibleRaw === '1';
    const sessionIDVersion = extractXmlTag(capXml, 'sessionIDVersion') || '2';

    if (!sessionID || !challenge) {
      return { ok: false, statusCode: capRes.statusCode, error: 'Неполный XML sessionLogin/capabilities' };
    }

    const passwordHash = computeHikvisionSessionPasswordHash({
      username: params.username,
      password: params.password,
      challenge,
      iterations,
      salt,
      isIrreversible,
    });

    const safeUser = escapeXml(params.username);
    const loginXml =
      `<SessionLogin>` +
      `<userName>${safeUser}</userName>` +
      `<password>${passwordHash}</password>` +
      `<sessionID>${escapeXml(sessionID)}</sessionID>` +
      `<isSessionIDValidLongTerm>false</isSessionIDValidLongTerm>` +
      `<sessionIDVersion>${escapeXml(sessionIDVersion)}</sessionIDVersion>` +
      `</SessionLogin>`;

    const loginRes = await sendRawHttp({
      ip: params.ip,
      port: params.port,
      reqPath: `/ISAPI/Security/sessionLogin?timeStamp=${Date.now()}`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: loginXml,
      timeoutMs,
      keepAlive: false,
    });

    const respXml = loginRes.body.toString('utf8');
    const lockInfo = parseHikvisionAuthLockXml(respXml);
    const cookie = extractSetCookiePair(loginRes.headers);

    if (loginRes.statusCode === 200 && cookie && !/statusValue>\s*401/i.test(respXml)) {
      webSessionCache.set(cacheKey, { cookie, ip: params.ip, port: params.port, updatedAt: Date.now() });
      return { ok: true, cookie, statusCode: 200 };
    }

    return {
      ok: false,
      statusCode: loginRes.statusCode || 401,
      ...lockInfo,
      error: lockInfo.lockStatus === 'lock'
        ? `Учётная запись заблокирована DVR${lockInfo.unlockTimeSec ? ` на ${Math.ceil(lockInfo.unlockTimeSec / 60)} мин` : ''}`
        : 'WebSession отклонил логин/пароль (401)',
    };
  })();

  inFlightWebLogins.set(cacheKey, promise);
  try {
    return await promise;
  } finally {
    inFlightWebLogins.delete(cacheKey);
  }
}

export async function httpRequestWithDigest(params: {
  ip: string;
  port: number;
  reqPath: string;
  method?: string;
  username: string;
  password: string;
  body?: string;
  contentType?: string;
  timeoutMs?: number;
  keepAlive?: boolean;
}): Promise<HttpDigestResponse> {
  const method = params.method || 'GET';
  const timeoutMs = params.timeoutMs || 2500;
  const keepAlive = params.keepAlive ?? (method === 'GET');
  const passFp = shortPasswordFingerprint(params.password);
  const cacheKey = `${params.ip}:${params.port}:${params.username}:${passFp}`;
  const extraHeaders: Record<string, string> = {};
  if (params.contentType) {
    extraHeaders['Content-Type'] = params.contentType;
  }

  // Fast path 0: reuse cached Hikvision WebSession cookie (identical to browser login!)
  const cachedSession = webSessionCache.get(cacheKey);
  if (cachedSession && Date.now() - cachedSession.updatedAt < 10 * 60 * 1000) {
    const sessRes = await sendRawHttp({
      ip: params.ip,
      port: params.port,
      reqPath: params.reqPath,
      method,
      headers: { ...extraHeaders, Cookie: cachedSession.cookie },
      body: params.body,
      timeoutMs,
      keepAlive,
    });
    if (sessRes.statusCode !== 401) {
      cachedSession.updatedAt = Date.now();
      return { ...sessRes, authUsed: 'websession' };
    }
    webSessionCache.delete(cacheKey);
  }

  // Fast path 1: reuse cached Digest nonce so ISAPI frames take 1 RTT instead of 2!
  const cached = digestCache.get(cacheKey);
  if (cached && Date.now() - cached.updatedAt < 5 * 60 * 1000 && (params.username || params.password)) {
    cached.nc += 1;
    const ncHex = cached.nc.toString(16).padStart(8, '0');
    const authHeader = buildDigestAuthHeader({
      method,
      uri: params.reqPath,
      username: params.username,
      password: params.password,
      challenge: cached.challenge,
      nc: ncHex,
    });

    const fastRes = await sendRawHttp({
      ip: params.ip,
      port: params.port,
      reqPath: params.reqPath,
      method,
      headers: { ...extraHeaders, Authorization: authHeader },
      body: params.body,
      timeoutMs,
      keepAlive,
    });

    if (fastRes.statusCode !== 401) {
      return { ...fastRes, authUsed: 'digest' };
    }

    // Stale nonce: parse fresh challenge from 401 and immediately retry once
    const freshAuthRaw = fastRes.headers['www-authenticate'];
    const freshAuth = Array.isArray(freshAuthRaw) ? freshAuthRaw.join(', ') : String(freshAuthRaw || '');
    const freshChallenge = parseDigestChallenge(freshAuth);
    if (freshChallenge) {
      digestCache.set(cacheKey, { challenge: freshChallenge, nc: 1, updatedAt: Date.now() });
      const retryHeader = buildDigestAuthHeader({
        method,
        uri: params.reqPath,
        username: params.username,
        password: params.password,
        challenge: freshChallenge,
        nc: '00000001',
      });
      const retryRes = await sendRawHttp({
        ip: params.ip,
        port: params.port,
        reqPath: params.reqPath,
        method,
        headers: { ...extraHeaders, Authorization: retryHeader },
        body: params.body,
        timeoutMs,
        keepAlive,
      });
      if (retryRes.statusCode !== 401) {
        return { ...retryRes, authUsed: 'digest', wwwAuthenticate: freshAuth };
      }
      digestCache.delete(cacheKey);
    } else {
      digestCache.delete(cacheKey);
    }
  }

  const first = await sendRawHttp({
    ip: params.ip,
    port: params.port,
    reqPath: params.reqPath,
    method,
    headers: extraHeaders,
    body: params.body,
    timeoutMs,
    keepAlive,
  });

  if (first.statusCode !== 401 || (!params.username && !params.password)) {
    return { ...first, authUsed: 'none' };
  }

  const wwwAuthRaw = first.headers['www-authenticate'];
  const wwwAuth = Array.isArray(wwwAuthRaw) ? wwwAuthRaw.join(', ') : String(wwwAuthRaw || '');
  const challenge = parseDigestChallenge(wwwAuth);

  let digestRes: { statusCode: number; headers: http.IncomingHttpHeaders; body: Buffer; error?: string } | null = null;
  if (challenge) {
    digestCache.set(cacheKey, { challenge, nc: 1, updatedAt: Date.now() });
    const authHeader = buildDigestAuthHeader({
      method,
      uri: params.reqPath,
      username: params.username,
      password: params.password,
      challenge,
      nc: '00000001',
    });
    digestRes = await sendRawHttp({
      ip: params.ip,
      port: params.port,
      reqPath: params.reqPath,
      method,
      headers: { ...extraHeaders, Authorization: authHeader },
      body: params.body,
      timeoutMs,
      keepAlive,
    });
    if (digestRes.statusCode !== 401) {
      return { ...digestRes, authUsed: 'digest', wwwAuthenticate: wwwAuth };
    }
    digestCache.delete(cacheKey);
  }

  // Fallback for Hikvision Web GUI 4.0 (V4.30+): authenticate via /ISAPI/Security/sessionLogin (exact browser auth!)
  if (params.reqPath.startsWith('/ISAPI/')) {
    const sessLogin = await loginHikvisionWebSession({
      ip: params.ip,
      port: params.port,
      username: params.username,
      password: params.password,
      timeoutMs: Math.max(timeoutMs, 2800),
    });

    if (sessLogin.ok && sessLogin.cookie) {
      const sessRes = await sendRawHttp({
        ip: params.ip,
        port: params.port,
        reqPath: params.reqPath,
        method,
        headers: { ...extraHeaders, Cookie: sessLogin.cookie },
        body: params.body,
        timeoutMs,
        keepAlive,
      });
      return {
        ...sessRes,
        authUsed: 'websession',
        wwwAuthenticate: wwwAuth,
      };
    }

    if (sessLogin.lockStatus || sessLogin.retryLoginTime !== undefined) {
      return {
        ...(digestRes || first),
        statusCode: 401,
        authUsed: 'websession',
        wwwAuthenticate: wwwAuth,
        lockStatus: sessLogin.lockStatus,
        unlockTimeSec: sessLogin.unlockTimeSec,
        retryLoginTime: sessLogin.retryLoginTime,
        error: sessLogin.error,
      };
    }
  }

  if (digestRes) {
    const lockInfo = parseHikvisionAuthLockXml(digestRes.body.toString('utf8'));
    return {
      ...digestRes,
      authUsed: 'digest',
      wwwAuthenticate: wwwAuth,
      ...lockInfo,
    };
  }

  // Fallback to Basic if server requested Basic auth
  const basic = Buffer.from(`${params.username}:${params.password}`).toString('base64');
  const second = await sendRawHttp({
    ip: params.ip,
    port: params.port,
    reqPath: params.reqPath,
    method,
    headers: { ...extraHeaders, Authorization: `Basic ${basic}` },
    body: params.body,
    timeoutMs,
    keepAlive,
  });
  return { ...second, authUsed: 'basic', wwwAuthenticate: wwwAuth };
}

export interface HikvisionIsapiInfo {
  ok: boolean;
  authFailed: boolean;
  statusCode: number;
  authUsed?: 'none' | 'digest' | 'basic' | 'websession';
  wwwAuthenticate?: string;
  lockStatus?: string;
  unlockTimeSec?: number;
  retryLoginTime?: number;
  model?: string;
  deviceName?: string;
  deviceType?: string;
  firmwareVersion?: string;
  macAddress?: string;
  serialNumber?: string;
  channelCount?: number;
  error?: string;
}

function extractXmlTag(xml: string, tag: string): string | undefined {
  const match = xml.match(new RegExp(`<${tag}[^>]*>([^<]+)</${tag}>`, 'i'));
  return match?.[1]?.trim();
}

function normalizeCodecName(raw: string): 'H.264' | 'H.265' | 'MJPEG' | 'UNKNOWN' {
  const u = (raw || '').toUpperCase();
  if (u.includes('265') || u.includes('HEVC')) return 'H.265';
  if (u.includes('264') || u.includes('AVC')) return 'H.264';
  if (u.includes('MJPEG') || u.includes('JPEG')) return 'MJPEG';
  return 'UNKNOWN';
}

export async function inspectHikvisionStreamingChannels(params: {
  ip: string;
  httpPort: number;
  username: string;
  password: string;
  forceRefresh?: boolean;
}): Promise<HikvisionStreamChannelProfile[]> {
  const port = Number.isInteger(params.httpPort) && params.httpPort > 0 && params.httpPort <= 65535 ? params.httpPort : 80;
  const cacheKey = `${params.ip}:${port}:${params.username}`;
  const cached = channelProfileCache.get(cacheKey);
  if (!params.forceRefresh && cached && Date.now() - cached.fetchedAt < 60_000) {
    return cached.profiles;
  }

  const res = await httpRequestWithDigest({
    ip: params.ip,
    port,
    reqPath: '/ISAPI/Streaming/channels',
    username: params.username,
    password: params.password,
    timeoutMs: 2200,
    keepAlive: true,
  });

  if (res.statusCode !== 200) {
    channelProfileCache.set(cacheKey, { profiles: [], fetchedAt: Date.now() });
    return [];
  }

  const xml = res.body.toString('utf8');
  const blocks = xml.match(/<StreamingChannel\b[\s\S]*?<\/StreamingChannel>/gi) || [];
  const profiles: HikvisionStreamChannelProfile[] = [];

  for (const block of blocks) {
    const idRaw = extractXmlTag(block, 'id');
    const id = Number(idRaw);
    if (!Number.isFinite(id) || id < 101) continue;

    const streamType = id % 100;
    if (streamType !== 1 && streamType !== 2) continue;
    const channelNumber = Math.floor(id / 100);
    if (channelNumber < 1 || channelNumber > 32) continue;

    const rawCodec = extractXmlTag(block, 'videoCodecType') || '';
    const width = Number(extractXmlTag(block, 'videoResolutionWidth')) || 0;
    const height = Number(extractXmlTag(block, 'videoResolutionHeight')) || 0;
    const rawFps = Number(extractXmlTag(block, 'maxFrameRate')) || 0;
    // Hikvision encodes maxFrameRate as FPS * 100 (e.g. 2500 = 25 fps)
    const maxFrameRate = rawFps > 100 ? Math.round(rawFps / 100) : rawFps;
    const smartCodecRaw = (extractXmlTag(block, 'SmartCodec') || extractXmlTag(block, 'H265Plus') || '').toLowerCase();
    const smartCodec = smartCodecRaw === 'true' || smartCodecRaw === '1' || /265\+|264\+/i.test(rawCodec);

    profiles.push({
      id,
      channelNumber,
      quality: streamType === 2 ? 'sub' : 'main',
      codec: normalizeCodecName(rawCodec),
      rawCodec,
      width,
      height,
      maxFrameRate,
      smartCodec,
    });
  }

  channelProfileCache.set(cacheKey, { profiles, fetchedAt: Date.now() });
  return profiles;
}

export async function probeOnvifHttpService(
  ip: string,
  httpPort: number
): Promise<{ active: boolean; statusCode: number; detail: string }> {
  const port = Number.isInteger(httpPort) && httpPort > 0 && httpPort <= 65535 ? httpPort : 80;
  const soapBody = `<?xml version="1.0" encoding="utf-8"?>
<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope">
  <s:Body xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema">
    <GetSystemDateAndTime xmlns="http://www.onvif.org/ver10/device/wsdl"/>
  </s:Body>
</s:Envelope>`;

  const res = await sendRawHttp({
    ip,
    port,
    reqPath: '/onvif/device_service',
    method: 'POST',
    headers: {
      'Content-Type': 'application/soap+xml; charset=utf-8; action="http://www.onvif.org/ver10/device/wsdl/GetSystemDateAndTime"',
    },
    body: soapBody,
    timeoutMs: 1600,
    keepAlive: false,
  });

  const text = res.body.toString('utf8');
  if (res.statusCode === 200 && /GetSystemDateAndTimeResponse|SystemDateAndTime|onvif/i.test(text)) {
    return { active: true, statusCode: 200, detail: `ONVIF-сервис активен на порту ${port} (/onvif/device_service)` };
  }
  if (res.statusCode === 401) {
    return { active: true, statusCode: 401, detail: `ONVIF-сервис активен на порту ${port} (требуется ONVIF-логин)` };
  }
  return {
    active: false,
    statusCode: res.statusCode,
    detail: res.statusCode > 0 ? `ONVIF не активен (HTTP ${res.statusCode})` : res.error || 'ONVIF не отвечает',
  };
}

function buildWsSecurityHeader(username: string, password: string): string {
  if (!username) return '';
  const nonceBytes = crypto.randomBytes(16);
  const created = new Date().toISOString();
  const digest = crypto
    .createHash('sha1')
    .update(Buffer.concat([nonceBytes, Buffer.from(created, 'utf8'), Buffer.from(password || '', 'utf8')]))
    .digest('base64');
  const nonceB64 = nonceBytes.toString('base64');
  const safeUser = escapeXml(username);
  return `<s:Header>
    <Security s:mustUnderstand="1" xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd">
      <UsernameToken>
        <Username>${safeUser}</Username>
        <Password Type="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest">${digest}</Password>
        <Nonce EncodingType="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-soap-message-security-1.0#Base64Binary">${nonceB64}</Nonce>
        <Created xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd">${created}</Created>
      </UsernameToken>
    </Security>
  </s:Header>`;
}

async function sendOnvifSoap(params: {
  ip: string;
  port: number;
  reqPath: string;
  soapAction: string;
  bodyXml: string;
  username: string;
  password: string;
  timeoutMs?: number;
}): Promise<{ statusCode: number; xml: string; error?: string }> {
  const timeoutMs = params.timeoutMs || 3800;
  const envelope = `<?xml version="1.0" encoding="utf-8"?>
<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:trt="http://www.onvif.org/ver10/media/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema" xmlns:tds="http://www.onvif.org/ver10/device/wsdl">
  ${buildWsSecurityHeader(params.username, params.password)}
  <s:Body>${params.bodyXml}</s:Body>
</s:Envelope>`;

  const contentType = `application/soap+xml; charset=utf-8; action="${params.soapAction}"`;
  const first = await sendRawHttp({
    ip: params.ip,
    port: params.port,
    reqPath: params.reqPath,
    method: 'POST',
    headers: { 'Content-Type': contentType },
    body: envelope,
    timeoutMs,
    keepAlive: false,
  });

  if (first.statusCode === 401 && (params.username || params.password)) {
    const wwwAuthRaw = first.headers['www-authenticate'];
    const wwwAuth = Array.isArray(wwwAuthRaw) ? wwwAuthRaw.join(', ') : String(wwwAuthRaw || '');
    const challenge = parseDigestChallenge(wwwAuth);
    if (challenge) {
      const authHeader = buildDigestAuthHeader({
        method: 'POST',
        uri: params.reqPath,
        username: params.username,
        password: params.password,
        challenge,
      });
      const second = await sendRawHttp({
        ip: params.ip,
        port: params.port,
        reqPath: params.reqPath,
        method: 'POST',
        headers: { 'Content-Type': contentType, Authorization: authHeader },
        body: envelope,
        timeoutMs,
        keepAlive: false,
      });
      return { statusCode: second.statusCode, xml: second.body.toString('utf8'), error: second.error };
    }
  }

  return { statusCode: first.statusCode, xml: first.body.toString('utf8'), error: first.error };
}

function injectRtspCreds(rawUri: string, username: string, password: string, mask = false): string {
  const cleaned = rawUri.replace(/&amp;/g, '&').trim();
  if (!cleaned.toLowerCase().startsWith('rtsp://')) return cleaned;
  try {
    const u = new URL(cleaned);
    const hostPort = u.port ? `${u.hostname}:${u.port}` : u.hostname;
    const pathAndQuery = `${u.pathname}${u.search}`;
    if (!username) {
      return `rtsp://${hostPort}${pathAndQuery}`;
    }
    const encUser = encodeRtspCredential(username);
    if (!password) {
      return `rtsp://${encUser}@${hostPort}${pathAndQuery}`;
    }
    const encPass = mask ? '••••••' : encodeRtspCredential(password);
    return `rtsp://${encUser}:${encPass}@${hostPort}${pathAndQuery}`;
  } catch {
    return cleaned;
  }
}

function inferChannelAndQualityFromProfile(
  token: string,
  name: string,
  uri: string,
  index: number
): { channelNumber: number; quality: 'main' | 'sub' } {
  // Hikvision ONVIF tokens/URIs look like Profile_101, Profile_102, /Channels/101, /Channels/202
  const hikMatch =
    uri.match(/channels\/(\d{1,2})0([12])/i) ||
    token.match(/(?:profile[_-]?|ch[_-]?)?(\d{1,2})0([12])\b/i) ||
    name.match(/(\d{1,2})0([12])\b/i);
  if (hikMatch) {
    const ch = Math.max(1, Math.min(32, Number(hikMatch[1])));
    const q = hikMatch[2] === '2' ? 'sub' : 'main';
    return { channelNumber: ch, quality: q };
  }
  const lower = `${token} ${name} ${uri}`.toLowerCase();
  const isSub = lower.includes('sub') || lower.includes('minor') || lower.includes('subtype=1') || index % 2 === 1;
  const chNumMatch = `${token} ${name}`.match(/(?:ch|channel|cam)[_-]?(\d{1,2})/i);
  const channelNumber = chNumMatch ? Math.max(1, Math.min(32, Number(chNumMatch[1]))) : Math.floor(index / 2) + 1;
  return { channelNumber, quality: isSub ? 'sub' : 'main' };
}

export async function fetchOnvifStreamUris(params: {
  ip: string;
  httpPort: number;
  username: string;
  password: string;
  maxChannels?: number;
  forceRefresh?: boolean;
}): Promise<{ streams: OnvifProfileStream[]; mediaPath?: string; error?: string }> {
  const port = Number.isInteger(params.httpPort) && params.httpPort > 0 && params.httpPort <= 65535 ? params.httpPort : 80;
  const cacheKey = `${params.ip}:${port}:${params.username}`;
  const cached = onvifUriCache.get(cacheKey);
  if (!params.forceRefresh && cached && Date.now() - cached.fetchedAt < 60_000) {
    return { streams: cached.streams, mediaPath: cached.mediaPath, error: cached.error };
  }

  // Step 1: Discover Media service XAddr via GetCapabilities
  let mediaPath = '/onvif/Media';
  const capRes = await sendOnvifSoap({
    ip: params.ip,
    port,
    reqPath: '/onvif/device_service',
    soapAction: 'http://www.onvif.org/ver10/device/wsdl/GetCapabilities',
    bodyXml: '<tds:GetCapabilities><tds:Category>Media</tds:Category></tds:GetCapabilities>',
    username: params.username,
    password: params.password,
    timeoutMs: 2000,
  });

  if (capRes.statusCode === 200) {
    const mediaBlock = capRes.xml.match(/<[^>]*Media[^>]*>[\s\S]*?<\/[^>]*Media>/i)?.[0] || capRes.xml;
    const xaddrMatch = mediaBlock.match(/<[^>]*XAddr[^>]*>([^<]+)<\/[^>]*XAddr>/i);
    if (xaddrMatch?.[1]) {
      try {
        const parsed = new URL(xaddrMatch[1].trim());
        mediaPath = parsed.pathname + parsed.search;
      } catch {
        // keep default /onvif/Media
      }
    }
  }

  // Step 2: Call GetProfiles on Media XAddr (with fallback paths)
  const mediaPathsToTry = Array.from(new Set([mediaPath, '/onvif/Media', '/onvif/media_service']));
  let profilesXml = '';
  let usedMediaPath = mediaPath;
  let lastErr = '';

  for (const mPath of mediaPathsToTry) {
    const profRes = await sendOnvifSoap({
      ip: params.ip,
      port,
      reqPath: mPath,
      soapAction: 'http://www.onvif.org/ver10/media/wsdl/GetProfiles',
      bodyXml: '<trt:GetProfiles/>',
      username: params.username,
      password: params.password,
      timeoutMs: 2500,
    });
    if (profRes.statusCode === 200 && /Profiles/i.test(profRes.xml)) {
      profilesXml = profRes.xml;
      usedMediaPath = mPath;
      break;
    }
    if (profRes.statusCode === 401 || /NotAuthorized|Sender/i.test(profRes.xml)) {
      lastErr = 'ONVIF отклонил логин/пароль (проверьте ONVIF-пользователя в меню DVR)';
      break;
    }
    lastErr = profRes.error || `HTTP ${profRes.statusCode}`;
  }

  if (!profilesXml) {
    const result = { streams: [], mediaPath: usedMediaPath, error: lastErr || 'ONVIF GetProfiles не ответил' };
    onvifUriCache.set(cacheKey, { ...result, fetchedAt: Date.now() });
    return result;
  }

  // Parse <trt:Profiles token="..."> blocks
  const profileBlocks = profilesXml.match(/<[^>]*Profiles\b[^>]*token="[^"]+"[\s\S]*?<\/[^>]*Profiles>/gi) || [];
  const limit = Math.min(profileBlocks.length, (params.maxChannels || 16) * 2);
  const parsedProfiles: Array<{
    token: string;
    name: string;
    codec: 'H.264' | 'H.265' | 'MJPEG' | 'UNKNOWN';
    width: number;
    height: number;
  }> = [];

  for (let i = 0; i < limit; i++) {
    const blk = profileBlocks[i];
    const token = blk.match(/token="([^"]+)"/i)?.[1]?.trim();
    if (!token) continue;
    const name = blk.match(/<[^>]*Name[^>]*>([^<]+)<\/[^>]*Name>/i)?.[1]?.trim() || token;
    const enc = blk.match(/<[^>]*Encoding[^>]*>([^<]+)<\/[^>]*Encoding>/i)?.[1]?.trim() || '';
    const w = Number(blk.match(/<[^>]*Width[^>]*>(\d+)<\/[^>]*Width>/i)?.[1]) || 0;
    const h = Number(blk.match(/<[^>]*Height[^>]*>(\d+)<\/[^>]*Height>/i)?.[1]) || 0;
    parsedProfiles.push({ token, name, codec: normalizeCodecName(enc), width: w, height: h });
  }

  // Step 3: Fetch GetStreamUri for discovered profiles (parallel in small chunks of 4)
  const streams: OnvifProfileStream[] = [];
  for (let i = 0; i < parsedProfiles.length; i += 4) {
    const batch = parsedProfiles.slice(i, i + 4);
    const batchResults = await Promise.all(
      batch.map(async (p, offset) => {
        const uriRes = await sendOnvifSoap({
          ip: params.ip,
          port,
          reqPath: usedMediaPath,
          soapAction: 'http://www.onvif.org/ver10/media/wsdl/GetStreamUri',
          bodyXml: `<trt:GetStreamUri>
            <trt:StreamSetup>
              <tt:Stream>RTP-Unicast</tt:Stream>
              <tt:Transport><tt:Protocol>RTSP</tt:Protocol></tt:Transport>
            </trt:StreamSetup>
            <trt:ProfileToken>${escapeXml(p.token)}</trt:ProfileToken>
          </trt:GetStreamUri>`,
          username: params.username,
          password: params.password,
          timeoutMs: 2200,
        });
        if (uriRes.statusCode !== 200) return null;
        const rawUri = uriRes.xml.match(/<[^>]*Uri[^>]*>([^<]+)<\/[^>]*Uri>/i)?.[1]?.trim();
        if (!rawUri || !rawUri.toLowerCase().startsWith('rtsp://')) return null;

        const inferred = inferChannelAndQualityFromProfile(p.token, p.name, rawUri, i + offset);
        return {
          token: p.token,
          name: p.name,
          channelNumber: inferred.channelNumber,
          quality: inferred.quality,
          codec: p.codec,
          width: p.width,
          height: p.height,
          rtspUri: injectRtspCreds(rawUri, params.username, params.password, false),
          maskedUri: injectRtspCreds(rawUri, params.username, params.password, true),
        } as OnvifProfileStream;
      })
    );
    for (const item of batchResults) {
      if (item) streams.push(item);
    }
  }

  const out = { streams, mediaPath: usedMediaPath, error: streams.length === 0 ? 'ONVIF не вернул RTSP URI' : undefined };
  onvifUriCache.set(cacheKey, { ...out, fetchedAt: Date.now() });
  return out;
}

export async function resolveOnvifUriForChannel(params: {
  ip: string;
  httpPort: number;
  username: string;
  password: string;
  channelNumber: number;
  quality: 'main' | 'sub';
}): Promise<OnvifProfileStream | null> {
  const res = await fetchOnvifStreamUris({
    ip: params.ip,
    httpPort: params.httpPort,
    username: params.username,
    password: params.password,
  });
  if (res.streams.length === 0) return null;
  const exact = res.streams.find(
    (s) => s.channelNumber === params.channelNumber && s.quality === params.quality
  );
  if (exact) return exact;
  return res.streams.find((s) => s.channelNumber === params.channelNumber) || null;
}

export async function probeHikvisionIsapi(
  ip: string,
  httpPort: number,
  username: string,
  password: string
): Promise<HikvisionIsapiInfo> {
  const port = Number.isInteger(httpPort) && httpPort > 0 && httpPort <= 65535 ? httpPort : 80;
  const infoRes = await httpRequestWithDigest({
    ip,
    port,
    reqPath: '/ISAPI/System/deviceInfo',
    username,
    password,
    timeoutMs: 2500,
    keepAlive: true,
  });

  if (infoRes.statusCode === 401) {
    const lockMsg =
      infoRes.lockStatus === 'lock'
        ? `Учётная запись временно заблокирована DVR${
            infoRes.unlockTimeSec ? ` (разблокировка через ~${Math.ceil(infoRes.unlockTimeSec / 60)} мин)` : ''
          }`
        : infoRes.retryLoginTime !== undefined
        ? `HTTP ISAPI 401 — неверный логин или пароль (осталось попыток до блокировки: ${infoRes.retryLoginTime})`
        : 'HTTP ISAPI 401 Unauthorized — неверный логин или пароль';
    return {
      ok: false,
      authFailed: true,
      statusCode: 401,
      authUsed: infoRes.authUsed,
      wwwAuthenticate: infoRes.wwwAuthenticate,
      lockStatus: infoRes.lockStatus,
      unlockTimeSec: infoRes.unlockTimeSec,
      retryLoginTime: infoRes.retryLoginTime,
      error: lockMsg,
    };
  }

  if (infoRes.statusCode !== 200) {
    return {
      ok: false,
      authFailed: false,
      statusCode: infoRes.statusCode,
      authUsed: infoRes.authUsed,
      error: infoRes.error || `HTTP ${infoRes.statusCode}`,
    };
  }

  const xml = infoRes.body.toString('utf8');
  const model = extractXmlTag(xml, 'model');
  const deviceName = extractXmlTag(xml, 'deviceName');
  const deviceType = extractXmlTag(xml, 'deviceType');
  const firmwareVersion = extractXmlTag(xml, 'firmwareVersion');
  const macAddress = extractXmlTag(xml, 'macAddress');
  const serialNumber = extractXmlTag(xml, 'serialNumber');

  // Detect channel count via analog inputs or streaming channels
  let channelCount: number | undefined;

  const inputsRes = await httpRequestWithDigest({
    ip,
    port,
    reqPath: '/ISAPI/System/Video/inputs/channels',
    username,
    password,
    timeoutMs: 2000,
    keepAlive: true,
  });

  if (inputsRes.statusCode === 200) {
    const inputsXml = inputsRes.body.toString('utf8');
    const matches = inputsXml.match(/<VideoInputChannel\b/gi);
    if (matches && matches.length > 0) {
      channelCount = matches.length;
    }
  }

  if (!channelCount) {
    const profiles = await inspectHikvisionStreamingChannels({
      ip,
      httpPort: port,
      username,
      password,
    });
    const uniqueCh = new Set(profiles.map((p) => p.channelNumber));
    if (uniqueCh.size > 0) {
      channelCount = uniqueCh.size;
    }
  }

  return {
    ok: true,
    authFailed: false,
    statusCode: 200,
    authUsed: infoRes.authUsed,
    model,
    deviceName,
    deviceType,
    firmwareVersion,
    macAddress,
    serialNumber,
    channelCount,
  };
}

export function isValidJpegBuffer(buf: Buffer): boolean {
  return buf.length > 256 && buf[0] === 0xff && buf[1] === 0xd8;
}

export async function fetchHikvisionIsapiPicture(params: {
  ip: string;
  httpPort: number;
  channelNumber: number;
  quality: 'main' | 'sub';
  username: string;
  password: string;
  timeoutMs?: number;
}): Promise<{
  ok: boolean;
  buffer?: Buffer;
  statusCode: number;
  pathUsed?: string;
  lockStatus?: string;
  unlockTimeSec?: number;
  retryLoginTime?: number;
  error?: string;
}> {
  const port = Number.isInteger(params.httpPort) && params.httpPort > 0 && params.httpPort <= 65535 ? params.httpPort : 80;
  const ch = Math.max(1, Math.min(32, Math.floor(params.channelNumber || 1)));
  const primaryId = `${ch}0${params.quality === 'sub' ? '2' : '1'}`;
  const fallbackId = `${ch}0${params.quality === 'sub' ? '1' : '2'}`;

  const pathCacheKey = `${params.ip}:${port}:${ch}:${params.quality}`;
  const cachedPath = picturePathCache.get(pathCacheKey);

  const defaultPaths =
    params.quality === 'main'
      ? [
          `/ISAPI/Streaming/channels/${primaryId}/picture?snapShotImageType=JPEG&videoResolutionWidth=1920&videoResolutionHeight=1080`,
          `/ISAPI/Streaming/channels/${primaryId}/picture`,
          `/ISAPI/Streaming/channels/${fallbackId}/picture`,
          `/ISAPI/Streaming/channels/${ch}/picture`,
        ]
      : [
          `/ISAPI/Streaming/channels/${primaryId}/picture`,
          `/ISAPI/Streaming/channels/${fallbackId}/picture`,
          `/ISAPI/Streaming/channels/${ch}/picture`,
        ];
  const paths = cachedPath
    ? [cachedPath, ...defaultPaths.filter((p) => p !== cachedPath)]
    : defaultPaths;

  let lastStatus = 0;
  let lastError = 'Не удалось получить кадр ISAPI';

  for (const reqPath of paths) {
    const res = await httpRequestWithDigest({
      ip: params.ip,
      port,
      reqPath,
      username: params.username,
      password: params.password,
      timeoutMs: params.timeoutMs || 2200,
      keepAlive: true,
    });
    lastStatus = res.statusCode;

    if (res.statusCode === 200 && isValidJpegBuffer(res.body)) {
      picturePathCache.set(pathCacheKey, reqPath);
      return { ok: true, buffer: res.body, statusCode: 200, pathUsed: reqPath };
    }
    if (res.statusCode === 401) {
      return {
        ok: false,
        statusCode: 401,
        lockStatus: res.lockStatus,
        unlockTimeSec: res.unlockTimeSec,
        retryLoginTime: res.retryLoginTime,
        error:
          res.lockStatus === 'lock'
            ? `Учётная запись заблокирована DVR${
                res.unlockTimeSec ? ` (~${Math.ceil(res.unlockTimeSec / 60)} мин)` : ''
              }`
            : res.retryLoginTime !== undefined
            ? `HTTP ISAPI 401 — неверный логин/пароль (осталось попыток: ${res.retryLoginTime})`
            : 'HTTP ISAPI 401 — неверный логин или пароль',
      };
    }
    if (res.error) {
      lastError = res.error;
    } else if (res.statusCode > 0) {
      lastError = `HTTP ${res.statusCode} (${reqPath})`;
    }
  }

  return { ok: false, statusCode: lastStatus, error: lastError };
}

export interface HikvisionEzvizStatus {
  supported: boolean;
  enabled?: boolean;
  streamEncryption?: boolean;
  detail: string;
  rawXml?: string;
}

export async function inspectHikvisionEzvizStatus(params: {
  ip: string;
  httpPort: number;
  username: string;
  password: string;
}): Promise<HikvisionEzvizStatus> {
  const port = Number.isInteger(params.httpPort) && params.httpPort > 0 && params.httpPort <= 65535 ? params.httpPort : 80;
  const res = await httpRequestWithDigest({
    ip: params.ip,
    port,
    reqPath: '/ISAPI/System/Network/EZVIZ',
    method: 'GET',
    username: params.username,
    password: params.password,
    timeoutMs: 2800,
    keepAlive: false,
  });

  if (res.statusCode !== 200) {
    return {
      supported: false,
      detail: `ISAPI /EZVIZ недоступен (HTTP ${res.statusCode || res.error || 'err'})`,
    };
  }

  const xml = res.body.toString('utf8');
  const enabledRaw = extractXmlTag(xml, 'enabled')?.toLowerCase();
  const enabled = enabledRaw === 'true' ? true : enabledRaw === 'false' ? false : undefined;

  const encTag =
    extractXmlTag(xml, 'streamEncryptionEnabled') ||
    extractXmlTag(xml, 'streamEncryption') ||
    extractXmlTag(xml, 'isEncrypted') ||
    extractXmlTag(xml, 'encryptEnabled');

  let streamEncryption: boolean | undefined;
  if (encTag) {
    const lower = encTag.toLowerCase();
    if (lower === 'true' || lower === '1') streamEncryption = true;
    else if (lower === 'false' || lower === '0') streamEncryption = false;
  }

  const parts: string[] = [];
  if (enabled !== undefined) parts.push(`Hik-Connect (Platform Access): ${enabled ? 'Вкл' : 'Выкл'}`);
  if (streamEncryption === true) {
    parts.push('Stream Encryption: ВКЛЮЧЕНО (блокирует локальный RTSP)');
  } else if (streamEncryption === false) {
    parts.push('Stream Encryption: Выключено');
  } else if (enabled) {
    parts.push('Stream Encryption: проверьте галочку в меню DVR (Сеть → Доп. настройки → Доступ к платформе)');
  }

  return {
    supported: true,
    enabled,
    streamEncryption,
    detail: parts.join(' · ') || 'Служба Hik-Connect (EZVIZ) найдена',
    rawXml: xml.slice(0, 1500),
  };
}

export async function disableHikvisionStreamEncryption(params: {
  ip: string;
  httpPort: number;
  username: string;
  password: string;
}): Promise<{ ok: boolean; disabled: boolean; message: string; manualSteps: string[] }> {
  const manualSteps = [
    `Откройте веб-интерфейс регистратора http://${params.ip} (или локальное меню на мониторе DVR).`,
    'Перейдите в: Настройки → Сеть → Доп. настройки → Доступ к платформе (Configuration → Network → Advanced Settings → Platform Access / Hik-Connect).',
    'Снимите галочку «Шифрование потока» (Stream Encryption) и нажмите «Сохранить». Галочку «Включить» (Platform Access / Hik-Connect) оставьте включённой — просмотр с телефона продолжит работать!',
  ];

  const port = Number.isInteger(params.httpPort) && params.httpPort > 0 && params.httpPort <= 65535 ? params.httpPort : 80;
  const current = await inspectHikvisionEzvizStatus({
    ip: params.ip,
    httpPort: port,
    username: params.username,
    password: params.password,
  });

  if (!current.supported || !current.rawXml) {
    return {
      ok: false,
      disabled: false,
      message: 'Прошивка DVR не отдала XML-конфигурацию EZVIZ для удалённого изменения — отключите Stream Encryption вручную в меню DVR (3 шага ниже).',
      manualSteps,
    };
  }

  let nextXml = current.rawXml;
  let modified = false;

  for (const tag of ['streamEncryptionEnabled', 'streamEncryption', 'isEncrypted', 'encryptEnabled']) {
    const rx = new RegExp(`(<${tag}[^>]*>)\\s*true\\s*(</${tag}>)`, 'i');
    if (rx.test(nextXml)) {
      nextXml = nextXml.replace(rx, '$1false$2');
      modified = true;
    }
  }

  if (!modified) {
    if (current.streamEncryption === false) {
      return {
        ok: true,
        disabled: true,
        message: 'По данным ISAPI, Stream Encryption уже выключен на регистраторе.',
        manualSteps,
      };
    }
    // Try injecting <streamEncryptionEnabled>false</streamEncryptionEnabled> before </EZVIZ>
    if (/<\/EZVIZ>/i.test(nextXml)) {
      nextXml = nextXml.replace(/<\/EZVIZ>/i, '  <streamEncryptionEnabled>false</streamEncryptionEnabled>\n</EZVIZ>');
      modified = true;
    }
  }

  const putRes = await httpRequestWithDigest({
    ip: params.ip,
    port,
    reqPath: '/ISAPI/System/Network/EZVIZ',
    method: 'PUT',
    username: params.username,
    password: params.password,
    body: nextXml,
    contentType: 'application/xml; charset=utf-8',
    timeoutMs: 3200,
    keepAlive: false,
  });

  const respText = putRes.body.toString('utf8');
  if (putRes.statusCode === 200 && !/statusString>\s*(Invalid|Not Support|Device Error)/i.test(respText)) {
    return {
      ok: true,
      disabled: true,
      message: 'Команда отключения Stream Encryption принята регистратором (Hik-Connect остался включён). Перезапускаем RTSP…',
      manualSteps,
    };
  }

  return {
    ok: false,
    disabled: false,
    message: `Прошивка V4.30 требует ручного подтверждения отключения Stream Encryption (HTTP ${putRes.statusCode || 'err'}). Выполните 3 шага ниже — просмотр на телефоне через Hik-Connect сохранится.`,
    manualSteps,
  };
}

export async function switchHikvisionSubStreamsToH264(params: {
  ip: string;
  httpPort: number;
  username: string;
  password: string;
  maxChannels?: number;
}): Promise<{ ok: boolean; updatedCount: number; failedCount: number; message: string }> {
  const port = Number.isInteger(params.httpPort) && params.httpPort > 0 && params.httpPort <= 65535 ? params.httpPort : 80;
  const profiles = await inspectHikvisionStreamingChannels({
    ip: params.ip,
    httpPort: port,
    username: params.username,
    password: params.password,
    forceRefresh: true,
  });

  const subTargets = profiles
    .filter((p) => p.quality === 'sub' && (p.codec === 'H.265' || p.smartCodec))
    .slice(0, params.maxChannels || 16);

  if (subTargets.length === 0) {
    return {
      ok: true,
      updatedCount: 0,
      failedCount: 0,
      message: 'Все дополнительные потоки (102–802) уже работают в H.264!',
    };
  }

  let updatedCount = 0;
  let failedCount = 0;

  for (const target of subTargets) {
    const chPath = `/ISAPI/Streaming/channels/${target.id}`;
    const getRes = await httpRequestWithDigest({
      ip: params.ip,
      port,
      reqPath: chPath,
      method: 'GET',
      username: params.username,
      password: params.password,
      timeoutMs: 2500,
      keepAlive: false,
    });
    if (getRes.statusCode !== 200) {
      failedCount += 1;
      continue;
    }

    let xml = getRes.body.toString('utf8');
    xml = xml.replace(/(<videoCodecType[^>]*>)[^<]+(<\/videoCodecType>)/i, '$1H.264$2');
    xml = xml.replace(/(<H265Plus[^>]*>)[^<]+(<\/H265Plus>)/i, '$1false$2');
    xml = xml.replace(/(<SmartCodec[^>]*>)[^<]+(<\/SmartCodec>)/i, '$1false$2');
    xml = xml.replace(/(<SVC[^>]*>)[\s\S]*?(<\/SVC>)/i, (m) => m.replace(/(<enabled[^>]*>)true(<\/enabled>)/i, '$1false$2'));

    const putRes = await httpRequestWithDigest({
      ip: params.ip,
      port,
      reqPath: chPath,
      method: 'PUT',
      username: params.username,
      password: params.password,
      body: xml,
      contentType: 'application/xml; charset=utf-8',
      timeoutMs: 3000,
      keepAlive: false,
    });

    const putText = putRes.body.toString('utf8');
    if (putRes.statusCode === 200 && !/statusString>\s*(Invalid|Not Support|Device Error)/i.test(putText)) {
      updatedCount += 1;
    } else {
      failedCount += 1;
    }
  }

  // Bust cached channel profiles so StreamHub immediately sees H.264!
  channelProfileCache.delete(`${params.ip}:${port}:${params.username}`);

  if (updatedCount > 0) {
    return {
      ok: true,
      updatedCount,
      failedCount,
      message: `Переключено ${updatedCount} из ${subTargets.length} доп. потоков (102–802) с H.265 на H.264.${
        failedCount > 0 ? ` Не удалось изменить: ${failedCount}.` : ''
      }`,
    };
  }

  return {
    ok: false,
    updatedCount: 0,
    failedCount,
    message: 'Регистратор отклонил изменение кодека доп. потока через ISAPI. Переключите «Доп. поток → H.264» в веб-меню DVR (Видео и аудио).',
  };
}
