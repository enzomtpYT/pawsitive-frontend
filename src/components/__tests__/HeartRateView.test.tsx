import React from 'react';
import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  HeartRateView,
  WidgetOverlayView,
  parseBleHeartRateMeasurement,
  resolveWidgetColor,
  resolveBeatAnimation,
  resolveNumberAnimation,
  renderWidgetIcon,
  WidgetConfiguration,
  WidgetAlignment,
} from '../HeartRateView';
import { WearableSettingsSection } from '../WearableSettingsSection';

describe('HeartRateView & Telemetry GATT / Widget Helpers', () => {
  it('parses 8-bit and 16-bit Bluetooth LE GATT Heart Rate Measurement frames (0x2A37)', () => {
    expect(parseBleHeartRateMeasurement(new Uint8Array([]))).toBe(0);
    // Bit 0 = 0 -> uint8 BPM at index 1
    expect(parseBleHeartRateMeasurement(new Uint8Array([0x00, 78]))).toBe(78);
    expect(parseBleHeartRateMeasurement(new Uint8Array([0x06, 142]))).toBe(142);
    // Bit 0 = 1 -> uint16 little-endian BPM at indices 1..2
    expect(parseBleHeartRateMeasurement(new Uint8Array([0x01, 0xb4, 0x00]))).toBe(180);
    expect(parseBleHeartRateMeasurement(new Uint8Array([0x01, 0x04, 0x01]))).toBe(260);
  });

  it('resolves widget display color based on BPM range thresholds', () => {
    const config: WidgetConfiguration = {
      text_color: '#FFFFFF',
      font_family: 'Inter',
      font_size: 48,
      show_heart_animation: true,
      show_bpm_label: true,
      use_range_colors: true,
      background_color: 'transparent',
      range_colors: [
        { min_bpm: 40, max_bpm: 99, color: '#66BB6A' },
        { min_bpm: 100, max_bpm: 139, color: '#FFA726' },
        { min_bpm: 140, max_bpm: 220, color: '#EF5350' },
      ],
      image_thresholds: [],
      sound_alert_bpm: null,
      sound_url: null,
      custom_css: null,
    };

    expect(resolveWidgetColor(null, config)).toBe('#FFFFFF');
    expect(resolveWidgetColor(72, config)).toBe('#66BB6A');
    expect(resolveWidgetColor(118, config)).toBe('#FFA726');
    expect(resolveWidgetColor(165, config)).toBe('#EF5350');

    // When use_range_colors is false or disabled, text_color is strictly preserved
    const staticConfig: WidgetConfiguration = {
      ...config,
      text_color: '#FF5252',
      use_range_colors: false,
    };
    expect(resolveWidgetColor(72, staticConfig)).toBe('#FF5252');
    expect(resolveWidgetColor(118, staticConfig)).toBe('#FF5252');
  });

  it('resolves beating animations and number transitions', () => {
    expect(resolveBeatAnimation('smooth', false, 80)).toContain('telemetryBeatSmooth');
    expect(resolveBeatAnimation('heartbeat', false, 80)).toContain('telemetryBeatLubDub');
    expect(resolveBeatAnimation('glow', false, 80)).toContain('telemetryBeatGlow');
    expect(resolveBeatAnimation('bounce', false, 80)).toContain('telemetryBeatBounce');
    expect(resolveBeatAnimation('none', false, 80)).toBe('none');
    expect(resolveBeatAnimation('smooth', true, 80)).toBe('none');

    expect(resolveNumberAnimation('pop')).toContain('telemetryNumPop');
    expect(resolveNumberAnimation('fade')).toContain('telemetryNumFade');
    expect(resolveNumberAnimation('slide')).toContain('telemetryNumSlide');
    expect(resolveNumberAnimation('none')).toBe('none');
  });

  it('renders custom emoji and preset icons', () => {
    const emojiCfg: WidgetConfiguration = {
      text_color: '#FFFFFF',
      font_family: 'Inter',
      font_size: 48,
      show_heart_animation: true,
      show_bpm_label: true,
      icon_type: 'custom_emoji',
      custom_emoji: '🔥',
      background_color: 'transparent',
      range_colors: [],
      image_thresholds: [],
      sound_alert_bpm: null,
      sound_url: null,
      custom_css: null,
    };
    const { container: emojiContainer } = render(<div>{renderWidgetIcon(emojiCfg, '#FFFFFF')}</div>);
    expect(emojiContainer.textContent).toContain('🔥');

    const boltCfg: WidgetConfiguration = {
      ...emojiCfg,
      icon_type: 'bolt',
    };
    const { container: iconContainer } = render(<div>{renderWidgetIcon(boltCfg, '#00E5FF')}</div>);
    expect(iconContainer.textContent).toContain('bolt');
  });

  it('renders HeartRateView Live Monitor and switches to OBS Overlays studio tab', () => {
    const { container, getByRole } = render(<HeartRateView />);
    expect(container.textContent).toContain('Heart Rate & Wearable Telemetry');
    expect(container.textContent).toContain('Pair BLE Monitor');
    expect(container.textContent).toContain('Telemetry Window Statistics');
    expect(container.textContent).not.toContain('Live Overlay Preview');

    fireEvent.click(getByRole('tab', { name: /OBS Overlays/i }));

    expect(container.textContent).toContain('Broadcast Widgets & OBS Overlays');
    expect(container.textContent).toContain('Live Overlay Preview');
    expect(container.textContent).toContain('Show Battery % (e.g. 90%)');
    expect(container.textContent).toContain('Classic Red');
    expect(container.textContent).toContain('Neon Cyan');
  });

  it('renders WearableSettingsSection with Watch Pairing, Session Bridge, and collapsible Manual Stream Config', () => {
    const { container, getByRole } = render(<WearableSettingsSection />);
    expect(container.textContent).toContain('Pair Wear OS Watch');
    expect(container.textContent).toContain('External Session ID Bridge');
    expect(container.textContent).toContain('Manual Stream Configuration');
    expect(container.textContent).not.toContain('WebSocket Stream URL (v1 or v2)');

    fireEvent.click(getByRole('button', { name: /Manual Stream Configuration/i }));
    expect(container.textContent).toContain('WebSocket Stream URL (v1 or v2)');
    expect(container.textContent).toContain('Client API Token Override (optional)');
  });

  it('renders WidgetOverlayView with transparent background for OBS Browser Source', () => {
    const { container } = render(<WidgetOverlayView widgetId="test-widget-1" />);
    expect(container.querySelector('.telemetry-widget-overlay')).not.toBeNull();
    expect(container.textContent).toContain('BPM');
  });

  it('respects show_battery_level: false by default and omits battery %', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        widget: {
          id: 'test-widget-no-battery',
          name: 'No Battery Overlay',
          configuration: {
            show_heart_animation: true,
            show_bpm_label: true,
            show_battery_level: false,
            font_size: 48,
          },
        },
        latest_heart_rate: 82,
        latest_battery_percent: 90,
      }),
    } as unknown as Response);

    const { findByText, container } = render(<WidgetOverlayView widgetId="test-widget-no-battery" />);
    await findByText('82');
    expect(container.querySelector('.telemetry-widget-battery')).toBeNull();
    expect(container.textContent).not.toContain('90%');

    globalThis.fetch = originalFetch;
  });

  it('renders battery % when show_battery_level is explicitly true', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        widget: {
          id: 'test-widget-with-battery',
          name: 'With Battery Overlay',
          configuration: {
            show_heart_animation: true,
            show_bpm_label: true,
            show_battery_level: true,
            font_size: 48,
          },
        },
        latest_heart_rate: 88,
        latest_battery_percent: 90,
      }),
    } as unknown as Response);

    const { findByText, container } = render(<WidgetOverlayView widgetId="test-widget-with-battery" />);
    await findByText('88');
    expect(container.querySelector('.telemetry-widget-battery')).not.toBeNull();
    expect(container.textContent).toContain('90%');

    globalThis.fetch = originalFetch;
  });

  it('enforces widget-overlay-mode on html, body, and #root with transparent background and cleans up', () => {
    const rootEl = document.createElement('div');
    rootEl.id = 'root';
    document.body.appendChild(rootEl);

    const { unmount } = render(<WidgetOverlayView widgetId="test-overlay-transparency" />);

    expect(document.documentElement.classList.contains('widget-overlay-mode')).toBe(true);
    expect(document.body.classList.contains('widget-overlay-mode')).toBe(true);
    expect(rootEl.classList.contains('widget-overlay-mode')).toBe(true);
    expect(document.documentElement.style.getPropertyValue('background')).toBe('transparent');
    expect(document.body.style.getPropertyValue('background')).toBe('transparent');
    expect(rootEl.style.getPropertyValue('background')).toBe('transparent');

    unmount();

    expect(document.documentElement.classList.contains('widget-overlay-mode')).toBe(false);
    expect(document.body.classList.contains('widget-overlay-mode')).toBe(false);
    expect(rootEl.classList.contains('widget-overlay-mode')).toBe(false);
    rootEl.remove();
  });

  it('applies responsive auto-scale and alignment in WidgetOverlayView', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        widget: {
          id: 'test-widget-align',
          name: 'Aligned Overlay',
          configuration: {
            font_size: 112,
            auto_scale: true,
            alignment: 'top-right' as WidgetAlignment,
            show_heart_animation: true,
            show_bpm_label: true,
          },
        },
        latest_heart_rate: 95,
      }),
    } as unknown as Response);

    const { findByText, container } = render(<WidgetOverlayView widgetId="test-widget-align" />);
    await findByText('95');

    const viewport = container.querySelector('.telemetry-widget-viewport') as HTMLElement;
    expect(viewport).not.toBeNull();
    expect(viewport.style.justifyContent).toBe('flex-end');
    expect(viewport.style.alignItems).toBe('flex-start');

    const overlay = container.querySelector('.telemetry-widget-overlay') as HTMLElement;
    expect(overlay).not.toBeNull();
    expect(overlay.style.getPropertyValue('--widget-font-size')).toContain('clamp(');

    globalThis.fetch = originalFetch;
  });

  it('respects auto_scale: false with fixed font size', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        widget: {
          id: 'test-widget-fixed',
          name: 'Fixed Font Overlay',
          configuration: {
            font_size: 160,
            auto_scale: false,
            alignment: 'center' as WidgetAlignment,
            show_heart_animation: true,
            show_bpm_label: true,
          },
        },
        latest_heart_rate: 70,
      }),
    } as unknown as Response);

    const { findByText, container } = render(<WidgetOverlayView widgetId="test-widget-fixed" />);
    await findByText('70');

    const viewport = container.querySelector('.telemetry-widget-viewport') as HTMLElement;
    expect(viewport).not.toBeNull();
    expect(viewport.style.justifyContent).toBe('center');
    expect(viewport.style.alignItems).toBe('center');

    const overlay = container.querySelector('.telemetry-widget-overlay') as HTMLElement;
    expect(overlay.style.getPropertyValue('--widget-font-size')).toBe('160px');

    globalThis.fetch = originalFetch;
  });
});
