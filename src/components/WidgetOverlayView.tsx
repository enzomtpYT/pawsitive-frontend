import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AuthService } from '../services/authService';
import {
  isSafeRasterDataUrl,
  isValidHttpUrl,
  parseSafeOverlayStyles,
} from '../utils/security';

export interface WidgetRangeColor {
  min_bpm: number;
  max_bpm: number;
  color: string;
}

export interface WidgetImageThreshold {
  min_bpm: number;
  max_bpm?: number | null;
  image_url: string;
}

export type WidgetIconType =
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
  image_thresholds: Array<WidgetImageThreshold | Record<string, unknown>>;
  sound_alert_bpm: number | null;
  sound_url: string | null;
  custom_css: string | null;
}

export interface TelemetryWidget {
  id: string;
  name: string;
  type: string;
  configuration: WidgetConfiguration;
  share_token?: string | null;
  created_at: number;
  updated_at: number;
}

/**
 * Builds the public OBS Browser Source URL, appending `?token=` when a revocable
 * share token is configured on the widget.
 */
export function buildWidgetOverlayUrl(
  origin: string,
  widgetId: string,
  shareToken?: string | null,
): string {
  const base = `${origin}/widget/view/${encodeURIComponent(widgetId)}`;
  return shareToken ? `${base}?token=${encodeURIComponent(shareToken)}` : base;
}

/**
 * Resolves the highest-matching BPM image threshold URL, validating that the URL
 * uses http(s): or a safe raster data URI.
 */
export function resolveActiveImageThreshold(
  bpm: number | null,
  thresholds: Array<WidgetImageThreshold | Record<string, unknown>> | undefined,
): string | null {
  if (bpm === null || bpm <= 0 || !Array.isArray(thresholds) || thresholds.length === 0) {
    return null;
  }
  const matches = thresholds
    .map((item) => {
      const rec = item as Record<string, unknown>;
      const minBpm = Number(rec.min_bpm);
      const rawMax = rec.max_bpm;
      const maxBpm =
        rawMax === null || rawMax === undefined || rawMax === '' ? null : Number(rawMax);
      const imageUrl = typeof rec.image_url === 'string' ? rec.image_url.trim() : '';
      return { minBpm, maxBpm, imageUrl };
    })
    .filter(
      (t) =>
        Number.isFinite(t.minBpm) &&
        bpm >= t.minBpm &&
        (t.maxBpm === null || (Number.isFinite(t.maxBpm) && bpm <= t.maxBpm)) &&
        t.imageUrl.length > 0 &&
        (isValidHttpUrl(t.imageUrl) || isSafeRasterDataUrl(t.imageUrl)),
    )
    .sort((a, b) => b.minBpm - a.minBpm);

  return matches[0]?.imageUrl ?? null;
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
  const { t } = useTranslation();
  const [widget, setWidget] = useState<TelemetryWidget | null>(null);
  const [bpm, setBpm] = useState<number | null>(null);
  const [battery, setBattery] = useState<number | null>(null);
  const [paused, setPaused] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [animKey, setAnimKey] = useState<number>(0);
  const prevBpmRef = useRef<number | null>(null);
  const lastSoundAlertRef = useRef<number>(0);

  useEffect(() => {
    if (bpm !== prevBpmRef.current && bpm !== null) {
      prevBpmRef.current = bpm;
      setAnimKey((k) => k + 1);
    }
  }, [bpm]);

  // Sound alert when BPM crosses sound_alert_bpm (with 10s cooldown)
  useEffect(() => {
    const alertThreshold = widget?.configuration?.sound_alert_bpm;
    if (
      paused ||
      bpm === null ||
      typeof alertThreshold !== 'number' ||
      alertThreshold <= 0 ||
      bpm < alertThreshold
    ) {
      return;
    }
    const now = Date.now();
    if (now - lastSoundAlertRef.current < 10_000) return;
    lastSoundAlertRef.current = now;

    const soundUrl = widget?.configuration?.sound_url?.trim();
    if (soundUrl && isValidHttpUrl(soundUrl) && typeof Audio !== 'undefined') {
      try {
        const audio = new Audio(soundUrl);
        void audio.play().catch(() => {});
        return;
      } catch {
        // Fallback to Web Audio beep below
      }
    }

    try {
      const AudioCtx = window.AudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = 880;
        gain.gain.value = 0.08;
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.16);
      }
    } catch {
      // Browser autoplay restriction or unsupported environment
    }
  }, [bpm, paused, widget?.configuration?.sound_alert_bpm, widget?.configuration?.sound_url]);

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

    const shareToken = new URLSearchParams(window.location.search).get('token');
    const tokenQuery = shareToken ? `?token=${encodeURIComponent(shareToken)}` : '';

    const loadWidgetAndConnect = async () => {
      try {
        const baseUrl = AuthService.getBackendUrl();
        const res = await fetch(
          `${baseUrl}/widgets/public/${encodeURIComponent(widgetId)}${tokenQuery}`,
        );
        if (!res.ok) {
          if (active) setError(t('hr.overlay.widgetNotFound', { status: res.status }));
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
        if (active) setError(t('hr.overlay.loadError'));
      }

      const connectStream = () => {
        if (!active) return;
        const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const wsTokenParam = shareToken ? `&token=${encodeURIComponent(shareToken)}` : '';
        const streamUrl = `${proto}//${window.location.host}/api/v2/data/real_time?widget_id=${encodeURIComponent(widgetId)}${wsTokenParam}&types=heart_rate,battery_level,ingestion_pause`;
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
  }, [widgetId, t]);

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
  const safeCustomStyles = parseSafeOverlayStyles(cfg.custom_css);
  const activeThresholdImage = paused
    ? null
    : resolveActiveImageThreshold(bpm, cfg.image_thresholds);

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
            ...safeCustomStyles,
          } as React.CSSProperties
        }
      >
        {cfg.show_heart_animation && (
          <span
            className="telemetry-widget-heart"
            style={{
              display: 'inline-block',
              animation: beatCss,
              filter: 'drop-shadow(0 2px 8px rgba(0,0,0,0.45))',
            }}
          >
            {activeThresholdImage ? (
              <img
                src={activeThresholdImage}
                alt={t('hr.overlay.bpmThresholdAlt')}
                className="telemetry-widget-threshold-img"
                style={{
                  width: '0.95em',
                  height: '0.95em',
                  objectFit: 'contain',
                  display: 'block',
                }}
              />
            ) : (
              renderWidgetIcon(cfg, activeColor, '0.95em')
            )}
          </span>
        )}
        <div style={{ display: 'flex', alignItems: 'baseline', gap: '0.15em' }}>
          <span
            key={animKey}
            className="telemetry-widget-bpm"
            style={{
              fontSize: '1em',
              fontWeight: safeCustomStyles.fontWeight ?? 800,
              lineHeight: 1,
              display: 'inline-block',
              textShadow: safeCustomStyles.textShadow ?? '0 2px 10px rgba(0,0,0,0.55)',
              letterSpacing: safeCustomStyles.letterSpacing,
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
              {t('hr.overlay.bpmLabel')}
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
