import React, { useState, useEffect, useRef, useCallback } from 'react';
import { AuthService } from '../services/authService';

interface HeartRateSample {
  measured_at: number;
  data: {
    heart_rate: number;
  };
}

interface WidgetRangeColor {
  min_bpm: number;
  max_bpm: number;
  color: string;
}

type WidgetIconType =
  | 'heart'
  | 'vital_signs'
  | 'flame'
  | 'bolt'
  | 'paw'
  | 'ecg'
  | 'medical'
  | 'custom_emoji';

export type WidgetBeatAnimation =
  | 'smooth'
  | 'heartbeat'
  | 'glow'
  | 'bounce'
  | 'none';

export type WidgetNumberAnimation = 'pop' | 'fade' | 'slide' | 'none';

export type WidgetAlignment =
  | 'top-left'
  | 'top-right'
  | 'bottom-left'
  | 'bottom-right'
  | 'center';

export interface WidgetConfiguration {
  text_color: string;
  font_family: string;
  font_size: number;
  auto_scale?: boolean;
  alignment?: WidgetAlignment;
  show_heart_animation: boolean;
  show_bpm_label: boolean;
  show_battery_level?: boolean;
  use_range_colors?: boolean;
  icon_type?: WidgetIconType;
  custom_emoji?: string | null;
  beat_animation?: WidgetBeatAnimation;
  number_animation?: WidgetNumberAnimation;
  background_color: string;
  range_colors: WidgetRangeColor[];
  image_thresholds: Record<string, unknown>[];
  sound_alert_bpm: number | null;
  sound_url: string | null;
  custom_css: string | null;
}

interface TelemetryWidget {
  id: string;
  name: string;
  type: string;
  configuration: WidgetConfiguration;
  created_at: number;
  updated_at: number;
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

type TelemetrySubTab = 'monitor' | 'overlays';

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
    css: 'text-shadow: 0 0 10px #00E5FF, 0 0 20px #00E5FF;',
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
    css: 'letter-spacing: 2px; font-weight: 900;',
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
    css: 'letter-spacing: -1px;',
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
  if (bytes.length < 2) {
    return 0;
  }
  const flags = bytes[0];
  const isUint16 = (flags & 0x01) !== 0;
  if (isUint16) {
    if (bytes.length < 3) return 0;
    return bytes[1] | (bytes[2] << 8);
  }
  return bytes[1];
}

/**
 * Resolves the active display color for a BPM reading given widget range thresholds.
 */
export function resolveWidgetColor(
  bpm: number | null,
  config: WidgetConfiguration,
): string {
  if (bpm === null || bpm <= 0) {
    return config.text_color || '#FFFFFF';
  }
  if (config.use_range_colors === true) {
    for (const r of config.range_colors || []) {
      if (bpm >= r.min_bpm && bpm <= r.max_bpm && r.color) {
        return r.color;
      }
    }
  }
  return config.text_color || '#FFFFFF';
}

/**
 * Resolves CSS animation property for the beating icon.
 */
export function resolveBeatAnimation(
  beat: WidgetBeatAnimation | undefined,
  paused: boolean,
  bpm: number | null,
): string {
  if (paused || !bpm || bpm <= 0 || beat === 'none') {
    return 'none';
  }
  const dur = Math.max(0.28, 60 / bpm);
  switch (beat) {
    case 'heartbeat':
      return `telemetryBeatLubDub ${dur.toFixed(2)}s infinite ease-in-out`;
    case 'glow':
      return `telemetryBeatGlow ${dur.toFixed(2)}s infinite ease-in-out`;
    case 'bounce':
      return `telemetryBeatBounce ${dur.toFixed(2)}s infinite cubic-bezier(0.175, 0.885, 0.32, 1.275)`;
    case 'smooth':
    default:
      return `telemetryBeatSmooth ${dur.toFixed(2)}s infinite ease-in-out`;
  }
}

/**
 * Resolves CSS animation for the numeric BPM value transition when updated.
 */
export function resolveNumberAnimation(
  anim: WidgetNumberAnimation | undefined,
): string {
  switch (anim) {
    case 'pop':
      return 'telemetryNumPop 0.32s cubic-bezier(0.175, 0.885, 0.32, 1.275)';
    case 'fade':
      return 'telemetryNumFade 0.3s ease-out';
    case 'slide':
      return 'telemetryNumSlide 0.3s cubic-bezier(0.22, 1, 0.36, 1)';
    case 'none':
    default:
      return 'none';
  }
}

