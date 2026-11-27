export interface CameraBrandProfile {
  id: string;
  name: string;
  defaultPort: number;
  defaultHttpPort: number;
  defaultUser: string;
  mainStreamPath: string;
  subStreamPath: string;
  notes: string;
}

export const CAMERA_BRAND_PROFILES: CameraBrandProfile[] = [
  {
    id: 'universal_auto',
    name: 'Универсальный ONVIF / Автоподбор RTSP',
    defaultPort: 554,
    defaultHttpPort: 80,
    defaultUser: 'admin',
    mainStreamPath: '/stream1',
    subStreamPath: '/stream2',
    notes: 'Автоматический перебор популярных путей RTSP для любых IP-камер и DVR.',
  },
  {
    id: 'hikvision',
    name: 'Hikvision / HiWatch / Ezviz',
    defaultPort: 554,
    defaultHttpPort: 80,
    defaultUser: 'admin',
    mainStreamPath: '/Streaming/Channels/101',
    subStreamPath: '/Streaming/Channels/102',
    notes: 'Стандартные потоки Hikvision / HiWatch (101 — основной, 102 — доп., 201 — канал 2 и т.д.).',
  },
  {
    id: 'dahua',
    name: 'Dahua / Imou / Amcrest',
    defaultPort: 554,
    defaultHttpPort: 80,
    defaultUser: 'admin',
    mainStreamPath: '/cam/realmonitor?channel=1&subtype=0',
    subStreamPath: '/cam/realmonitor?channel=1&subtype=1',
    notes: 'Стандартные потоки Dahua / XVR / NVR (channel=1..16, subtype=0/1).',
  },
  {
    id: 'xmeye_noname',
    name: 'XMeye / NetSurveillance / Китайские Noname',
    defaultPort: 554,
    defaultHttpPort: 80,
    defaultUser: 'admin',
    mainStreamPath: '/live/ch00_1',
    subStreamPath: '/live/ch00_0',
    notes: 'Китайские IP-камеры и AHD/CVI DVR на чипах XM (порт 34567 / 554).',
  },
  {
    id: 'uniview',
    name: 'Uniview / UNV',
    defaultPort: 554,
    defaultHttpPort: 80,
    defaultUser: 'admin',
    mainStreamPath: '/media/video1',
    subStreamPath: '/media/video2',
    notes: 'IP-камеры и регистраторы Uniview (UNV).',
  },
  {
    id: 'reolink',
    name: 'Reolink',
    defaultPort: 554,
    defaultHttpPort: 80,
    defaultUser: 'admin',
    mainStreamPath: '/h264Preview_01_main',
    subStreamPath: '/h264Preview_01_sub',
    notes: 'Wi-Fi и PoE камеры Reolink (включите RTSP в настройках сети камеры).',
  },
  {
    id: 'tapo',
    name: 'TP-Link Tapo / Vigi',
    defaultPort: 554,
    defaultHttpPort: 80,
    defaultUser: 'admin',
    mainStreamPath: '/stream1',
    subStreamPath: '/stream2',
    notes: 'Домашние Wi-Fi камеры TP-Link Tapo (используйте локальный аккаунт камеры).',
  },
  {
    id: 'tuya_noname',
    name: 'Tuya / SmartLife / Wi-Fi Noname',
    defaultPort: 554,
    defaultHttpPort: 80,
    defaultUser: 'admin',
    mainStreamPath: '/live/ch0',
    subStreamPath: '/live/ch1',
    notes: 'Бюджетные Wi-Fi камеры с поддержкой ONVIF/RTSP.',
  },
  {
    id: 'axis',
    name: 'Axis Communications',
    defaultPort: 554,
    defaultHttpPort: 80,
    defaultUser: 'root',
    mainStreamPath: '/axis-media/media.amp',
    subStreamPath: '/axis-media/media.amp?resolution=640x360',
    notes: 'Профессиональные IP-камеры и видеосерверы Axis.',
  },
  {
    id: 'custom',
    name: 'Свой RTSP URL (вручную)',
    defaultPort: 554,
    defaultHttpPort: 80,
    defaultUser: 'admin',
    mainStreamPath: '/live',
    subStreamPath: '/live',
    notes: 'Полностью ручной ввод RTSP-ссылки или шаблона с {ch}.',
  },
];

export interface ProbeRtspCandidate {
  brandId: string;
  path: string;
  subPath: string;
}

