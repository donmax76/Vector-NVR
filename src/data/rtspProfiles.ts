export interface CameraBrandProfile {
  id: string;
  name: string;
  defaultPort: number;
  defaultHttpPort: number;
  defaultUser: string;
  mainStreamPath: string;
  subStreamPath: string;
  dvrSupported: boolean;
  onvifSupported: boolean;
  notes: string;
}

export const CAMERA_BRAND_PROFILES: CameraBrandProfile[] = [
  {
    id: 'universal_auto',
    name: 'Универсальный автоподбор (ONVIF / Noname)',
    defaultPort: 554,
    defaultHttpPort: 80,
    defaultUser: 'admin',
    mainStreamPath: '/live/ch00_0',
    subStreamPath: '/live/ch00_1',
    dvrSupported: true,
    onvifSupported: true,
    notes: 'Автоматически проверяет ONVIF и популярные пути RTSP камер и регистраторов.',
  },
  {
    id: 'hikvision',
    name: 'Hikvision / HiWatch / Ezviz (Камеры и DVR/NVR)',
    defaultPort: 554,
    defaultHttpPort: 80,
    defaultUser: 'admin',
    mainStreamPath: '/Streaming/Channels/101',
    subStreamPath: '/Streaming/Channels/102',
    dvrSupported: true,
    onvifSupported: true,
    notes: 'Каналы DVR/NVR: 101..1601 (основной) и 102..1602 (дополнительный). Порт SDK 8000.',
  },
  {
    id: 'dahua',
    name: 'Dahua / Imou / Amcrest (Камеры и XVR/DVR)',
    defaultPort: 554,
    defaultHttpPort: 80,
    defaultUser: 'admin',
    mainStreamPath: '/cam/realmonitor?channel=1&subtype=0',
    subStreamPath: '/cam/realmonitor?channel=1&subtype=1',
    dvrSupported: true,
    onvifSupported: true,
    notes: 'Поддержка многоканальных XVR/DVR (порт 37777) с channel=1..16 и subtype=0/1.',
  },
  {
    id: 'xmeye_noname',
    name: 'XMeye / NetSurveillance / Китайские DVR и Noname',
    defaultPort: 554,
    defaultHttpPort: 80,
    defaultUser: 'admin',
    mainStreamPath: '/user={user}_password={pass}_channel=1_stream=0.sdp',
    subStreamPath: '/user={user}_password={pass}_channel=1_stream=1.sdp',
    dvrSupported: true,
    onvifSupported: true,
    notes: 'Стандарт для китайских камер и DVR на платах XM (порты 34567, 554, 8899).',
  },
  {
    id: 'uniview',
    name: 'Uniview / UNV (Камеры и NVR)',
    defaultPort: 554,
    defaultHttpPort: 80,
    defaultUser: 'admin',
    mainStreamPath: '/media/video1',
    subStreamPath: '/media/video2',
    dvrSupported: true,
    onvifSupported: true,
    notes: 'Для NVR: /unicast/c{ch}/s0/live, для камер: /media/video1.',
  },
  {
    id: 'reolink',
    name: 'Reolink (PoE / Wi-Fi / NVR)',
    defaultPort: 554,
    defaultHttpPort: 80,
    defaultUser: 'admin',
    mainStreamPath: '/h264Preview_01_main',
    subStreamPath: '/h264Preview_01_sub',
    dvrSupported: true,
    onvifSupported: true,
    notes: 'Каналы NVR: h264Preview_01_main .. h264Preview_16_main.',
  },
  {
    id: 'tapo',
    name: 'TP-Link Tapo / Vigi (Wi-Fi / NVR)',
    defaultPort: 554,
    defaultHttpPort: 2020,
    defaultUser: 'admin',
    mainStreamPath: '/stream1',
    subStreamPath: '/stream2',
    dvrSupported: true,
    onvifSupported: true,
    notes: 'Используйте локальную учётную запись камеры из настроек Tapo/Vigi.',
  },
  {
    id: 'tuya_generic',
    name: 'Tuya / V380 / YCC365 / Wi-Fi Noname',
    defaultPort: 554,
    defaultHttpPort: 8080,
    defaultUser: 'admin',
    mainStreamPath: '/live/ch0',
    subStreamPath: '/live/ch1',
    dvrSupported: true,
    onvifSupported: true,
    notes: 'Подходит для Wi-Fi поворотных и бюджетных камер с локальным RTSP/ONVIF.',
  },
  {
    id: 'axis',
    name: 'Axis Communications',
    defaultPort: 554,
    defaultHttpPort: 80,
    defaultUser: 'root',
    mainStreamPath: '/axis-media/media.amp',
    subStreamPath: '/axis-media/media.amp?resolution=640x360',
    dvrSupported: true,
    onvifSupported: true,
    notes: 'Профессиональные IP-камеры и энкодеры Axis с ONVIF и RTSP.',
  },
  {
    id: 'custom_rtsp',
    name: 'Ручной RTSP / HTTP-MJPEG URL',
    defaultPort: 554,
    defaultHttpPort: 80,
    defaultUser: 'admin',
    mainStreamPath: '/stream1',
    subStreamPath: '/stream2',
    dvrSupported: true,
    onvifSupported: false,
    notes: 'Любой произвольный поток RTSP или HTTP MJPEG (поддерживает шаблон {ch} для DVR).',
  },
];

