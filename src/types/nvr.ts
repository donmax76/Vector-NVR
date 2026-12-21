export type CameraProtocol = 'ONVIF' | 'RTSP' | 'HTTP-MJPEG';

export type CameraStatus = 'online' | 'connecting' | 'auth_required' | 'offline';

export type RecordingMode = 'continuous' | 'motion' | 'scheduled' | 'off';

export type GridLayoutId = '1' | '4' | '6' | '8' | '9' | '12' | '16';

export type StreamQuality = 'main' | 'sub';

export type StreamTransportMode = 'auto' | 'rtsp_tcp' | 'rtsp_udp' | 'isapi_http';

export type DeviceKind = 'camera' | 'dvr';

export interface PtzPreset {
  id: string;
  name: string;
  pan: number;
  tilt: number;
  zoom: number;
}

export interface PtzState {
  supported: boolean;
  pan: number;   // -100 to 100
  tilt: number;  // -100 to 100
  zoom: number;  // 1.0 to 4.0
  patrolling: boolean;
  presets: PtzPreset[];
}

export interface MotionConfig {
  enabled: boolean;
  sensitivity: number; // 1 to 100
  alarmSound: boolean;
  // 8 columns x 6 rows = 48 booleans
  zones: boolean[];
}

export interface Camera {
  id: string;
  name: string;
  location: string;
  ip: string;
  port: number;
  httpPort: number;
  protocol: CameraProtocol;
  deviceKind: DeviceKind;
  channelNumber?: number;
  dvrTotalChannels?: number;
  parentDeviceIp?: string;
  macAddress?: string;
  brandId: string;
  brandLabel: string;
  model: string;
  connectionType: 'LAN' | 'Wi-Fi';
  username: string;
  hasPassword: boolean;
  rtspMainUrl: string;
  rtspSubUrl: string;
  streamQuality: StreamQuality;
  streamTransport?: StreamTransportMode;
  status: CameraStatus;
  resolution: string;
  fps: number;
  bitrateKbps: number;
  codec: 'H.265' | 'H.264' | 'MJPEG';
  recordingMode: RecordingMode;
  isRecording: boolean;
  audioEnabled: boolean;
  audioMuted: boolean;
  audioVolume: number; // 0 to 100
  talkbackSupported: boolean;
  irNightMode: boolean;
  ptz: PtzState;
  motion: MotionConfig;
  lastSeen: string;
}

export interface DiscoveredDevice {
  id: string;
  ip: string;
  mac: string;
  manufacturer: string;
  model: string;
  brandId: string;
  deviceKind: DeviceKind;
  defaultChannels: number;
  connectionType: 'LAN' | 'Wi-Fi';
  interfaceName: string;
  subnetCidr: string;
  discoveryMethod:
    | 'ONVIF WS-Discovery'
    | 'Hikvision SADP'
    | 'SADP + TCP'
    | 'ARP + TCP'
    | 'TCP-сканер портов'
    | 'ONVIF + TCP';
  openPorts: number[];
  onvifUrl?: string;
  httpBanner?: string;
  suggestedRtsp: string;
  requiresAuth: boolean;
  alreadyAdded: boolean;
  ptzSupported?: boolean;
  audioSupported?: boolean;
}

export interface DiagnosticStep {
  id: string;
  label: string;
  status: 'ok' | 'warn' | 'error' | 'info';
  detail: string;
}

export interface DeviceDiagnosticReport {
  ip: string;
  sameSubnet: boolean;
  pcSubnets: string[];
  openPorts: number[];
  detectedBrandId: string;
  detectedModel: string;
  detectedMac?: string;
  detectedKind: DeviceKind;
  detectedChannels: number;
  recommendedTransport: StreamTransportMode;
  recommendedRtspPath?: string;
  onvifStreamUris?: string[];
  isapiPictureOk: boolean;
  httpAuthMethod?: 'digest' | 'websession' | 'basic' | 'none';
  authLocked?: boolean;
  unlockTimeSec?: number;
  retryLoginTime?: number;
  rtspDescribeOk: boolean;
  rtspLastStatusCode?: number;
  ffmpegFrameOk: boolean;
  streamEncryptionSuspected: boolean;
  ezvizStatus?: {
    supported: boolean;
    enabled?: boolean;
    streamEncryption?: boolean;
    detail: string;
  };
  subStreamHevcCount?: number;
  rawFfmpegError?: string;
  sdpSummary?: string;
  summary: string;
  steps: DiagnosticStep[];
}

