import dgram from 'node:dgram';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import type {
  DeviceDiagnosticReport,
  DeviceKind,
  DiagnosticStep,
  DiscoveredDevice,
  NetworkInterfaceInfo,
  StreamTransportMode,
} from '../src/types/nvr.ts';
import { PROBE_RTSP_CANDIDATES, buildRtspUrl } from '../src/data/rtspProfiles.ts';
import {
  buildDigestAuthHeader,
  fetchHikvisionIsapiPicture,
  fetchOnvifStreamUris,
  inspectHikvisionStreamingChannels,
  isPrivateLanIpv4,
  isValidJpegBuffer,
  parseDigestChallenge,
  probeHikvisionIsapi,
  probeOnvifHttpService,
} from './digestAuth.ts';

// Primary fast sweep ports for IP cameras and DVR/NVR recorders
const PRIMARY_CAMERA_DVR_PORTS = [554, 8000, 37777, 34567, 8899, 8554, 9000];
// Follow-up ports checked on responding or ARP-known hosts
const SECONDARY_PORTS = [80, 443, 8080, 8999, 2020, 5000];

const HIKVISION_OUI_PREFIXES = [
  '24:0f:9b', 'c0:56:e3', '44:19:b6', '54:c4:15', 'bc:ad:28',
  'a4:14:37', 'ec:a9:71', '28:57:be', '18:68:cb', '4c:bd:8f',
  'c4:2f:90', '64:db:8b', '80:7c:62', '98:df:82', 'e8:a0:ed',
  '58:03:fb', 'b4:a3:82', '08:a1:89', 'dc:07:f8', '68:6d:bc',
];

const DAHUA_OUI_PREFIXES = [
  '3c:ef:8c', '90:02:a9', 'a0:bd:1d', 'e0:50:8b', 'bc:32:5f',
  '4c:11:bf', '14:a7:8b', 'f8:ce:07', '6c:1c:71',
];

export function isPrivateLanIp(ip: string): boolean {
  return isPrivateLanIpv4(ip);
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
          lower.includes('wireless') ||
          lower.includes('беспровод')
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

interface SadpDeviceInfo {
  ip: string;
  mac?: string;
  model?: string;
  deviceType?: string;
  httpPort?: number;
  commandPort?: number;
  softwareVersion?: string;
  channels?: number;
}

function extractXmlTag(xml: string, tag: string): string | undefined {
  const m = xml.match(new RegExp(`<${tag}[^>]*>([^<]+)</${tag}>`, 'i'));
  return m?.[1]?.trim();
}

function normalizeMac(raw?: string): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.trim().replace(/-/g, ':').toLowerCase();
  if (/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(cleaned)) {
    return cleaned;
  }
  return undefined;
}