export const PROBE_RTSP_CANDIDATES: { brandId: string; path: string; subPath: string }[] = [
  { brandId: 'hikvision', path: '/Streaming/Channels/101', subPath: '/Streaming/Channels/102' },
  { brandId: 'dahua', path: '/cam/realmonitor?channel=1&subtype=0', subPath: '/cam/realmonitor?channel=1&subtype=1' },
  { brandId: 'xmeye_noname', path: '/h264/ch1/main/av_stream', subPath: '/h264/ch1/sub/av_stream' },
  { brandId: 'tapo', path: '/stream1', subPath: '/stream2' },
  { brandId: 'reolink', path: '/h264Preview_01_main', subPath: '/h264Preview_01_sub' },
  { brandId: 'universal_auto', path: '/live/ch00_0', subPath: '/live/ch00_1' },
  { brandId: 'tuya_generic', path: '/live/ch0', subPath: '/live/ch1' },
  { brandId: 'uniview', path: '/media/video1', subPath: '/media/video2' },
  { brandId: 'axis', path: '/axis-media/media.amp', subPath: '/axis-media/media.amp?resolution=640x360' },
  { brandId: 'universal_auto', path: '/onvif1', subPath: '/onvif2' },
];

export function buildRtspUrl(
  ip: string,
  port: number,
  pathTemplate: string,
  username?: string,
  password?: string,
  maskPassword = false
): string {
  const cleanPath = pathTemplate.startsWith('/') ? pathTemplate : `/${pathTemplate}`;
  const encodedUser = username ? encodeURIComponent(username) : '';
  const encodedPass = password ? (maskPassword ? '******' : encodeURIComponent(password)) : '';

  if (cleanPath.includes('{user}') || cleanPath.includes('{pass}')) {
    const filled = cleanPath
      .replace('{user}', encodedUser || 'admin')
      .replace('{pass}', encodedPass);
    return `rtsp://${ip}:${port}${filled}`;
  }

  if (encodedUser) {
    const auth = encodedPass ? `${encodedUser}:${encodedPass}@` : `${encodedUser}@`;
    return `rtsp://${auth}${ip}:${port}${cleanPath}`;
  }

  return `rtsp://${ip}:${port}${cleanPath}`;
}

export function buildChannelRtspUrl(params: {
  ip: string;
  port: number;
  brandId: string;
  channelNumber: number;
  streamType: 'main' | 'sub';
  username?: string;
  password?: string;
  maskPassword?: boolean;
  customUrlTemplate?: string;
}): string {
  const {
    ip,
    port,
    brandId,
    channelNumber,
    streamType,
    username = 'admin',
    password = '',
    maskPassword = false,
    customUrlTemplate,
  } = params;

  const ch = Math.max(1, Math.floor(channelNumber));
  const ch2 = String(ch).padStart(2, '0');
  const ch0 = ch - 1;
  const subIdx = streamType === 'sub' ? 1 : 0;

  if (customUrlTemplate && customUrlTemplate.trim()) {
    const replaced = customUrlTemplate
      .trim()
      .replace(/\{ch\}/gi, String(ch))
      .replace(/\{ch2\}/gi, ch2)
      .replace(/\{ch0\}/gi, String(ch0));
    if (maskPassword) {
      return replaced.replace(/(:\/\/[^:@/]+):([^@/]+)@/, '$1:******@');
    }
    return replaced;
  }

  let pathStr = `/Streaming/Channels/${ch}${streamType === 'sub' ? '02' : '01'}`;
  switch (brandId) {
    case 'hikvision':
      pathStr = `/Streaming/Channels/${ch}${streamType === 'sub' ? '02' : '01'}`;
      break;
    case 'dahua':
      pathStr = `/cam/realmonitor?channel=${ch}&subtype=${subIdx}`;
      break;
    case 'xmeye_noname':
      pathStr = `/user={user}_password={pass}_channel=${ch}_stream=${subIdx}.sdp`;
      break;
    case 'uniview':
      pathStr = `/unicast/c${ch}/s${subIdx}/live`;
      break;
    case 'reolink':
      pathStr = `/h264Preview_${ch2}_${streamType}`;
      break;
    case 'tapo':
      pathStr = `/stream${ch === 1 ? (streamType === 'sub' ? 2 : 1) : ch}`;
      break;
    case 'tuya_generic':
      pathStr = `/live/ch${ch0}_${subIdx}`;
      break;
    case 'axis':
      pathStr = `/axis-media/media.amp?camera=${ch}`;
      break;
    default:
      pathStr = `/ch${ch}/${streamType}/av_stream`;
      break;
  }

  return buildRtspUrl(ip, port, pathStr, username, password, maskPassword);
}

export function getBrandProfile(brandId: string): CameraBrandProfile {
  return CAMERA_BRAND_PROFILES.find((b) => b.id === brandId) || CAMERA_BRAND_PROFILES[0];
}
