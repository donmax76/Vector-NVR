import dgram from 'node:dgram';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import crypto from 'node:crypto';
import type { DeviceKind, DiscoveredDevice, NetworkInterfaceInfo } from '../src/types/nvr.ts';
import { PROBE_RTSP_CANDIDATES, buildRtspUrl } from '../src/data/rtspProfiles.ts';

// Primary fast sweep ports for IP cameras and DVR/NVR recorders
const PRIMARY_CAMERA_DVR_PORTS = [554, 8000, 37777, 34567, 8899, 8554, 9000];
// Follow-up ports checked only on responding hosts
const SECONDARY_PORTS = [80, 8080, 8999, 2020, 5000];

export function isPrivateLanIp(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number(p));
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

export function getLocalInterfaces(): NetworkInterfaceInfo[] {
  const ifaces = os.networkInterfaces();
  const result: NetworkInterfaceInfo[] = [];

  for (const [name, entries] of Object.entries(ifaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family === 'IPv4' && !entry.internal && isPrivateLanIp(entry.address)) {
        const octets = entry.address.split('.');
        const cidr = `${octets[0]}.${octets[1]}.${octets[2]}.0/24`;
        const lower = name.toLowerCase();
        const type: NetworkInterfaceInfo['type'] =
          lower.includes('wi-fi') ||
          lower.includes('wifi') ||
          lower.includes('wlan') ||
          lower.includes('wl') ||
          lower.includes('wireless')
            ? 'Wi-Fi'
            : lower.includes('eth') || lower.includes('en') || lower.includes('lan') || lower.includes('local')
            ? 'Ethernet'
            : 'Local';
        result.push({
          name,
          address: entry.address,
          netmask: entry.netmask,
          cidr,
          type,
        });
      }
    }
  }

  return result;
}