export const PROBE_RTSP_CANDIDATES: ProbeRtspCandidate[] = [
  {
    brandId: 'hikvision',
    path: '/Streaming/Channels/101',
    subPath: '/Streaming/Channels/102',
  },
  {
    brandId: 'dahua',
    path: '/cam/realmonitor?channel=1&subtype=0',
    subPath: '/cam/realmonitor?channel=1&subtype=1',
  },
  {
    brandId: 'xmeye_noname',
    path: '/live/ch00_1',
    subPath: '/live/ch00_0',
  },
  {
    brandId: 'xmeye_noname',
    path: '/11',
    subPath: '/12',
  },
  {
    brandId: 'tapo',
    path: '/stream1',
    subPath: '/stream2',
  },
  {
    brandId: 'reolink',
    path: '/h264Preview_01_main',
    subPath: '/h264Preview_01_sub',
  },
  {
    brandId: 'uniview',
    path: '/media/video1',
    subPath: '/media/video2',
  },
  {
    brandId: 'tuya_noname',
    path: '/live/ch0',
    subPath: '/live/ch1',
  },
  {
    brandId: 'axis',
    path: '/axis-media/media.amp',
    subPath: '/axis-media/media.amp?resolution=640x360',
  },
  {
    brandId: 'universal_auto',
    path: '/onvif1',
    subPath: '/onvif2',
  },
  {
    brandId: 'universal_auto',
    path: '/h264',
    subPath: '/h264',
  },
];

export function getBrandProfile(brandId: string): CameraBrandProfile {
  return (
    CAMERA_BRAND_PROFILES.find((p) => p.id === brandId) ||
    CAMERA_BRAND_PROFILES[0]
  );
}

function encodeRtspCred(val: string): string {
  return encodeURIComponent(val).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

export function buildRtspUrl(
  ip: string,
  port: number,
  streamPath: string,
  username: string,
  password: string,
  maskPassword = false
): string {
  const cleanIp = (ip || '192.168.1.100').trim();
  const safePort = Number.isFinite(port) && port > 0 ? Math.floor(port) : 554;
  const normalizedPath = streamPath.startsWith('/') ? streamPath : `/${streamPath}`;
  const cleanUser = (username || '').trim();

  if (!cleanUser) {
    return `rtsp://${cleanIp}:${safePort}${normalizedPath}`;
  }

  const encodedUser = encodeRtspCred(cleanUser);
  if (!password) {
    return `rtsp://${encodedUser}@${cleanIp}:${safePort}${normalizedPath}`;
  }

  const passPart = maskPassword ? '••••••' : encodeRtspCred(password);
  return `rtsp://${encodedUser}:${passPart}@${cleanIp}:${safePort}${normalizedPath}`;
}

export interface ChannelRtspParams {
  ip: string;
  port: number;
  brandId: string;
  channelNumber: number;
  streamType: 'main' | 'sub';
  username: string;
  password: string;
  maskPassword?: boolean;
  customUrlTemplate?: string;
}

export function buildChannelRtspUrl(params: ChannelRtspParams): string {
  const ch = Math.max(1, Math.min(64, Math.floor(params.channelNumber || 1)));
  const isSub = params.streamType === 'sub';
  const mask = Boolean(params.maskPassword);

  if (params.customUrlTemplate && params.customUrlTemplate.trim()) {
    const raw = params.customUrlTemplate
      .trim()
      .replace(/\{ch\}/gi, String(ch))
      .replace(/\{channel\}/gi, String(ch))
      .replace(/\{sub\}/gi, isSub ? '1' : '0');
    if (raw.startsWith('rtsp://') || raw.startsWith('http://') || raw.startsWith('https://')) {
      if (mask && params.password) {
        return raw.replace(
          `:${encodeURIComponent(params.password)}@`,
          ':••••••@'
        ).replace(`:${params.password}@`, ':••••••@');
      }
      return raw;
    }
    return buildRtspUrl(params.ip, params.port, raw, params.username, params.password, mask);
  }

  let channelPath: string;
  switch (params.brandId) {
    case 'hikvision':
      channelPath = `/Streaming/Channels/${ch}0${isSub ? '2' : '1'}`;
      break;
    case 'dahua':
      channelPath = `/cam/realmonitor?channel=${ch}&subtype=${isSub ? '1' : '0'}`;
      break;
    case 'xmeye_noname': {
      const user = encodeURIComponent(params.username || 'admin');
      const pass = mask
        ? (params.password ? '••••••' : '')
        : encodeURIComponent(params.password || '');
      channelPath = `/user=${user}&password=${pass}&channel=${ch}&stream=${isSub ? '1' : '0'}.sdp?`;
      return `rtsp://${(params.ip || '192.168.1.100').trim()}:${params.port || 554}${channelPath}`;
    }
    case 'uniview':
      channelPath = `/unicast/c${ch}/s${isSub ? '1' : '0'}/live`;
      break;
    case 'reolink': {
      const chPad = String(ch).padStart(2, '0');
      channelPath = `/h264Preview_${chPad}_${isSub ? 'sub' : 'main'}`;
      break;
    }
    case 'axis':
      channelPath = `/axis-media/media.amp?camera=${ch}${isSub ? '&resolution=640x360' : ''}`;
      break;
    case 'tapo':
      channelPath = `/stream${isSub ? 2 : 1}`;
      break;
    case 'tuya_noname':
      channelPath = `/live/ch${ch - 1}_${isSub ? '1' : '0'}`;
      break;
    default:
      channelPath = `/cam/realmonitor?channel=${ch}&subtype=${isSub ? '1' : '0'}`;
      break;
  }

  return buildRtspUrl(params.ip, params.port, channelPath, params.username, params.password, mask);
}
