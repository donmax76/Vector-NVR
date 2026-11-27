import crypto from 'node:crypto';
import http from 'node:http';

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

const digestCache = new Map<string, CachedDigestEntry>();
const picturePathCache = new Map<string, string>();
const channelProfileCache = new Map<
  string,
  { profiles: HikvisionStreamChannelProfile[]; fetchedAt: number }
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

function md5Hex(input: string): string {
  return crypto.createHash('md5').update(input).digest('hex');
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
  const ha1 = md5Hex(`${username}:${challenge.realm}:${password}`);
  const ha2 = md5Hex(`${method.toUpperCase()}:${uri}`);

  const nc = params.nc || '00000001';
  const cnonce = params.cnonce || crypto.randomBytes(8).toString('hex');

  const qopList = (challenge.qop || '')
    .split(',')
    .map((q) => q.trim().toLowerCase())
    .filter(Boolean);
  const useAuthQop = qopList.includes('auth');

  let response: string;
  if (useAuthQop) {
    response = md5Hex(`${ha1}:${challenge.nonce}:${nc}:${cnonce}:auth:${ha2}`);
  } else {
    response = md5Hex(`${ha1}:${challenge.nonce}:${ha2}`);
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

export interface HttpDigestResponse {
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
  authUsed: 'none' | 'digest' | 'basic';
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

export async function httpRequestWithDigest(params: {
  ip: string;
  port: number;
  reqPath: string;
  method?: string;
  username: string;
  password: string;
  timeoutMs?: number;
  keepAlive?: boolean;
}): Promise<HttpDigestResponse> {
  const method = params.method || 'GET';
  const timeoutMs = params.timeoutMs || 2500;
  const keepAlive = params.keepAlive ?? true;
  const cacheKey = `${params.ip}:${params.port}:${params.username}`;

  // Fast path: reuse cached Digest nonce so ISAPI frames take 1 RTT instead of 2!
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
      headers: { Authorization: authHeader },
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
        headers: { Authorization: retryHeader },
        timeoutMs,
        keepAlive,
      });
      return { ...retryRes, authUsed: 'digest' };
    }

    digestCache.delete(cacheKey);
    return { ...fastRes, authUsed: 'digest' };
  }

  const first = await sendRawHttp({
    ip: params.ip,
    port: params.port,
    reqPath: params.reqPath,
    method,
    timeoutMs,
    keepAlive,
  });

  if (first.statusCode !== 401 || (!params.username && !params.password)) {
    return { ...first, authUsed: 'none' };
  }

  const wwwAuthRaw = first.headers['www-authenticate'];
  const wwwAuth = Array.isArray(wwwAuthRaw) ? wwwAuthRaw.join(', ') : String(wwwAuthRaw || '');
  const challenge = parseDigestChallenge(wwwAuth);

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
    const second = await sendRawHttp({
      ip: params.ip,
      port: params.port,
      reqPath: params.reqPath,
      method,
      headers: { Authorization: authHeader },
      timeoutMs,
      keepAlive,
    });
    return { ...second, authUsed: 'digest' };
  }

  // Fallback to Basic if server requested Basic auth
  const basic = Buffer.from(`${params.username}:${params.password}`).toString('base64');
  const second = await sendRawHttp({
    ip: params.ip,
    port: params.port,
    reqPath: params.reqPath,
    method,
    headers: { Authorization: `Basic ${basic}` },
    timeoutMs,
    keepAlive,
  });
  return { ...second, authUsed: 'basic' };
}

export interface HikvisionIsapiInfo {
  ok: boolean;
  authFailed: boolean;
  statusCode: number;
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
    return {
      ok: false,
      authFailed: true,
      statusCode: 401,
      error: 'HTTP ISAPI 401 Unauthorized — неверный логин или пароль',
    };
  }

  if (infoRes.statusCode !== 200) {
    return {
      ok: false,
      authFailed: false,
      statusCode: infoRes.statusCode,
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
}): Promise<{ ok: boolean; buffer?: Buffer; statusCode: number; pathUsed?: string; error?: string }> {
  const port = Number.isInteger(params.httpPort) && params.httpPort > 0 && params.httpPort <= 65535 ? params.httpPort : 80;
  const ch = Math.max(1, Math.min(32, Math.floor(params.channelNumber || 1)));
  const primaryId = `${ch}0${params.quality === 'sub' ? '2' : '1'}`;
  const fallbackId = `${ch}0${params.quality === 'sub' ? '1' : '2'}`;

  const pathCacheKey = `${params.ip}:${port}:${ch}:${params.quality}`;
  const cachedPath = picturePathCache.get(pathCacheKey);

  const defaultPaths = [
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
        error: 'HTTP ISAPI 401 — неверный логин или пароль',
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