function classifyDevice(
  ports: number[],
  scopesText: string,
  httpBanner: string
): {
  manufacturer: string;
  model: string;
  brandId: string;
  deviceKind: DeviceKind;
  defaultChannels: number;
  suggestedPath: string;
} {
  const combined = `${scopesText} ${httpBanner}`.toLowerCase();
  const looksLikeDvr =
    combined.includes('dvr') ||
    combined.includes('nvr') ||
    combined.includes('xvr') ||
    combined.includes('recorder') ||
    combined.includes('netsurveillance') ||
    ports.includes(37777) ||
    ports.includes(34567) ||
    ports.includes(9000) ||
    (ports.includes(8000) && ports.includes(554));

  if (combined.includes('hikvision') || combined.includes('hiwatch') || combined.includes('ds-7') || ports.includes(8000)) {
    const isDvr = looksLikeDvr || combined.includes('ds-7') || combined.includes('ds-8');
    return {
      manufacturer: 'Hikvision / HiWatch',
      model: isDvr ? 'DVR / NVR Регистратор' : 'IP-камера (ISAPI / ONVIF)',
      brandId: 'hikvision',
      deviceKind: isDvr ? 'dvr' : 'camera',
      defaultChannels: isDvr ? 8 : 1,
      suggestedPath: '/Streaming/Channels/101',
    };
  }

  if (combined.includes('dahua') || combined.includes('imou') || combined.includes('xvr') || ports.includes(37777)) {
    const isDvr = looksLikeDvr || ports.includes(37777);
    return {
      manufacturer: 'Dahua / XVR',
      model: isDvr ? 'XVR / DVR / NVR Регистратор' : 'IP-камера Dahua (ONVIF)',
      brandId: 'dahua',
      deviceKind: isDvr ? 'dvr' : 'camera',
      defaultChannels: isDvr ? 8 : 1,
      suggestedPath: '/cam/realmonitor?channel=1&subtype=0',
    };
  }

  if (ports.includes(34567) || combined.includes('xmeye') || combined.includes('netsurveillance')) {
    const isDvr = ports.includes(34567);
    return {
      manufacturer: 'XMeye / NetSurveillance',
      model: isDvr ? 'XM DVR / NVR или Noname-плата' : 'Китайская IP-камера (XM / ONVIF)',
      brandId: 'xmeye_noname',
      deviceKind: isDvr ? 'dvr' : 'camera',
      defaultChannels: isDvr ? 8 : 1,
      suggestedPath: '/user=admin_password=_channel=1_stream=0.sdp',
    };
  }

  if (combined.includes('reolink')) {
    const isDvr = combined.includes('nvr') || combined.includes('rln');
    return {
      manufacturer: 'Reolink',
      model: isDvr ? 'Reolink NVR' : 'Reolink IP-камера',
      brandId: 'reolink',
      deviceKind: isDvr ? 'dvr' : 'camera',
      defaultChannels: isDvr ? 8 : 1,
      suggestedPath: '/h264Preview_01_main',
    };
  }

  if (combined.includes('tapo') || combined.includes('tp-link') || combined.includes('vigi') || ports.includes(2020)) {
    const isDvr = combined.includes('nvr') || combined.includes('vigi nvr');
    return {
      manufacturer: 'TP-Link Tapo / Vigi',
      model: isDvr ? 'Vigi NVR' : 'Wi-Fi IP-камера',
      brandId: 'tapo',
      deviceKind: isDvr ? 'dvr' : 'camera',
      defaultChannels: isDvr ? 8 : 1,
      suggestedPath: '/stream1',
    };
  }

  if (combined.includes('uniview') || combined.includes('unv')) {
    const isDvr = combined.includes('nvr');
    return {
      manufacturer: 'Uniview / UNV',
      model: isDvr ? 'UNV NVR Регистратор' : 'UNV IP-камера',
      brandId: 'uniview',
      deviceKind: isDvr ? 'dvr' : 'camera',
      defaultChannels: isDvr ? 8 : 1,
      suggestedPath: isDvr ? '/unicast/c1/s0/live' : '/media/video1',
    };
  }

  if (combined.includes('axis')) {
    return {
      manufacturer: 'Axis',
      model: 'Axis Network Camera',
      brandId: 'axis',
      deviceKind: 'camera',
      defaultChannels: 1,
      suggestedPath: '/axis-media/media.amp',
    };
  }

  if (ports.includes(8899) || ports.includes(8999)) {
    return {
      manufacturer: 'ONVIF Noname (Китай)',
      model: looksLikeDvr ? 'Универсальный DVR / NVR' : 'Универсальная Wi-Fi / LAN камера',
      brandId: 'universal_auto',
      deviceKind: looksLikeDvr ? 'dvr' : 'camera',
      defaultChannels: looksLikeDvr ? 4 : 1,
      suggestedPath: '/live/ch00_0',
    };
  }

  return {
    manufacturer: looksLikeDvr ? 'Сетевой DVR / NVR' : 'Универсальная IP-камера',
    model: looksLikeDvr ? 'Регистратор ONVIF / RTSP' : 'ONVIF / RTSP устройство',
    brandId: 'universal_auto',
    deviceKind: looksLikeDvr ? 'dvr' : 'camera',
    defaultChannels: looksLikeDvr ? 4 : 1,
    suggestedPath: '/live/ch00_0',
  };
}

function buildWsDiscoveryProbeXml(typesTag: string): string {
  const msgId = `urn:uuid:${crypto.randomUUID()}`;
  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<e:Envelope xmlns:e="http://www.w3.org/2003/05/soap-envelope" ` +
    `xmlns:w="http://schemas.xmlsoap.org/ws/2004/08/addressing" ` +
    `xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery" ` +
    `xmlns:dn="http://www.onvif.org/ver10/network/wsdl" ` +
    `xmlns:tds="http://www.onvif.org/ver10/device/wsdl">` +
    `<e:Header><w:MessageID>${msgId}</w:MessageID>` +
    `<w:To e:mustUnderstand="true">urn:schemas-xmlsoap-org:ws:2005:04:discovery</w:To>` +
    `<w:Action a:mustUnderstand="true" xmlns:a="http://schemas.xmlsoap.org/ws/2004/08/addressing">http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</w:Action>` +
    `</e:Header><e:Body><d:Probe>${typesTag}</d:Probe></e:Body></e:Envelope>`
  );
}