function getAnimationKeyframes(customCss: string | null = ''): string {
  return `
    @keyframes telemetryBeatSmooth {
      0%, 100% { transform: scale(1); }
      25% { transform: scale(1.22); }
      45% { transform: scale(0.96); }
    }
    @keyframes telemetryBeatLubDub {
      0% { transform: scale(1); }
      14% { transform: scale(1.28); }
      28% { transform: scale(1); }
      42% { transform: scale(1.18); }
      70% { transform: scale(1); }
      100% { transform: scale(1); }
    }
    @keyframes telemetryBeatGlow {
      0%, 100% { transform: scale(1); filter: drop-shadow(0 0 2px currentColor); }
      30% { transform: scale(1.18); filter: drop-shadow(0 0 14px currentColor) drop-shadow(0 0 28px currentColor); }
      60% { transform: scale(0.97); filter: drop-shadow(0 0 4px currentColor); }
    }
    @keyframes telemetryBeatBounce {
      0%, 100% { transform: translateY(0) scale(1); }
      25% { transform: translateY(-7px) scale(1.14); }
      50% { transform: translateY(2px) scale(0.97); }
    }
    @keyframes telemetryNumPop {
      0% { transform: scale(1.25); }
      100% { transform: scale(1); }
    }
    @keyframes telemetryNumFade {
      0% { opacity: 0.2; transform: translateY(-3px); }
      100% { opacity: 1; transform: translateY(0); }
    }
    @keyframes telemetryNumSlide {
      0% { transform: translateY(10px); opacity: 0.25; }
      100% { transform: translateY(0); opacity: 1; }
    }
    ${customCss || ''}
  `;
}

/**
 * Renders the chosen icon or custom emoji according to widget configuration.
 */
export function renderWidgetIcon(
  cfg: WidgetConfiguration,
  activeColor: string,
  fontSizeOverride?: string | number,
): React.ReactNode {
  const iconType = cfg.icon_type || 'heart';
  const resolvedFontSize =
    fontSizeOverride !== undefined
      ? fontSizeOverride
      : typeof cfg.font_size === 'number'
        ? Math.round(cfg.font_size * 0.95)
        : '0.95em';

  if (iconType === 'custom_emoji') {
    const resolvedEmojiSize =
      fontSizeOverride !== undefined
        ? fontSizeOverride
        : typeof cfg.font_size === 'number'
          ? Math.round(cfg.font_size * 0.88)
          : '0.88em';

    return (
      <span
        className="telemetry-widget-custom-emoji"
        style={{
          fontSize: resolvedEmojiSize,
          lineHeight: 1,
          display: 'inline-block',
        }}
      >
        {cfg.custom_emoji?.trim() || '❤️'}
      </span>
    );
  }

  const iconNameMap: Record<WidgetIconType, string> = {
    heart: 'favorite',
    vital_signs: 'vital_signs',
    flame: 'local_fire_department',
    bolt: 'bolt',
    paw: 'pets',
    ecg: 'ecg_heart',
    medical: 'medical_services',
    custom_emoji: 'favorite',
  };

  const symbol = iconNameMap[iconType] || 'favorite';
  return (
    <span
      className="material-symbols-rounded telemetry-widget-icon"
      style={{
        fontSize: resolvedFontSize,
        color: activeColor,
        display: 'inline-block',
      }}
    >
      {symbol}
    </span>
  );
}

/**
 * Public OBS Browser Source Overlay (`/widget/view/:widgetId`).
 * Renders with a transparent alpha channel and streams live telemetry over WebSocket v2.
 */