export interface NetworkInterfaceInfo {
  name: string;
  address: string;
  netmask: string;
  cidr: string;
  type: 'Wi-Fi' | 'Ethernet' | 'Local';
}

export interface ScreenWorkspace {
  id: string;
  name: string;
  layout: GridLayoutId;
  monitorIndex: number;
  // Slot index -> cameraId | null
  slots: (string | null)[];
}

export interface RecordingSegment {
  id: string;
  cameraId: string;
  date: string; // YYYY-MM-DD
  startMinute: number; // 0..1439
  endMinute: number;   // 1..1440
  type: 'continuous' | 'motion' | 'alarm';
  sizeMb: number;
  // Real disk MP4 metadata (present for real recorded segments)
  filename?: string;
  startedAt?: string; // ISO
  endedAt?: string;   // ISO
  durationSec?: number;
  sizeBytes?: number;
  quality?: StreamQuality;
}

export interface SavedClip {
  id: string;
  cameraId: string;
  cameraName: string;
  filename: string;
  createdAt: string; // ISO
  startedAt: string; // ISO
  endedAt: string;   // ISO
  durationSec: number;
  sizeBytes: number;
  label: string;
}

export interface ArchiveStorageStats {
  archiveDir: string;
  clipsDir: string;
  usedBytes: number;
  clipsBytes: number;
  segmentCount: number;
  clipCount: number;
  oldestTimestamp: string | null;
  newestTimestamp: string | null;
  activeRecorderCameraIds: string[];
  retentionMode: RetentionMode;
  retentionMinutes: number;
  maxStorageMb: number;
}

export type RetentionMode = 'time' | 'storage' | 'both';

export type SecurityEventType = 'motion' | 'alarm' | 'connection' | 'snapshot' | 'offline';

export interface SecurityEvent {
  id: string;
  cameraId: string;
  cameraName: string;
  timestamp: string; // ISO
  type: SecurityEventType;
  severity: 'info' | 'warning' | 'critical';
  message: string;
  minuteOfDay: number;
  thumbnailUrl?: string;
  acknowledged: boolean;
}

export interface SnapshotItem {
  id: string;
  cameraId: string;
  cameraName: string;
  timestamp: string;
  filename: string;
  dataUrl: string;
  resolution: string;
}

// 7 days (0=Mon..6=Sun) x 24 hours: 0=off, 1=continuous, 2=motion
export type ScheduleCellState = 0 | 1 | 2;
export type ScheduleMatrix = ScheduleCellState[][];

export interface NvrSystemSettings {
  serverName: string;
  storagePathWindows: string;
  maxStorageGb: number;
  usedStorageGb: number;
  cyclicOverwrite: boolean;
  retentionDays: number;
  // Granular rolling ring-buffer controls (supports 5 minutes up to months, or MB/GB storage cap)
  retentionMode: RetentionMode;
  retentionMinutes: number; // e.g., 5, 15, 30, 60, 360, 1440, 10080
  maxStorageMb: number;     // e.g., 250, 1024, 5120, 51200, 512000
  segmentDurationSec: number; // default 15s for accurate 5-minute rolling window
  recordingQuality: StreamQuality;
  autoStartWindows: boolean;
  hardwareAcceleration: 'd3d11va' | 'dxva2' | 'cuda' | 'cpu';
  multiMonitorAutoLaunch: boolean;
  ffmpegPath: string;
  defaultUsername: string;
  scanSubnetDefault: string;
  scanAllInterfaces: boolean;
  lampaRemoteEnabled?: boolean;
  lampaRemoteRequireKeyOnLan?: boolean;
  lampaRemotePublicUrl?: string;
  lampaRemoteHasKey?: boolean;
  lampaDefaultProcessing?: 'hd169' | 'original';
}

export interface NvrBootstrapResponse {
  cameras: Camera[];
  screens: ScreenWorkspace[];
  schedules: Record<string, ScheduleMatrix>;
  recordings: RecordingSegment[];
  clips: SavedClip[];
  archiveStats: ArchiveStorageStats;
  events: SecurityEvent[];
  snapshots: SnapshotItem[];
  settings: NvrSystemSettings;
  interfaces: NetworkInterfaceInfo[];
  runtime: {
    version: string;
    platform: string;
    ffmpegAvailable: boolean;
    ffmpegBundled?: boolean;
    nodeVersion: string;
    isElectron: boolean;
  };
}