function sendSingleWsDiscoverySocket(
  bindAddress: string | undefined,
  timeoutMs: number
): Promise<Map<string, { xaddr?: string; scopes: string }>> {
  const found = new Map<string, { xaddr?: string; scopes: string }>();

  return new Promise((resolve) => {
    let socket: dgram.Socket | null = null;
    try {
      socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    } catch {
      resolve(found);
      return;
    }

    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      try {
        socket?.close();
      } catch {
        // ignore
      }
      resolve(found);
    };

    const timer = setTimeout(finish, timeoutMs);

    socket.on('error', () => {
      clearTimeout(timer);
      finish();
    });

    socket.on('message', (msg, rinfo) => {
      if (!isPrivateLanIp(rinfo.address)) return;
      const xml = msg.toString('utf8');
      const xaddrMatch = xml.match(/<[^>]*XAddrs[^>]*>([^<]+)<\/[^>]*XAddrs>/i);
      const scopesMatch = xml.match(/<[^>]*Scopes[^>]*>([^<]+)<\/[^>]*Scopes>/i);
      const prev = found.get(rinfo.address);
      const xaddr = xaddrMatch?.[1]?.trim().split(/\s+/)[0] || prev?.xaddr;
      const scopes = [prev?.scopes, scopesMatch?.[1]?.trim()].filter(Boolean).join(' ');
      found.set(rinfo.address, { xaddr, scopes });
    });

    const onBound = () => {
      try {
        socket?.setBroadcast(true);
        if (bindAddress) {
          try {
            socket?.setMulticastInterface(bindAddress);
          } catch {
            // ignore if OS disallows multicast interface binding
          }
        }
        // Send both NVT (cameras) and general ONVIF Device (DVRs/NVRs/noname) probes
        const probes = [
          buildWsDiscoveryProbeXml('<d:Types>dn:NetworkVideoTransmitter</d:Types>'),
          buildWsDiscoveryProbeXml('<d:Types>tds:Device</d:Types>'),
          buildWsDiscoveryProbeXml(''),
        ];
        for (const xml of probes) {
          const buf = Buffer.from(xml, 'utf8');
          socket?.send(buf, 0, buf.length, 3702, '239.255.255.250');
        }
      } catch {
        clearTimeout(timer);
        finish();
      }
    };

    if (bindAddress) {
      socket.bind(0, bindAddress, onBound);
    } else {
      socket.bind(0, onBound);
    }
  });
}

export async function runOnvifWsDiscovery(
  interfaces: NetworkInterfaceInfo[],
  timeoutMs = 1600
): Promise<Map<string, { xaddr?: string; scopes: string }>> {
  const bindAddresses: (string | undefined)[] = [undefined, ...interfaces.map((i) => i.address)];
  const uniqueBinds = Array.from(new Set(bindAddresses));
  const maps = await Promise.all(uniqueBinds.map((addr) => sendSingleWsDiscoverySocket(addr, timeoutMs)));

  const merged = new Map<string, { xaddr?: string; scopes: string }>();
  for (const m of maps) {
    for (const [ip, info] of m.entries()) {
      const prev = merged.get(ip);
      merged.set(ip, {
        xaddr: info.xaddr || prev?.xaddr,
        scopes: [prev?.scopes, info.scopes].filter(Boolean).join(' '),
      });
    }
  }
  return merged;
}

function checkTcpPort(ip: string, port: number, timeoutMs = 130): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const done = (open: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
    socket.connect(port, ip);
  });
}

