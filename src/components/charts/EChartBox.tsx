import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import * as echarts from 'echarts/core';
import {
  BarChart,
  HeatmapChart,
  LineChart,
  PieChart,
  RadarChart,
  SankeyChart,
  ScatterChart,
} from 'echarts/charts';
import {
  CalendarComponent,
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  MarkAreaComponent,
  MarkLineComponent,
  TooltipComponent,
  VisualMapComponent,
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import type { EChartsCoreOption } from 'echarts/core';

echarts.use([
  LineChart,
  BarChart,
  ScatterChart,
  HeatmapChart,
  RadarChart,
  SankeyChart,
  PieChart,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  DataZoomComponent,
  VisualMapComponent,
  CalendarComponent,
  MarkLineComponent,
  MarkAreaComponent,
  CanvasRenderer,
]);

export interface ChartThemePalette {
  isLight: boolean;
  background: string;
  surface: string;
  surfaceHigh: string;
  textPrimary: string;
  textSecondary: string;
  outline: string;
  outlineVariant: string;
  primary: string;
  secondary: string;
  tertiary: string;
  error: string;
}

function readChartTheme(): ChartThemePalette {
  const root = document.documentElement;
  const styles = getComputedStyle(root);
  const getVar = (name: string, fallback: string) =>
    styles.getPropertyValue(name).trim() || fallback;
  const themeAttr = root.getAttribute('data-theme') || 'dark';
  const isLight = themeAttr === 'light';

  return {
    isLight,
    background: getVar('--md-sys-color-background', isLight ? '#fcf8ff' : '#121318'),
    surface: getVar('--md-sys-color-surface-container-low', isLight ? '#f6f2fa' : '#1a1b21'),
    surfaceHigh: getVar('--md-sys-color-surface-container-high', isLight ? '#eae6ef' : '#292930'),
    textPrimary: getVar('--md-sys-color-on-surface', isLight ? '#1a1b21' : '#e3e1e9'),
    textSecondary: getVar('--md-sys-color-on-surface-variant', isLight ? '#45464f' : '#c6c5d0'),
    outline: getVar('--md-sys-color-outline', isLight ? '#767680' : '#90909a'),
    outlineVariant: getVar('--md-sys-color-outline-variant', isLight ? '#c6c5d0' : '#45464f'),
    primary: getVar('--md-sys-color-primary', isLight ? '#4e5992' : '#bac3ff'),
    secondary: getVar('--md-sys-color-secondary', isLight ? '#5a5d72' : '#c3c5dd'),
    tertiary: getVar('--md-sys-color-tertiary', isLight ? '#76546e' : '#e5bad8'),
    error: getVar('--md-sys-color-error', isLight ? '#ba1a1a' : '#ffb4ab'),
  };
}

export function useChartTheme(): ChartThemePalette {
  const [theme, setTheme] = useState<ChartThemePalette>(() => readChartTheme());

  useEffect(() => {
    const refresh = () => setTheme(readChartTheme());
    const observer = new MutationObserver(refresh);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'class', 'style'],
    });
    return () => observer.disconnect();
  }, []);

  return theme;
}

export interface EChartClickParams {
  name?: string;
  seriesName?: string;
  value?: unknown;
  data?: unknown;
}

interface EChartBoxProps {
  option: EChartsCoreOption;
  height?: number;
  exportName?: string;
  onPointClick?: (params: EChartClickParams) => void;
  ariaLabel?: string;
  /** Change this key only when structural axes/range change and zoom should reset. */
  resetKey?: string;
}

function applyPreservedZoom(
  option: EChartsCoreOption,
  zoom: { start: number; end: number } | null,
): EChartsCoreOption {
  if (!zoom) return option;
  const dz = (option as { dataZoom?: unknown }).dataZoom;
  if (!Array.isArray(dz) || dz.length === 0) return option;
  return {
    ...option,
    dataZoom: dz.map((item) =>
      item && typeof item === 'object'
        ? { ...(item as Record<string, unknown>), start: zoom.start, end: zoom.end }
        : item,
    ),
  };
}

