import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  HardDrive,
  KeyRound,
  Loader2,
  Network,
  Pencil,
  Plus,
  Radar,
  RefreshCw,
  Stethoscope,
  Trash2,
  Video,
  Wifi,
  X,
} from 'lucide-react';
import type {
  Camera,
  DeviceDiagnosticReport,
  DeviceKind,
  DiscoveredDevice,
  NetworkInterfaceInfo,
  ScreenWorkspace,
  StreamTransportMode,
} from '../types/nvr';
import {
  CAMERA_BRAND_PROFILES,
  buildChannelRtspUrl,
  buildRtspUrl,
  getBrandProfile,
} from '../data/rtspProfiles';

interface CameraDiscoveryViewProps {
  cameras: Camera[];
  interfaces: NetworkInterfaceInfo[];
  defaultSubnet: string;
  scanAllInterfacesDefault: boolean;
  initialOpenManual?: boolean;
  onCameraAdded: (camera: Camera, nextScreens: ScreenWorkspace[]) => void;
  onBatchConnected: (cameras: Camera[], nextScreens: ScreenWorkspace[]) => void;
  onUpdateCamera: (id: string, patch: Partial<Camera> & { password?: string }) => Promise<void>;
  onDeleteCamera: (id: string) => Promise<void>;
  onNotify: (msg: string) => void;
}

interface DeviceDraftCreds {
  username: string;
  password: string;
  brandId: string;
  deviceKind: DeviceKind;
  channelCount: number;
  customName: string;
  connecting?: boolean;
  error?: string;
}

const DVR_CHANNEL_PRESETS = [4, 8, 16];

