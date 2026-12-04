import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { AuthService } from '../services/authService';
import type { ApiTokenInfo } from '../types/models';
import { computeHrvMetrics, parseBleHeartRateMeasurementFull } from '../utils/hrv';
import { parseSafeOverlayStyles } from '../utils/security';
import {
  buildWidgetOverlayUrl,
  renderWidgetIcon,
  resolveActiveImageThreshold,
  resolveBeatAnimation,
  resolveNumberAnimation,
  resolveWidgetColor,
  WidgetOverlayView,
  type TelemetryWidget,
  type WidgetAlignment,
  type WidgetBeatAnimation,
  type WidgetConfiguration,
  type WidgetIconType,
  type WidgetImageThreshold,
  type WidgetNumberAnimation,
  type WidgetRangeColor,
} from './WidgetOverlayView';

export {
  renderWidgetIcon,
  resolveBeatAnimation,
  resolveNumberAnimation,
  resolveWidgetColor,
  WidgetOverlayView,
  type WidgetAlignment,
  type WidgetBeatAnimation,
  type WidgetConfiguration,
  type WidgetNumberAnimation,
};

interface HeartRateSample {
  measured_at: number;
  data: {
    heart_rate: number;
  };
}

interface TelemetryStatistics {
  minimum_beats_per_minute: number;
  maximum_beats_per_minute: number;
  average_beats_per_minute: number;
  time_range: '24h' | '7d' | '30d';
  ACTIVE_TIME_SECONDS: number;
  CALORIES_BURNED: number;
}

interface WebBluetoothCharacteristic {
  value?: DataView;
  startNotifications(): Promise<WebBluetoothCharacteristic>;
  readValue(): Promise<DataView>;
  addEventListener(
    type: string,
    listener: (event: { target: WebBluetoothCharacteristic }) => void,
  ): void;
}

interface WebBluetoothService {
  getCharacteristic(name: string): Promise<WebBluetoothCharacteristic>;
}

interface WebBluetoothGattServer {
  connected: boolean;
  connect(): Promise<WebBluetoothGattServer>;
  disconnect(): void;
  getPrimaryService(name: string): Promise<WebBluetoothService>;
}

interface WebBluetoothDevice {
  name?: string;
  gatt?: WebBluetoothGattServer;
  addEventListener(type: string, listener: () => void): void;
}

type TelemetrySubTab = 'monitor' | 'overlays' | 'integrations';

const OVERLAY_PRESETS: {
  id: string;
  label: string;
  swatch: string;
  color: string;
  icon: WidgetIconType;
  emoji?: string;
  beat: WidgetBeatAnimation;
  numAnim: WidgetNumberAnimation;
  showLabel: boolean;
  css: string;
}[] = [
  {
    id: 'classic',
    label: 'Classic Red',
    swatch: '#FF5252',
    color: '#FF5252',
    icon: 'heart',
    beat: 'heartbeat',
    numAnim: 'pop',
    showLabel: true,
    css: '',
  },
  {
    id: 'neon',
    label: 'Neon Cyan',
    swatch: '#00E5FF',
    color: '#00E5FF',
    icon: 'bolt',
    beat: 'glow',
    numAnim: 'fade',
    showLabel: true,
    css: '.telemetry-widget-overlay { text-shadow: 0 0 10px #00E5FF, 0 0 20px #00E5FF; }',
  },
  {
    id: 'high-contrast',
    label: 'High Contrast',
    swatch: '#FFE600',
    color: '#FFE600',
    icon: 'flame',
    beat: 'bounce',
    numAnim: 'slide',
    showLabel: true,
    css: '.telemetry-widget-overlay { letter-spacing: 2px; font-weight: 900; }',
  },
  {
    id: 'mono',
    label: 'Minimal Mono',
    swatch: '#FFFFFF',
    color: '#FFFFFF',
    icon: 'vital_signs',
    beat: 'smooth',
    numAnim: 'fade',
    showLabel: false,
    css: '.telemetry-widget-overlay { letter-spacing: -1px; }',
  },
  {
    id: 'rose',
    label: 'Soft Rose',
    swatch: '#FF80AB',
    color: '#FF80AB',
    icon: 'paw',
    beat: 'heartbeat',
    numAnim: 'pop',
    showLabel: true,
    css: '',
  },
];