function fetchHttpBanner(ip: string, port: number, timeoutMs = 300): Promise<string> {
  return new Promise((resolve) => {
    if (!isPrivateLanIp(ip)) {
      resolve('');
      return;
    }
    const req = http.request(
      { host: ip, port, path: '/', method: 'GET', timeout: timeoutMs },
      (res) => {
        const serverHdr = String(res.headers.server || '');
        const authHdr = String(res.headers['www-authenticate'] || '');
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          if (body.length < 512) body += chunk;
        });
        res.on('end', () => {
          const titleMatch = body.match(/<title[^>]*>([^<]{1,80})<\/title>/i);
          resolve([serverHdr, authHdr, titleMatch?.[1]?.trim()].filter(Boolean).join(' · '));
        });
      }
    );
    req.on('timeout', () => {
      req.destroy();
      resolve('');
    });
    req.on('error', () => resolve(''));
    req.end();
  });
}

export async function scanFullSubnet24(
  cidr: string,
  excludeIps: Set<string> = new Set()
): Promise<{ found: Map<string, number[]>; hostsScanned: number }> {
  const found = new Map<string, number[]>();
  const baseMatch = cidr.trim().match(/^(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}(?:\/\d{1,2})?$/);
  if (!baseMatch) return { found, hostsScanned: 0 };

  const prefix = baseMatch[1];
  if (!isPrivateLanIp(`${prefix}.1`)) return { found, hostsScanned: 0 };

  const hosts: string[] = [];
  for (let i = 1; i <= 254; i++) {
    const ip = `${prefix}.${i}`;
    if (!excludeIps.has(ip)) {
      hosts.push(ip);
    }
  }

  const concurrency = 64;
  let index = 0;

  async function worker() {
    while (index < hosts.length) {
      const ip = hosts[index++];
      const checks = await Promise.all(
        PRIMARY_CAMERA_DVR_PORTS.map(async (p) => ((await checkTcpPort(ip, p, 120)) ? p : null))
      );
      const open = checks.filter((p): p is number => p !== null);
      if (open.length > 0) {
        const extra = await Promise.all(
          SECONDARY_PORTS.map(async (p) => ((await checkTcpPort(ip, p, 140)) ? p : null))
        );
        const allPorts = Array.from(new Set([...open, ...extra.filter((p): p is number => p !== null)])).sort(
          (a, b) => a - b
        );
        found.set(ip, allPorts);
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return { found, hostsScanned: hosts.length };
}

export async function discoverRealNetworkDevices(options: {
  cidr?: string;
  scanAllInterfaces: boolean;
  existingIps: Set<string>;
}): Promise<{
  devices: DiscoveredDevice[];
  scannedSubnets: string[];
  scannedHosts: number;
  onvifResponses: number;
  durationMs: number;
}> {
  const started = Date.now();
  const localInterfaces = getLocalInterfaces();
  const selfIps = new Set(localInterfaces.map((i) => i.address));

  // Build target subnet list
  const targetMap = new Map<string, { iface: NetworkInterfaceInfo }>();
  if (options.scanAllInterfaces && localInterfaces.length > 0) {
    for (const iface of localInterfaces) {
      if (!targetMap.has(iface.cidr)) {
        targetMap.set(iface.cidr, { iface });
      }
    }
  } else {
    const cleanCidr = (options.cidr || '192.168.1.0/24').trim();
    const matchedIface = localInterfaces.find((i) => i.cidr === cleanCidr) || {
      name: 'Выбранная подсеть',
      address: '',
      netmask: '255.255.255.0',
      cidr: cleanCidr,
      type: 'Local' as const,
    };
    targetMap.set(cleanCidr, { iface: matchedIface });
  }

  // Run ONVIF WS-Discovery + Full /24 TCP sweeps across all targeted subnets in parallel
  const subnetEntries = Array.from(targetMap.entries());
  const [onvifMap, ...subnetResults] = await Promise.all([
    runOnvifWsDiscovery(localInterfaces, 1600),
    ...subnetEntries.map(([subnet]) => scanFullSubnet24(subnet, selfIps)),
  ]);

  let totalHostsScanned = 0;
  const tcpMerged = new Map<string, { ports: number[]; iface: NetworkInterfaceInfo; subnet: string }>();

  subnetResults.forEach((res, idx) => {
    totalHostsScanned += res.hostsScanned;
    const [subnet, meta] = subnetEntries[idx];
    for (const [ip, ports] of res.found.entries()) {
      tcpMerged.set(ip, { ports, iface: meta.iface, subnet });
    }
  });

  const allIps = Array.from(new Set<string>([...onvifMap.keys(), ...tcpMerged.keys()])).filter(
    (ip) => !selfIps.has(ip) && isPrivateLanIp(ip)
  );

  const devices: DiscoveredDevice[] = [];

  for (const ip of allIps) {
    const onvif = onvifMap.get(ip);
    const tcp = tcpMerged.get(ip);
    let ports = tcp?.ports || [];

    // If found only via ONVIF WS-Discovery, quickly check its RTSP/HTTP/DVR ports
    if (ports.length === 0) {
      const quickPorts = await Promise.all(
        [554, 80, 8000, 37777, 34567, 8899, 8080, 2020].map(async (p) =>
          (await checkTcpPort(ip, p, 160)) ? p : null
        )
      );
      ports = quickPorts.filter((p): p is number => p !== null);
      if (ports.length === 0) ports = [554];
    }

    let httpBanner = '';
    if (ports.includes(80)) {
      httpBanner = await fetchHttpBanner(ip, 80, 280);
    } else if (ports.includes(8080)) {
      httpBanner = await fetchHttpBanner(ip, 8080, 280);
    }

    const classified = classifyDevice(ports, onvif?.scopes || '', httpBanner);
    const matchedIface =
      tcp?.iface ||
      localInterfaces.find((i) => ip.startsWith(i.cidr.split('.0/')[0])) || {
        name: 'LAN / Wi-Fi',
        cidr: `${ip.split('.').slice(0, 3).join('.')}.0/24`,
        type: 'Ethernet' as const,
      };

    const discoveryMethod: DiscoveredDevice['discoveryMethod'] =
      onvif && tcp ? 'ONVIF + TCP' : onvif ? 'ONVIF WS-Discovery' : 'TCP-сканер портов';

    devices.push({
      id: `real-${ip.replace(/\./g, '-')}`,
      ip,
      mac: 'Локальное устройство',
      manufacturer: classified.manufacturer,
      model: classified.model,
      brandId: classified.brandId,
      deviceKind: classified.deviceKind,
      defaultChannels: classified.defaultChannels,
      connectionType: matchedIface.type === 'Wi-Fi' ? 'Wi-Fi' : 'LAN',
      interfaceName: matchedIface.name,
      subnetCidr: tcp?.subnet || matchedIface.cidr,
      discoveryMethod,
      openPorts: ports,
      onvifUrl: onvif?.xaddr,
      httpBanner: httpBanner || undefined,
      suggestedRtsp: `rtsp://${ip}:${ports.includes(554) ? 554 : ports[0] || 554}${classified.suggestedPath}`,
      requiresAuth: true,
      alreadyAdded: options.existingIps.has(ip),
      ptzSupported: Boolean(onvif) || classified.deviceKind === 'dvr',
      audioSupported: true,
    });
  }

  return {
    devices,
    scannedSubnets: subnetEntries.map(([s]) => s),
    scannedHosts: totalHostsScanned,
    onvifResponses: onvifMap.size,
    durationMs: Date.now() - started,
  };
}

function sendRtspDescribe(
  ip: string,
  port: number,
  rtspUrl: string,
  username: string,
  password: string,
  timeoutMs = 1000
): Promise<{ statusCode: number; ok: boolean; authRequired: boolean }> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    let buffer = '';

    const finish = (res: { statusCode: number; ok: boolean; authRequired: boolean }) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(res);
    };

    socket.setTimeout(timeoutMs);
    socket.on('timeout', () => finish({ statusCode: 0, ok: false, authRequired: false }));
    socket.on('error', () => finish({ statusCode: 0, ok: false, authRequired: false }));

    socket.on('connect', () => {
      const authHeader =
        username || password
          ? `Authorization: Basic ${Buffer.from(`${username}:${password}`).toString('base64')}\r\n`
          : '';
      const req =
        `DESCRIBE ${rtspUrl} RTSP/1.0\r\n` +
        `CSeq: 1\r\n` +
        `User-Agent: VektorNVR/1.0\r\n` +
        `Accept: application/sdp\r\n` +
        authHeader +
        `\r\n`;
      socket.write(req);
    });

    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const match = buffer.match(/RTSP\/1\.\d\s+(\d{3})/);
      if (match) {
        const code = Number(match[1]);
        finish({
          statusCode: code,
          ok: code === 200,
          authRequired: code === 401,
        });
      }
    });

    socket.connect(port, ip);
  });
}

