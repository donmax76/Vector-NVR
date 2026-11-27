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

function buildWsSecurityHeader(username: string, password: string): string {
  if (!username) return '';
  const nonceBytes = crypto.randomBytes(16);
  const created = new Date().toISOString();
  const digest = crypto
    .createHash('sha1')
    .update(Buffer.concat([nonceBytes, Buffer.from(created, 'utf8'), Buffer.from(password || '', 'utf8')]))
    .digest('base64');
  const nonceB64 = nonceBytes.toString('base64');
  const safeUser = username.replace(/[<>&"]/g, '');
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
  const timeoutMs = params.timeoutMs || 2400;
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
    keepAlive: true,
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
        keepAlive: true,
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
    if (username) {
      u.username = username;
      u.password = mask ? (password ? '••••••' : '') : password;
    }
    return u.toString();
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
            <trt:ProfileToken>${p.token}</trt:ProfileToken>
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