export const WidgetOverlayView: React.FC<{ widgetId: string }> = ({ widgetId }) => {
  const [widget, setWidget] = useState<TelemetryWidget | null>(null);
  const [bpm, setBpm] = useState<number | null>(null);
  const [battery, setBattery] = useState<number | null>(null);
  const [paused, setPaused] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [animKey, setAnimKey] = useState<number>(0);
  const prevBpmRef = useRef<number | null>(null);

  useEffect(() => {
    if (bpm !== prevBpmRef.current && bpm !== null) {
      prevBpmRef.current = bpm;
      setAnimKey((k) => k + 1);
    }
  }, [bpm]);

  useEffect(() => {
    document.documentElement.classList.add('widget-overlay-mode');
    document.body.classList.add('widget-overlay-mode');
    const rootEl = document.getElementById('root');
    if (rootEl) {
      rootEl.classList.add('widget-overlay-mode');
      rootEl.style.setProperty('background', 'transparent', 'important');
      rootEl.style.setProperty('background-color', 'transparent', 'important');
    }

    const prevHtmlBg = document.documentElement.style.background;
    const prevHtmlBgColor = document.documentElement.style.backgroundColor;
    const prevBodyBg = document.body.style.background;
    const prevBodyBgColor = document.body.style.backgroundColor;

    document.documentElement.style.setProperty('background', 'transparent', 'important');
    document.documentElement.style.setProperty('background-color', 'transparent', 'important');
    document.body.style.setProperty('background', 'transparent', 'important');
    document.body.style.setProperty('background-color', 'transparent', 'important');

    return () => {
      document.documentElement.classList.remove('widget-overlay-mode');
      document.body.classList.remove('widget-overlay-mode');
      if (rootEl) {
        rootEl.classList.remove('widget-overlay-mode');
        rootEl.style.removeProperty('background');
        rootEl.style.removeProperty('background-color');
      }
      document.documentElement.style.background = prevHtmlBg;
      document.documentElement.style.backgroundColor = prevHtmlBgColor;
      document.body.style.background = prevBodyBg;
      document.body.style.backgroundColor = prevBodyBgColor;
    };
  }, []);

  useEffect(() => {
    let active = true;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;

    const loadWidgetAndConnect = async () => {
      try {
        const baseUrl = AuthService.getBackendUrl();
        const res = await fetch(`${baseUrl}/widgets/public/${encodeURIComponent(widgetId)}`);
        if (!res.ok) {
          if (active) setError(`Widget not found (${res.status})`);
          return;
        }
        const data = await res.json();
        const widgetEntity = ((data as { widget?: TelemetryWidget })?.widget ?? data) as TelemetryWidget;
        if (active) {
          setWidget(widgetEntity);
          if (typeof (data as { latest_heart_rate?: number })?.latest_heart_rate === 'number') {
            setBpm((data as { latest_heart_rate: number }).latest_heart_rate);
          }
          if (typeof (data as { latest_battery_percent?: number })?.latest_battery_percent === 'number') {
            setBattery((data as { latest_battery_percent: number }).latest_battery_percent);
          }
          setError(null);
        }
      } catch {
        if (active) setError('Unable to load widget configuration');
      }

      const connectStream = () => {
        if (!active) return;
        const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const streamUrl = `${proto}//${window.location.host}/api/v2/data/real_time?widget_id=${encodeURIComponent(widgetId)}&types=heart_rate,battery_level,ingestion_pause`;
        ws = new WebSocket(streamUrl);
        ws.onmessage = (ev) => {
          try {
            if (typeof ev.data === 'string' && /^\d+$/.test(ev.data.trim())) {
              setBpm(parseInt(ev.data.trim(), 10));
              setPaused(false);
              return;
            }
            const msg = JSON.parse(ev.data);
            const hr =
              typeof msg.heartRate?.bpm === 'number'
                ? msg.heartRate.bpm
                : typeof msg.data?.heart_rate === 'number'
                  ? msg.data.heart_rate
                  : typeof msg.bpm === 'number'
                    ? msg.bpm
                    : typeof msg.heart_rate === 'number'
                      ? msg.heart_rate
                      : null;

            const bat =
              typeof msg.batteryLevel?.percent === 'number'
                ? msg.batteryLevel.percent
                : typeof msg.data?.battery_level?.percent === 'number'
                  ? msg.data.battery_level.percent
                  : typeof msg.data?.percent === 'number'
                    ? msg.data.percent
                    : typeof msg.data?.battery === 'number'
                      ? msg.data.battery
                      : typeof msg.percent === 'number'
                        ? msg.percent
                        : typeof msg.battery === 'number'
                          ? msg.battery
                          : null;

            const isPauseMsg =
              msg.type === 'ingestion_pause' || msg.ingestionPause !== undefined;

            if (hr !== null) {
              setBpm(hr);
              setPaused(false);
            }
            if (bat !== null) {
              setBattery(bat);
            }
            if (isPauseMsg) {
              const pausedState =
                msg.ingestionPause !== undefined
                  ? true
                  : Boolean(msg.data?.paused ?? msg.paused);
              setPaused(pausedState);
            }
          } catch {
            // Ignore non-JSON frames
          }
        };
        ws.onclose = () => {
          if (active) {
            reconnectTimer = window.setTimeout(connectStream, 3000);
          }
        };
      };

      connectStream();
    };

    void loadWidgetAndConnect();

    return () => {
      active = false;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (ws) ws.close();
    };
  }, [widgetId]);

  if (error) {
    return (
      <div
        style={{
          padding: 16,
          color: '#EF5350',
          fontFamily: 'Inter, system-ui, sans-serif',
          fontSize: 14,
          background: 'transparent',
        }}
      >
        {error}
      </div>
    );
  }

  const rawCfg = widget?.configuration;
  const cfg: WidgetConfiguration = {
    text_color: rawCfg?.text_color || '#FFFFFF',
    font_family: rawCfg?.font_family || 'Inter, system-ui, sans-serif',
    font_size: typeof rawCfg?.font_size === 'number' && rawCfg.font_size > 0 ? rawCfg.font_size : 80,
    auto_scale: rawCfg ? rawCfg.auto_scale !== false : true,
    alignment: (rawCfg?.alignment as WidgetAlignment) || 'top-left',
    show_heart_animation: rawCfg ? rawCfg.show_heart_animation !== false : true,
    show_bpm_label: rawCfg ? rawCfg.show_bpm_label !== false : true,
    show_battery_level: rawCfg?.show_battery_level === true,
    use_range_colors: rawCfg?.use_range_colors === true,
    icon_type: rawCfg?.icon_type || 'heart',
    custom_emoji: rawCfg?.custom_emoji || null,
    beat_animation: rawCfg?.beat_animation || 'smooth',
    number_animation: rawCfg?.number_animation || 'pop',
    background_color: rawCfg?.background_color || 'transparent',
    range_colors: rawCfg?.range_colors || [],
    image_thresholds: rawCfg?.image_thresholds || [],
    sound_alert_bpm: rawCfg?.sound_alert_bpm ?? null,
    sound_url: rawCfg?.sound_url ?? null,
    custom_css: rawCfg?.custom_css ?? null,
  };

  const activeColor = resolveWidgetColor(bpm, cfg);
  const beatCss = resolveBeatAnimation(cfg.beat_animation, paused, bpm);
  const numAnimCss = resolveNumberAnimation(cfg.number_animation);

  const alignment = cfg.alignment || 'top-left';
  const alignmentStyles: Record<WidgetAlignment, React.CSSProperties> = {
    'top-left': { justifyContent: 'flex-start', alignItems: 'flex-start' },
    'top-right': { justifyContent: 'flex-end', alignItems: 'flex-start' },
    'bottom-left': { justifyContent: 'flex-start', alignItems: 'flex-end' },
    'bottom-right': { justifyContent: 'flex-end', alignItems: 'flex-end' },
    center: { justifyContent: 'center', alignItems: 'center' },
  };

  const baseSize = cfg.font_size > 0 ? cfg.font_size : 80;
  const computedFontSize = cfg.auto_scale
    ? `clamp(28px, min(${((baseSize / 80) * 14).toFixed(2)}vw, ${((baseSize / 80) * 32).toFixed(2)}vh), 420px)`
    : `${baseSize}px`;

  return (
    <div
      className="telemetry-widget-viewport"
      style={{
        position: 'fixed',
        inset: 0,
        width: '100vw',
        height: '100vh',
        display: 'flex',
        boxSizing: 'border-box',
        padding: 'min(24px, 3vmin)',
        background: 'transparent',
        overflow: 'hidden',
        pointerEvents: 'none',
        ...alignmentStyles[alignment],
      }}
    >
      <div
        className="telemetry-widget-overlay"
        style={
          {
            display: 'inline-flex',
            alignItems: 'center',
            gap: '0.25em',
            padding: '0.2em 0.35em',
            ['--widget-font-size' as string]: computedFontSize,
            fontSize: 'var(--widget-font-size, 80px)',
            background: cfg.background_color || 'transparent',
            fontFamily: cfg.font_family || 'Inter, system-ui, sans-serif',
            color: activeColor,
            userSelect: 'none',
          } as React.CSSProperties
        }
      >
        <style>{getAnimationKeyframes(cfg.custom_css)}</style>
        {cfg.show_heart_animation && (
          <span
            className="telemetry-widget-heart"
            style={{
              display: 'inline-block',
              animation: beatCss,
              filter: 'drop-shadow(0 2px 8px rgba(0,0,0,0.45))',
            }}
          >
            {renderWidgetIcon(cfg, activeColor, '0.95em')}
          </span>
        )}
        <div style={{ display: 'flex', alignItems: 'baseline', gap: '0.15em' }}>
          <span
            key={animKey}
            className="telemetry-widget-bpm"
            style={{
              fontSize: '1em',
              fontWeight: 800,
              lineHeight: 1,
              display: 'inline-block',
              textShadow: '0 2px 10px rgba(0,0,0,0.55)',
              animation: numAnimCss,
            }}
          >
            {paused ? '--' : bpm !== null ? bpm : '--'}
          </span>
          {cfg.show_bpm_label && (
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
        {cfg.show_battery_level && battery !== null && (
          <span
            className="telemetry-widget-battery"
            style={{
              fontSize: '0.26em',
              opacity: 0.75,
              fontWeight: 600,
            }}
          >
            {battery}%
          </span>
        )}
      </div>
    </div>
  );
};

export const HeartRateView: React.FC = () => {
  const [activeSubTab, setActiveSubTab] = useState<TelemetrySubTab>('monitor');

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
  const [createdOverlay, setCreatedOverlay] = useState<{ id: string; name: string; url: string } | null>(null);
  const [newWidgetName, setNewWidgetName] = useState<string>('Stream Heart Rate Overlay');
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

  const resolveAuthHeader = useCallback((): Record<string, string> => {
    const token = apiToken.trim() || AuthService.getAccessToken();
    return token ? { Authorization: `Bearer ${token}` } : {};
  }, [apiToken]);

  const fetchStatistics = useCallback(
    async (range: '24h' | '7d' | '30d' = statsRange) => {
      try {
        const baseUrl = AuthService.getBackendUrl();
        const res = await fetch(`${baseUrl}/statistics?time_range=${range}`, {
          headers: resolveAuthHeader(),
        });
        if (res.ok) {
          const data = (await res.json()) as TelemetryStatistics;
          setServerStats(data);
        }
      } catch {
        // Ignore background fetch failures when offline
      }
    },
    [resolveAuthHeader, statsRange],
  );

  const fetchWidgets = useCallback(async () => {
    try {
      const baseUrl = AuthService.getBackendUrl();
      const res = await fetch(`${baseUrl}/widgets`, {
        headers: resolveAuthHeader(),
      });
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
  }, [resolveAuthHeader]);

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
    async (bpmVal: number, batteryVal: number | null) => {
      try {
        const baseUrl = AuthService.getBackendUrl();
        const payload: {
          measured_at: number;
          data: { heart_rate: number; battery_level?: { percent: number } };
        } = {
          measured_at: Date.now(),
          data: { heart_rate: bpmVal },
        };
        if (batteryVal !== null) {
          payload.data.battery_level = { percent: batteryVal };
        }
        await fetch(`${baseUrl}/data`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...resolveAuthHeader(),
          },
          body: JSON.stringify(payload),
        });
      } catch {
        // Non-fatal if server unreachable during local BLE preview
      }
    },
    [resolveAuthHeader],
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
      hrChar.addEventListener('characteristicvaluechanged', (ev) => {
        const dv = ev.target.value;
        if (!dv) return;
        const bytes = new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength);
        const bpmVal = parseBleHeartRateMeasurement(bytes);
        if (bpmVal >= 25 && bpmVal <= 255) {
          const now = Date.now();
          setSamples((prev) => [
            ...prev.slice(-59),
            { measured_at: now, data: { heart_rate: bpmVal } },
          ]);
          void ingestReadingToServer(bpmVal, latestBleBattery);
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
      const res = await fetch(`${baseUrl}/data/ingestion_pause`, {
        method: nextPaused ? 'POST' : 'DELETE',
        headers: {
          ...resolveAuthHeader(),
          ...(nextPaused ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(nextPaused ? { body: JSON.stringify({ duration_seconds: 3600 }) } : {}),
      });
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

  const handleCreateWidget = async () => {
    if (!newWidgetName.trim()) return;
    try {
      const baseUrl = AuthService.getBackendUrl();
      const res = await fetch(`${baseUrl}/widgets`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...resolveAuthHeader(),
        },
        body: JSON.stringify({
          name: newWidgetName.trim(),
          type: 'heart_rate',
          configuration: {
            text_color: newWidgetTextColor || '#FFFFFF',
            font_family: 'Inter, system-ui, sans-serif',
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
            range_colors: [
              { min_bpm: 30, max_bpm: 99, color: '#66BB6A' },
              { min_bpm: 100, max_bpm: 139, color: '#FFA726' },
              { min_bpm: 140, max_bpm: 240, color: '#EF5350' },
            ],
            image_thresholds: [],
            sound_alert_bpm: null,
            sound_url: null,
            custom_css: newWidgetCss.trim() || null,
          },
        }),
      });
      if (res.ok) {
        const resData = (await res.json()) as { widget?: TelemetryWidget; id?: string; name?: string };
        const created: TelemetryWidget | undefined =
          resData?.widget ?? (resData?.id ? (resData as unknown as TelemetryWidget) : undefined);
        const widgetId = created?.id;
        const widgetName = created?.name || newWidgetName.trim();
        if (widgetId) {
          const overlayUrl = `${window.location.origin}/widget/view/${widgetId}`;
          setCreatedOverlay({ id: widgetId, name: widgetName, url: overlayUrl });
          setWidgetNotice(`Overlay "${widgetName}" created.`);
        } else {
          setWidgetNotice('Overlay created.');
        }
        await fetchWidgets();
      } else {
        setWidgetNotice(`Failed to create overlay (HTTP ${res.status}).`);
      }
    } catch (err) {
      setWidgetNotice(err instanceof Error ? err.message : 'Failed to create widget.');
    }
  };

  const handleDeleteWidget = async (id: string) => {
    try {
      const baseUrl = AuthService.getBackendUrl();
      const res = await fetch(`${baseUrl}/widgets/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: resolveAuthHeader(),
      });
      if (res.ok || res.status === 204) {
        if (createdOverlay?.id === id) setCreatedOverlay(null);
        await fetchWidgets();
      }
    } catch {
      // Ignore error
    }
  };

  const handleCopyWidgetUrl = async (id: string) => {
    const url = `${window.location.origin}/widget/view/${id}`;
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
    font_family: 'Inter, system-ui, sans-serif',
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
    range_colors: [
      { min_bpm: 30, max_bpm: 99, color: '#66BB6A' },
      { min_bpm: 100, max_bpm: 139, color: '#FFA726' },
      { min_bpm: 140, max_bpm: 240, color: '#EF5350' },
    ],
    image_thresholds: [],
    sound_alert_bpm: null,
    sound_url: null,
    custom_css: newWidgetCss.trim() || null,
  };
  const previewActiveColor = resolveWidgetColor(previewBpm, livePreviewCfg);
  const previewBeatCss = resolveBeatAnimation(newWidgetBeatAnimation, false, previewBpm);
  const previewNumAnimCss = resolveNumberAnimation(newWidgetNumberAnimation);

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

      {/* 2-Tab Segmented Bar: Live Monitor | OBS Overlays */}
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
                  onClick={() => void handleCopyWidgetUrl(createdOverlay.id)}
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
                <style>{getAnimationKeyframes(newWidgetCss)}</style>
                <div
                  className="telemetry-widget-overlay"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.25em',
                    padding: '0.2em 0.35em',
                    fontSize: `${Math.min(newWidgetFontSize, 110)}px`,
                    fontFamily: 'Inter, system-ui, sans-serif',
                    color: previewActiveColor,
                    userSelect: 'none',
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
                      {renderWidgetIcon(livePreviewCfg, previewActiveColor, '0.95em')}
                    </span>
                  )}
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: '0.15em' }}>
                    <span
                      key={previewAnimKey}
                      className="telemetry-widget-bpm"
                      style={{
                        fontSize: '1em',
                        fontWeight: 800,
                        lineHeight: 1,
                        display: 'inline-block',
                        textShadow: '0 2px 10px rgba(0,0,0,0.55)',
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

                  <button
                    type="button"
                    className="m3-btn-filled"
                    onClick={() => void handleCreateWidget()}
                    disabled={!newWidgetName.trim()}
                  >
                    <span className="material-symbols-rounded" style={{ fontSize: 18 }}>add_to_queue</span>
                    Create Overlay
                  </button>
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
                  const overlayUrl = `${window.location.origin}/widget/view/${w.id}`;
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
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                        <div style={{ fontSize: 20, flexShrink: 0 }}>{wIcon}</div>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontWeight: 700, fontSize: 14 }}>{w.name}</div>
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
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                        <button
                          type="button"
                          className="m3-btn-tonal"
                          onClick={() => void handleCopyWidgetUrl(w.id)}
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
    </div>
  );
};