function sendSingleSadpSocket(
  bindAddress: string | undefined,
  timeoutMs: number
): Promise<Map<string, SadpDeviceInfo>> {
  const found = new Map<string, SadpDeviceInfo>();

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
      const xml = msg.toString('utf8');
      if (!xml.includes('ProbeMatch') && !xml.includes('IPv4Address')) return;
      const parsedIp = extractXmlTag(xml, 'IPv4Address') || rinfo.address;
      if (!isPrivateLanIp(parsedIp)) return;

      const mac = normalizeMac(extractXmlTag(xml, 'MAC'));
      const model = extractXmlTag(xml, 'DeviceDescription');
      const deviceType = extractXmlTag(xml, 'DeviceType');
      const httpPort = Number(extractXmlTag(xml, 'HttpPort')) || undefined;
      const commandPort = Number(extractXmlTag(xml, 'CommandPort')) || undefined;
      const softwareVersion = extractXmlTag(xml, 'SoftwareVersion');
      const analogCh = Number(extractXmlTag(xml, 'AnalogChannelNum')) || 0;
      const digitalCh = Number(extractXmlTag(xml, 'DigitalChannelNum')) || 0;
      const channels = analogCh + digitalCh > 0 ? analogCh + digitalCh : undefined;

      found.set(parsedIp, {
        ip: parsedIp,
        mac,
        model,
        deviceType,
        httpPort,
        commandPort,
        softwareVersion,
        channels,
      });
    });

    const onBound = () => {
      try {
        socket?.setBroadcast(true);
        if (bindAddress) {
          try {
            socket?.setMulticastInterface(bindAddress);
          } catch {
            // ignore
          }
        }
        const uuid = crypto.randomUUID().toUpperCase();
        const xml = `<?xml version="1.0" encoding="utf-8"?><Probe><Uuid>${uuid}</Uuid><Types>inquiry</Types></Probe>`;
        const buf = Buffer.from(xml, 'utf8');
        socket?.send(buf, 0, buf.length, 37020, '239.255.255.250');
        // Send a second packet 180ms later in case Wi-Fi multicast drops the first
        setTimeout(() => {
          if (!finished) {
            try {
              socket?.send(buf, 0, buf.length, 37020, '239.255.255.250');
            } catch {
              // ignore
            }
          }
        }, 180);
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

export async function runHikvisionSadpDiscovery(
  interfaces: NetworkInterfaceInfo[],
  timeoutMs = 1500
): Promise<Map<string, SadpDeviceInfo>> {
  const bindAddresses: (string | undefined)[] = [undefined, ...interfaces.map((i) => i.address)];
  const uniqueBinds = Array.from(new Set(bindAddresses));
  const maps = await Promise.all(uniqueBinds.map((addr) => sendSingleSadpSocket(addr, timeoutMs)));

  const merged = new Map<string, SadpDeviceInfo>();
  for (const m of maps) {
    for (const [ip, info] of m.entries()) {
      const prev = merged.get(ip);
      merged.set(ip, {
        ip,
        mac: info.mac || prev?.mac,
        model: info.model || prev?.model,
        deviceType: info.deviceType || prev?.deviceType,
        httpPort: info.httpPort || prev?.httpPort,
        commandPort: info.commandPort || prev?.commandPort,
        softwareVersion: info.softwareVersion || prev?.softwareVersion,
        channels: info.channels || prev?.channels,
      });
    }
  }
  return merged;
}

export function readSystemArpTable(): Promise<Map<string, string>> {
  return new Promise((resolve) => {
    const result = new Map<string, string>();
    try {
      execFile('arp', ['-a'], { timeout: 1800, windowsHide: true }, (err, stdout) => {
        if (err || !stdout) {
          resolve(result);
          return;
        }
        const lines = stdout.split(/\r?\n/);
        for (const line of lines) {
          // Matches both Windows ("192.168.1.5   24-0f-9b-38-45-fd   dynamic")
          // and Linux/macOS ("? (192.168.1.5) at 24:0f:9b:38:45:fd ...")
          const ipMatch = line.match(/\b(\d{1,3}(?:\.\d{1,3}){3})\b/);
          const macMatch = line.match(/\b([0-9a-fA-F]{2}[:-](?:[0-9a-fA-F]{2}[:-]){4}[0-9a-fA-F]{2})\b/);
          if (ipMatch) {
            const ip = ipMatch[1];
            if (isPrivateLanIp(ip) && !ip.endsWith('.255') && !ip.endsWith('.0')) {
              const mac = normalizeMac(macMatch?.[1]);
              if (mac && mac !== 'ff:ff:ff:ff:ff:ff' && mac !== '00:00:00:00:00:00') {
                result.set(ip, mac);
              }
            }
          }
        }
        resolve(result);
      });
    } catch {
      resolve(result);
    }
  });
}

function classifyDevice(
  ports: number[],
  scopesText: string,
  httpBanner: string,
  sadp?: SadpDeviceInfo,
  mac?: string
): {
  manufacturer: string;
  model: string;
  brandId: string;
  deviceKind: DeviceKind;
  defaultChannels: number;
  suggestedPath: string;
} {
  const combined = `${scopesText} ${httpBanner} ${sadp?.model || ''} ${sadp?.deviceType || ''}`.toLowerCase();
  const normalizedMac = normalizeMac(mac || sadp?.mac) || '';
  const macPrefix = normalizedMac.slice(0, 8);
  const isHikOui = HIKVISION_OUI_PREFIXES.includes(macPrefix);
  const isDahuaOui = DAHUA_OUI_PREFIXES.includes(macPrefix);

  const looksLikeDvr =
    combined.includes('dvr') ||
    combined.includes('hvr') ||
    combined.includes('nvr') ||
    combined.includes('xvr') ||
    combined.includes('recorder') ||
    combined.includes('netsurveillance') ||
    (sadp?.channels !== undefined && sadp.channels > 1) ||
    ports.includes(37777) ||
    ports.includes(34567) ||
    ports.includes(9000) ||
    (ports.includes(8000) && (ports.includes(554) || ports.includes(80)));

  if (
    sadp ||
    isHikOui ||
    combined.includes('hikvision') ||
    combined.includes('hiwatch') ||
    combined.includes('ds-7') ||
    combined.includes('ds-h') ||
    combined.includes('app-webs') ||
    ports.includes(8000)
  ) {
    const isDvr =
      looksLikeDvr ||
      combined.includes('ds-7') ||
      combined.includes('ds-8') ||
      combined.includes('ds-h') ||
      combined.includes('ids-7');
    const inferredChannels = sadp?.channels
      ? sadp.channels
      : /04/.test(combined)
      ? 4
      : /16/.test(combined)
      ? 16
      : isDvr
      ? 8
      : 1;
    return {
      manufacturer: 'Hikvision / HiWatch',
      model: sadp?.model || (isDvr ? 'HVR / DVR / NVR Регистратор' : 'IP-камера Hikvision (ISAPI / ONVIF)'),
      brandId: 'hikvision',
      deviceKind: isDvr ? 'dvr' : 'camera',
      defaultChannels: inferredChannels,
      suggestedPath: isDvr ? '/Streaming/Channels/102' : '/Streaming/Channels/101',
    };
  }

  if (isDahuaOui || combined.includes('dahua') || combined.includes('imou') || combined.includes('xvr') || ports.includes(37777)) {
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
      suggestedPath: '/live/ch00_1',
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
      suggestedPath: '/live/ch00_1',
    };
  }

  return {
    manufacturer: looksLikeDvr ? 'Сетевой DVR / NVR' : 'Универсальная IP-камера',
    model: looksLikeDvr ? 'Регистратор ONVIF / RTSP' : 'ONVIF / RTSP устройство',
    brandId: 'universal_auto',
    deviceKind: looksLikeDvr ? 'dvr' : 'camera',
    defaultChannels: looksLikeDvr ? 4 : 1,
    suggestedPath: '/stream1',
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
    `<w:To e:mustUnderstand="true">urn:schemas-xmlsoap-org:ws:2005:04/discovery</w:To>` +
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
            // ignore
          }
        }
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

export function checkTcpPort(ip: string, port: number, timeoutMs = 380): Promise<boolean> {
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

function fetchHttpBanner(ip: string, port: number, timeoutMs = 450): Promise<string> {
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
          if (body.length < 768) body += chunk;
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
  excludeIps: Set<string> = new Set(),
  priorityIps: Set<string> = new Set()
): Promise<{ found: Map<string, number[]>; hostsScanned: number }> {
  const found = new Map<string, number[]>();
  const baseMatch = cidr.trim().match(/^(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}(?:\/\d{1,2})?$/);
  if (!baseMatch) return { found, hostsScanned: 0 };

  const prefix = baseMatch[1];
  if (!isPrivateLanIp(`${prefix}.1`)) return { found, hostsScanned: 0 };

  const priorityList: string[] = [];
  const remainingList: string[] = [];
  for (let i = 1; i <= 254; i++) {
    const ip = `${prefix}.${i}`;
    if (excludeIps.has(ip)) continue;
    if (priorityIps.has(ip)) {
      priorityList.push(ip);
    } else {
      remainingList.push(ip);
    }
  }

  // Phase 1: Probe ARP / SADP / ONVIF known live hosts FIRST with generous Windows Wi-Fi timeout (550ms)
  if (priorityList.length > 0) {
    const priorityConcurrency = 12;
    let pIdx = 0;
    async function priorityWorker() {
      while (pIdx < priorityList.length) {
        const ip = priorityList[pIdx++];
        const primaryChecks = await Promise.all(
          PRIMARY_CAMERA_DVR_PORTS.map(async (p) => ((await checkTcpPort(ip, p, 550)) ? p : null))
        );
        const openPrimary = primaryChecks.filter((p): p is number => p !== null);
        if (openPrimary.length > 0) {
          const extraChecks = await Promise.all(
            SECONDARY_PORTS.map(async (p) => ((await checkTcpPort(ip, p, 450)) ? p : null))
          );
          const allPorts = Array.from(
            new Set([...openPrimary, ...extraChecks.filter((p): p is number => p !== null)])
          ).sort((a, b) => a - b);
          found.set(ip, allPorts);
        }
      }
    }
    await Promise.all(
      Array.from({ length: Math.min(priorityConcurrency, priorityList.length) }, () => priorityWorker())
    );
  }

  // Phase 2: Paced /24 sweep (24 hosts x 380ms) — safe for Windows Wi-Fi TCP/ARP queues
  const concurrency = 24;
  let index = 0;

  async function worker() {
    while (index < remainingList.length) {
      const ip = remainingList[index++];
      const checks = await Promise.all(
        PRIMARY_CAMERA_DVR_PORTS.map(async (p) => ((await checkTcpPort(ip, p, 380)) ? p : null))
      );
      const open = checks.filter((p): p is number => p !== null);
      if (open.length > 0) {
        const extra = await Promise.all(
          SECONDARY_PORTS.map(async (p) => ((await checkTcpPort(ip, p, 380)) ? p : null))
        );
        const allPorts = Array.from(new Set([...open, ...extra.filter((p): p is number => p !== null)])).sort(
          (a, b) => a - b
        );
        found.set(ip, allPorts);
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return { found, hostsScanned: priorityList.length + remainingList.length };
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
  sadpResponses: number;
  arpHostsCount: number;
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

  // Step 1: Fast multicast + ARP discovery first (1.6s total in parallel)
  const [onvifMap, sadpMap, arpMap] = await Promise.all([
    runOnvifWsDiscovery(localInterfaces, 1500),
    runHikvisionSadpDiscovery(localInterfaces, 1500),
    readSystemArpTable(),
  ]);

  const priorityIps = new Set<string>([
    ...onvifMap.keys(),
    ...sadpMap.keys(),
    ...arpMap.keys(),
  ]);

  // Step 2: Paced /24 TCP sweeps across all targeted subnets
  const subnetEntries = Array.from(targetMap.entries());
  const subnetResults = await Promise.all(
    subnetEntries.map(([subnet]) => scanFullSubnet24(subnet, selfIps, priorityIps))
  );

  let totalHostsScanned = 0;
  const tcpMerged = new Map<string, { ports: number[]; iface: NetworkInterfaceInfo; subnet: string }>();

  subnetResults.forEach((res, idx) => {
    totalHostsScanned += res.hostsScanned;
    const [subnet, meta] = subnetEntries[idx];
    for (const [ip, ports] of res.found.entries()) {
      tcpMerged.set(ip, { ports, iface: meta.iface, subnet });
    }
  });

  // Also include any ARP host whose MAC OUI belongs to Hikvision/Dahua even if TCP missed
  const ouiMatchedIps: string[] = [];
  for (const [ip, mac] of arpMap.entries()) {
    const prefix = mac.slice(0, 8);
    if (HIKVISION_OUI_PREFIXES.includes(prefix) || DAHUA_OUI_PREFIXES.includes(prefix)) {
      ouiMatchedIps.push(ip);
    }
  }

  const allIps = Array.from(
    new Set<string>([...sadpMap.keys(), ...onvifMap.keys(), ...tcpMerged.keys(), ...ouiMatchedIps])
  ).filter((ip) => !selfIps.has(ip) && isPrivateLanIp(ip));

  const devices: DiscoveredDevice[] = [];

  for (const ip of allIps) {
    const sadp = sadpMap.get(ip);
    const onvif = onvifMap.get(ip);
    const tcp = tcpMerged.get(ip);
    const arpMac = arpMap.get(ip);
    let ports = tcp?.ports || [];

    if (ports.length === 0) {
      const candidatePorts = Array.from(
        new Set([554, 80, 8000, 443, 37777, 34567, 8899, 8080, sadp?.httpPort || 80, sadp?.commandPort || 8000])
      );
      const quickPorts = await Promise.all(
        candidatePorts.map(async (p) => ((await checkTcpPort(ip, p, 500)) ? p : null))
      );
      ports = quickPorts.filter((p): p is number => p !== null).sort((a, b) => a - b);
      if (ports.length === 0 && (sadp || onvif)) {
        ports = [sadp?.httpPort || 80, 554, sadp?.commandPort || 8000];
      }
    }

    // If found only via OUI and zero ports responded, skip stale ARP entry
    if (ports.length === 0 && !sadp && !onvif) continue;

    let httpBanner = '';
    if (ports.includes(80)) {
      httpBanner = await fetchHttpBanner(ip, 80, 450);
    } else if (ports.includes(8080)) {
      httpBanner = await fetchHttpBanner(ip, 8080, 450);
    }

    const realMac = sadp?.mac || arpMac || 'Локальное устройство';
    const classified = classifyDevice(ports, onvif?.scopes || '', httpBanner, sadp, realMac);
    const matchedIface =
      tcp?.iface ||
      localInterfaces.find((i) => ip.startsWith(i.cidr.split('.0/')[0])) || {
        name: 'LAN / Wi-Fi',
        cidr: `${ip.split('.').slice(0, 3).join('.')}.0/24`,
        type: 'Ethernet' as const,
      };

    let discoveryMethod: DiscoveredDevice['discoveryMethod'];
    if (sadp && tcp) {
      discoveryMethod = 'SADP + TCP';
    } else if (sadp) {
      discoveryMethod = 'Hikvision SADP';
    } else if (onvif && tcp) {
      discoveryMethod = 'ONVIF + TCP';
    } else if (onvif) {
      discoveryMethod = 'ONVIF WS-Discovery';
    } else if (arpMac) {
      discoveryMethod = 'ARP + TCP';
    } else {
      discoveryMethod = 'TCP-сканер портов';
    }

    devices.push({
      id: `real-${ip.replace(/\./g, '-')}`,
      ip,
      mac: realMac,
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
      httpBanner: [httpBanner, sadp?.softwareVersion ? `FW ${sadp.softwareVersion}` : ''].filter(Boolean).join(' · ') || undefined,
      suggestedRtsp: `rtsp://${ip}:${ports.includes(554) ? 554 : 554}${classified.suggestedPath}`,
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
    sadpResponses: sadpMap.size,
    arpHostsCount: arpMap.size,
    durationMs: Date.now() - started,
  };
}

function sendSingleRtspDescribeRequest(
  ip: string,
  port: number,
  rtspUrl: string,
  authHeader: string,
  cseq: number,
  timeoutMs: number
): Promise<{ statusCode: number; wwwAuthenticate: string; rawHeader: string }> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    let buffer = '';

    const finish = (res: { statusCode: number; wwwAuthenticate: string; rawHeader: string }) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(res);
    };

    socket.setTimeout(timeoutMs);
    socket.on('timeout', () => finish({ statusCode: 0, wwwAuthenticate: '', rawHeader: '' }));
    socket.on('error', () => finish({ statusCode: 0, wwwAuthenticate: '', rawHeader: '' }));

    socket.on('connect', () => {
      const req =
        `DESCRIBE ${rtspUrl} RTSP/1.0\r\n` +
        `CSeq: ${cseq}\r\n` +
        `User-Agent: VektorNVR/1.0\r\n` +
        `Accept: application/sdp\r\n` +
        (authHeader ? `Authorization: ${authHeader}\r\n` : '') +
        `\r\n`;
      socket.write(req);
    });

    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const headerEnd = buffer.indexOf('\r\n\r\n');
      if (headerEnd !== -1 || buffer.length > 2048) {
        const hdr = headerEnd !== -1 ? buffer.slice(0, headerEnd) : buffer;
        const match = hdr.match(/RTSP\/1\.\d\s+(\d{3})/);
        if (match) {
          const authMatches = Array.from(hdr.matchAll(/WWW-Authenticate:\s*(.+)/gi)).map((m) => m[1].trim());
          // Prefer Digest challenge over Basic when both are offered (Hikvision GUI 4.0)
          const preferredAuth =
            authMatches.find((h) => /^digest\b/i.test(h)) || authMatches[0] || '';
          finish({
            statusCode: Number(match[1]),
            wwwAuthenticate: preferredAuth,
            rawHeader: hdr,
          });
        }
      }
    });

    socket.connect(port, ip);
  });
}

// Full RFC 2617 MD5 Digest + Basic RTSP DESCRIBE probe
export async function sendRtspDescribe(
  ip: string,
  port: number,
  rtspUrl: string,
  username: string,
  password: string,
  timeoutMs = 1500
): Promise<{ statusCode: number; ok: boolean; authRequired: boolean; authMode: 'none' | 'digest' | 'basic' }> {
  // Step 1: Unauthenticated DESCRIBE to obtain WWW-Authenticate Digest realm & nonce
  const first = await sendSingleRtspDescribeRequest(ip, port, rtspUrl, '', 1, timeoutMs);
  if (first.statusCode === 200) {
    return { statusCode: 200, ok: true, authRequired: false, authMode: 'none' };
  }
  if (first.statusCode !== 401) {
    return { statusCode: first.statusCode, ok: false, authRequired: false, authMode: 'none' };
  }
  if (!username && !password) {
    return { statusCode: 401, ok: false, authRequired: true, authMode: 'none' };
  }

  // Step 2: Compute real RFC 2617 MD5 Digest Authorization header
  const digestChallenge = parseDigestChallenge(first.wwwAuthenticate);
  if (digestChallenge) {
    const authHeader = buildDigestAuthHeader({
      method: 'DESCRIBE',
      uri: rtspUrl,
      username,
      password,
      challenge: digestChallenge,
    });
    const second = await sendSingleRtspDescribeRequest(ip, port, rtspUrl, authHeader, 2, timeoutMs);
    return {
      statusCode: second.statusCode,
      ok: second.statusCode === 200,
      authRequired: second.statusCode === 401,
      authMode: 'digest',
    };
  }

  // Fallback to Basic if device specifically requested Basic
  const basic = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
  const second = await sendSingleRtspDescribeRequest(ip, port, rtspUrl, basic, 2, timeoutMs);
  return {
    statusCode: second.statusCode,
    ok: second.statusCode === 200,
    authRequired: second.statusCode === 401,
    authMode: 'basic',
  };
}

export async function probeCameraConnection(params: {
  ip: string;
  port: number;
  httpPort?: number;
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
  detectedModel?: string;
  detectedChannels?: number;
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
  const httpPort = Number.isInteger(params.httpPort) && (params.httpPort || 0) > 0 ? (params.httpPort as number) : 80;

  // Quick check Hikvision HTTP ISAPI (port 80) in parallel to get exact model & channel count
  const isapiPromise = probeHikvisionIsapi(params.ip, httpPort, params.username, params.password);

  if (params.customRtspUrl && params.customRtspUrl.startsWith('rtsp://')) {
    const [res, isapi] = await Promise.all([
      sendRtspDescribe(params.ip, port, params.customRtspUrl, params.username, params.password, 1800),
      isapiPromise,
    ]);
    if (res.ok) {
      return {
        success: true,
        authRequired: false,
        resolvedMainUrl: params.customRtspUrl,
        resolvedSubUrl: params.customRtspUrl,
        detectedBrandId: isapi.ok ? 'hikvision' : params.brandId,
        detectedModel: isapi.model,
        detectedChannels: isapi.channelCount,
        protocol: 'RTSP',
        message: `Подключение подтверждено (RTSP 200 OK · ${res.authMode.toUpperCase()}).`,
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

  const extraHikvisionCandidates = [
    { brandId: 'hikvision', path: '/Streaming/Channels/102', subPath: '/Streaming/Channels/102' },
    { brandId: 'hikvision', path: '/Streaming/Channels/101', subPath: '/Streaming/Channels/102' },
    { brandId: 'hikvision', path: '/h264/ch1/sub/av_stream', subPath: '/h264/ch1/sub/av_stream' },
    { brandId: 'hikvision', path: '/h264/ch1/main/av_stream', subPath: '/h264/ch1/sub/av_stream' },
  ];

  const allCandidates = [...extraHikvisionCandidates, ...PROBE_RTSP_CANDIDATES];
  const seenPaths = new Set<string>();
  const deduped = allCandidates.filter((c) => {
    if (seenPaths.has(c.path)) return false;
    seenPaths.add(c.path);
    return true;
  });

  const ordered = [
    ...deduped.filter((c) => c.brandId === params.brandId),
    ...deduped.filter((c) => c.brandId !== params.brandId),
  ];

  const isapi = await isapiPromise;
  let saw401 = false;

  for (const candidate of ordered.slice(0, 9)) {
    const rawUrl = `rtsp://${params.ip}:${port}${candidate.path}`;
    const res = await sendRtspDescribe(params.ip, port, rawUrl, params.username, params.password, 1200);
    if (res.ok) {
      return {
        success: true,
        authRequired: false,
        resolvedMainUrl: buildRtspUrl(params.ip, port, candidate.path, params.username, params.password, true),
        resolvedSubUrl: buildRtspUrl(params.ip, port, candidate.subPath, params.username, params.password, true),
        detectedBrandId: isapi.ok ? 'hikvision' : candidate.brandId,
        detectedModel: isapi.model,
        detectedChannels: isapi.channelCount,
        protocol: 'RTSP',
        message: `Поток RTSP подтверждён (${candidate.path} · ${res.authMode.toUpperCase()})${
          isapi.model ? ` · Модель: ${isapi.model}` : ''
        }.`,
      };
    }
    if (res.authRequired) {
      saw401 = true;
      break;
    }
  }

  // Even if RTSP failed, if Hikvision HTTP ISAPI (port 80) succeeded, we can stream via ISAPI!
  if (isapi.ok) {
    const pic = await fetchHikvisionIsapiPicture({
      ip: params.ip,
      httpPort,
      channelNumber: 1,
      quality: 'sub',
      username: params.username,
      password: params.password,
      timeoutMs: 2500,
    });
    if (pic.ok) {
      return {
        success: true,
        authRequired: false,
        resolvedMainUrl: buildRtspUrl(params.ip, port, '/Streaming/Channels/101', params.username, params.password, true),
        resolvedSubUrl: buildRtspUrl(params.ip, port, '/Streaming/Channels/102', params.username, params.password, true),
        detectedBrandId: 'hikvision',
        detectedModel: isapi.model,
        detectedChannels: isapi.channelCount,
        protocol: 'HTTP-MJPEG',
        message: `Устройство ${isapi.model || 'Hikvision'} подтверждено по HTTP ISAPI (порт ${httpPort})${
          isapi.channelCount ? `, каналов: ${isapi.channelCount}` : ''
        }. Живые кадры получены.`,
      };
    }
  }

  if (saw401 || isapi.authFailed) {
    return {
      success: false,
      authRequired: true,
      resolvedMainUrl: '',
      resolvedSubUrl: '',
      detectedBrandId: params.brandId,
      protocol: 'RTSP',
      message: 'Устройство найдено, но отклонило логин/пароль (401 Unauthorized · Digest/Basic).',
    };
  }

  return {
    success: false,
    authRequired: false,
    resolvedMainUrl: '',
    resolvedSubUrl: '',
    detectedBrandId: params.brandId,
    protocol: 'RTSP',
    message: `Порт RTSP (${port}) на ${params.ip} не отвечает. Проверьте подсеть ПК и открытые порты через «Диагностику IP».`,
  };
}

function testFfmpegSingleFrame(
  ffmpegBin: string,
  rtspUrl: string,
  timeoutMs = 5500
): Promise<{ ok: boolean; bytes: number; stderr: string }> {
  return new Promise((resolve) => {
    let settled = false;
    let stderr = '';
    const chunks: Buffer[] = [];
    let total = 0;

    const proc = spawn(
      ffmpegBin,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-rtsp_transport',
        'tcp',
        '-analyzeduration',
        '2000000',
        '-probesize',
        '2000000',
        '-i',
        rtspUrl,
        '-an',
        '-frames:v',
        '1',
        '-flush_packets',
        '1',
        '-f',
        'image2pipe',
        '-vcodec',
        'mjpeg',
        'pipe:1',
      ],
      { shell: false, stdio: ['ignore', 'pipe', 'pipe'] }
    );

    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        proc.kill('SIGKILL');
      } catch {
        // ignore
      }
      resolve({ ok, bytes: total, stderr: stderr.trim() });
    };

    const timer = setTimeout(() => finish(false), timeoutMs);

    proc.stderr.on('data', (c: Buffer) => {
      if (stderr.length < 2048) stderr += c.toString('utf8');
    });

    proc.stdout.on('data', (c: Buffer) => {
      total += c.length;
      if (total <= 1024 * 1024) chunks.push(c);
      const buf = Buffer.concat(chunks);
      if (isValidJpegBuffer(buf) && buf.includes(Buffer.from([0xff, 0xd9]))) {
        finish(true);
      }
    });

    proc.on('error', (err) => {
      stderr += err.message;
      finish(false);
    });

    proc.on('close', () => {
      const buf = Buffer.concat(chunks);
      finish(isValidJpegBuffer(buf));
    });
  });
}

export async function diagnoseTargetDevice(params: {
  ip: string;
  port?: number;
  httpPort?: number;
  username: string;
  password: string;
  brandId?: string;
  ffmpegBin?: string;
  ffmpegAvailable?: boolean;
}): Promise<DeviceDiagnosticReport> {
  const ip = String(params.ip || '').trim();
  const rtspPort = Number(params.port) || 554;
  const httpPort = Number(params.httpPort) || 80;
  const username = params.username || 'admin';
  const password = params.password || '';
  const steps: DiagnosticStep[] = [];

  const interfaces = getLocalInterfaces();
  const pcSubnets = interfaces.map((i) => `${i.address} (${i.name} · ${i.type})`);
  const targetPrefix = ip.split('.').slice(0, 3).join('.');
  const sameSubnet = interfaces.some((i) => i.address.startsWith(`${targetPrefix}.`));

  if (!isPrivateLanIp(ip)) {
    return {
      ip,
      sameSubnet: false,
      pcSubnets,
      openPorts: [],
      detectedBrandId: params.brandId || 'universal_auto',
      detectedModel: 'Неизвестно',
      detectedKind: 'camera',
      detectedChannels: 1,
      recommendedTransport: 'auto',
      isapiPictureOk: false,
      rtspDescribeOk: false,
      ffmpegFrameOk: false,
      streamEncryptionSuspected: false,
      summary: 'Укажите локальный IPv4-адрес устройства (например, 192.168.1.5).',
      steps: [
        {
          id: 'ip-valid',
          label: 'Проверка формата IP-адреса',
          status: 'error',
          detail: `Адрес «${ip}» не относится к приватным локальным сетям LAN/Wi-Fi.`,
        },
      ],
    };
  }

  steps.push({
    id: 'subnet',
    label: 'Подсеть вашего ПК',
    status: sameSubnet ? 'ok' : interfaces.length === 0 ? 'info' : 'warn',
    detail: sameSubnet
      ? `ПК в одной подсети с ${ip}: ${pcSubnets.join(', ')}`
      : interfaces.length > 0
      ? `Внимание: адаптеры ПК (${pcSubnets.join(', ')}) отличаются от подсети ${targetPrefix}.0/24`
      : 'Запущено в облачном превью (локальные адаптеры Windows доступны в .exe)',
  });

  // Step 2: Check all key DVR / Camera ports
  const portsToCheck = Array.from(new Set([httpPort, rtspPort, 80, 554, 8000, 443, 37777, 34567, 8899, 8080]));
  const portResults = await Promise.all(
    portsToCheck.map(async (p) => ((await checkTcpPort(ip, p, 900)) ? p : null))
  );
  const openPorts = portResults.filter((p): p is number => p !== null).sort((a, b) => a - b);

  steps.push({
    id: 'ports',
    label: 'Доступность TCP-портов устройства',
    status: openPorts.length > 0 ? 'ok' : 'error',
    detail:
      openPorts.length > 0
        ? `Открыты порты: ${openPorts.join(', ')}`
        : `Ни один из портов (${portsToCheck.join(', ')}) на ${ip} не ответил. Проверьте питание, Wi-Fi/LAN и брандмауэр Windows.`,
  });

  // Step 3: Hikvision SADP check
  const sadpMap = await runHikvisionSadpDiscovery(interfaces, 1100);
  const sadpHit = sadpMap.get(ip);
  if (sadpHit) {
    steps.push({
      id: 'sadp',
      label: 'Hikvision SADP (UDP 37020)',
      status: 'ok',
      detail: `Найдено: ${sadpHit.model || 'Hikvision'} · MAC ${sadpHit.mac || '—'}${
        sadpHit.channels ? ` · Каналов: ${sadpHit.channels}` : ''
      }`,
    });
  }

  // Step 4: HTTP ISAPI device info + real JPEG picture grab on port 80
  let detectedBrandId = params.brandId || (sadpHit || openPorts.includes(8000) ? 'hikvision' : 'universal_auto');
  let detectedModel = sadpHit?.model || (openPorts.includes(8000) ? 'Hikvision HVR / DVR' : 'IP-устройство');
  let detectedChannels = sadpHit?.channels || (openPorts.includes(8000) || openPorts.includes(37777) ? 8 : 1);
  let detectedKind: DeviceKind = detectedChannels > 1 || openPorts.includes(8000) || openPorts.includes(37777) ? 'dvr' : 'camera';
  let isapiPictureOk = false;

  if (openPorts.includes(httpPort)) {
    const isapi = await probeHikvisionIsapi(ip, httpPort, username, password);
    if (isapi.ok) {
      detectedBrandId = 'hikvision';
      if (isapi.model) detectedModel = isapi.model;
      if (isapi.channelCount && isapi.channelCount > 0) {
        detectedChannels = isapi.channelCount;
        detectedKind = isapi.channelCount > 1 ? 'dvr' : 'camera';
      }
      steps.push({
        id: 'isapi-info',
        label: `HTTP ISAPI (порт ${httpPort}, Digest)`,
        status: 'ok',
        detail: `Успешная авторизация: ${isapi.model || 'Hikvision'}${
          isapi.firmwareVersion ? ` (${isapi.firmwareVersion})` : ''
        }${isapi.channelCount ? ` · Каналов: ${isapi.channelCount}` : ''}`,
      });

      const chProfiles = await inspectHikvisionStreamingChannels({
        ip,
        httpPort,
        username,
        password,
        forceRefresh: true,
      });
      if (chProfiles.length > 0) {
        const mainP = chProfiles.find((p) => p.channelNumber === 1 && p.quality === 'main');
        const subP = chProfiles.find((p) => p.channelNumber === 1 && p.quality === 'sub');
        const hasHevc = chProfiles.some((p) => p.codec === 'H.265');
        const hasSmart = chProfiles.some((p) => p.smartCodec);
        const parts: string[] = [];
        if (mainP) {
          parts.push(`Основной: ${mainP.codec} ${mainP.width}×${mainP.height} (${mainP.maxFrameRate || 25} fps)`);
        }
        if (subP) {
          parts.push(`Доп.: ${subP.codec} ${subP.width}×${subP.height} (${subP.maxFrameRate || 25} fps)`);
        }
        steps.push({
          id: 'isapi-codec',
          label: 'Кодеки и параметры потоков DVR',
          status: hasHevc || hasSmart ? 'warn' : 'ok',
          detail:
            parts.join(' · ') +
            (hasHevc || hasSmart
              ? ' — Для 0% нагрузки CPU в локальной сети рекомендуем переключить на H.264 в меню DVR (но Vektor NVR также поддерживает H.265 автоматически).'
              : ' — Идеально для нативного аппаратного воспроизведения 25 FPS!'),
        });
      }

      const pic = await fetchHikvisionIsapiPicture({
        ip,
        httpPort,
        channelNumber: 1,
        quality: 'sub',
        username,
        password,
        timeoutMs: 2800,
      });
      isapiPictureOk = pic.ok;
      steps.push({
        id: 'isapi-pic',
        label: `Тест живого кадра HTTP ISAPI (порт ${httpPort})`,
        status: pic.ok ? 'ok' : 'warn',
        detail: pic.ok
          ? `Получен реальный JPEG-кадр (${Math.round((pic.buffer?.length || 0) / 1024)} КБ · ${pic.pathUsed})`
          : `Кадр по HTTP ISAPI не получен: ${pic.error || `HTTP ${pic.statusCode}`}`,
      });
    } else if (isapi.authFailed) {
      steps.push({
        id: 'isapi-info',
        label: `HTTP ISAPI (порт ${httpPort}, Digest)`,
        status: 'error',
        detail: 'Порт 80 отвечает, но логин или пароль неверны (401 Unauthorized).',
      });
    } else {
      steps.push({
        id: 'isapi-info',
        label: `HTTP-проверка (порт ${httpPort})`,
        status: 'info',
        detail: `Устройство не ответило по Hikvision ISAPI (${isapi.error || 'не Hikvision'}).`,
      });
    }

    const onvifProbe = await probeOnvifHttpService(ip, httpPort);
    steps.push({
      id: 'onvif-http',
      label: `ONVIF-сервис (порт ${httpPort})`,
      status: onvifProbe.active ? 'ok' : 'info',
      detail: onvifProbe.detail,
    });
  }

  // Step 4b: ONVIF Media GetProfiles + GetStreamUri (returns exact canonical RTSP URIs from DVR!)
  let onvifStreamUris: string[] = [];
  let onvifFirstRtspUri: string | undefined;
  if (openPorts.includes(httpPort)) {
    const onvifMedia = await fetchOnvifStreamUris({
      ip,
      httpPort,
      username,
      password,
      maxChannels: 4,
      forceRefresh: true,
    });
    if (onvifMedia.streams.length > 0) {
      onvifStreamUris = onvifMedia.streams.slice(0, 6).map((s) => s.maskedUri);
      const preferred =
        onvifMedia.streams.find((s) => s.channelNumber === 1 && s.quality === 'sub') ||
        onvifMedia.streams[0];
      onvifFirstRtspUri = preferred?.rtspUri;
      steps.push({
        id: 'onvif-uris',
        label: 'ONVIF GetStreamUri (реальные RTSP-ссылки)',
        status: 'ok',
        detail: `Получено ${onvifMedia.streams.length} профилей (${preferred.codec} ${preferred.width}×${preferred.height}) · Пример: ${preferred.maskedUri}`,
      });
    } else if (onvifMedia.error) {
      steps.push({
        id: 'onvif-uris',
        label: 'ONVIF GetStreamUri',
        status: 'info',
        detail: onvifMedia.error,
      });
    }
  }

  // Step 5: RTSP Digest DESCRIBE check
  let rtspDescribeOk = false;
  let recommendedRtspPath: string | undefined;
  let rtspAuthError = false;

  if (openPorts.includes(rtspPort)) {
    const onvifPath = (() => {
      if (!onvifFirstRtspUri) return null;
      try {
        const u = new URL(onvifFirstRtspUri);
        return u.pathname + u.search;
      } catch {
        return null;
      }
    })();

    const rtspPathsToTry = Array.from(
      new Set(
        [
          onvifPath,
          ...(detectedBrandId === 'hikvision'
            ? [
                '/Streaming/Channels/102',
                '/Streaming/Channels/101',
                '/ISAPI/Streaming/channels/102',
                '/h264/ch1/sub/av_stream',
                '/h264/ch1/main/av_stream',
              ]
            : [
                '/Streaming/Channels/102',
                '/Streaming/Channels/101',
                '/cam/realmonitor?channel=1&subtype=1',
                '/live/ch00_1',
                '/stream1',
              ]),
        ].filter((x): x is string => Boolean(x))
      )
    );

    for (const p of rtspPathsToTry) {
      const r = await sendRtspDescribe(ip, rtspPort, `rtsp://${ip}:${rtspPort}${p}`, username, password, 2000);
      if (r.ok) {
        rtspDescribeOk = true;
        recommendedRtspPath = p;
        steps.push({
          id: 'rtsp-describe',
          label: `RTSP Digest (порт ${rtspPort})`,
          status: 'ok',
          detail: `Поток ${p} подтверждён (200 OK · ${r.authMode.toUpperCase()})`,
        });
        break;
      }
      if (r.authRequired) {
        rtspAuthError = true;
        break;
      }
    }

    if (!rtspDescribeOk) {
      steps.push({
        id: 'rtsp-describe',
        label: `RTSP Digest (порт ${rtspPort})`,
        status: 'error',
        detail: rtspAuthError
          ? 'RTSP 401 Unauthorized — регистратор отклонил логин/пароль.'
          : 'Ни один стандартный RTSP-путь не вернул 200 OK.',
      });
    }
  }

  // Step 6: Real 1-frame FFmpeg decode test (9s window for long-GOP H.265/H.265+)
  let ffmpegFrameOk = false;
  let streamEncryptionSuspected = false;

  if (rtspDescribeOk && recommendedRtspPath && params.ffmpegAvailable && params.ffmpegBin) {
    const testUrl =
      onvifFirstRtspUri || buildRtspUrl(ip, rtspPort, recommendedRtspPath, username, password, false);
    const ffRes = await testFfmpegSingleFrame(params.ffmpegBin, testUrl, 9000);
    ffmpegFrameOk = ffRes.ok;
    const lowerErr = ffRes.stderr.toLowerCase();
    if (
      !ffRes.ok &&
      (lowerErr.includes('invalid data') ||
        lowerErr.includes('could not find codec') ||
        lowerErr.includes('non-existing pps') ||
        ffRes.bytes === 0)
    ) {
      streamEncryptionSuspected = true;
    }

    steps.push({
      id: 'ffmpeg-test',
      label: 'Декодирование видеокадра (FFmpeg по RTSP)',
      status: ffRes.ok ? 'ok' : 'warn',
      detail: ffRes.ok
        ? `Живой кадр по RTSP успешно декодирован (${Math.round(ffRes.bytes / 1024)} КБ)! Можно смотреть на 25 FPS.`
        : streamEncryptionSuspected
        ? `RTSP открылся (200 OK), но видеокадр не декодируется (${ffRes.stderr.slice(0, 120) || 'таймаут 9 сек'}). Вероятно, прошивка DVR шифрует локальный RTSP при включённом Stream Encryption.`
        : `FFmpeg ошибка: ${ffRes.stderr.slice(0, 160) || 'нет кадра за 9 сек'}`,
    });
  }

  let recommendedTransport: StreamTransportMode = 'auto';
  let summary = '';

  if (ffmpegFrameOk) {
    recommendedTransport = 'auto';
    summary = `RTSP и FFmpeg работают отлично (${detectedModel}, ${detectedChannels} кан.)! Нажмите «Применить», чтобы перевести все каналы на быстрый RTSP 25 FPS.`;
  } else if (isapiPictureOk) {
    recommendedTransport = 'auto';
    summary = streamEncryptionSuspected
      ? `Порт 80 ISAPI отдаёт кадры, но RTSP-видео не декодируется (вероятно, прошивка DVR шифрует поток из-за Stream Encryption). Примечание: отключение Stream Encryption в меню DVR не отключает просмотр с телефона через Hik-Connect — приложение продолжит работать по паролю аккаунта.`
      : `Живые кадры получены по HTTP ISAPI (порт ${httpPort}). Проверьте статус RTSP выше.`;
  } else if (rtspDescribeOk) {
    recommendedTransport = 'auto';
    summary = `RTSP (порт ${rtspPort}) отвечает 200 OK. Подключите устройство в режиме «Авто».`;
  } else if (openPorts.length === 0) {
    summary = `Устройство ${ip} недоступно по сети с этого ПК. Проверьте, что ноутбук подключён к той же Wi-Fi/LAN сети (${targetPrefix}.x).`;
  } else {
    summary = `Устройство ${ip} найдено в сети (порты ${openPorts.join(', ')}), но авторизация не пройдена — проверьте логин и пароль.`;
  }

  return {
    ip,
    sameSubnet,
    pcSubnets,
    openPorts,
    detectedBrandId,
    detectedModel,
    detectedKind,
    detectedChannels,
    recommendedTransport,
    recommendedRtspPath,
    onvifStreamUris: onvifStreamUris.length > 0 ? onvifStreamUris : undefined,
    isapiPictureOk,
    rtspDescribeOk,
    ffmpegFrameOk,
    streamEncryptionSuspected,
    summary,
    steps,
  };
}