function getDefaultWsUrl(): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/api/v2/data/real_time?types=heart_rate,battery_level,ingestion_pause`;
}

/**
 * Parses a standard Bluetooth LE GATT Heart Rate Measurement (0x2A37) payload.
 * Bit 0 of flags (byte 0) indicates whether BPM is uint8 (0) or uint16 LE (1).
 */
export function parseBleHeartRateMeasurement(bytes: Uint8Array): number {
  return parseBleHeartRateMeasurementFull(bytes).bpm;
}

const DEFAULT_RANGE_COLORS: WidgetRangeColor[] = [
  { min_bpm: 30, max_bpm: 99, color: '#66BB6A' },
  { min_bpm: 100, max_bpm: 139, color: '#FFA726' },
  { min_bpm: 140, max_bpm: 240, color: '#EF5350' },
];

const OVERLAY_FONT_FAMILIES = [
  { label: 'Inter (Default)', value: 'Inter, system-ui, sans-serif' },
  { label: 'DM Sans', value: '"DM Sans", system-ui, sans-serif' },
  { label: 'JetBrains Mono', value: '"JetBrains Mono", ui-monospace, monospace' },
  { label: 'Space Grotesk', value: '"Space Grotesk", system-ui, sans-serif' },
  { label: 'Georgia Serif', value: 'Georgia, serif' },
  { label: 'Impact Bold', value: 'Impact, Haettenschweiler, sans-serif' },
];

export const HeartRateView: React.FC = () => {
  const [activeSubTab, setActiveSubTab] = useState<TelemetrySubTab>(() => {
    const param = new URLSearchParams(window.location.search).get('hrTab');
    if (param === 'overlays' || param === 'integrations' || param === 'monitor') {
      return param;
    }
    return 'monitor';
  });

  // Connected OAuth2 & Telemetry Integrations State
  const [integrationTokens, setIntegrationTokens] = useState<ApiTokenInfo[]>([]);
  const [loadingTokens, setLoadingTokens] = useState<boolean>(false);
  const [revokingTokenId, setRevokingTokenId] = useState<string | null>(null);
  const [deviceUserCode, setDeviceUserCode] = useState<string>('');
  const [quickTokenName, setQuickTokenName] = useState<string>('External Telemetry Client');
  const [mintingQuickToken, setMintingQuickToken] = useState<boolean>(false);
  const [mintedQuickToken, setMintedQuickToken] = useState<string | null>(null);
  const [integrationNotice, setIntegrationNotice] = useState<string | null>(null);

  const loadIntegrationTokens = useCallback(async () => {
    if (!AuthService.isAuthenticated()) return;
    setLoadingTokens(true);
    try {
      const all = await AuthService.listApiTokens();
      setIntegrationTokens(all.filter((t) => !t.is_revoked));
    } catch {
      // Ignore transient network errors
    } finally {
      setLoadingTokens(false);
    }
  }, []);

  useEffect(() => {
    if (activeSubTab === 'integrations') {
      void loadIntegrationTokens();
    }
  }, [activeSubTab, loadIntegrationTokens]);

  const handleRevokeIntegrationToken = async (token: ApiTokenInfo) => {
    setRevokingTokenId(token.id);
    setIntegrationNotice(null);
    try {
      await AuthService.revokeApiToken(token.id);
      setIntegrationTokens((prev) => prev.filter((t) => t.id !== token.id));
      setIntegrationNotice(`Revoked "${token.name}" (${token.token_prefix}...).`);
    } catch (err) {
      setIntegrationNotice(
        err instanceof Error ? err.message : 'Failed to revoke integration token.',
      );
    } finally {
      setRevokingTokenId(null);
    }
  };

  const handleMintQuickTelemetryToken = async () => {
    const trimmed = quickTokenName.trim() || 'External Telemetry Client';
    setMintingQuickToken(true);
    setIntegrationNotice(null);
    setMintedQuickToken(null);
    try {
      const created = await AuthService.createApiToken(
        trimmed,
        ['telemetry:read', 'data:heart_rate:read', 'data:statistics:read', 'profile:read'],
        365,
      );
      if (created.raw_token) {
        setMintedQuickToken(created.raw_token);
      }
      await loadIntegrationTokens();
      setIntegrationNotice(`Created 1-year read-only token "${trimmed}". Copy it now — it is shown once.`);
    } catch (err) {
      setIntegrationNotice(
        err instanceof Error ? err.message : 'Failed to generate telemetry token.',
      );
    } finally {
      setMintingQuickToken(false);
    }
  };

  const handleCopyPlainText = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setIntegrationNotice(`Copied ${label} to clipboard.`);
    } catch {
      setIntegrationNotice(`Copy failed — select and copy ${label} manually.`);
    }
  };

  const handleOpenDeviceVerify = () => {
    const cleaned = deviceUserCode.trim().toUpperCase();
    const target = cleaned
      ? `/oauth2/device?user_code=${encodeURIComponent(cleaned)}`
      : '/oauth2/device';
    window.open(target, '_blank', 'noopener,noreferrer');
  };

  // Stream endpoint & token (managed in Settings -> Wearables, synced via storage/event)
  const [wsUrl, setWsUrl] = useState<string>(
    () => localStorage.getItem('hp_hr_ws_url') || getDefaultWsUrl(),
  );
  const [apiToken, setApiToken] = useState<string>(
    () =>
      sessionStorage.getItem('hp_hr_token') ||
      localStorage.getItem('hp_hr_token') ||
      AuthService.getAccessToken() ||
      '',
  );

  useEffect(() => {
    const syncStoredConfig = () => {
      setWsUrl(localStorage.getItem('hp_hr_ws_url') || getDefaultWsUrl());
      setApiToken(
        sessionStorage.getItem('hp_hr_token') ||
          localStorage.getItem('hp_hr_token') ||
          AuthService.getAccessToken() ||
          '',
      );
    };
    window.addEventListener('pawsitive:hr-config-changed', syncStoredConfig);
    return () => window.removeEventListener('pawsitive:hr-config-changed', syncStoredConfig);
  }, []);

  const [connected, setConnected] = useState(false);
  const [samples, setSamples] = useState<HeartRateSample[]>([]);
  const [rrBufferMs, setRrBufferMs] = useState<number[]>([]);
  const [liveServerHrvRmssd, setLiveServerHrvRmssd] = useState<number | null>(null);
  const [batteryPercent, setBatteryPercent] = useState<number | null>(null);
  const [ingestionPaused, setIngestionPaused] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<string>(
    'Connect Live WS or pair a Bluetooth LE monitor to start viewing telemetry.',
  );
  const wsRef = useRef<WebSocket | null>(null);

  // Web Bluetooth LE state
  const [bleConnected, setBleConnected] = useState<boolean>(false);
  const [bleDeviceName, setBleDeviceName] = useState<string | null>(null);
  const bleDeviceRef = useRef<WebBluetoothDevice | null>(null);

  // Telemetry Statistics (24h / 7d / 30d)
  const [statsRange, setStatsRange] = useState<'24h' | '7d' | '30d'>('24h');
  const [serverStats, setServerStats] = useState<TelemetryStatistics | null>(null);

  // Broadcast Widgets & OBS Overlays Studio State
  const [widgets, setWidgets] = useState<TelemetryWidget[]>([]);
  const [editingWidgetId, setEditingWidgetId] = useState<string | null>(null);
  const [rotatingWidgetId, setRotatingWidgetId] = useState<string | null>(null);
  const [createdOverlay, setCreatedOverlay] = useState<{ id: string; name: string; url: string } | null>(null);
  const [newWidgetName, setNewWidgetName] = useState<string>('Stream Heart Rate Overlay');
  const [newWidgetFontFamily, setNewWidgetFontFamily] = useState<string>('Inter, system-ui, sans-serif');
  const [newWidgetFontSize, setNewWidgetFontSize] = useState<number>(80);
  const [newWidgetAutoScale, setNewWidgetAutoScale] = useState<boolean>(true);
  const [newWidgetAlignment, setNewWidgetAlignment] = useState<WidgetAlignment>('top-left');
  const [newWidgetTextColor, setNewWidgetTextColor] = useState<string>('#FFFFFF');
  const [newWidgetShowIcon, setNewWidgetShowIcon] = useState<boolean>(true);
  const [newWidgetIconType, setNewWidgetIconType] = useState<WidgetIconType>('heart');
  const [newWidgetCustomEmoji, setNewWidgetCustomEmoji] = useState<string>('❤️');
  const [newWidgetBeatAnimation, setNewWidgetBeatAnimation] = useState<WidgetBeatAnimation>('smooth');
  const [newWidgetNumberAnimation, setNewWidgetNumberAnimation] = useState<WidgetNumberAnimation>('pop');
  const [newWidgetShowLabel, setNewWidgetShowLabel] = useState<boolean>(true);
  const [newWidgetShowBattery, setNewWidgetShowBattery] = useState<boolean>(false);
  const [newWidgetUseRangeColors, setNewWidgetUseRangeColors] = useState<boolean>(false);
  const [newWidgetRangeColors, setNewWidgetRangeColors] = useState<WidgetRangeColor[]>(DEFAULT_RANGE_COLORS);
  const [newWidgetImageThresholds, setNewWidgetImageThresholds] = useState<WidgetImageThreshold[]>([]);
  const [newWidgetSoundAlertBpm, setNewWidgetSoundAlertBpm] = useState<string>('');
  const [newWidgetSoundUrl, setNewWidgetSoundUrl] = useState<string>('');
  const [newWidgetCss, setNewWidgetCss] = useState<string>('');
  const [showCustomCss, setShowCustomCss] = useState<boolean>(false);
  const [widgetNotice, setWidgetNotice] = useState<string | null>(null);

  // In-editor live preview simulator state
  const [previewBpm, setPreviewBpm] = useState<number>(84);
  const [previewAnimKey, setPreviewAnimKey] = useState<number>(0);

  const handleUpdatePreviewBpm = (newBpm: number) => {
    setPreviewBpm(newBpm);
    setPreviewAnimKey((k) => k + 1);
  };

  const applyThemePreset = (preset: (typeof OVERLAY_PRESETS)[number]) => {
    setNewWidgetTextColor(preset.color);
    setNewWidgetIconType(preset.icon);
    if (preset.emoji) setNewWidgetCustomEmoji(preset.emoji);
    setNewWidgetBeatAnimation(preset.beat);
    setNewWidgetNumberAnimation(preset.numAnim);
    setNewWidgetShowLabel(preset.showLabel);
    setNewWidgetUseRangeColors(false);
    setNewWidgetCss(preset.css);
    if (preset.css) setShowCustomCss(true);
    setPreviewAnimKey((k) => k + 1);
  };

  const tokenOverride = apiToken.trim() || undefined;

  const fetchStatistics = useCallback(
    async (range: '24h' | '7d' | '30d' = statsRange) => {
      try {
        const baseUrl = AuthService.getBackendUrl();
        const res = await AuthService.authenticatedFetch(
          `${baseUrl}/statistics?time_range=${range}`,
          {},
          tokenOverride,
        );
        if (res.ok) {
          const data = (await res.json()) as TelemetryStatistics;
          setServerStats(data);
        }
      } catch {
        // Ignore background fetch failures when offline
      }
    },
    [tokenOverride, statsRange],
  );

  const fetchWidgets = useCallback(async () => {
    try {
      const baseUrl = AuthService.getBackendUrl();
      const res = await AuthService.authenticatedFetch(
        `${baseUrl}/widgets`,
        {},
        tokenOverride,
      );
      if (res.ok) {
        const data = await res.json();
        const list: TelemetryWidget[] = Array.isArray(data)
          ? data
          : Array.isArray((data as { widgets?: TelemetryWidget[] })?.widgets)
            ? (data as { widgets: TelemetryWidget[] }).widgets
            : [];
        setWidgets(list);
      }
    } catch {
      // Ignore offline errors
    }
  }, [tokenOverride]);

  useEffect(() => {
    void fetchStatistics(statsRange);
  }, [fetchStatistics, statsRange]);

  useEffect(() => {
    void fetchWidgets();
  }, [fetchWidgets]);

  useEffect(() => {
    return () => {
      if (wsRef.current) {
        wsRef.current.close();
      }
      if (bleDeviceRef.current?.gatt?.connected) {
        bleDeviceRef.current.gatt.disconnect();
      }
    };
  }, []);

  const ingestReadingToServer = useCallback(
    async (
      bpmVal: number,
      batteryVal: number | null,
      rrIntervals?: number[],
      hrvRmssd?: number | null,
    ) => {
      try {
        const baseUrl = AuthService.getBackendUrl();
        const payload: {
          measured_at: number;
          data: {
            heart_rate: number;
            battery_level?: { percent: number };
            rr_intervals_ms?: number[];
            hrv_rmssd?: number;
          };
        } = {
          measured_at: Date.now(),
          data: { heart_rate: bpmVal },
        };
        if (batteryVal !== null) {
          payload.data.battery_level = { percent: batteryVal };
        }
        if (rrIntervals && rrIntervals.length > 0) {
          payload.data.rr_intervals_ms = rrIntervals.slice(0, 120);
        }
        if (typeof hrvRmssd === 'number' && hrvRmssd >= 1 && hrvRmssd <= 300) {
          payload.data.hrv_rmssd = hrvRmssd;
        }
        const res = await AuthService.authenticatedFetch(
          `${baseUrl}/data`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          },
          tokenOverride,
        );
        if (res.ok) {
          window.dispatchEvent(new Event('pawsitive:telemetry-updated'));
        }
      } catch {
        // Non-fatal if server unreachable during local BLE preview
      }
    },
    [tokenOverride],
  );

  const connectBleMonitor = async () => {
    const nav = navigator as Navigator & {
      bluetooth?: {
        requestDevice(options: {
          filters: Array<{ services: string[] }>;
          optionalServices?: string[];
        }): Promise<WebBluetoothDevice>;
      };
    };

    if (!nav.bluetooth) {
      setStatusMessage(
        'Web Bluetooth API is not available in this browser (use Chrome or Edge over HTTPS/localhost).',
      );
      return;
    }

    try {
      setStatusMessage('Requesting Bluetooth LE Heart Rate Monitor...');
      const device = await nav.bluetooth.requestDevice({
        filters: [{ services: ['heart_rate'] }],
        optionalServices: ['battery_service'],
      });

      bleDeviceRef.current = device;
      setBleDeviceName(device.name || 'BLE Heart Rate Strap');

      device.addEventListener('gattserverdisconnected', () => {
        setBleConnected(false);
        setStatusMessage('Bluetooth LE monitor disconnected.');
      });

      if (!device.gatt) {
        setStatusMessage('Selected Bluetooth device does not expose a GATT server.');
        return;
      }

      const server = await device.gatt.connect();
      const hrService = await server.getPrimaryService('heart_rate');
      const hrChar = await hrService.getCharacteristic('heart_rate_measurement');

      let latestBleBattery: number | null = batteryPercent;
      try {
        const batService = await server.getPrimaryService('battery_service');
        const batChar = await batService.getCharacteristic('battery_level');
        const batVal = await batChar.readValue();
        if (batVal.byteLength >= 1) {
          latestBleBattery = batVal.getUint8(0);
          setBatteryPercent(latestBleBattery);
        }
        await batChar.startNotifications();
        batChar.addEventListener('characteristicvaluechanged', (ev) => {
          const dv = ev.target.value;
          if (dv && dv.byteLength >= 1) {
            const pct = dv.getUint8(0);
            latestBleBattery = pct;
            setBatteryPercent(pct);
          }
        });
      } catch {
        // Optional Battery Service (0x180F) not supported by all straps
      }

      await hrChar.startNotifications();
      let sessionRrWindow: number[] = [];
      hrChar.addEventListener('characteristicvaluechanged', (ev) => {
        const dv = ev.target.value;
        if (!dv) return;
        const bytes = new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength);
        const { bpm: bpmVal, rrIntervalsMs } = parseBleHeartRateMeasurementFull(bytes);
        if (rrIntervalsMs.length > 0) {
          sessionRrWindow = [...sessionRrWindow, ...rrIntervalsMs].slice(-120);
          setRrBufferMs(sessionRrWindow);
        }
        const sessionHrv = computeHrvMetrics(sessionRrWindow);
        if (bpmVal >= 25 && bpmVal <= 255) {
          const now = Date.now();
          setSamples((prev) => [
            ...prev.slice(-59),
            { measured_at: now, data: { heart_rate: bpmVal } },
          ]);
          void ingestReadingToServer(
            bpmVal,
            latestBleBattery,
            rrIntervalsMs.length > 0 ? rrIntervalsMs : undefined,
            sessionHrv?.rmssd ?? null,
          );
        }
      });

      setBleConnected(true);
      setStatusMessage(`Connected to ${device.name || 'BLE Monitor'} — streaming live GATT telemetry.`);
    } catch (err) {
      setStatusMessage(
        err instanceof Error ? err.message : 'Bluetooth LE pairing cancelled or failed.',
      );
    }
  };

  const disconnectBleMonitor = () => {
    if (bleDeviceRef.current?.gatt?.connected) {
      bleDeviceRef.current.gatt.disconnect();
    }
    setBleConnected(false);
    setStatusMessage('Bluetooth LE monitor disconnected.');
  };

  const connectWebSocket = () => {
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }

    const activeUrl = wsUrl.trim() || getDefaultWsUrl();
    const activeToken = apiToken.trim() || AuthService.getAccessToken() || '';

    try {
      const urlWithToken =
        activeToken && !activeUrl.includes('access_token=')
          ? `${activeUrl}${activeUrl.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(activeToken)}`
          : activeUrl;

      setStatusMessage('Connecting to WebSocket...');
      const ws = new WebSocket(urlWithToken);
      wsRef.current = ws;

      ws.onopen = () => {
        setConnected(true);
        setStatusMessage('Connected to live telemetry stream.');
      };

      ws.onmessage = (event) => {
        try {
          let hr: number | null = null;
          let ts = Date.now();
          if (typeof event.data === 'string' && /^\d+$/.test(event.data.trim())) {
            hr = parseInt(event.data.trim(), 10);
          } else {
            const payload = JSON.parse(event.data);
            if (payload?.type === 'battery_level' || payload?.batteryLevel) {
              const pct =
                payload?.batteryLevel?.percent ??
                payload?.data?.battery_level?.percent ??
                payload?.data?.percent ??
                payload?.percent ??
                payload?.battery;
              if (typeof pct === 'number') setBatteryPercent(pct);
              return;
            }
            if (payload?.type === 'ingestion_pause' || payload?.ingestionPause) {
              setIngestionPaused(
                payload?.ingestionPause !== undefined
                  ? true
                  : Boolean(payload?.data?.paused ?? payload?.paused),
              );
              return;
            }
            hr =
              payload?.heartRate?.bpm ??
              payload?.data?.heart_rate ??
              payload?.heart_rate ??
              payload?.bpm;
            ts =
              (payload?.timestamp ? new Date(payload.timestamp).getTime() : null) ??
              payload?.measured_at ??
              Date.now();
            const maybeBat =
              payload?.batteryLevel?.percent ??
              payload?.data?.battery_level?.percent ??
              payload?.data?.percent ??
              payload?.data?.battery;
            if (typeof maybeBat === 'number') {
              setBatteryPercent(maybeBat);
            }
            const maybeHrv =
              payload?.heartRate?.hrv_rmssd ??
              payload?.data?.hrv_rmssd ??
              payload?.hrv_rmssd;
            if (typeof maybeHrv === 'number' && maybeHrv > 0) {
              setLiveServerHrvRmssd(Number(maybeHrv.toFixed(1)));
            }
          }

          if (typeof hr === 'number' && hr > 0) {
            setSamples((prev) => [
              ...prev.slice(-59),
              { measured_at: ts, data: { heart_rate: hr } },
            ]);
          }
        } catch {
          // Ignore non-JSON frames
        }
      };

      ws.onerror = () => {
        setStatusMessage('WebSocket error — check stream config in Settings → Wearables.');
      };

      ws.onclose = () => {
        setConnected(false);
        setStatusMessage('WebSocket disconnected.');
      };
    } catch (err) {
      setStatusMessage(
        err instanceof Error ? err.message : 'Failed to connect WebSocket.',
      );
    }
  };

  const disconnectWebSocket = () => {
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
    setConnected(false);
    setStatusMessage('Disconnected.');
  };

  const handleToggleIngestionPause = async () => {
    try {
      const baseUrl = AuthService.getBackendUrl();
      const nextPaused = !ingestionPaused;
      const res = await AuthService.authenticatedFetch(
        `${baseUrl}/data/ingestion_pause`,
        {
          method: nextPaused ? 'POST' : 'DELETE',
          headers: nextPaused ? { 'Content-Type': 'application/json' } : undefined,
          ...(nextPaused ? { body: JSON.stringify({ duration_seconds: 3600 }) } : {}),
        },
        tokenOverride,
      );
      if (res.ok) {
        setIngestionPaused(nextPaused);
        setStatusMessage(
          nextPaused
            ? 'Telemetry ingestion paused — overlays display idle state.'
            : 'Telemetry ingestion resumed.',
        );
      } else {
        setStatusMessage(`Failed to toggle pause (HTTP ${res.status}).`);
      }
    } catch (err) {
      setStatusMessage(
        err instanceof Error ? err.message : 'Failed to toggle ingestion pause.',
      );
    }
  };

  const resetOverlayForm = () => {
    setEditingWidgetId(null);
    setNewWidgetName('Stream Heart Rate Overlay');
    setNewWidgetFontFamily('Inter, system-ui, sans-serif');
    setNewWidgetFontSize(80);
    setNewWidgetAutoScale(true);
    setNewWidgetAlignment('top-left');
    setNewWidgetTextColor('#FFFFFF');
    setNewWidgetShowIcon(true);
    setNewWidgetIconType('heart');
    setNewWidgetCustomEmoji('❤️');
    setNewWidgetBeatAnimation('smooth');
    setNewWidgetNumberAnimation('pop');
    setNewWidgetShowLabel(true);
    setNewWidgetShowBattery(false);
    setNewWidgetUseRangeColors(false);
    setNewWidgetRangeColors(DEFAULT_RANGE_COLORS);
    setNewWidgetImageThresholds([]);
    setNewWidgetSoundAlertBpm('');
    setNewWidgetSoundUrl('');
    setNewWidgetCss('');
  };

  const handleStartEditWidget = (w: TelemetryWidget) => {
    const cfg = w.configuration || ({} as WidgetConfiguration);
    setEditingWidgetId(w.id);
    setNewWidgetName(w.name || 'Stream Heart Rate Overlay');
    setNewWidgetFontFamily(cfg.font_family || 'Inter, system-ui, sans-serif');
    setNewWidgetFontSize(typeof cfg.font_size === 'number' && cfg.font_size > 0 ? cfg.font_size : 80);
    setNewWidgetAutoScale(cfg.auto_scale !== false);
    setNewWidgetAlignment((cfg.alignment as WidgetAlignment) || 'top-left');
    setNewWidgetTextColor(cfg.text_color || '#FFFFFF');
    setNewWidgetShowIcon(cfg.show_heart_animation !== false);
    setNewWidgetIconType(cfg.icon_type || 'heart');
    setNewWidgetCustomEmoji(cfg.custom_emoji || '❤️');
    setNewWidgetBeatAnimation(cfg.beat_animation || 'smooth');
    setNewWidgetNumberAnimation(cfg.number_animation || 'pop');
    setNewWidgetShowLabel(cfg.show_bpm_label !== false);
    setNewWidgetShowBattery(cfg.show_battery_level === true);
    setNewWidgetUseRangeColors(cfg.use_range_colors === true);
    setNewWidgetRangeColors(
      Array.isArray(cfg.range_colors) && cfg.range_colors.length > 0
        ? cfg.range_colors
        : DEFAULT_RANGE_COLORS,
    );
    setNewWidgetImageThresholds(
      Array.isArray(cfg.image_thresholds)
        ? cfg.image_thresholds
            .map((t) => {
              const rec = t as Record<string, unknown>;
              return {
                min_bpm: Number(rec.min_bpm) || 120,
                max_bpm:
                  rec.max_bpm !== undefined && rec.max_bpm !== null && rec.max_bpm !== ''
                    ? Number(rec.max_bpm)
                    : null,
                image_url: typeof rec.image_url === 'string' ? rec.image_url : '',
              };
            })
            .filter((t) => t.image_url.length > 0)
        : [],
    );
    setNewWidgetSoundAlertBpm(
      typeof cfg.sound_alert_bpm === 'number' && cfg.sound_alert_bpm > 0
        ? String(cfg.sound_alert_bpm)
        : '',
    );
    setNewWidgetSoundUrl(cfg.sound_url || '');
    setNewWidgetCss(cfg.custom_css || '');
    if (cfg.custom_css) setShowCustomCss(true);
    setWidgetNotice(`Editing "${w.name}" — saving preserves its existing OBS Browser Source URL.`);
  };

  const handleSaveWidget = async () => {
    if (!newWidgetName.trim()) return;
    try {
      const baseUrl = AuthService.getBackendUrl();
      const parsedSoundBpm = parseInt(newWidgetSoundAlertBpm.trim(), 10);
      const validImageThresholds = newWidgetImageThresholds
        .filter((t) => t.image_url.trim().length > 0 && Number.isFinite(t.min_bpm))
        .map((t) => ({
          min_bpm: t.min_bpm,
          ...(t.max_bpm != null && Number.isFinite(t.max_bpm) ? { max_bpm: t.max_bpm } : {}),
          image_url: t.image_url.trim(),
        }));

      const configurationPayload: WidgetConfiguration = {
        text_color: newWidgetTextColor || '#FFFFFF',
        font_family: newWidgetFontFamily || 'Inter, system-ui, sans-serif',
        font_size: newWidgetFontSize,
        auto_scale: newWidgetAutoScale,
        alignment: newWidgetAlignment,
        show_heart_animation: newWidgetShowIcon,
        show_bpm_label: newWidgetShowLabel,
        show_battery_level: newWidgetShowBattery,
        use_range_colors: newWidgetUseRangeColors,
        icon_type: newWidgetIconType,
        custom_emoji: newWidgetIconType === 'custom_emoji' ? newWidgetCustomEmoji.trim() : null,
        beat_animation: newWidgetBeatAnimation,
        number_animation: newWidgetNumberAnimation,
        background_color: 'transparent',
        range_colors: newWidgetRangeColors,
        image_thresholds: validImageThresholds,
        sound_alert_bpm:
          !Number.isNaN(parsedSoundBpm) && parsedSoundBpm > 0 ? parsedSoundBpm : null,
        sound_url: newWidgetSoundUrl.trim() || null,
        custom_css: newWidgetCss.trim() || null,
      };

      const isEditing = Boolean(editingWidgetId);
      const endpoint = isEditing
        ? `${baseUrl}/widgets/${encodeURIComponent(editingWidgetId!)}`
        : `${baseUrl}/widgets`;
      const method = isEditing ? 'PUT' : 'POST';

      const res = await AuthService.authenticatedFetch(
        endpoint,
        {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(
            isEditing
              ? { name: newWidgetName.trim(), configuration: configurationPayload }
              : { name: newWidgetName.trim(), type: 'heart_rate', configuration: configurationPayload },
          ),
        },
        tokenOverride,
      );
      if (res.ok) {
        const resData = (await res.json()) as {
          widget?: TelemetryWidget;
          id?: string;
          name?: string;
          share_token?: string | null;
        };
        const saved: TelemetryWidget | undefined =
          resData?.widget ?? (resData?.id ? (resData as unknown as TelemetryWidget) : undefined);
        const widgetId = saved?.id ?? editingWidgetId ?? undefined;
        const widgetName = saved?.name || newWidgetName.trim();
        if (widgetId) {
          const overlayUrl = buildWidgetOverlayUrl(
            window.location.origin,
            widgetId,
            saved?.share_token,
          );
          setCreatedOverlay({ id: widgetId, name: widgetName, url: overlayUrl });
          setWidgetNotice(
            isEditing
              ? `Overlay "${widgetName}" updated (OBS URL preserved).`
              : `Overlay "${widgetName}" created.`,
          );
        } else {
          setWidgetNotice(isEditing ? 'Overlay updated.' : 'Overlay created.');
        }
        if (isEditing) {
          setEditingWidgetId(null);
        }
        await fetchWidgets();
      } else {
        setWidgetNotice(
          `Failed to ${isEditing ? 'update' : 'create'} overlay (HTTP ${res.status}).`,
        );
      }
    } catch (err) {
      setWidgetNotice(err instanceof Error ? err.message : 'Failed to save widget.');
    }
  };

  const handleRotateShareToken = async (w: TelemetryWidget) => {
    setRotatingWidgetId(w.id);
    try {
      const baseUrl = AuthService.getBackendUrl();
      const res = await AuthService.authenticatedFetch(
        `${baseUrl}/widgets/${encodeURIComponent(w.id)}/rotate-token`,
        { method: 'POST' },
        tokenOverride,
      );
      if (res.ok) {
        const resData = (await res.json()) as { widget?: TelemetryWidget };
        const updated = resData?.widget;
        const nextUrl = buildWidgetOverlayUrl(
          window.location.origin,
          w.id,
          updated?.share_token,
        );
        setCreatedOverlay({ id: w.id, name: updated?.name || w.name, url: nextUrl });
        setWidgetNotice(`Rotated share token for "${w.name}". Update your OBS Browser Source URL.`);
        await fetchWidgets();
      } else {
        setWidgetNotice(`Failed to rotate share token (HTTP ${res.status}).`);
      }
    } catch (err) {
      setWidgetNotice(err instanceof Error ? err.message : 'Failed to rotate share token.');
    } finally {
      setRotatingWidgetId(null);
    }
  };

  const handleDeleteWidget = async (id: string) => {
    try {
      const baseUrl = AuthService.getBackendUrl();
      const res = await AuthService.authenticatedFetch(
        `${baseUrl}/widgets/${encodeURIComponent(id)}`,
        { method: 'DELETE' },
        tokenOverride,
      );
      if (res.ok || res.status === 204) {
        if (createdOverlay?.id === id) setCreatedOverlay(null);
        if (editingWidgetId === id) resetOverlayForm();
        await fetchWidgets();
      }
    } catch {
      // Ignore error
    }
  };

  const handleCopyWidgetUrl = async (target: TelemetryWidget | string) => {
    const url =
      typeof target === 'string'
        ? target.startsWith('http://') || target.startsWith('https://')
          ? target
          : buildWidgetOverlayUrl(window.location.origin, target)
        : buildWidgetOverlayUrl(window.location.origin, target.id, target.share_token);
    try {
      await navigator.clipboard.writeText(url);
      setWidgetNotice(`Copied OBS Browser Source URL: ${url}`);
    } catch {
      setWidgetNotice(`OBS Browser Source URL: ${url}`);
    }
  };

  const currentBpm =
    samples.length > 0 ? samples[samples.length - 1].data.heart_rate : null;
  const minBpm =
    samples.length > 0
      ? Math.min(...samples.map((s) => s.data.heart_rate))
      : null;
  const maxBpm =
    samples.length > 0
      ? Math.max(...samples.map((s) => s.data.heart_rate))
      : null;
  const avgBpm =
    samples.length > 0
      ? Math.round(
          samples.reduce((a, b) => a + b.data.heart_rate, 0) / samples.length,
        )
      : null;

  const getZoneInfo = (bpmVal: number | null) => {
    if (bpmVal === null) return { label: 'No Signal', color: '#90909A' };
    if (bpmVal < 95) return { label: 'Resting', color: '#66BB6A' };
    if (bpmVal < 120) return { label: 'Light', color: '#9CCC65' };
    if (bpmVal < 145) return { label: 'Cardio', color: '#FFA726' };
    return { label: 'Peak', color: '#EF5350' };
  };

  const zone = getZoneInfo(currentBpm);
  const isLive = connected || bleConnected;
  const hrvSummary = useMemo(() => computeHrvMetrics(rrBufferMs), [rrBufferMs]);
  const displayRmssd = hrvSummary?.rmssd ?? liveServerHrvRmssd;
  const displayRecovery =
    hrvSummary?.recoveryStatus ??
    (liveServerHrvRmssd !== null
      ? liveServerHrvRmssd >= 60
        ? 'Optimal'
        : liveServerHrvRmssd >= 35
          ? 'Balanced'
          : 'Strained'
      : null);

  // Build SVG waveform points
  const chartWidth = 600;
  const chartHeight = 168;
  const points = samples
    .map((s, idx) => {
      const x =
        samples.length <= 1
          ? chartWidth / 2
          : (idx / (samples.length - 1)) * chartWidth;
      const clamped = Math.min(180, Math.max(50, s.data.heart_rate));
      const y = chartHeight - ((clamped - 50) / 130) * (chartHeight - 28) - 14;
      return `${x},${y}`;
    })
    .join(' ');

  // Compute live preview configuration
  const livePreviewCfg: WidgetConfiguration = {
    text_color: newWidgetTextColor || '#FFFFFF',
    font_family: newWidgetFontFamily || 'Inter, system-ui, sans-serif',
    font_size: newWidgetFontSize,
    auto_scale: newWidgetAutoScale,
    alignment: newWidgetAlignment,
    show_heart_animation: newWidgetShowIcon,
    show_bpm_label: newWidgetShowLabel,
    show_battery_level: newWidgetShowBattery,
    use_range_colors: newWidgetUseRangeColors,
    icon_type: newWidgetIconType,
    custom_emoji: newWidgetCustomEmoji,
    beat_animation: newWidgetBeatAnimation,
    number_animation: newWidgetNumberAnimation,
    background_color: 'transparent',
    range_colors: newWidgetRangeColors,
    image_thresholds: newWidgetImageThresholds,
    sound_alert_bpm: parseInt(newWidgetSoundAlertBpm, 10) || null,
    sound_url: newWidgetSoundUrl.trim() || null,
    custom_css: newWidgetCss.trim() || null,
  };
  const previewActiveColor = resolveWidgetColor(previewBpm, livePreviewCfg);
  const previewBeatCss = resolveBeatAnimation(newWidgetBeatAnimation, false, previewBpm);
  const previewNumAnimCss = resolveNumberAnimation(newWidgetNumberAnimation);
  const safePreviewStyles = parseSafeOverlayStyles(newWidgetCss);
  const previewThresholdImage = resolveActiveImageThreshold(
    previewBpm,
    newWidgetImageThresholds,
  );

  return (
    <div className="telemetry-shell">
      {/* Compact Persistent Header & Connection Bar */}
      <div className="m3-card" style={{ padding: '14px 18px' }}>
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
          }}
        >
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>
                Heart Rate &amp; Wearable Telemetry
              </h2>
              <span
                className="m3-status-pill"
                style={{
                  background: ingestionPaused
                    ? 'rgba(239, 83, 80, 0.15)'
                    : isLive
                      ? 'rgba(102, 187, 106, 0.15)'
                      : 'var(--md-sys-color-surface-container)',
                  color: ingestionPaused
                    ? 'var(--md-sys-color-error)'
                    : isLive
                      ? '#66BB6A'
                      : 'var(--md-sys-color-outline)',
                }}
              >
                <span
                  className="m3-status-dot"
                  style={{
                    background: ingestionPaused
                      ? 'var(--md-sys-color-error)'
                      : isLive
                        ? '#66BB6A'
                        : 'var(--md-sys-color-outline)',
                  }}
                />
                {ingestionPaused
                  ? 'Paused'
                  : connected
                    ? 'Live · WS'
                    : bleConnected
                      ? `Live · ${bleDeviceName || 'BLE'}`
                      : 'Offline'}
              </span>
              {batteryPercent !== null && (
                <span
                  className="m3-status-pill"
                  style={{
                    background: 'var(--md-sys-color-surface-container)',
                    color: 'var(--md-sys-color-on-surface-variant)',
                  }}
                  title="Wearable Battery Level"
                >
                  <span className="material-symbols-rounded" style={{ fontSize: 14 }}>
                    battery_full
                  </span>
                  {batteryPercent}%
                </span>
              )}
              {displayRmssd !== null && (
                <span
                  className="m3-status-pill"
                  title={
                    hrvSummary
                      ? `RMSSD ${hrvSummary.rmssd} ms · SDNN ${hrvSummary.sdnn} ms (${hrvSummary.sampleCount} RR intervals)`
                      : `HRV RMSSD ${displayRmssd} ms`
                  }
                  style={{
                    background:
                      displayRecovery === 'Optimal'
                        ? 'rgba(102, 187, 106, 0.16)'
                        : displayRecovery === 'Balanced'
                          ? 'rgba(255, 167, 38, 0.16)'
                          : 'rgba(239, 83, 80, 0.16)',
                    color:
                      displayRecovery === 'Optimal'
                        ? '#66BB6A'
                        : displayRecovery === 'Balanced'
                          ? '#FFA726'
                          : '#EF5350',
                  }}
                >
                  <span className="material-symbols-rounded" style={{ fontSize: 14 }}>
                    monitor_heart
                  </span>
                  HRV {displayRmssd} ms
                  {hrvSummary ? ` · SDNN ${hrvSummary.sdnn} ms` : ''}
                  {displayRecovery ? ` · ${displayRecovery}` : ''}
                </span>
              )}
            </div>
            <p className="m3-section-subtitle" style={{ marginTop: 3 }}>
              {statusMessage}
            </p>
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {!connected ? (
              <button type="button" className="m3-btn-filled" onClick={connectWebSocket}>
                <span className="material-symbols-rounded" style={{ fontSize: 17 }}>
                  sensors
                </span>
                Connect Live WS
              </button>
            ) : (
              <button type="button" className="m3-btn-outlined" onClick={disconnectWebSocket}>
                <span className="material-symbols-rounded" style={{ fontSize: 17 }}>
                  link_off
                </span>
                Disconnect WS
              </button>
            )}

            {!bleConnected ? (
              <button
                type="button"
                className="m3-btn-tonal"
                onClick={() => void connectBleMonitor()}
                title="Pair a Bluetooth LE Heart Rate Monitor (0x180D) directly in the browser"
              >
                <span className="material-symbols-rounded" style={{ fontSize: 17 }}>
                  bluetooth_searching
                </span>
                Pair BLE Monitor
              </button>
            ) : (
              <button type="button" className="m3-btn-outlined" onClick={disconnectBleMonitor}>
                <span className="material-symbols-rounded" style={{ fontSize: 17 }}>
                  bluetooth_connected
                </span>
                Disconnect BLE
              </button>
            )}

            <button
              type="button"
              className="m3-btn-outlined"
              onClick={() => void handleToggleIngestionPause()}
              style={{
                color: ingestionPaused
                  ? 'var(--md-sys-color-error)'
                  : 'var(--md-sys-color-on-surface)',
              }}
            >
              <span className="material-symbols-rounded" style={{ fontSize: 17 }}>
                {ingestionPaused ? 'play_arrow' : 'pause'}
              </span>
              {ingestionPaused ? 'Resume' : 'Pause'}
            </button>

            {samples.length > 0 && (
              <button type="button" className="m3-btn-outlined" onClick={() => setSamples([])}>
                <span className="material-symbols-rounded" style={{ fontSize: 17 }}>
                  restart_alt
                </span>
                Clear
              </button>
            )}
          </div>
        </div>
      </div>

      {/* 3-Tab Segmented Bar: Live Monitor | OBS Overlays | Integrations */}
      <div className="subtab-bar-wrap">
        <div className="segmented-group" role="tablist" aria-label="Heart Rate sections">
          <button
            type="button"
            role="tab"
            aria-selected={activeSubTab === 'monitor'}
            className={`segmented-btn ${activeSubTab === 'monitor' ? 'active' : ''}`}
            onClick={() => setActiveSubTab('monitor')}
          >
            <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
              monitoring
            </span>
            Live Monitor
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeSubTab === 'overlays'}
            className={`segmented-btn ${activeSubTab === 'overlays' ? 'active' : ''}`}
            onClick={() => setActiveSubTab('overlays')}
          >
            <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
              tv
            </span>
            OBS Overlays
            {widgets.length > 0 && (
              <span
                style={{
                  fontSize: 11,
                  padding: '0 6px',
                  borderRadius: 999,
                  background: 'rgba(255,255,255,0.1)',
                }}
              >
                {widgets.length}
              </span>
            )}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeSubTab === 'integrations'}
            className={`segmented-btn ${activeSubTab === 'integrations' ? 'active' : ''}`}
            onClick={() => setActiveSubTab('integrations')}
          >
            <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
              hub
            </span>
            Integrations
          </button>
        </div>

        <span style={{ fontSize: 12, color: 'var(--md-sys-color-outline)' }}>
          Wear OS pairing, Session Bridge &amp; endpoint overrides live in Settings → Wearables.
        </span>
      </div>

      {/* SUB-TAB 1: LIVE MONITOR */}
      {activeSubTab === 'monitor' && (
        <>
          <div className="telemetry-hero-grid">
            {/* Live BPM Hero Card */}
            <div
              className="m3-card"
              style={{
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                padding: 22,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--md-sys-color-on-surface-variant)' }}>
                  Current Heart Rate
                </span>
                <span
                  className="m3-status-pill"
                  style={{
                    background: `${zone.color}20`,
                    color: zone.color,
                  }}
                >
                  {zone.label}
                </span>
              </div>

              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 14,
                  padding: '22px 0',
                }}
              >
                <span
                  className="material-symbols-rounded"
                  style={{ fontSize: 40, color: zone.color }}
                >
                  favorite
                </span>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
                  <span
                    style={{
                      fontSize: 54,
                      fontWeight: 800,
                      lineHeight: 1,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {currentBpm !== null ? currentBpm : '--'}
                  </span>
                  <span
                    style={{
                      fontSize: 14,
                      fontWeight: 700,
                      color: 'var(--md-sys-color-on-surface-variant)',
                    }}
                  >
                    BPM
                  </span>
                </div>
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(3, 1fr)',
                  gap: 8,
                  paddingTop: 14,
                  borderTop: '1px solid var(--md-sys-color-outline-variant)',
                  textAlign: 'center',
                }}
              >
                <div>
                  <div style={{ fontSize: 11, color: 'var(--md-sys-color-outline)', fontWeight: 600 }}>
                    Session Min
                  </div>
                  <div style={{ fontSize: 16, fontWeight: 700, fontVariantNumeric: 'tabular-nums', marginTop: 2 }}>
                    {minBpm ?? '--'}
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: 11, color: 'var(--md-sys-color-outline)', fontWeight: 600 }}>
                    Session Avg
                  </div>
                  <div style={{ fontSize: 16, fontWeight: 700, fontVariantNumeric: 'tabular-nums', marginTop: 2 }}>
                    {avgBpm ?? '--'}
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: 11, color: 'var(--md-sys-color-outline)', fontWeight: 600 }}>
                    Session Max
                  </div>
                  <div style={{ fontSize: 16, fontWeight: 700, fontVariantNumeric: 'tabular-nums', marginTop: 2 }}>
                    {maxBpm ?? '--'}
                  </div>
                </div>
              </div>
            </div>

            {/* Real-Time Waveform Card */}
            <div
              className="m3-card"
              style={{
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                padding: 20,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  marginBottom: 12,
                }}
              >
                <span style={{ fontWeight: 700, fontSize: 15 }}>Real-Time Telemetry Stream</span>
                <span
                  style={{
                    fontSize: 12,
                    fontWeight: 600,
                    color: isLive ? '#66BB6A' : 'var(--md-sys-color-outline)',
                  }}
                >
                  {samples.length > 0 ? `${samples.length} samples` : '60s rolling window'}
                </span>
              </div>

              {samples.length < 2 ? (
                <div
                  style={{
                    height: 168,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 6,
                    color: 'var(--md-sys-color-outline)',
                    fontSize: 13,
                    background: 'var(--md-sys-color-surface)',
                    border: '1px dashed var(--md-sys-color-outline-variant)',
                    borderRadius: 12,
                  }}
                >
                  <span className="material-symbols-rounded" style={{ fontSize: 24, opacity: 0.7 }}>
                    vital_signs
                  </span>
                  <span>Waiting for wearable heart rate telemetry...</span>
                </div>
              ) : (
                <svg
                  viewBox={`0 0 ${chartWidth} ${chartHeight}`}
                  style={{
                    width: '100%',
                    height: 168,
                    background: 'var(--md-sys-color-surface)',
                    border: '1px solid var(--md-sys-color-outline-variant)',
                    borderRadius: 12,
                  }}
                >
                  <defs>
                    <linearGradient id="hrGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={zone.color} stopOpacity="0.4" />
                      <stop offset="100%" stopColor={zone.color} stopOpacity="0.0" />
                    </linearGradient>
                  </defs>
                  {[60, 100, 140].map((refBpm) => {
                    const y = chartHeight - ((refBpm - 50) / 130) * (chartHeight - 28) - 14;
                    return (
                      <line
                        key={refBpm}
                        x1="0"
                        y1={y}
                        x2={chartWidth}
                        y2={y}
                        stroke="rgba(255,255,255,0.06)"
                        strokeDasharray="4 4"
                      />
                    );
                  })}
                  <polygon
                    points={`0,${chartHeight} ${points} ${chartWidth},${chartHeight}`}
                    fill="url(#hrGrad)"
                  />
                  <polyline
                    fill="none"
                    stroke={zone.color}
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    points={points}
                  />
                </svg>
              )}

              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  fontSize: 11,
                  color: 'var(--md-sys-color-outline)',
                  marginTop: 8,
                }}
              >
                <span>60s ago</span>
                <span>Now</span>
              </div>
            </div>
          </div>

          {/* Telemetry Window Statistics */}
          <div className="m3-card">
            <div className="m3-section-header">
              <div>
                <h3 className="m3-section-title">
                  <span className="material-symbols-rounded" style={{ color: 'var(--md-sys-color-primary)', fontSize: 20 }}>
                    bar_chart
                  </span>
                  Telemetry Window Statistics
                </h3>
                <p className="m3-section-subtitle">
                  Aggregated server heart rate range, active minutes, and estimated energy burn.
                </p>
              </div>
              <div className="segmented-group">
                {(['24h', '7d', '30d'] as const).map((r) => (
                  <button
                    key={r}
                    type="button"
                    className={`segmented-btn ${statsRange === r ? 'active' : ''}`}
                    onClick={() => setStatsRange(r)}
                  >
                    {r.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>

            <div className="telemetry-stats-grid">
              <div className="m3-stat-tile">
                <span className="m3-stat-tile-label">
                  <span className="material-symbols-rounded" style={{ fontSize: 15, color: '#66BB6A' }}>
                    south
                  </span>
                  Min BPM
                </span>
                <div className="m3-stat-tile-value">
                  {serverStats?.minimum_beats_per_minute ?? 0}
                  <span className="m3-stat-tile-unit">bpm</span>
                </div>
              </div>

              <div className="m3-stat-tile">
                <span className="m3-stat-tile-label">
                  <span className="material-symbols-rounded" style={{ fontSize: 15, color: 'var(--md-sys-color-primary)' }}>
                    monitoring
                  </span>
                  Average BPM
                </span>
                <div className="m3-stat-tile-value">
                  {serverStats?.average_beats_per_minute ?? 0}
                  <span className="m3-stat-tile-unit">bpm</span>
                </div>
              </div>

              <div className="m3-stat-tile">
                <span className="m3-stat-tile-label">
                  <span className="material-symbols-rounded" style={{ fontSize: 15, color: '#EF5350' }}>
                    north
                  </span>
                  Max BPM
                </span>
                <div className="m3-stat-tile-value">
                  {serverStats?.maximum_beats_per_minute ?? 0}
                  <span className="m3-stat-tile-unit">bpm</span>
                </div>
              </div>

              <div className="m3-stat-tile">
                <span className="m3-stat-tile-label">
                  <span className="material-symbols-rounded" style={{ fontSize: 15, color: '#FFA726' }}>
                    timer
                  </span>
                  Active Time
                </span>
                <div className="m3-stat-tile-value">
                  {Math.round((serverStats?.ACTIVE_TIME_SECONDS ?? 0) / 60)}
                  <span className="m3-stat-tile-unit">min</span>
                </div>
              </div>

              <div className="m3-stat-tile">
                <span className="m3-stat-tile-label">
                  <span className="material-symbols-rounded" style={{ fontSize: 15, color: '#FF7043' }}>
                    local_fire_department
                  </span>
                  Energy Burn
                </span>
                <div className="m3-stat-tile-value">
                  {serverStats?.CALORIES_BURNED ?? 0}
                  <span className="m3-stat-tile-unit">kcal</span>
                </div>
              </div>
            </div>
          </div>
        </>
      )}

      {/* SUB-TAB 2: OBS OVERLAYS STUDIO */}
      {activeSubTab === 'overlays' && (
        <>
          {widgetNotice && (
            <div className="m3-banner m3-banner-success">
              <span className="material-symbols-rounded" style={{ fontSize: 17 }}>check_circle</span>
              <span>{widgetNotice}</span>
            </div>
          )}

          {createdOverlay && (
            <div
              className="m3-card"
              style={{
                borderColor: 'rgba(102, 187, 106, 0.35)',
                background: 'rgba(102, 187, 106, 0.08)',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <span style={{ fontWeight: 700, fontSize: 14, color: '#81C784', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <span className="material-symbols-rounded" style={{ fontSize: 18 }}>check_circle</span>
                  Overlay Ready: {createdOverlay.name}
                </span>
                <button
                  type="button"
                  className="m3-icon-btn"
                  onClick={() => setCreatedOverlay(null)}
                  title="Dismiss"
                >
                  <span className="material-symbols-rounded" style={{ fontSize: 18 }}>close</span>
                </button>
              </div>
              <div
                style={{
                  fontFamily: 'monospace',
                  fontSize: 12.5,
                  padding: '8px 12px',
                  background: 'rgba(0,0,0,0.3)',
                  borderRadius: 8,
                  wordBreak: 'break-all',
                  userSelect: 'all',
                }}
              >
                {createdOverlay.url}
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <button
                  type="button"
                  className="m3-btn-filled"
                  onClick={() => void handleCopyWidgetUrl(createdOverlay.url)}
                >
                  <span className="material-symbols-rounded" style={{ fontSize: 16 }}>content_copy</span>
                  Copy OBS URL
                </button>
                <a
                  href={createdOverlay.url}
                  target="_blank"
                  rel="noreferrer"
                  className="m3-btn-outlined"
                  style={{ textDecoration: 'none' }}
                >
                  <span className="material-symbols-rounded" style={{ fontSize: 16 }}>open_in_new</span>
                  Open Preview
                </a>
                <span style={{ fontSize: 12, color: 'var(--md-sys-color-on-surface-variant)' }}>
                  Recommended OBS Browser Source: 1920×1080 (canvas alignment) or 400×140 (compact).
                </span>
              </div>
            </div>
          )}

          {/* Split 2-Column Studio: Sticky Live Preview + Grouped Controls */}
          <div className="overlay-studio-grid">
            {/* Left: Sticky Live Preview & Presets */}
            <div className="m3-card overlay-studio-preview" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <h3 className="m3-section-title" style={{ fontSize: 15 }}>
                  <span className="material-symbols-rounded" style={{ color: 'var(--md-sys-color-primary)', fontSize: 18 }}>
                    visibility
                  </span>
                  Live Overlay Preview
                </h3>
                <span style={{ fontSize: 11.5, color: 'var(--md-sys-color-outline)' }}>
                  Transparent in OBS
                </span>
              </div>

              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  minHeight: 170,
                  padding: '20px 24px',
                  borderRadius: 14,
                  background: 'repeating-conic-gradient(#1b1b22 0% 25%, #25252f 0% 50%) 50% / 18px 18px',
                  border: '1px solid var(--md-sys-color-outline-variant)',
                  overflow: 'hidden',
                }}
              >
                <div
                  className="telemetry-widget-overlay"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.25em',
                    padding: '0.2em 0.35em',
                    fontSize: `${Math.min(newWidgetFontSize, 110)}px`,
                    fontFamily: newWidgetFontFamily || 'Inter, system-ui, sans-serif',
                    color: previewActiveColor,
                    userSelect: 'none',
                    ...safePreviewStyles,
                  }}
                >
                  {newWidgetShowIcon && (
                    <span
                      className="telemetry-widget-heart"
                      style={{
                        display: 'inline-block',
                        animation: previewBeatCss,
                        filter: 'drop-shadow(0 2px 8px rgba(0,0,0,0.45))',
                      }}
                    >
                      {previewThresholdImage ? (
                        <img
                          src={previewThresholdImage}
                          alt="Threshold preview"
                          style={{ width: '0.95em', height: '0.95em', objectFit: 'contain', display: 'block' }}
                        />
                      ) : (
                        renderWidgetIcon(livePreviewCfg, previewActiveColor, '0.95em')
                      )}
                    </span>
                  )}
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: '0.15em' }}>
                    <span
                      key={previewAnimKey}
                      className="telemetry-widget-bpm"
                      style={{
                        fontSize: '1em',
                        fontWeight: safePreviewStyles.fontWeight ?? 800,
                        lineHeight: 1,
                        display: 'inline-block',
                        textShadow: safePreviewStyles.textShadow ?? '0 2px 10px rgba(0,0,0,0.55)',
                        letterSpacing: safePreviewStyles.letterSpacing,
                        animation: previewNumAnimCss,
                      }}
                    >
                      {previewBpm}
                    </span>
                    {newWidgetShowLabel && (
                      <span
                        className="telemetry-widget-label"
                        style={{
                          fontSize: '0.34em',
                          fontWeight: 700,
                          opacity: 0.88,
                          textShadow: '0 1px 6px rgba(0,0,0,0.5)',
                        }}
                      >
                        BPM
                      </span>
                    )}
                  </div>
                  {newWidgetShowBattery && (
                    <span
                      className="telemetry-widget-battery"
                      style={{
                        fontSize: '0.26em',
                        opacity: 0.75,
                        fontWeight: 600,
                      }}
                    >
                      90%
                    </span>
                  )}
                </div>
              </div>

              {/* Test Pulse Controls */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--md-sys-color-on-surface-variant)' }}>
                  Test Pulse
                </span>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {[72, 98, 134, 162].map((testVal) => (
                    <button
                      key={testVal}
                      type="button"
                      className={`m3-chip ${previewBpm === testVal ? 'selected' : ''}`}
                      style={{ padding: '4px 10px', fontSize: 11.5 }}
                      onClick={() => handleUpdatePreviewBpm(testVal)}
                    >
                      {testVal}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="m3-chip"
                    style={{ padding: '4px 10px', fontSize: 11.5 }}
                    onClick={() => handleUpdatePreviewBpm(65 + Math.floor(Math.random() * 95))}
                    title="Simulate random BPM change"
                  >
                    <span className="material-symbols-rounded" style={{ fontSize: 14 }}>casino</span>
                    Random
                  </button>
                </div>
              </div>

              {/* Clean Color-Dot Style Presets (Zero Emojis) */}
              <div style={{ paddingTop: 12, borderTop: '1px solid var(--md-sys-color-outline-variant)' }}>
                <span className="m3-field-label" style={{ marginBottom: 8 }}>
                  Style Presets
                </span>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {OVERLAY_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      className="m3-chip"
                      style={{ padding: '5px 10px', fontSize: 12 }}
                      onClick={() => applyThemePreset(preset)}
                    >
                      <span
                        style={{
                          width: 9,
                          height: 9,
                          borderRadius: '50%',
                          background: preset.swatch,
                          border: '1px solid rgba(255,255,255,0.25)',
                          flexShrink: 0,
                        }}
                      />
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Right: Overlay Configuration Form */}
            <div className="m3-card" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div className="m3-section-header" style={{ marginBottom: 0 }}>
                <div>
                  <h3 className="m3-section-title">
                    <span className="material-symbols-rounded" style={{ color: 'var(--md-sys-color-primary)', fontSize: 20 }}>
                      tune
                    </span>
                    Broadcast Widgets &amp; OBS Overlays
                  </h3>
                  <p className="m3-section-subtitle">
                    Configure appearance, motion, and canvas alignment, then generate a public Browser Source URL.
                  </p>
                </div>
              </div>

              <div className="overlay-form-grid">
                <div>
                  <label className="m3-field-label">Overlay Name</label>
                  <input
                    type="text"
                    value={newWidgetName}
                    onChange={(e) => setNewWidgetName(e.target.value)}
                    placeholder="Overlay name..."
                    className="m3-input"
                  />
                </div>

                <div>
                  <label className="m3-field-label">Canvas Alignment</label>
                  <select
                    value={newWidgetAlignment}
                    onChange={(e) => setNewWidgetAlignment(e.target.value as WidgetAlignment)}
                    className="m3-select"
                  >
                    <option value="top-left">Top Left</option>
                    <option value="top-right">Top Right</option>
                    <option value="center">Center</option>
                    <option value="bottom-left">Bottom Left</option>
                    <option value="bottom-right">Bottom Right</option>
                  </select>
                </div>

                <div>
                  <label className="m3-field-label">Font Size (16–360 px)</label>
                  <input
                    type="number"
                    min={16}
                    max={360}
                    value={newWidgetFontSize}
                    onChange={(e) =>
                      setNewWidgetFontSize(Math.max(16, parseInt(e.target.value, 10) || 80))
                    }
                    className="m3-input"
                  />
                  <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 6 }}>
                    {[48, 80, 112, 160, 220].map((size) => (
                      <button
                        key={size}
                        type="button"
                        className={`m3-chip ${newWidgetFontSize === size ? 'selected' : ''}`}
                        style={{ padding: '2px 7px', fontSize: 11 }}
                        onClick={() => setNewWidgetFontSize(size)}
                      >
                        {size}px
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="m3-field-label">Base Color</label>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <input
                      type="color"
                      value={newWidgetTextColor}
                      onChange={(e) => setNewWidgetTextColor(e.target.value)}
                      style={{
                        width: 36,
                        height: 36,
                        border: 'none',
                        borderRadius: 8,
                        cursor: 'pointer',
                        background: 'transparent',
                        flexShrink: 0,
                      }}
                    />
                    <input
                      type="text"
                      value={newWidgetTextColor}
                      onChange={(e) => setNewWidgetTextColor(e.target.value)}
                      placeholder="#FFFFFF"
                      className="m3-input"
                      style={{ fontFamily: 'monospace' }}
                    />
                  </div>
                </div>

                <div>
                  <label className="m3-field-label">Icon Symbol</label>
                  <select
                    value={newWidgetIconType}
                    onChange={(e) => setNewWidgetIconType(e.target.value as WidgetIconType)}
                    className="m3-select"
                  >
                    <option value="heart">Heart</option>
                    <option value="vital_signs">Vital Signs Pulse</option>
                    <option value="flame">Flame</option>
                    <option value="bolt">Lightning Bolt</option>
                    <option value="paw">Paw Print</option>
                    <option value="ecg">ECG Wave</option>
                    <option value="medical">Medical Cross</option>
                    <option value="custom_emoji">Custom Emoji</option>
                  </select>
                </div>

                {newWidgetIconType === 'custom_emoji' ? (
                  <div>
                    <label className="m3-field-label">Custom Emoji</label>
                    <input
                      type="text"
                      value={newWidgetCustomEmoji}
                      onChange={(e) => setNewWidgetCustomEmoji(e.target.value)}
                      placeholder="Single emoji or glyph"
                      className="m3-input"
                    />
                  </div>
                ) : (
                  <div>
                    <label className="m3-field-label">Beat Animation</label>
                    <select
                      value={newWidgetBeatAnimation}
                      onChange={(e) => setNewWidgetBeatAnimation(e.target.value as WidgetBeatAnimation)}
                      className="m3-select"
                    >
                      <option value="smooth">Smooth Pulse</option>
                      <option value="heartbeat">Lub-Dub Heartbeat</option>
                      <option value="glow">Glow Pulse</option>
                      <option value="bounce">Gentle Bounce</option>
                      <option value="none">Static</option>
                    </select>
                  </div>
                )}

                {newWidgetIconType === 'custom_emoji' && (
                  <div>
                    <label className="m3-field-label">Beat Animation</label>
                    <select
                      value={newWidgetBeatAnimation}
                      onChange={(e) => setNewWidgetBeatAnimation(e.target.value as WidgetBeatAnimation)}
                      className="m3-select"
                    >
                      <option value="smooth">Smooth Pulse</option>
                      <option value="heartbeat">Lub-Dub Heartbeat</option>
                      <option value="glow">Glow Pulse</option>
                      <option value="bounce">Gentle Bounce</option>
                      <option value="none">Static</option>
                    </select>
                  </div>
                )}

                <div>
                  <label className="m3-field-label">Number Transition</label>
                  <select
                    value={newWidgetNumberAnimation}
                    onChange={(e) => setNewWidgetNumberAnimation(e.target.value as WidgetNumberAnimation)}
                    className="m3-select"
                  >
                    <option value="pop">Pop Scale</option>
                    <option value="fade">Subtle Fade</option>
                    <option value="slide">Slide Up</option>
                    <option value="none">Instant</option>
                  </select>
                </div>

                <div>
                  <label className="m3-field-label">Font Family</label>
                  <select
                    aria-label="Overlay font family"
                    value={newWidgetFontFamily}
                    onChange={(e) => setNewWidgetFontFamily(e.target.value)}
                    className="m3-select"
                  >
                    {OVERLAY_FONT_FAMILIES.map((f) => (
                      <option key={f.value} value={f.value}>
                        {f.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Custom BPM Zone Colors Editor */}
              {newWidgetUseRangeColors && (
                <div className="m3-surface-inset" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span className="m3-field-label" style={{ marginBottom: 0 }}>
                      Custom BPM Zone Colors
                    </span>
                    <button
                      type="button"
                      className="m3-btn-outlined"
                      style={{ padding: '3px 8px', fontSize: 11.5 }}
                      onClick={() =>
                        setNewWidgetRangeColors((prev) => [
                          ...prev,
                          { min_bpm: 160, max_bpm: 220, color: '#E040FB' },
                        ])
                      }
                    >
                      + Add Zone
                    </button>
                  </div>
                  {newWidgetRangeColors.map((rc, idx) => (
                    <div key={idx} style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                      <input
                        type="number"
                        aria-label={`Zone ${idx + 1} min BPM`}
                        value={rc.min_bpm}
                        onChange={(e) =>
                          setNewWidgetRangeColors((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, min_bpm: parseInt(e.target.value, 10) || 0 } : item,
                            ),
                          )
                        }
                        className="m3-input"
                        style={{ width: 72, padding: '4px 8px', fontSize: 12 }}
                      />
                      <span style={{ fontSize: 12 }}>–</span>
                      <input
                        type="number"
                        aria-label={`Zone ${idx + 1} max BPM`}
                        value={rc.max_bpm}
                        onChange={(e) =>
                          setNewWidgetRangeColors((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, max_bpm: parseInt(e.target.value, 10) || 0 } : item,
                            ),
                          )
                        }
                        className="m3-input"
                        style={{ width: 72, padding: '4px 8px', fontSize: 12 }}
                      />
                      <span style={{ fontSize: 11.5, color: 'var(--md-sys-color-outline)' }}>BPM</span>
                      <input
                        type="color"
                        aria-label={`Zone ${idx + 1} color`}
                        value={rc.color}
                        onChange={(e) =>
                          setNewWidgetRangeColors((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, color: e.target.value } : item)),
                          )
                        }
                        style={{ width: 28, height: 28, border: 'none', background: 'transparent', cursor: 'pointer' }}
                      />
                      {newWidgetRangeColors.length > 1 && (
                        <button
                          type="button"
                          className="m3-icon-btn"
                          aria-label={`Remove zone ${idx + 1}`}
                          onClick={() =>
                            setNewWidgetRangeColors((prev) => prev.filter((_, i) => i !== idx))
                          }
                          style={{ width: 28, height: 28, color: 'var(--md-sys-color-error)' }}
                        >
                          <span className="material-symbols-rounded" style={{ fontSize: 16 }}>close</span>
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {/* Image Thresholds & Sound Alerts */}
              <div className="two-col-grid">
                <div className="m3-surface-inset" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span className="m3-field-label" style={{ marginBottom: 0 }}>
                      BPM Image Thresholds
                    </span>
                    <button
                      type="button"
                      className="m3-btn-outlined"
                      style={{ padding: '3px 8px', fontSize: 11.5 }}
                      onClick={() =>
                        setNewWidgetImageThresholds((prev) => [
                          ...prev,
                          { min_bpm: 130, image_url: '' },
                        ])
                      }
                    >
                      + Add Image
                    </button>
                  </div>
                  {newWidgetImageThresholds.length === 0 ? (
                    <span style={{ fontSize: 11.5, color: 'var(--md-sys-color-outline)' }}>
                      Swap the heart icon with a custom image above a BPM threshold.
                    </span>
                  ) : (
                    newWidgetImageThresholds.map((th, idx) => (
                      <div key={idx} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <input
                          type="number"
                          aria-label={`Threshold ${idx + 1} min BPM`}
                          value={th.min_bpm}
                          onChange={(e) =>
                            setNewWidgetImageThresholds((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, min_bpm: parseInt(e.target.value, 10) || 0 } : item,
                              ),
                            )
                          }
                          className="m3-input"
                          style={{ width: 70, padding: '4px 8px', fontSize: 12 }}
                          placeholder="BPM"
                        />
                        <input
                          type="url"
                          aria-label={`Threshold ${idx + 1} image URL`}
                          value={th.image_url}
                          onChange={(e) =>
                            setNewWidgetImageThresholds((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, image_url: e.target.value } : item,
                              ),
                            )
                          }
                          className="m3-input"
                          style={{ flex: 1, padding: '4px 8px', fontSize: 12 }}
                          placeholder="https://.../alert.png"
                        />
                        <button
                          type="button"
                          className="m3-icon-btn"
                          aria-label={`Remove image threshold ${idx + 1}`}
                          onClick={() =>
                            setNewWidgetImageThresholds((prev) => prev.filter((_, i) => i !== idx))
                          }
                          style={{ width: 28, height: 28, color: 'var(--md-sys-color-error)' }}
                        >
                          <span className="material-symbols-rounded" style={{ fontSize: 16 }}>close</span>
                        </button>
                      </div>
                    ))
                  )}
                </div>

                <div className="m3-surface-inset" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <span className="m3-field-label" style={{ marginBottom: 0 }}>
                    Sound Alert (Optional)
                  </span>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <input
                      type="number"
                      min={40}
                      max={250}
                      aria-label="Sound alert BPM threshold"
                      value={newWidgetSoundAlertBpm}
                      onChange={(e) => setNewWidgetSoundAlertBpm(e.target.value)}
                      placeholder="Alert BPM (e.g. 150)"
                      className="m3-input"
                      style={{ width: 150, padding: '5px 8px', fontSize: 12 }}
                    />
                    <input
                      type="url"
                      aria-label="Sound alert audio URL"
                      value={newWidgetSoundUrl}
                      onChange={(e) => setNewWidgetSoundUrl(e.target.value)}
                      placeholder="Audio URL (or built-in chime)"
                      className="m3-input"
                      style={{ flex: 1, padding: '5px 8px', fontSize: 12 }}
                    />
                  </div>
                </div>
              </div>

              {/* Display Options */}
              <div>
                <span className="m3-field-label" style={{ marginBottom: 8 }}>
                  Display Options
                </span>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  <label className={`tag-chip ${newWidgetAutoScale ? 'selected' : ''}`} style={{ padding: '5px 10px', fontSize: 12 }}>
                    <input
                      type="checkbox"
                      checked={newWidgetAutoScale}
                      onChange={(e) => setNewWidgetAutoScale(e.target.checked)}
                      style={{ accentColor: 'var(--md-sys-color-primary)', margin: 0 }}
                    />
                    Auto-Scale
                  </label>
                  <label className={`tag-chip ${newWidgetShowIcon ? 'selected' : ''}`} style={{ padding: '5px 10px', fontSize: 12 }}>
                    <input
                      type="checkbox"
                      checked={newWidgetShowIcon}
                      onChange={(e) => setNewWidgetShowIcon(e.target.checked)}
                      style={{ accentColor: 'var(--md-sys-color-primary)', margin: 0 }}
                    />
                    Show Icon
                  </label>
                  <label className={`tag-chip ${newWidgetShowLabel ? 'selected' : ''}`} style={{ padding: '5px 10px', fontSize: 12 }}>
                    <input
                      type="checkbox"
                      checked={newWidgetShowLabel}
                      onChange={(e) => setNewWidgetShowLabel(e.target.checked)}
                      style={{ accentColor: 'var(--md-sys-color-primary)', margin: 0 }}
                    />
                    Show BPM Label
                  </label>
                  <label className={`tag-chip ${newWidgetShowBattery ? 'selected' : ''}`} style={{ padding: '5px 10px', fontSize: 12 }}>
                    <input
                      type="checkbox"
                      checked={newWidgetShowBattery}
                      onChange={(e) => setNewWidgetShowBattery(e.target.checked)}
                      style={{ accentColor: 'var(--md-sys-color-primary)', margin: 0 }}
                    />
                    Show Battery % (e.g. 90%)
                  </label>
                  <label className={`tag-chip ${newWidgetUseRangeColors ? 'selected' : ''}`} style={{ padding: '5px 10px', fontSize: 12 }}>
                    <input
                      type="checkbox"
                      checked={newWidgetUseRangeColors}
                      onChange={(e) => setNewWidgetUseRangeColors(e.target.checked)}
                      style={{ accentColor: 'var(--md-sys-color-primary)', margin: 0 }}
                    />
                    Dynamic Zone Colors
                  </label>
                </div>
              </div>

              {/* Collapsible Custom CSS + Submit Footer */}
              <div style={{ paddingTop: 12, borderTop: '1px solid var(--md-sys-color-outline-variant)', display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="m3-btn-outlined"
                    style={{ padding: '6px 12px', fontSize: 12 }}
                    onClick={() => setShowCustomCss((v) => !v)}
                  >
                    <span className="material-symbols-rounded" style={{ fontSize: 16 }}>code</span>
                    {showCustomCss ? 'Hide Custom CSS' : 'Custom CSS'}
                  </button>

                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    {editingWidgetId && (
                      <button
                        type="button"
                        className="m3-btn-outlined"
                        onClick={resetOverlayForm}
                      >
                        Cancel Edit
                      </button>
                    )}
                    <button
                      type="button"
                      className="m3-btn-filled"
                      onClick={() => void handleSaveWidget()}
                      disabled={!newWidgetName.trim()}
                    >
                      <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                        {editingWidgetId ? 'save' : 'add_to_queue'}
                      </span>
                      {editingWidgetId ? 'Save Changes' : 'Create Overlay'}
                    </button>
                  </div>
                </div>

                {showCustomCss && (
                  <div>
                    <label className="m3-field-label">Optional Custom CSS Rules</label>
                    <input
                      type="text"
                      value={newWidgetCss}
                      onChange={(e) => setNewWidgetCss(e.target.value)}
                      placeholder="e.g. text-shadow: 0 0 12px #00E5FF;"
                      className="m3-input"
                      style={{ fontFamily: 'monospace' }}
                    />
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Saved Overlays List */}
          <div className="m3-card">
            <div className="m3-section-header" style={{ marginBottom: 12 }}>
              <h3 className="m3-section-title" style={{ fontSize: 15 }}>
                <span className="material-symbols-rounded" style={{ color: 'var(--md-sys-color-primary)', fontSize: 18 }}>
                  widgets
                </span>
                Saved Overlays ({widgets.length})
              </h3>
            </div>

            {widgets.length === 0 ? (
              <div
                className="m3-surface-inset"
                style={{
                  borderStyle: 'dashed',
                  color: 'var(--md-sys-color-on-surface-variant)',
                  fontSize: 13,
                  textAlign: 'center',
                }}
              >
                No overlays created yet. Configure one above and click &quot;Create Overlay&quot;.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {widgets.map((w) => {
                  const overlayUrl = buildWidgetOverlayUrl(
                    window.location.origin,
                    w.id,
                    w.share_token,
                  );
                  const wIcon = renderWidgetIcon(
                    w.configuration || {},
                    w.configuration?.text_color || '#FFFFFF',
                    20,
                  );
                  return (
                    <div
                      key={w.id}
                      className="m3-surface-inset"
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                        padding: '10px 14px',
                        border:
                          editingWidgetId === w.id
                            ? '1px solid var(--md-sys-color-primary)'
                            : undefined,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                        <div style={{ fontSize: 20, flexShrink: 0 }}>{wIcon}</div>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontWeight: 700, fontSize: 14 }}>
                            {w.name}
                            {w.share_token && (
                              <span
                                style={{
                                  marginLeft: 8,
                                  fontSize: 10.5,
                                  padding: '1px 6px',
                                  borderRadius: 6,
                                  background: 'rgba(20, 184, 166, 0.14)',
                                  color: 'var(--md-sys-color-primary)',
                                }}
                              >
                                Token Protected
                              </span>
                            )}
                          </div>
                          <div
                            style={{
                              fontSize: 11.5,
                              fontFamily: 'monospace',
                              color: 'var(--md-sys-color-outline)',
                              marginTop: 2,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                          >
                            {overlayUrl}
                          </div>
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="m3-btn-outlined"
                          onClick={() => handleStartEditWidget(w)}
                          style={{ padding: '6px 10px', fontSize: 12 }}
                        >
                          <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
                            edit
                          </span>
                          Edit
                        </button>
                        <button
                          type="button"
                          className="m3-btn-outlined"
                          disabled={rotatingWidgetId === w.id}
                          onClick={() => void handleRotateShareToken(w)}
                          style={{ padding: '6px 10px', fontSize: 12 }}
                          title="Rotate revocable share token"
                        >
                          <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
                            key
                          </span>
                          {rotatingWidgetId === w.id ? 'Rotating...' : 'Rotate Token'}
                        </button>
                        <button
                          type="button"
                          className="m3-btn-tonal"
                          onClick={() => void handleCopyWidgetUrl(w)}
                          style={{ padding: '6px 12px', fontSize: 12 }}
                        >
                          <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
                            content_copy
                          </span>
                          Copy URL
                        </button>
                        <a
                          href={overlayUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="m3-btn-outlined"
                          style={{ padding: '6px 12px', fontSize: 12, textDecoration: 'none' }}
                        >
                          Preview
                        </a>
                        <button
                          type="button"
                          className="m3-icon-btn"
                          onClick={() => void handleDeleteWidget(w.id)}
                          style={{ color: 'var(--md-sys-color-error)' }}
                          title="Delete Overlay"
                          aria-label={`Delete overlay ${w.name}`}
                        >
                          <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                            delete
                          </span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}

      {/* SUB-TAB 3: EXTERNAL INTEGRATIONS & OAUTH2 */}
      {activeSubTab === 'integrations' && (() => {
        const origin = window.location.origin;
        const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const wsOrigin = `${wsProto}//${window.location.host}`;
        const telemetryTokens = integrationTokens.filter(
          (t) =>
            t.name.startsWith('OAuth2') ||
            t.name.startsWith('Device') ||
            t.scopes.some(
              (s) =>
                s.startsWith('telemetry:') ||
                s.startsWith('data:heart_rate:') ||
                s.startsWith('data:statistics:') ||
                s === '*',
            ),
        );
        const endpoints = [
          { label: 'WebSocket v1 (Live BPM)', value: `${wsOrigin}/api/v1/data/real_time` },
          {
            label: 'WebSocket v2 (Typed Stream)',
            value: `${wsOrigin}/api/v2/data/real_time?types=heart_rate,battery_level,ingestion_pause`,
          },
          { label: 'Latest Heart Rate (REST)', value: `${origin}/api/v1/data/heart_rate/latest` },
          { label: 'Heart Rate Statistics', value: `${origin}/api/v1/statistics?time_range=24h` },
          { label: 'OAuth2 Authorize', value: `${origin}/oauth2/authorize` },
          { label: 'OAuth2 Device Flow Init', value: `${origin}/oauth2/device_authorization` },
          { label: 'OAuth2 Device Verify UI', value: `${origin}/oauth2/device` },
        ];
        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {integrationNotice && (
              <div className="m3-banner m3-banner-success">
                <span className="material-symbols-rounded" style={{ fontSize: 17 }}>
                  info
                </span>
                <span>{integrationNotice}</span>
              </div>
            )}

            {/* Quick Actions Row: Device Code Approval + Quick 1-Year Read-Only Token */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))',
                gap: 16,
              }}
            >
              {/* RFC 8628 Device Flow Approval */}
              <div className="m3-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div className="m3-section-header" style={{ marginBottom: 0 }}>
                  <div>
                    <h3 className="m3-section-title" style={{ fontSize: 15 }}>
                      <span
                        className="material-symbols-rounded"
                        style={{ color: 'var(--md-sys-color-primary)', fontSize: 18 }}
                      >
                        devices_other
                      </span>
                      Link Desktop App or Mod (Device Code)
                    </h3>
                    <p className="m3-section-subtitle">
                      Enter the 8-character code displayed by an external app or mod to authorize
                      live telemetry access via OAuth2 Device Flow.
                    </p>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <input
                    type="text"
                    value={deviceUserCode}
                    onChange={(e) => setDeviceUserCode(e.target.value)}
                    placeholder="XXXX-XXXX"
                    className="m3-input"
                    style={{
                      flex: 1,
                      minWidth: 150,
                      fontFamily: 'monospace',
                      letterSpacing: 1.5,
                      textTransform: 'uppercase',
                    }}
                  />
                  <button
                    type="button"
                    className="m3-btn-filled"
                    onClick={handleOpenDeviceVerify}
                  >
                    <span className="material-symbols-rounded" style={{ fontSize: 17 }}>
                      verified_user
                    </span>
                    Verify Code
                  </button>
                </div>
              </div>

              {/* Manual 1-Year Read-Only Token Issuer */}
              <div className="m3-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div className="m3-section-header" style={{ marginBottom: 0 }}>
                  <div>
                    <h3 className="m3-section-title" style={{ fontSize: 15 }}>
                      <span
                        className="material-symbols-rounded"
                        style={{ color: 'var(--md-sys-color-primary)', fontSize: 18 }}
                      >
                        vpn_key
                      </span>
                      Manual Telemetry Access Token
                    </h3>
                    <p className="m3-section-subtitle">
                      Mint a 1-year read-only token (heart rate, statistics &amp; profile — zero
                      diary access) for clients that accept a manual token.
                    </p>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <input
                    type="text"
                    value={quickTokenName}
                    onChange={(e) => setQuickTokenName(e.target.value)}
                    placeholder="Client name (e.g. VRChat OSC)"
                    className="m3-input"
                    style={{ flex: 1, minWidth: 160 }}
                  />
                  <button
                    type="button"
                    className="m3-btn-tonal"
                    disabled={mintingQuickToken}
                    onClick={() => void handleMintQuickTelemetryToken()}
                  >
                    <span className="material-symbols-rounded" style={{ fontSize: 17 }}>
                      add_circle
                    </span>
                    {mintingQuickToken ? 'Generating...' : 'Generate 1-Year Token'}
                  </button>
                </div>
                {mintedQuickToken && (
                  <div
                    className="m3-surface-inset"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                      borderColor: 'rgba(102, 187, 106, 0.45)',
                    }}
                  >
                    <code
                      style={{
                        fontSize: 12,
                        wordBreak: 'break-all',
                        userSelect: 'all',
                        color: '#81C784',
                      }}
                    >
                      {mintedQuickToken}
                    </code>
                    <button
                      type="button"
                      className="m3-btn-filled"
                      style={{ padding: '6px 12px', fontSize: 12, flexShrink: 0 }}
                      onClick={() => void handleCopyPlainText(mintedQuickToken, 'access token')}
                    >
                      Copy
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* Connected OAuth2 & Telemetry Tokens */}
            <div className="m3-card">
              <div className="m3-section-header" style={{ marginBottom: 12 }}>
                <div>
                  <h3 className="m3-section-title" style={{ fontSize: 15 }}>
                    <span
                      className="material-symbols-rounded"
                      style={{ color: 'var(--md-sys-color-primary)', fontSize: 18 }}
                    >
                      extension
                    </span>
                    Authorized Telemetry Integrations ({telemetryTokens.length})
                  </h3>
                  <p className="m3-section-subtitle">
                    Active OAuth2 clients and scoped telemetry tokens with live stream access.
                  </p>
                </div>
                <button
                  type="button"
                  className="m3-btn-outlined"
                  disabled={loadingTokens}
                  onClick={() => void loadIntegrationTokens()}
                  style={{ padding: '6px 12px', fontSize: 12 }}
                >
                  <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
                    refresh
                  </span>
                  {loadingTokens ? 'Refreshing...' : 'Refresh'}
                </button>
              </div>

              {telemetryTokens.length === 0 ? (
                <div
                  className="m3-surface-inset"
                  style={{
                    borderStyle: 'dashed',
                    color: 'var(--md-sys-color-on-surface-variant)',
                    fontSize: 13,
                    textAlign: 'center',
                  }}
                >
                  No active OAuth2 or telemetry tokens yet. Authorize an external client or
                  generate a token above.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {telemetryTokens.map((t) => (
                    <div
                      key={t.id}
                      className="m3-surface-inset"
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                        padding: '10px 14px',
                      }}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <span style={{ fontWeight: 700, fontSize: 14 }}>{t.name}</span>
                          <code style={{ fontSize: 11.5, color: 'var(--md-sys-color-outline)' }}>
                            {t.token_prefix}…
                          </code>
                          {t.expires_at && (
                            <span style={{ fontSize: 11.5, color: 'var(--md-sys-color-outline)' }}>
                              Expires {new Date(t.expires_at).toLocaleDateString()}
                            </span>
                          )}
                        </div>
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                          {t.scopes.map((s) => (
                            <span
                              key={s}
                              style={{
                                fontSize: 11,
                                fontFamily: 'monospace',
                                padding: '2px 7px',
                                borderRadius: 6,
                                background: 'var(--md-sys-color-surface-container)',
                                color: 'var(--md-sys-color-on-surface-variant)',
                              }}
                            >
                              {s}
                            </span>
                          ))}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="m3-btn-outlined"
                        disabled={revokingTokenId === t.id}
                        onClick={() => void handleRevokeIntegrationToken(t)}
                        style={{
                          padding: '6px 12px',
                          fontSize: 12,
                          color: 'var(--md-sys-color-error)',
                          borderColor: 'rgba(239, 83, 80, 0.4)',
                        }}
                      >
                        <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
                          block
                        </span>
                        {revokingTokenId === t.id ? 'Revoking...' : 'Revoke'}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Standard Self-Hosted Telemetry Endpoints Reference */}
            <div className="m3-card">
              <div className="m3-section-header" style={{ marginBottom: 12 }}>
                <div>
                  <h3 className="m3-section-title" style={{ fontSize: 15 }}>
                    <span
                      className="material-symbols-rounded"
                      style={{ color: 'var(--md-sys-color-primary)', fontSize: 18 }}
                    >
                      api
                    </span>
                    Self-Hosted Telemetry API Endpoints
                  </h3>
                  <p className="m3-section-subtitle">
                    Wire-compatible OAuth2, REST, and WebSocket v1/v2 endpoints served by this
                    instance.
                  </p>
                </div>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {endpoints.map((ep) => (
                  <div
                    key={ep.label}
                    className="m3-surface-inset"
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      padding: '8px 12px',
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontSize: 12, fontWeight: 700 }}>{ep.label}</div>
                      <code
                        style={{
                          fontSize: 11.5,
                          color: 'var(--md-sys-color-on-surface-variant)',
                          wordBreak: 'break-all',
                        }}
                      >
                        {ep.value}
                      </code>
                    </div>
                    <button
                      type="button"
                      className="m3-btn-outlined"
                      style={{ padding: '4px 10px', fontSize: 11.5 }}
                      onClick={() => void handleCopyPlainText(ep.value, ep.label)}
                    >
                      Copy
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
};