export async function probeCameraConnection(params: {
  ip: string;
  port: number;
  username: string;
  password: string;
  brandId: string;
  customRtspUrl?: string;
}): Promise<{
  success: boolean;
  authRequired: boolean;
  resolvedMainUrl: string;
  resolvedSubUrl: string;
  detectedBrandId: string;
  protocol: 'ONVIF' | 'RTSP' | 'HTTP-MJPEG';
  message: string;
}> {
  if (!isPrivateLanIp(params.ip)) {
    return {
      success: false,
      authRequired: false,
      resolvedMainUrl: '',
      resolvedSubUrl: '',
      detectedBrandId: params.brandId,
      protocol: 'RTSP',
      message: 'Разрешено подключение только к локальным IP-адресам (192.168.x.x, 10.x.x.x, 172.16-31.x.x).',
    };
  }

  const port = Number.isInteger(params.port) && params.port > 0 && params.port <= 65535 ? params.port : 554;

  if (params.customRtspUrl && params.customRtspUrl.startsWith('rtsp://')) {
    const res = await sendRtspDescribe(params.ip, port, params.customRtspUrl, params.username, params.password);
    if (res.ok) {
      return {
        success: true,
        authRequired: false,
        resolvedMainUrl: params.customRtspUrl,
        resolvedSubUrl: params.customRtspUrl,
        detectedBrandId: params.brandId,
        protocol: 'RTSP',
        message: 'Успешное подключение по указанному RTSP URL (200 OK).',
      };
    }
    if (res.authRequired) {
      return {
        success: false,
        authRequired: true,
        resolvedMainUrl: params.customRtspUrl,
        resolvedSubUrl: params.customRtspUrl,
        detectedBrandId: params.brandId,
        protocol: 'RTSP',
        message: 'Устройство ответило 401 Unauthorized — проверьте логин и пароль.',
      };
    }
  }

  const ordered = [
    ...PROBE_RTSP_CANDIDATES.filter((c) => c.brandId === params.brandId),
    ...PROBE_RTSP_CANDIDATES.filter((c) => c.brandId !== params.brandId),
  ];

  let saw401 = false;
  for (const candidate of ordered.slice(0, 7)) {
    const rawUrl = `rtsp://${params.ip}:${port}${candidate.path}`;
    const res = await sendRtspDescribe(params.ip, port, rawUrl, params.username, params.password, 650);
    if (res.ok) {
      return {
        success: true,
        authRequired: false,
        resolvedMainUrl: buildRtspUrl(params.ip, port, candidate.path, params.username, params.password, true),
        resolvedSubUrl: buildRtspUrl(params.ip, port, candidate.subPath, params.username, params.password, true),
        detectedBrandId: candidate.brandId,
        protocol: 'RTSP',
        message: `Поток RTSP подтверждён (${candidate.path}).`,
      };
    }
    if (res.authRequired) {
      saw401 = true;
    }
  }

  if (saw401) {
    return {
      success: false,
      authRequired: true,
      resolvedMainUrl: '',
      resolvedSubUrl: '',
      detectedBrandId: params.brandId,
      protocol: 'RTSP',
      message: 'Устройство найдено, но требуется верный логин и пароль (RTSP 401).',
    };
  }

  return {
    success: false,
    authRequired: false,
    resolvedMainUrl: '',
    resolvedSubUrl: '',
    detectedBrandId: params.brandId,
    protocol: 'RTSP',
    message: `Порт RTSP (${port}) на ${params.ip} не отвечает. Проверьте IP, сеть или сохраните вручную для локального запуска.`,
  };
}