export const EChartBox: React.FC<EChartBoxProps> = ({
  option,
  height = 280,
  exportName,
  onPointClick,
  ariaLabel,
  resetKey,
}) => {
  const { t } = useTranslation();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const instanceRef = useRef<echarts.ECharts | null>(null);
  const clickHandlerRef = useRef(onPointClick);
  clickHandlerRef.current = onPointClick;
  const savedZoomRef = useRef<{ start: number; end: number } | null>(null);
  const prevResetKeyRef = useRef<string | undefined>(resetKey);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    // jsdom / hidden-tab guard where clientWidth may be 0 on first paint
    let chart: echarts.ECharts | null = null;
    try {
      const initOpts: { renderer: 'canvas'; width?: number; height?: number } = {
        renderer: 'canvas',
      };
      if (el.clientWidth === 0) {
        initOpts.width = 600;
        initOpts.height = height;
      }
      chart = echarts.init(el, undefined, initOpts);
      instanceRef.current = chart;
      chart.on('click', (params) => {
        clickHandlerRef.current?.({
          name: typeof params.name === 'string' ? params.name : undefined,
          seriesName: typeof params.seriesName === 'string' ? params.seriesName : undefined,
          value: params.value,
          data: params.data,
        });
      });
      chart.on('datazoom', (params: unknown) => {
        const p = params as {
          start?: number;
          end?: number;
          batch?: Array<{ start?: number; end?: number }>;
        };
        const first = Array.isArray(p?.batch) && p.batch.length > 0 ? p.batch[0] : p;
        if (typeof first?.start === 'number' && typeof first?.end === 'number') {
          savedZoomRef.current = { start: first.start, end: first.end };
        }
      });
    } catch {
      instanceRef.current = null;
      return;
    }

    let rafId: number | null = null;
    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            if (rafId !== null) return;
            rafId = window.requestAnimationFrame(() => {
              rafId = null;
              if (el.clientWidth > 0) {
                instanceRef.current?.resize({ width: el.clientWidth, height });
              }
            });
          })
        : null;
    ro?.observe(el);

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      ro?.disconnect();
      chart?.dispose();
      instanceRef.current = null;
    };
  }, [height]);

  useEffect(() => {
    const chart = instanceRef.current;
    if (!chart) return;
    const structuralReset = prevResetKeyRef.current !== resetKey;
    prevResetKeyRef.current = resetKey;
    if (structuralReset) {
      savedZoomRef.current = null;
      chart.setOption(option, { notMerge: true, lazyUpdate: true });
      return;
    }
    const mergedOption = applyPreservedZoom(option, savedZoomRef.current);
    chart.setOption(mergedOption, {
      notMerge: false,
      replaceMerge: ['series'],
      lazyUpdate: true,
    });
  }, [option, resetKey]);

  const handleSavePng = () => {
    const chart = instanceRef.current;
    if (!chart) return;
    const theme = readChartTheme();
    const dataUrl = chart.getDataURL({
      type: 'png',
      pixelRatio: 2,
      backgroundColor: theme.surface,
    });
    const link = document.createElement('a');
    link.href = dataUrl;
    link.download = `${exportName || 'pawsitive-chart'}.png`;
    document.body.appendChild(link);
    link.click();
    link.remove();
  };

  return (
    <div style={{ position: 'relative', width: '100%' }}>
      {exportName && (
        <button
          type="button"
          className="m3-icon-btn"
          onClick={handleSavePng}
          title={t('ui.chart.savePng')}
          aria-label={t('ui.chart.saveNamedPng', { name: exportName })}
          style={{
            position: 'absolute',
            top: -4,
            right: 0,
            zIndex: 4,
            width: 30,
            height: 30,
            borderRadius: 8,
            background: 'var(--md-sys-color-surface-container)',
            border: 'var(--card-border)',
          }}
        >
          <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
            download
          </span>
        </button>
      )}
      <div
        ref={containerRef}
        role="img"
        aria-label={ariaLabel || exportName || t('ui.chart.analyticsChart')}
        style={{ width: '100%', height }}
      />
    </div>
  );
};