export const CameraDiscoveryView: React.FC<CameraDiscoveryViewProps> = ({
  cameras,
  interfaces,
  defaultSubnet,
  scanAllInterfacesDefault,
  initialOpenManual = false,
  onCameraAdded,
  onBatchConnected,
  onUpdateCamera,
  onDeleteCamera,
  onNotify,
}) => {
  const [scanAllInterfaces, setScanAllInterfaces] = useState(
    interfaces.length > 0 ? scanAllInterfacesDefault : false
  );
  const [cidr, setCidr] = useState(interfaces[0]?.cidr || defaultSubnet || '192.168.1.0/24');
  const [scanning, setScanning] = useState(false);
  const [hasScanned, setHasScanned] = useState(false);
  const [scanSummary, setScanSummary] = useState<{
    scannedSubnets: string[];
    scannedHosts: number;
    onvifResponses: number;
    sadpResponses: number;
    arpHostsCount: number;
    durationMs: number;
  } | null>(null);
  const [discovered, setDiscovered] = useState<DiscoveredDevice[]>([]);
  const [deviceDrafts, setDeviceDrafts] = useState<Record<string, DeviceDraftCreds>>({});

  // Batch credentials for "Connect All Discovered"
  const [batchUser, setBatchUser] = useState('admin');
  const [batchPass, setBatchPass] = useState('');
  const [batchConnecting, setBatchConnecting] = useState(false);

  // Manual Add Camera or Multi-Channel DVR form
  const [showManualForm, setShowManualForm] = useState(initialOpenManual);
  const [manualKind, setManualKind] = useState<DeviceKind>('dvr');
  const [manualChannelCount, setManualChannelCount] = useState<number>(8);
  const [manualName, setManualName] = useState('');
  const [manualIp, setManualIp] = useState('192.168.1.5');
  const [manualPort, setManualPort] = useState(554);
  const [manualHttpPort, setManualHttpPort] = useState(80);
  const [manualBrandId, setManualBrandId] = useState('hikvision');
  const [manualConnType, setManualConnType] = useState<'LAN' | 'Wi-Fi'>('LAN');
  const [manualTransport, setManualTransport] = useState<StreamTransportMode>('auto');
  const [manualUser, setManualUser] = useState('admin');
  const [manualPass, setManualPass] = useState('');
  const [manualCustomUrl, setManualCustomUrl] = useState('');
  const [manualTesting, setManualTesting] = useState(false);
  const [manualDiagnosing, setManualDiagnosing] = useState(false);
  const [diagReport, setDiagReport] = useState<DeviceDiagnosticReport | null>(null);
  const [manualSaving, setManualSaving] = useState(false);
  const [manualProbeMsg, setManualProbeMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Edit existing camera credentials modal
  const [editingCam, setEditingCam] = useState<Camera | null>(null);
  const [editName, setEditName] = useState('');
  const [editLocation, setEditLocation] = useState('');
  const [editUser, setEditUser] = useState('');
  const [editPass, setEditPass] = useState('');

  const existingIps = useMemo(() => new Set(cameras.map((c) => c.ip)), [cameras]);

  const handleRunScan = async () => {
    setScanning(true);
    setHasScanned(true);
    setScanSummary(null);
    try {
      const res = await fetch('/api/network/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scanAllInterfaces: scanAllInterfaces && interfaces.length > 0,
          cidr,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Ошибка сканирования');

      const list: DiscoveredDevice[] = data.devices || [];
      setDiscovered(list);
      setScanSummary({
        scannedSubnets: data.scannedSubnets || [cidr],
        scannedHosts: data.scannedHosts || 0,
        onvifResponses: data.onvifResponses || 0,
        sadpResponses: data.sadpResponses || 0,
        arpHostsCount: data.arpHostsCount || 0,
        durationMs: data.durationMs || 0,
      });

      const nextDrafts: Record<string, DeviceDraftCreds> = {};
      for (const dev of list) {
        nextDrafts[dev.id] = {
          username: 'admin',
          password: batchPass,
          brandId: dev.brandId,
          deviceKind: dev.deviceKind,
          channelCount: dev.deviceKind === 'dvr' ? dev.defaultChannels : 1,
          customName:
            dev.deviceKind === 'dvr'
              ? `DVR ${dev.manufacturer.split(' ')[0]} · ${dev.ip.split('.').pop()}`
              : `${dev.manufacturer.split(' ')[0]} · ${dev.ip.split('.').pop()}`,
        };
      }
      setDeviceDrafts(nextDrafts);
      onNotify(
        list.length > 0
          ? `Найдено реальных устройств (камер и DVR): ${list.length}`
          : `Сканирование завершено — в выбранной подсети камеры и DVR не обнаружены`
      );
    } catch (err) {
      onNotify(`Ошибка сканирования: ${String(err)}`);
    } finally {
      setScanning(false);
    }
  };

  const handleConnectDiscovered = async (dev: DiscoveredDevice) => {
    const draft = deviceDrafts[dev.id] || {
      username: 'admin',
      password: '',
      brandId: dev.brandId,
      deviceKind: dev.deviceKind,
      channelCount: dev.deviceKind === 'dvr' ? dev.defaultChannels : 1,
      customName: dev.model,
    };

    setDeviceDrafts((prev) => ({
      ...prev,
      [dev.id]: { ...draft, connecting: true, error: undefined },
    }));

    try {
      const rtspPort = dev.openPorts.includes(554) ? 554 : 554;

      if (draft.deviceKind === 'dvr' && draft.channelCount > 1) {
        const res = await fetch('/api/dvr/connect', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: draft.customName || `DVR ${dev.ip.split('.').pop()}`,
            ip: dev.ip,
            port: rtspPort,
            brandId: draft.brandId,
            brandLabel: dev.manufacturer,
            model: dev.model,
            connectionType: dev.connectionType,
            username: draft.username,
            password: draft.password,
            channelCount: draft.channelCount,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Не удалось подключить DVR');

        onBatchConnected(data.cameras, data.screens);
        setDiscovered((prev) =>
          prev.map((d) => (d.id === dev.id ? { ...d, alreadyAdded: true } : d))
        );
        setDeviceDrafts((prev) => ({
          ...prev,
          [dev.id]: { ...draft, connecting: false, error: undefined },
        }));
        onNotify(`DVR подключён: ${draft.channelCount} каналов автоматически разложены в сетку`);
        return;
      }

      // Single IP camera: probe credentials & RTSP first
      const probeRes = await fetch('/api/cameras/probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ip: dev.ip,
          port: rtspPort,
          username: draft.username,
          password: draft.password,
          brandId: draft.brandId,
        }),
      });
      const probeData = await probeRes.json();

      if (probeData.authRequired) {
        setDeviceDrafts((prev) => ({
          ...prev,
          [dev.id]: { ...draft, connecting: false, error: probeData.message },
        }));
        return;
      }

      const addRes = await fetch('/api/cameras', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: draft.customName || dev.model,
          location: dev.connectionType === 'Wi-Fi' ? 'Wi-Fi Автопоиск' : 'LAN Автопоиск',
          ip: dev.ip,
          port: rtspPort,
          protocol: dev.onvifUrl ? 'ONVIF' : 'RTSP',
          brandId: probeData.detectedBrandId || draft.brandId,
          brandLabel: dev.manufacturer,
          model: dev.model,
          connectionType: dev.connectionType,
          username: draft.username,
          password: draft.password,
          ptzSupported: dev.ptzSupported,
          audioSupported: dev.audioSupported,
        }),
      });
      const addData = await addRes.json();
      if (!addRes.ok) throw new Error(addData.error || 'Не удалось добавить камеру');

      onCameraAdded(addData.camera, addData.screens);
      setDiscovered((prev) =>
        prev.map((d) => (d.id === dev.id ? { ...d, alreadyAdded: true } : d))
      );
      setDeviceDrafts((prev) => ({
        ...prev,
        [dev.id]: { ...draft, connecting: false, error: undefined },
      }));
      onNotify(`Камера «${addData.camera.name}» подключена и добавлена в сетку`);
    } catch (err) {
      setDeviceDrafts((prev) => ({
        ...prev,
        [dev.id]: { ...draft, connecting: false, error: String(err) },
      }));
    }
  };

  const handleBatchConnectAll = async () => {
    const pending = discovered.filter((d) => !d.alreadyAdded && !existingIps.has(d.ip));
    if (pending.length === 0) {
      onNotify('Все найденные устройства уже подключены');
      return;
    }
    setBatchConnecting(true);
    try {
      const payloadDevices = pending.map((dev) => {
        const draft = deviceDrafts[dev.id];
        return {
          ...dev,
          name: draft?.customName || `${dev.manufacturer.split(' ')[0]} · ${dev.ip.split('.').pop()}`,
          username: draft?.username || batchUser,
          password: draft?.password || batchPass,
          brandId: draft?.brandId || dev.brandId,
          deviceKind: draft?.deviceKind || dev.deviceKind,
          channelCount: draft?.channelCount || dev.defaultChannels,
        };
      });

      const res = await fetch('/api/cameras/batch-connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          devices: payloadDevices,
          username: batchUser,
          password: batchPass,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Ошибка массового подключения');

      onBatchConnected(data.cameras, data.screens);
      setDiscovered((prev) => prev.map((d) => ({ ...d, alreadyAdded: true })));
      onNotify(`Подключено каналов и камер в сетку: ${data.added?.length || 0}`);
    } catch (err) {
      onNotify(`Ошибка автоподключения: ${String(err)}`);
    } finally {
      setBatchConnecting(false);
    }
  };

  const handleManualProbe = async () => {
    setManualTesting(true);
    setManualProbeMsg(null);
    try {
      const res = await fetch('/api/cameras/probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ip: manualIp,
          port: manualPort,
          httpPort: manualHttpPort,
          username: manualUser,
          password: manualPass,
          brandId: manualBrandId,
          customRtspUrl: manualCustomUrl || undefined,
        }),
      });
      const data = await res.json();
      setManualProbeMsg({ ok: Boolean(data.success), text: data.message || data.error });
    } catch (err) {
      setManualProbeMsg({ ok: false, text: String(err) });
    } finally {
      setManualTesting(false);
    }
  };

  const handleRunDiagnostics = async () => {
    if (!manualIp.trim()) return;
    setManualDiagnosing(true);
    setDiagReport(null);
    setManualProbeMsg(null);
    try {
      const res = await fetch('/api/network/diagnose', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ip: manualIp.trim(),
          port: Number(manualPort) || 554,
          httpPort: Number(manualHttpPort) || 80,
          username: manualUser,
          password: manualPass,
          brandId: manualBrandId,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Ошибка диагностики');
      setDiagReport(data as DeviceDiagnosticReport);
    } catch (err) {
      setManualProbeMsg({ ok: false, text: `Ошибка диагностики: ${String(err)}` });
    } finally {
      setManualDiagnosing(false);
    }
  };

  const applyDiagnosticsToForm = () => {
    if (!diagReport) return;
    setManualBrandId(diagReport.detectedBrandId || manualBrandId);
    setManualKind(diagReport.detectedKind);
    if (diagReport.detectedKind === 'dvr') {
      setManualChannelCount(diagReport.detectedChannels || 8);
    }
    if (diagReport.detectedModel && !manualName.trim()) {
      setManualName(diagReport.detectedModel);
    }
    setManualTransport(diagReport.recommendedTransport || 'auto');
    onNotify('Параметры диагностики применены к форме подключения');
  };

  const handleManualSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setManualSaving(true);
    setManualProbeMsg(null);
    try {
      const profile = getBrandProfile(manualBrandId);

      if (manualKind === 'dvr') {
        const res = await fetch('/api/dvr/connect', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: manualName.trim() || `DVR ${manualIp.split('.').pop()}`,
            ip: manualIp.trim(),
            port: Number(manualPort) || 554,
            httpPort: Number(manualHttpPort) || 80,
            brandId: manualBrandId,
            brandLabel: profile.name.split(' /')[0],
            model: diagReport?.detectedModel || `DVR/NVR (${manualChannelCount} кан.)`,
            connectionType: manualConnType,
            streamTransport: manualTransport,
            username: manualUser,
            password: manualPass,
            channelCount: manualChannelCount,
            customRtspUrl: manualCustomUrl.trim() || undefined,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Не удалось подключить DVR/NVR');

        onBatchConnected(data.cameras, data.screens);
        setShowManualForm(false);
        setManualName('');
        setManualCustomUrl('');
        onNotify(`DVR/NVR подключён: ${manualChannelCount} каналов автоматически разложены в сетку`);
        return;
      }

      const res = await fetch('/api/cameras', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: manualName.trim() || `${profile.name.split(' ')[0]} ${manualIp.split('.').pop()}`,
          location: manualConnType === 'Wi-Fi' ? 'Wi-Fi вручную' : 'LAN вручную',
          ip: manualIp.trim(),
          port: Number(manualPort) || 554,
          httpPort: Number(manualHttpPort) || 80,
          brandId: manualBrandId,
          brandLabel: profile.name.split(' /')[0],
          model: manualCustomUrl ? 'Пользовательский RTSP' : diagReport?.detectedModel || profile.name,
          connectionType: manualConnType,
          streamTransport: manualTransport,
          username: manualUser,
          password: manualPass,
          customRtspUrl: manualCustomUrl.trim() || undefined,
          ptzSupported: true,
          audioSupported: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Не удалось добавить камеру');

      onCameraAdded(data.camera, data.screens);
      setShowManualForm(false);
      setManualName('');
      setManualCustomUrl('');
      onNotify(`Камера «${data.camera.name}» добавлена в сетку`);
    } catch (err) {
      setManualProbeMsg({ ok: false, text: String(err) });
    } finally {
      setManualSaving(false);
    }
  };

  const previewGeneratedRtsp = useMemo(() => {
    if (manualKind === 'dvr') {
      return buildChannelRtspUrl({
        ip: manualIp || '192.168.1.100',
        port: Number(manualPort) || 554,
        brandId: manualBrandId,
        channelNumber: 1,
        streamType: 'main',
        username: manualUser,
        password: manualPass,
        maskPassword: true,
        customUrlTemplate: manualCustomUrl.trim() || undefined,
      });
    }
    if (manualCustomUrl.trim()) return manualCustomUrl.trim();
    const prof = getBrandProfile(manualBrandId);
    return buildRtspUrl(
      manualIp || '192.168.1.100',
      Number(manualPort) || 554,
      prof.mainStreamPath,
      manualUser,
      manualPass,
      true
    );
  }, [manualKind, manualIp, manualPort, manualBrandId, manualUser, manualPass, manualCustomUrl]);

  const pendingCount = discovered.filter((d) => !d.alreadyAdded && !existingIps.has(d.ip)).length;

  return (
    <div className="flex-1 overflow-y-auto bg-[#0A0D12] p-6">
      <div className="max-w-6xl mx-auto space-y-6">
        {/* Section 1: Real Multi-Adapter /24 + ONVIF WS-Discovery Scanner */}
        <section className="bg-[#11161F] border border-[#222C3D] rounded-lg p-5">
          <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-[#222C3D]">
            <div>
              <h1 className="text-lg font-semibold text-white">
                Поиск реальных камер и DVR/NVR в локальной сети (Wi-Fi и LAN)
              </h1>
              <p className="text-xs text-[#94A3B8] mt-1 max-w-2xl">
                Поиск по протоколам <span className="font-mono text-[#CBD5E1]">Hikvision SADP (UDP 37020)</span>, <span className="font-mono text-[#CBD5E1]">ONVIF WS-Discovery (UDP 3702)</span>, таблице <span className="font-mono text-[#CBD5E1]">ARP</span> и бережное сканирование <span className="font-mono text-[#CBD5E1]">/24 (1–254)</span> для Wi-Fi и Ethernet.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowManualForm((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-[#171E2B] hover:bg-[#222E42] border border-[#263246] text-[#E2E8F0] rounded-md whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              Добавить камеру / DVR вручную
            </button>
          </div>

          {/* Scan Controls */}
          <div className="mt-4 grid grid-cols-1 md:grid-cols-[1fr_240px_180px_auto] gap-3 items-end">
            <label className="flex items-center gap-2.5 pb-2 cursor-pointer">
              <input
                type="checkbox"
                checked={scanAllInterfaces}
                onChange={(e) => setScanAllInterfaces(e.target.checked)}
                className="w-4 h-4 accent-[#2563EB]"
              />
              <span className="text-xs text-[#E2E8F0]">
                Сканировать все активные адаптеры Wi-Fi и LAN ({interfaces.length}) · 1–254 + ONVIF
              </span>
            </label>

            <div>
              <label className="block text-xs font-medium text-[#94A3B8] mb-1.5">
                Адаптер / подсеть
              </label>
              <select
                disabled={scanAllInterfaces && interfaces.length > 0}
                value={cidr}
                onChange={(e) => setCidr(e.target.value)}
                className="w-full bg-[#0A0D12] border border-[#222C3D] rounded-md px-3 py-2 text-xs text-white disabled:opacity-50 focus:outline-none focus:border-[#2563EB]"
              >
                {interfaces.map((iface) => (
                  <option key={`${iface.name}-${iface.address}`} value={iface.cidr}>
                    {iface.type} · {iface.name} ({iface.cidr})
                  </option>
                ))}
                <option value="192.168.1.0/24">192.168.1.0/24 (1–254)</option>
                <option value="192.168.0.0/24">192.168.0.0/24 (1–254)</option>
                <option value="10.0.0.0/24">10.0.0.0/24 (1–254)</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#94A3B8] mb-1.5">
                Подсеть вручную (CIDR)
              </label>
              <input
                type="text"
                disabled={scanAllInterfaces && interfaces.length > 0}
                value={cidr}
                onChange={(e) => setCidr(e.target.value)}
                placeholder="192.168.1.0/24"
                className="w-full bg-[#0A0D12] border border-[#222C3D] rounded-md px-3 py-2 text-xs font-mono tabular-nums text-white disabled:opacity-50 focus:outline-none focus:border-[#2563EB]"
              />
            </div>

            <button
              type="button"
              disabled={scanning}
              onClick={handleRunScan}
              className="inline-flex items-center justify-center gap-2 px-5 py-2 text-xs font-semibold bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 text-white rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              {scanning ? <Loader2 className="w-4 h-4 animate-spin" /> : <Radar className="w-4 h-4" />}
              {scanning ? 'Сканирование 1–254…' : 'Сканировать сеть'}
            </button>
          </div>

          {/* Detected Local OS Interfaces List */}
          {interfaces.length > 0 && (
            <div className="mt-3 text-[11px] text-[#94A3B8] flex flex-wrap items-center gap-x-3 gap-y-1">
              <span>Обнаруженные сетевые интерфейсы:</span>
              {interfaces.map((iface) => (
                <span key={`${iface.name}-${iface.address}`} className="font-mono tabular-nums text-[#CBD5E1]">
                  {iface.type} {iface.name} ({iface.address} → {iface.cidr})
                </span>
              ))}
            </div>
          )}

          {/* Scan Summary & Batch Auto-Connect Bar */}
          {scanSummary && (
            <div className="mt-4 pt-4 border-t border-[#1E2736] flex flex-wrap items-center justify-between gap-4">
              <div className="text-xs text-[#94A3B8] flex flex-wrap items-center gap-2">
                <span>
                  Подсети: <strong className="font-mono text-white">{scanSummary.scannedSubnets.join(', ') || cidr}</strong>
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  Проверено IP: <strong className="font-mono tabular-nums text-white">{scanSummary.scannedHosts}</strong>
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  Откликов SADP: <strong className="font-mono tabular-nums text-white">{scanSummary.sadpResponses}</strong>
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  ONVIF: <strong className="font-mono tabular-nums text-white">{scanSummary.onvifResponses}</strong>
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  ARP: <strong className="font-mono tabular-nums text-white">{scanSummary.arpHostsCount}</strong>
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  Время: <strong className="font-mono tabular-nums text-white">{(scanSummary.durationMs / 1000).toFixed(1)} с</strong>
                </span>
              </div>

              {pendingCount > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={batchUser}
                    onChange={(e) => setBatchUser(e.target.value)}
                    placeholder="Общий логин"
                    className="w-28 bg-[#0A0D12] border border-[#222C3D] rounded px-2.5 py-1.5 text-xs text-white"
                  />
                  <input
                    type="password"
                    value={batchPass}
                    onChange={(e) => setBatchPass(e.target.value)}
                    placeholder="Общий пароль"
                    className="w-32 bg-[#0A0D12] border border-[#222C3D] rounded px-2.5 py-1.5 text-xs text-white"
                  />
                  <button
                    type="button"
                    disabled={batchConnecting}
                    onClick={handleBatchConnectAll}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold bg-[#16A34A] hover:bg-[#15803D] text-white rounded whitespace-nowrap shrink-0"
                  >
                    {batchConnecting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                    Подключить все ({pendingCount})
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Honest Empty State after scan if 0 real devices found */}
          {hasScanned && !scanning && discovered.length === 0 && (
            <div className="mt-4 p-6 bg-[#0D121A] border border-[#1E2736] rounded-md text-center">
              <Radar className="w-6 h-6 text-[#475569] mx-auto mb-2" />
              <p className="text-sm font-semibold text-white">
                Реальные камеры и DVR в текущей подсети не обнаружены
              </p>
              <p className="text-xs text-[#94A3B8] mt-1 max-w-xl mx-auto">
                Если вы проверяете программу в облачном превью, сервер не имеет прямого доступа к вашему домашнему Wi-Fi/LAN роутеру. После установки <span className="font-mono text-[#CBD5E1]">Vektor-NVR-Setup.exe</span> на ваш ПК с Windows сканер автоматически найдёт все локальные IP-камеры и DVR/NVR, либо вы можете добавить устройство вручную по IP прямо сейчас.
              </p>
              <button
                type="button"
                onClick={() => setShowManualForm(true)}
                className="mt-3 inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded"
              >
                <Plus className="w-3.5 h-3.5" />
                Добавить камеру или DVR по IP
              </button>
            </div>
          )}

          {/* Discovered Real Devices Table (Cameras & Multi-Channel DVRs) */}
          {discovered.length > 0 && (
            <div className="mt-4 border border-[#222C3D] rounded-md overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-[#141A24] border-b border-[#222C3D] text-[11px] font-semibold text-[#94A3B8]">
                  <tr>
                    <th className="py-2.5 px-3">Устройство и IP</th>
                    <th className="py-2.5 px-3">Тип / Каналы DVR</th>
                    <th className="py-2.5 px-3">Профиль бренда</th>
                    <th className="py-2.5 px-3">Логин / Пароль</th>
                    <th className="py-2.5 px-3 text-right">Подключение</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1D2534]">
                  {discovered.map((dev) => {
                    const draft = deviceDrafts[dev.id] || {
                      username: 'admin',
                      password: '',
                      brandId: dev.brandId,
                      deviceKind: dev.deviceKind,
                      channelCount: dev.deviceKind === 'dvr' ? dev.defaultChannels : 1,
                      customName: dev.model,
                    };
                    const isAdded = dev.alreadyAdded || existingIps.has(dev.ip);

                    return (
                      <tr key={dev.id} className="hover:bg-[#171E2B]/50">
                        <td className="py-3 px-3">
                          <div className="flex items-center gap-2 font-medium text-white">
                            {draft.deviceKind === 'dvr' ? (
                              <HardDrive className="w-3.5 h-3.5 text-[#60A5FA] shrink-0" />
                            ) : dev.connectionType === 'Wi-Fi' ? (
                              <Wifi className="w-3.5 h-3.5 text-[#60A5FA] shrink-0" />
                            ) : (
                              <Network className="w-3.5 h-3.5 text-[#94A3B8] shrink-0" />
                            )}
                            <span>{dev.manufacturer}</span>
                          </div>
                          <div className="mt-0.5 text-[11px] text-[#94A3B8] flex flex-wrap items-center gap-1.5 font-mono tabular-nums">
                            <span>{dev.ip}</span>
                            <span>·</span>
                            <span>порты {dev.openPorts.join(', ')}</span>
                            <span>·</span>
                            <span className="font-sans">{dev.discoveryMethod}</span>
                          </div>
                          {dev.httpBanner && (
                            <div className="mt-0.5 text-[11px] text-[#64748B] truncate max-w-[260px]">
                              {dev.httpBanner}
                            </div>
                          )}
                          {draft.error && (
                            <p className="mt-1 text-[11px] text-[#F59E0B] flex items-center gap-1">
                              <AlertCircle className="w-3 h-3 shrink-0" />
                              {draft.error}
                            </p>
                          )}
                        </td>

                        <td className="py-3 px-3">
                          <div className="flex items-center gap-1.5">
                            <select
                              disabled={isAdded}
                              value={draft.deviceKind}
                              onChange={(e) => {
                                const nextKind = e.target.value as DeviceKind;
                                setDeviceDrafts((prev) => ({
                                  ...prev,
                                  [dev.id]: {
                                    ...draft,
                                    deviceKind: nextKind,
                                    channelCount: nextKind === 'dvr' ? Math.max(4, draft.channelCount) : 1,
                                  },
                                }));
                              }}
                              className="bg-[#0A0D12] border border-[#222C3D] rounded px-2 py-1.5 text-xs text-white"
                            >
                              <option value="camera">IP-камера</option>
                              <option value="dvr">DVR / NVR</option>
                            </select>

                            {draft.deviceKind === 'dvr' && (
                              <select
                                disabled={isAdded}
                                value={draft.channelCount}
                                onChange={(e) =>
                                  setDeviceDrafts((prev) => ({
                                    ...prev,
                                    [dev.id]: { ...draft, channelCount: Number(e.target.value) },
                                  }))
                                }
                                className="bg-[#0A0D12] border border-[#2563EB]/70 rounded px-2 py-1.5 text-xs font-mono text-[#93C5FD]"
                              >
                                {DVR_CHANNEL_PRESETS.map((n) => (
                                  <option key={n} value={n}>
                                    {n} кан.
                                  </option>
                                ))}
                              </select>
                            )}
                          </div>
                        </td>

                        <td className="py-3 px-3">
                          <select
                            disabled={isAdded}
                            value={draft.brandId}
                            onChange={(e) =>
                              setDeviceDrafts((prev) => ({
                                ...prev,
                                [dev.id]: { ...draft, brandId: e.target.value },
                              }))
                            }
                            className="bg-[#0A0D12] border border-[#222C3D] rounded px-2 py-1.5 text-xs text-[#E2E8F0] max-w-[190px]"
                          >
                            {CAMERA_BRAND_PROFILES.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                              </option>
                            ))}
                          </select>
                        </td>

                        <td className="py-3 px-3">
                          <div className="flex items-center gap-1.5">
                            <input
                              type="text"
                              disabled={isAdded}
                              value={draft.username}
                              onChange={(e) =>
                                setDeviceDrafts((prev) => ({
                                  ...prev,
                                  [dev.id]: { ...draft, username: e.target.value },
                                }))
                              }
                              placeholder="admin"
                              className="w-20 bg-[#0A0D12] border border-[#222C3D] rounded px-2 py-1.5 text-xs text-white disabled:opacity-50"
                            />
                            <input
                              type="password"
                              disabled={isAdded}
                              value={draft.password}
                              onChange={(e) =>
                                setDeviceDrafts((prev) => ({
                                  ...prev,
                                  [dev.id]: { ...draft, password: e.target.value },
                                }))
                              }
                              placeholder="Пароль"
                              className="w-24 bg-[#0A0D12] border border-[#222C3D] rounded px-2 py-1.5 text-xs text-white disabled:opacity-50"
                            />
                          </div>
                        </td>

                        <td className="py-3 px-3 text-right whitespace-nowrap">
                          {isAdded ? (
                            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#16A34A]">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              Подключено
                            </span>
                          ) : (
                            <button
                              type="button"
                              disabled={draft.connecting}
                              onClick={() => handleConnectDiscovered(dev)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white rounded"
                            >
                              {draft.connecting ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <KeyRound className="w-3.5 h-3.5" />
                              )}
                              {draft.deviceKind === 'dvr'
                                ? `В сетку (${draft.channelCount} кан.)`
                                : 'Подключить'}
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Section 2: Manual Real IP Camera or Multi-Channel DVR/NVR Form */}
        {showManualForm && (
          <section className="bg-[#11161F] border border-[#2563EB]/60 rounded-lg p-5">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
              <div>
                <h2 className="text-sm font-semibold text-white">
                  Ручное подключение реального устройства (IP-камера или DVR/NVR)
                </h2>
                <p className="text-xs text-[#94A3B8] mt-0.5">
                  Поддерживает отдельные камеры и многоканальные DVR/NVR (4, 8, 16 каналов) с автоматической раскладкой всех каналов в сетку.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowManualForm(false)}
                className="p-1 text-[#94A3B8] hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Mode Switcher: IP Camera vs DVR/NVR */}
            <div className="mb-4 flex flex-wrap items-center gap-3">
              <div className="inline-flex items-center gap-1 p-0.5 bg-[#0A0D12] border border-[#222C3D] rounded-md">
                <button
                  type="button"
                  onClick={() => setManualKind('camera')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded transition-colors ${
                    manualKind === 'camera' ? 'bg-[#2563EB] text-white' : 'text-[#94A3B8] hover:text-white'
                  }`}
                >
                  <Video className="w-3.5 h-3.5" />
                  IP-камера (1 канал)
                </button>
                <button
                  type="button"
                  onClick={() => setManualKind('dvr')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded transition-colors ${
                    manualKind === 'dvr' ? 'bg-[#2563EB] text-white' : 'text-[#94A3B8] hover:text-white'
                  }`}
                >
                  <HardDrive className="w-3.5 h-3.5" />
                  DVR / NVR регистратор (4 / 8 / 16 кан.)
                </button>
              </div>

              {manualKind === 'dvr' && (
                <div className="flex items-center gap-1.5 text-xs">
                  <span className="text-[#94A3B8]">Каналов:</span>
                  {DVR_CHANNEL_PRESETS.map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => setManualChannelCount(n)}
                      className={`px-2.5 py-1 font-mono rounded border transition-colors ${
                        manualChannelCount === n
                          ? 'bg-[#1E3A8A]/50 border-[#2563EB] text-white'
                          : 'bg-[#0A0D12] border-[#222C3D] text-[#94A3B8] hover:text-white'
                      }`}
                    >
                      {n}
                    </button>
                  ))}
                  <input
                    type="number"
                    min={1}
                    max={32}
                    value={manualChannelCount}
                    onChange={(e) => setManualChannelCount(Math.max(1, Math.min(32, Number(e.target.value) || 4)))}
                    className="w-16 bg-[#0A0D12] border border-[#222C3D] rounded px-2 py-1 text-xs font-mono text-white"
                  />
                </div>
              )}
            </div>

            <form onSubmit={handleManualSave} className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs text-[#94A3B8] mb-1">
                    {manualKind === 'dvr' ? 'Название DVR / объекта' : 'Название камеры'}
                  </label>
                  <input
                    type="text"
                    value={manualName}
                    onChange={(e) => setManualName(e.target.value)}
                    placeholder={manualKind === 'dvr' ? 'Например: DVR Склад' : 'Например: Входная камера'}
                    className="w-full bg-[#0A0D12] border border-[#222C3D] rounded px-3 py-2 text-xs text-white focus:outline-none focus:border-[#2563EB]"
                  />
                </div>
                <div>
                  <label className="block text-xs text-[#94A3B8] mb-1">Локальный IP-адрес</label>
                  <input
                    type="text"
                    required
                    value={manualIp}
                    onChange={(e) => setManualIp(e.target.value)}
                    placeholder="192.168.1.100"
                    className="w-full bg-[#0A0D12] border border-[#222C3D] rounded px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-[#2563EB]"
                  />
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="block text-xs text-[#94A3B8] mb-1">RTSP</label>
                    <input
                      type="number"
                      value={manualPort}
                      onChange={(e) => setManualPort(Number(e.target.value))}
                      className="w-full bg-[#0A0D12] border border-[#222C3D] rounded px-2.5 py-2 text-xs font-mono text-white focus:outline-none focus:border-[#2563EB]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-[#94A3B8] mb-1">HTTP</label>
                    <input
                      type="number"
                      value={manualHttpPort}
                      onChange={(e) => setManualHttpPort(Number(e.target.value))}
                      className="w-full bg-[#0A0D12] border border-[#222C3D] rounded px-2.5 py-2 text-xs font-mono text-white focus:outline-none focus:border-[#2563EB]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-[#94A3B8] mb-1">Сеть</label>
                    <select
                      value={manualConnType}
                      onChange={(e) => setManualConnType(e.target.value as 'LAN' | 'Wi-Fi')}
                      className="w-full bg-[#0A0D12] border border-[#222C3D] rounded px-2 py-2 text-xs text-white"
                    >
                      <option value="LAN">LAN</option>
                      <option value="Wi-Fi">Wi-Fi</option>
                    </select>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
                <div>
                  <label className="block text-xs text-[#94A3B8] mb-1">Производитель / Профиль RTSP</label>
                  <select
                    value={manualBrandId}
                    onChange={(e) => setManualBrandId(e.target.value)}
                    className="w-full bg-[#0A0D12] border border-[#222C3D] rounded px-3 py-2 text-xs text-white"
                  >
                    {CAMERA_BRAND_PROFILES.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-[#94A3B8] mb-1">Транспорт видео</label>
                  <select
                    value={manualTransport}
                    onChange={(e) => setManualTransport(e.target.value as StreamTransportMode)}
                    className="w-full bg-[#0A0D12] border border-[#222C3D] rounded px-3 py-2 text-xs text-white"
                  >
                    <option value="auto">Авто (RTSP → ISAPI :80)</option>
                    <option value="rtsp_tcp">RTSP TCP (порт {manualPort})</option>
                    <option value="rtsp_udp">RTSP UDP (порт {manualPort})</option>
                    <option value="isapi_http">HTTP ISAPI (порт {manualHttpPort})</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-[#94A3B8] mb-1">Логин (Username)</label>
                  <input
                    type="text"
                    value={manualUser}
                    onChange={(e) => setManualUser(e.target.value)}
                    placeholder="admin"
                    className="w-full bg-[#0A0D12] border border-[#222C3D] rounded px-3 py-2 text-xs text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs text-[#94A3B8] mb-1">Пароль (Password)</label>
                  <input
                    type="password"
                    value={manualPass}
                    onChange={(e) => setManualPass(e.target.value)}
                    placeholder="Пароль устройства"
                    className="w-full bg-[#0A0D12] border border-[#222C3D] rounded px-3 py-2 text-xs text-white"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs text-[#94A3B8] mb-1">
                  {manualKind === 'dvr'
                    ? 'Свой шаблон RTSP URL (необязательно, используйте {ch} для номера канала)'
                    : 'Произвольный RTSP / HTTP-MJPEG URL (необязательно)'}
                </label>
                <input
                  type="text"
                  value={manualCustomUrl}
                  onChange={(e) => setManualCustomUrl(e.target.value)}
                  placeholder={previewGeneratedRtsp}
                  className="w-full bg-[#0A0D12] border border-[#222C3D] rounded px-3 py-2 text-xs font-mono text-[#93C5FD] placeholder:text-[#475569]"
                />
                <p className="mt-1 text-[11px] font-mono text-[#64748B] truncate">
                  {manualKind === 'dvr' ? 'Пример канала 1: ' : 'Итоговый поток: '}
                  {previewGeneratedRtsp}
                </p>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 pt-2 border-t border-[#1E2736]">
                <span className="text-xs text-[#94A3B8]">
                  {manualKind === 'dvr'
                    ? `Будет создано ${manualChannelCount} каналов (Sub-поток в сетке, Main на весь экран).`
                    : 'Камера сразу добавится в первую свободную ячейку экрана.'}
                </span>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={manualDiagnosing}
                    onClick={handleRunDiagnostics}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-[#1E3A8A]/40 hover:bg-[#1E3A8A]/60 border border-[#2563EB]/60 text-[#93C5FD] rounded"
                  >
                    {manualDiagnosing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Stethoscope className="w-3.5 h-3.5" />}
                    {manualDiagnosing ? 'Диагностика…' : 'Диагностика IP'}
                  </button>
                  <button
                    type="button"
                    disabled={manualTesting}
                    onClick={handleManualProbe}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-[#171E2B] hover:bg-[#222E42] border border-[#263246] text-[#E2E8F0] rounded"
                  >
                    {manualTesting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                    Проверить связь
                  </button>
                  <button
                    type="submit"
                    disabled={manualSaving}
                    className="px-4 py-2 text-xs font-semibold bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 text-white rounded"
                  >
                    {manualKind === 'dvr'
                      ? `Подключить DVR (${manualChannelCount} кан.) в сетку`
                      : 'Сохранить и подключить'}
                  </button>
                </div>
              </div>

              {manualProbeMsg && (
                <p
                  className={`text-xs font-medium ${
                    manualProbeMsg.ok ? 'text-[#16A34A]' : 'text-[#F59E0B]'
                  }`}
                >
                  {manualProbeMsg.text}
                </p>
              )}

              {diagReport && (
                <div className="mt-3 bg-[#0A0D12] border border-[#222C3D] rounded-md p-4 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-3 pb-2.5 border-b border-[#1E2736]">
                    <div>
                      <div className="text-xs font-semibold text-white">
                        Результат диагностики {diagReport.ip} · {diagReport.detectedModel}
                      </div>
                      <p className="text-xs text-[#CBD5E1] mt-1">{diagReport.summary}</p>
                    </div>
                    <button
                      type="button"
                      onClick={applyDiagnosticsToForm}
                      className="px-3 py-1.5 text-xs font-semibold bg-[#16A34A] hover:bg-[#15803D] text-white rounded whitespace-nowrap shrink-0"
                    >
                      Применить найденные параметры
                    </button>
                  </div>

                  <div className="space-y-1.5">
                    {diagReport.steps.map((step) => (
                      <div key={step.id} className="flex items-start gap-2 text-xs">
                        <span
                          className={`font-mono text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded shrink-0 mt-0.5 ${
                            step.status === 'ok'
                              ? 'bg-[#16A34A]/20 text-[#4ADE80]'
                              : step.status === 'error'
                              ? 'bg-[#EF4444]/20 text-[#FCA5A5]'
                              : step.status === 'warn'
                              ? 'bg-[#F59E0B]/20 text-[#FCD34D]'
                              : 'bg-[#334155]/40 text-[#CBD5E1]'
                          }`}
                        >
                          {step.status === 'ok' ? 'OK' : step.status === 'error' ? 'ERR' : step.status === 'warn' ? 'WARN' : 'INFO'}
                        </span>
                        <div className="min-w-0">
                          <span className="font-medium text-white">{step.label}: </span>
                          <span className="text-[#94A3B8] break-words">{step.detail}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </form>
          </section>
        )}

        {/* Section 3: Connected Real Cameras & DVR Channels Inventory */}
        <section className="bg-[#11161F] border border-[#222C3D] rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#222C3D] flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white">
              Подключённые камеры и каналы DVR ({cameras.length})
            </h2>
            <span className="text-xs text-[#94A3B8]">
              Пароли хранятся локально на сервере и скрыты в интерфейсе
            </span>
          </div>

          {cameras.length === 0 ? (
            <div className="p-10 text-center">
              <p className="text-sm font-semibold text-white">Подключённых устройств пока нет</p>
              <p className="text-xs text-[#94A3B8] mt-1">
                Нажмите «Сканировать сеть» выше для поиска реальных камер и DVR/NVR, либо добавьте устройство вручную.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-[#141A24] border-b border-[#222C3D] text-[11px] font-semibold text-[#94A3B8]">
                  <tr>
                    <th className="py-2.5 px-4">Канал / Название</th>
                    <th className="py-2.5 px-4">IP / Сеть</th>
                    <th className="py-2.5 px-4">Тип и производитель</th>
                    <th className="py-2.5 px-4">Поток RTSP</th>
                    <th className="py-2.5 px-4">Учётная запись</th>
                    <th className="py-2.5 px-4 text-right">Управление</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1D2534]">
                  {cameras.map((cam) => (
                    <tr key={cam.id} className="hover:bg-[#171E2B]/60">
                      <td className="py-3 px-4">
                        <div className="font-semibold text-white">{cam.name}</div>
                        <div className="text-[11px] text-[#94A3B8]">{cam.location}</div>
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-mono tabular-nums text-[#E2E8F0]">
                          {cam.ip}:{cam.port}
                        </div>
                        <div className="text-[11px] text-[#94A3B8]">{cam.connectionType}</div>
                      </td>
                      <td className="py-3 px-4">
                        <div className="text-[#E2E8F0]">
                          {cam.deviceKind === 'dvr' ? `DVR Канал ${cam.channelNumber}` : 'IP-камера'} · {cam.brandLabel}
                        </div>
                        <div className="text-[11px] text-[#94A3B8] truncate max-w-[200px]">
                          {cam.model} · {cam.protocol}
                        </div>
                      </td>
                      <td className="py-3 px-4 font-mono text-[11px] text-[#94A3B8] max-w-[220px] truncate">
                        {cam.rtspMainUrl}
                      </td>
                      <td className="py-3 px-4 font-mono text-[11px] text-[#94A3B8]">
                        {cam.username} · {cam.hasPassword ? 'пароль задан' : 'без пароля'}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingCam(cam);
                              setEditName(cam.name);
                              setEditLocation(cam.location);
                              setEditUser(cam.username);
                              setEditPass('');
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] bg-[#171E2B] hover:bg-[#222E42] border border-[#263246] rounded text-[#E2E8F0]"
                          >
                            <Pencil className="w-3 h-3" />
                            Параметры
                          </button>
                          <button
                            type="button"
                            onClick={() => onDeleteCamera(cam.id)}
                            className="p-1.5 text-[#94A3B8] hover:text-[#EF4444] hover:bg-[#1E293B] rounded"
                            title="Удалить канал"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      {/* Edit Camera Credentials & Params Modal */}
      {editingCam && (
        <div
          onClick={() => setEditingCam(null)}
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-[#11161F] border border-[#263246] rounded-lg p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-white">
                Параметры — {editingCam.ip}
              </h3>
              <button
                type="button"
                onClick={() => setEditingCam(null)}
                className="text-[#94A3B8] hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs text-[#94A3B8] mb-1">Название</label>
                <input
                  type="text"
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="w-full bg-[#0A0D12] border border-[#222C3D] rounded px-3 py-2 text-xs text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-[#94A3B8] mb-1">Расположение</label>
                <input
                  type="text"
                  value={editLocation}
                  onChange={(e) => setEditLocation(e.target.value)}
                  className="w-full bg-[#0A0D12] border border-[#222C3D] rounded px-3 py-2 text-xs text-white"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-[#94A3B8] mb-1">Логин (Username)</label>
                  <input
                    type="text"
                    value={editUser}
                    onChange={(e) => setEditUser(e.target.value)}
                    className="w-full bg-[#0A0D12] border border-[#222C3D] rounded px-3 py-2 text-xs text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs text-[#94A3B8] mb-1">Новый пароль</label>
                  <input
                    type="password"
                    value={editPass}
                    onChange={(e) => setEditPass(e.target.value)}
                    placeholder="Без изменений"
                    className="w-full bg-[#0A0D12] border border-[#222C3D] rounded px-3 py-2 text-xs text-white"
                  />
                </div>
              </div>
              <div className="text-[11px] font-mono text-[#64748B] break-all">
                RTSP: {editingCam.rtspMainUrl}
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-[#1E2736]">
              <button
                type="button"
                onClick={() => setEditingCam(null)}
                className="px-3.5 py-2 text-xs text-[#CBD5E1] hover:text-white"
              >
                Отмена
              </button>
              <button
                type="button"
                onClick={async () => {
                  await onUpdateCamera(editingCam.id, {
                    name: editName.trim() || editingCam.name,
                    location: editLocation.trim() || editingCam.location,
                    username: editUser.trim() || editingCam.username,
                    ...(editPass ? { password: editPass } : {}),
                  });
                  setEditingCam(null);
                  onNotify(`Параметры «${editName}» сохранены`);
                }}
                className="px-4 py-2 text-xs font-semibold bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded"
              >
                Сохранить
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
