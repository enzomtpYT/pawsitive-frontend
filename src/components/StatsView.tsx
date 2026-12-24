import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { EChartsCoreOption } from 'echarts/core';
import { DayEntry, MoodPalette, TagCategory, TagItem } from '../types/models';
import { getMoodColorHex, getMoodLabel } from '../theme/palettes';
import { getLocalizedCategoryName } from '../utils/categoryI18n';
import { AuthService } from '../services/authService';
import { escapeHtml } from '../utils/security';
import {
  applyStatsFilter,
  buildAnalyticsCsv,
  computeActivityEmotionMoodSankey,
  computeBiometricCorrelation,
  computeDriverImpacts,
  computeHabitAnalytics,
  computeHabitBiometricMatrix,
  computeHealthBiometricInsights,
  computeMoodRecoveryModel,
  computeMoodTimeline,
  computeOverviewMetrics,
  computeRecapDigest,
  computeTagCoOccurrencePairs,
  computeTimeOfDayMoodCurve,
  computeWeekdayMatrix,
  DailyHeartRatePoint,
  DriverImpact,
  filterEntriesByRange,
  formatHabitValue,
  getActiveSortedEntries,
  rangeToDays,
  StatisticalReliability,
  StatsFilter,
  StatsTimeRange,
  triggerFileDownload,
} from '../utils/statsAnalytics';
import { EChartBox, EChartClickParams, useChartTheme } from './charts/EChartBox';
import { MoodIcon } from './MoodIcon';

import type { StatsSubTab } from '../utils/urlRouting';

interface StatsViewProps {
  entries: DayEntry[];
  palette: MoodPalette;
  categories?: TagCategory[];
  tags?: TagItem[];
  onSelectDate?: (date: string) => void;
  initialSubTab?: StatsSubTab;
  initialTimeRange?: StatsTimeRange;
  onRouteStateChange?: (subTab: StatsSubTab, range: StatsTimeRange) => void;
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function extractDateFromClick(params: EChartClickParams): string | null {
  if (typeof params.name === 'string' && DATE_PATTERN.test(params.name)) {
    return params.name;
  }
  if (Array.isArray(params.value) && typeof params.value[0] === 'string' && DATE_PATTERN.test(params.value[0])) {
    return params.value[0];
  }
  if (params.data && typeof params.data === 'object') {
    const rec = params.data as Record<string, unknown>;
    if (typeof rec.date === 'string' && DATE_PATTERN.test(rec.date)) {
      return rec.date;
    }
    if (Array.isArray(rec.value) && typeof rec.value[0] === 'string' && DATE_PATTERN.test(rec.value[0])) {
      return rec.value[0];
    }
  }
  return null;
}

function formatDeltaBadge(delta: number | null, suffix = ''): string {
  if (delta === null || !Number.isFinite(delta)) return '—';
  const sign = delta >= 0 ? '+' : '';
  return `${sign}${delta.toFixed(2)}${suffix}`;
}

function formatPValue(p: number | null): string {
  if (p === null || !Number.isFinite(p)) return '—';
  if (p < 0.001) return 'p < 0.001';
  return `p = ${p.toFixed(3)}`;
}

function reliabilityBadgeMeta(
  reliability: StatisticalReliability,
  t: TFunction,
): {
  label: string;
  color: string;
  bg: string;
} {
  if (reliability === 'strong') {
    return {
      label: t('ui.stats.reliability.strong'),
      color: '#2dd4bf',
      bg: 'rgba(45, 212, 191, 0.16)',
    };
  }
  if (reliability === 'low_sample') {
    return {
      label: t('ui.stats.reliability.lowSample'),
      color: 'var(--md-sys-color-outline)',
      bg: 'var(--md-sys-color-surface-container-high)',
    };
  }
  return {
    label: t('ui.stats.reliability.moderate'),
    color: '#f59e0b',
    bg: 'rgba(245, 158, 11, 0.16)',
  };
}

export const StatsView: React.FC<StatsViewProps> = ({
  entries,
  palette,
  categories = [],
  tags = [],
  onSelectDate,
  initialSubTab,
  initialTimeRange,
  onRouteStateChange,
}) => {
  const { t } = useTranslation();
  const theme = useChartTheme();
  const [activeSubTab, setActiveSubTab] = useState<StatsSubTab>(initialSubTab ?? 'overview');
  const [timeRange, setTimeRange] = useState<StatsTimeRange>(initialTimeRange ?? '90d');
  const [filterValue, setFilterValue] = useState<string>('all');

  useEffect(() => {
    if (initialSubTab && initialSubTab !== activeSubTab) {
      setActiveSubTab(initialSubTab);
    }
  }, [initialSubTab]);

  useEffect(() => {
    if (initialTimeRange && initialTimeRange !== timeRange) {
      setTimeRange(initialTimeRange);
    }
  }, [initialTimeRange]);

  useEffect(() => {
    onRouteStateChange?.(activeSubTab, timeRange);
  }, [activeSubTab, timeRange, onRouteStateChange]);

  // Overview & Trends view controls
  const [digestPeriod, setDigestPeriod] = useState<'weekly' | 'monthly'>('weekly');
  const [weekdayChartMode, setWeekdayChartMode] = useState<'bar' | 'radar'>('bar');
  const [selectedYear, setSelectedYear] = useState<number>(() => new Date().getFullYear());

  // Drivers & Correlations controls
  const [minSamples, setMinSamples] = useState<number>(2);
  const [driverScope, setDriverScope] = useState<'all' | 'tags' | 'emotions'>('all');
  const [impactMode, setImpactMode] = useState<'same_day' | 'next_day'>('same_day');

  // Habits & Biometrics controls
  const [selectedHabitId, setSelectedHabitId] = useState<string>('');
  const [bpmMetric, setBpmMetric] = useState<'resting' | 'avg'>('resting');
  const [dailyHr, setDailyHr] = useState<DailyHeartRatePoint[]>([]);
  const [hrLoading, setHrLoading] = useState<boolean>(false);
  const [hrError, setHrError] = useState<string | null>(null);
  const [hrRefreshNonce, setHrRefreshNonce] = useState<number>(0);
  const hrCacheRef = useRef<Map<number, DailyHeartRatePoint[]>>(new Map());

  const handleRefreshBiometrics = () => {
    hrCacheRef.current.clear();
    setHrRefreshNonce((n) => n + 1);
  };

  // Invalidate cached HR stats whenever live telemetry announces fresh uploads
  useEffect(() => {
    const onTelemetryUpdated = () => {
      hrCacheRef.current.clear();
      setHrRefreshNonce((n) => n + 1);
    };
    window.addEventListener('pawsitive:telemetry-updated', onTelemetryUpdated);
    return () => window.removeEventListener('pawsitive:telemetry-updated', onTelemetryUpdated);
  }, []);

  // Fetch daily heart rate history from backend (cached per days range + AbortController)
  useEffect(() => {
    const daysParam = rangeToDays(timeRange) ?? 0;
    const cached = hrCacheRef.current.get(daysParam);
    if (cached) {
      setDailyHr(cached);
      setHrError(null);
      setHrLoading(false);
      return;
    }

    const controller = new AbortController();
    const loadDailyHr = async () => {
      if (!AuthService.isAuthenticated()) {
        setDailyHr([]);
        return;
      }
      setHrLoading(true);
      setHrError(null);
      try {
        const baseUrl = AuthService.getBackendUrl();
        const res = await AuthService.authenticatedFetch(
          `${baseUrl}/statistics/daily?days=${daysParam}`,
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        if (res.ok) {
          const contentType = res.headers.get('content-type') || '';
          if (contentType.includes('application/json')) {
            const data = (await res.json()) as { days?: DailyHeartRatePoint[] };
            const rows = Array.isArray(data.days) ? data.days : [];
            hrCacheRef.current.set(daysParam, rows);
            setDailyHr(rows);
          }
        } else if (res.status !== 401 && res.status !== 403 && res.status !== 404) {
          setHrError(t('ui.stats.biometricsUnavailable', { status: res.status }));
        }
      } catch {
        // Aborted or offline: keep journal analytics fully functional
      } finally {
        if (!controller.signal.aborted) setHrLoading(false);
      }
    };
    void loadDailyHr();
    return () => {
      controller.abort();
    };
  }, [timeRange, hrRefreshNonce]);

  const allSortedEntries = useMemo(() => getActiveSortedEntries(entries), [entries]);

  // Available filter options built from categories, tags, and emotions in entries
  const filterOptions = useMemo(() => {
    const uniqueTags = new Set<string>();
    const uniqueEmotions = new Set<string>();
    for (const e of allSortedEntries) {
      for (const t of e.tags) uniqueTags.add(t);
      for (const em of e.emotions) uniqueEmotions.add(em);
    }
    const activeCats = categories
      .filter((c) => !c.is_deleted)
      .sort((a, b) => (a.sort_order ?? 999) - (b.sort_order ?? 999));

    return {
      categories: activeCats,
      tags: Array.from(uniqueTags).sort((a, b) => a.localeCompare(b)),
      emotions: Array.from(uniqueEmotions).sort((a, b) => a.localeCompare(b)),
    };
  }, [allSortedEntries, categories]);

  const parsedFilter: StatsFilter = useMemo(() => {
    if (filterValue === 'all') return { kind: 'all' };
    if (filterValue.startsWith('tag::')) {
      return { kind: 'tag', value: filterValue.slice(5) };
    }
    if (filterValue.startsWith('emo::')) {
      return { kind: 'emotion', value: filterValue.slice(5) };
    }
    if (filterValue.startsWith('cat::')) {
      const catId = filterValue.slice(5);
      const cat = categories.find((c) => c.id === catId);
      return {
        kind: 'category',
        categoryId: catId,
        label: cat ? getLocalizedCategoryName(cat.name, t) : catId,
      };
    }
    return { kind: 'all' };
  }, [filterValue, categories, t]);

  const rangeSlice = useMemo(
    () => filterEntriesByRange(allSortedEntries, timeRange),
    [allSortedEntries, timeRange],
  );

  const filteredEntries = useMemo(
    () => applyStatsFilter(rangeSlice.current, parsedFilter, tags),
    [rangeSlice.current, parsedFilter, tags],
  );

  const filteredPrevious = useMemo(
    () => applyStatsFilter(rangeSlice.previous, parsedFilter, tags),
    [rangeSlice.previous, parsedFilter, tags],
  );

  const overview = useMemo(
    () =>
      computeOverviewMetrics(
        filteredEntries,
        filteredPrevious,
        allSortedEntries,
        rangeSlice.spanDays,
      ),
    [filteredEntries, filteredPrevious, allSortedEntries, rangeSlice.spanDays],
  );

  const timeline = useMemo(() => computeMoodTimeline(filteredEntries), [filteredEntries]);
  const weekdayStats = useMemo(() => computeWeekdayMatrix(filteredEntries), [filteredEntries]);

  const hasSelectDate = Boolean(onSelectDate);

  const driverImpacts = useMemo(
    () =>
      activeSubTab === 'drivers' || activeSubTab === 'overview'
        ? computeDriverImpacts(filteredEntries, minSamples, driverScope)
        : [],
    [activeSubTab, filteredEntries, minSamples, driverScope],
  );

  const moodHexColors = useMemo(
    () => ({
      1: getMoodColorHex(palette, 1),
      2: getMoodColorHex(palette, 2),
      3: getMoodColorHex(palette, 3),
      4: getMoodColorHex(palette, 4),
      5: getMoodColorHex(palette, 5),
    }),
    [palette],
  );

  const sankeyData = useMemo(
    () =>
      activeSubTab === 'drivers'
        ? computeActivityEmotionMoodSankey(filteredEntries, {
            low: moodHexColors[2],
            neutral: moodHexColors[3],
            good: moodHexColors[4],
            great: moodHexColors[5],
          })
        : { nodes: [], links: [] },
    [activeSubTab, filteredEntries, moodHexColors],
  );

  const tagPairs = useMemo(
    () =>
      activeSubTab === 'drivers'
        ? computeTagCoOccurrencePairs(filteredEntries, minSamples)
        : [],
    [activeSubTab, filteredEntries, minSamples],
  );

  const habitAnalytics = useMemo(
    () =>
      activeSubTab === 'habits' || activeSubTab === 'overview'
        ? computeHabitAnalytics(filteredEntries, categories, rangeSlice.spanDays)
        : [],
    [activeSubTab, filteredEntries, categories, rangeSlice.spanDays],
  );

  const activeHabit = useMemo(() => {
    if (habitAnalytics.length === 0) return null;
    return habitAnalytics.find((h) => h.id === selectedHabitId) || habitAnalytics[0];
  }, [habitAnalytics, selectedHabitId]);

  const biometricStats = useMemo(
    () =>
      activeSubTab === 'habits' || activeSubTab === 'overview'
        ? computeBiometricCorrelation(
            filteredEntries,
            dailyHr,
            rangeSlice.startDate,
            rangeSlice.endDate,
          )
        : computeBiometricCorrelation([], [], rangeSlice.startDate, rangeSlice.endDate),
    [activeSubTab, filteredEntries, dailyHr, rangeSlice.startDate, rangeSlice.endDate],
  );

  const recapDigest = useMemo(
    () =>
      activeSubTab === 'overview'
        ? computeRecapDigest(allSortedEntries, dailyHr, digestPeriod)
        : null,
    [activeSubTab, allSortedEntries, dailyHr, digestPeriod],
  );

  const timeOfDayCurve = useMemo(
    () =>
      activeSubTab === 'trends'
        ? computeTimeOfDayMoodCurve(filteredEntries)
        : { totalTimestamped: 0, buckets: [] },
    [activeSubTab, filteredEntries],
  );

  const recoveryModel = useMemo(
    () =>
      activeSubTab === 'drivers'
        ? computeMoodRecoveryModel(filteredEntries, categories, dailyHr)
        : { lowDayCount: 0, baselineReboundRate: 0, predictors: [] },
    [activeSubTab, filteredEntries, categories, dailyHr],
  );

  const corrMatrix = useMemo(
    () =>
      activeSubTab === 'drivers'
        ? computeHabitBiometricMatrix(filteredEntries, categories, dailyHr)
        : { labels: [], cells: [] },
    [activeSubTab, filteredEntries, categories, dailyHr],
  );

  const healthInsights = useMemo(
    () =>
      activeSubTab === 'habits'
        ? computeHealthBiometricInsights(filteredEntries, dailyHr)
        : computeHealthBiometricInsights([], []),
    [activeSubTab, filteredEntries, dailyHr],
  );

  // Available years for Calendar Heatmap
  const availableYears = useMemo(() => {
    const years = new Set<number>([new Date().getFullYear()]);
    for (const e of allSortedEntries) {
      const y = parseInt(e.date.slice(0, 4), 10);
      if (!Number.isNaN(y)) years.add(y);
    }
    return Array.from(years).sort((a, b) => b - a);
  }, [allSortedEntries]);

  useEffect(() => {
    if (!availableYears.includes(selectedYear) && availableYears.length > 0) {
      setSelectedYear(availableYears[0]);
    }
  }, [availableYears, selectedYear]);

  const handleChartPointClick = (params: EChartClickParams) => {
    if (!onSelectDate) return;
    const date = extractDateFromClick(params);
    if (date) onSelectDate(date);
  };

  const handleExportCsv = () => {
    const csv = buildAnalyticsCsv(filteredEntries, dailyHr);
    triggerFileDownload(
      `pawsitive-stats-${timeRange}.csv`,
      csv,
      'text/csv;charset=utf-8;',
    );
  };

  const handleExportJson = () => {
    const payload = {
      exported_at: new Date().toISOString(),
      time_range: timeRange,
      filter: parsedFilter,
      overview,
      weekday_stats: weekdayStats,
      driver_impacts: driverImpacts,
      habits: habitAnalytics.map(({ dailySeries: _ds, ...rest }) => rest),
      biometrics: {
        days_with_hr: biometricStats.daysWithHr,
        overlap_days: biometricStats.overlapDays,
        avg_daily_bpm: biometricStats.avgDailyBpm,
        avg_resting_bpm: biometricStats.avgRestingBpm,
        peak_bpm: biometricStats.peakBpm,
        total_zone_minutes: biometricStats.totalZoneMinutes,
        resting_vs_mood_r: biometricStats.restingVsMood.regression?.r ?? null,
        avg_vs_mood_r: biometricStats.avgVsMood.regression?.r ?? null,
      },
    };
    triggerFileDownload(
      `pawsitive-stats-${timeRange}.json`,
      JSON.stringify(payload, null, 2),
      'application/json;charset=utf-8;',
    );
  };

  // Shared ECharts tooltip styling matching M3 surface
  const tooltipBase = useMemo(
    () => ({
      backgroundColor: theme.surfaceHigh,
      borderColor: theme.outlineVariant,
      borderWidth: 1,
      textStyle: { color: theme.textPrimary, fontSize: 12, fontFamily: 'DM Sans, sans-serif' },
    }),
    [theme],
  );

  // ---------------- CHART 1: MOOD TIMELINE + MOVING AVERAGES ----------------
  const timelineOption: EChartsCoreOption = useMemo(() => {
    const dates = timeline.map((p) => p.date);
    const showZoom = dates.length > 21;
    return {
      tooltip: {
        ...tooltipBase,
        trigger: 'axis',
        formatter: (raw: unknown) => {
          const items = Array.isArray(raw) ? raw : [];
          if (items.length === 0) return '';
          const idx = (items[0] as { dataIndex?: number }).dataIndex ?? 0;
          const pt = timeline[idx];
          if (!pt) return '';
          const color = escapeHtml(moodHexColors[pt.score as 1 | 2 | 3 | 4 | 5] || theme.primary);
          const lines = [
            `<div style="font-weight:700;margin-bottom:4px">${escapeHtml(pt.date)}</div>`,
            `<div><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${color};margin-right:6px"></span>${escapeHtml(t('ui.stats.tooltip.mood'))}: <b>${pt.score}/5 (${escapeHtml(getMoodLabel(pt.score, t))})</b></div>`,
          ];
          if (pt.ma7 !== null) lines.push(`<div>${escapeHtml(t('ui.stats.tooltip.ma7'))}: <b>${pt.ma7.toFixed(2)}</b></div>`);
          if (pt.ma30 !== null) lines.push(`<div>${escapeHtml(t('ui.stats.tooltip.ma30'))}: <b>${pt.ma30.toFixed(2)}</b></div>`);
          if (pt.intraCount >= 2) {
            lines.push(`<div>${escapeHtml(t('ui.stats.tooltip.intraRange'))}: <b>${pt.minIntra}–${pt.maxIntra}</b> (${escapeHtml(t('ui.stats.tooltip.logsCount', { count: pt.intraCount }))})</div>`);
          }
          if (onSelectDate) {
            lines.push(`<div style="margin-top:4px;opacity:0.7;font-size:11px">${escapeHtml(t('ui.stats.tooltip.clickInspectEntry'))}</div>`);
          }
          return lines.join('');
        },
      },
      legend: {
        top: 0,
        left: 0,
        textStyle: { color: theme.textSecondary, fontSize: 12 },
        itemWidth: 14,
        itemHeight: 8,
      },
      grid: {
        top: 36,
        left: 36,
        right: 20,
        bottom: showZoom ? 56 : 28,
      },
      xAxis: {
        type: 'category',
        data: dates,
        axisLine: { lineStyle: { color: theme.outlineVariant } },
        axisLabel: { color: theme.textSecondary, fontSize: 11 },
      },
      yAxis: {
        type: 'value',
        min: 1,
        max: 5,
        interval: 1,
        axisLabel: { color: theme.textSecondary, fontSize: 11 },
        splitLine: { lineStyle: { color: theme.outlineVariant, opacity: 0.35, type: 'dashed' } },
      },
      dataZoom: showZoom
        ? [
            { type: 'inside', start: Math.max(0, 100 - Math.round((45 / dates.length) * 100)), end: 100 },
            {
              type: 'slider',
              height: 22,
              bottom: 6,
              borderColor: theme.outlineVariant,
              backgroundColor: theme.surface,
              fillerColor: 'rgba(186, 195, 255, 0.16)',
              handleStyle: { color: theme.primary },
              textStyle: { color: theme.textSecondary, fontSize: 10 },
            },
          ]
        : undefined,
      series: [
        {
          name: t('ui.stats.series.dailyMood'),
          type: 'line',
          smooth: 0.25,
          symbolSize: 7,
          data: timeline.map((p) => ({
            value: p.score,
            date: p.date,
            itemStyle: {
              color: moodHexColors[p.score as 1 | 2 | 3 | 4 | 5] || theme.primary,
            },
          })),
          lineStyle: { width: 2.2, color: theme.primary },
          areaStyle: {
            color: {
              type: 'linear',
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: 'rgba(186, 195, 255, 0.26)' },
                { offset: 1, color: 'rgba(186, 195, 255, 0.0)' },
              ],
            },
          },
          markLine:
            overview.totalLogs > 0
              ? {
                  silent: true,
                  symbol: 'none',
                  lineStyle: { color: theme.outline, type: 'dotted', width: 1.2 },
                  label: {
                    formatter: `${t('ui.stats.series.avgShort')} ${overview.avgMood.toFixed(2)}`,
                    color: theme.textSecondary,
                    fontSize: 10.5,
                    position: 'insideEndTop',
                  },
                  data: [{ yAxis: Number(overview.avgMood.toFixed(2)) }],
                }
              : undefined,
        },
        {
          name: t('ui.stats.series.ma7'),
          type: 'line',
          smooth: 0.4,
          symbol: 'none',
          connectNulls: true,
          data: timeline.map((p) => p.ma7),
          lineStyle: { width: 2.4, color: '#2dd4bf' },
        },
        {
          name: t('ui.stats.series.ma30'),
          type: 'line',
          smooth: 0.4,
          symbol: 'none',
          connectNulls: true,
          data: timeline.map((p) => p.ma30),
          lineStyle: { width: 2, type: 'dashed', color: '#f59e0b' },
        },
      ],
    };
  }, [timeline, tooltipBase, moodHexColors, theme, overview.avgMood, overview.totalLogs, hasSelectDate, t]);

  // ---------------- CHART 2: MOOD DISTRIBUTION DONUT ----------------
  const distributionDonutOption: EChartsCoreOption = useMemo(() => {
    const data = [5, 4, 3, 2, 1].map((s) => ({
      name: getMoodLabel(s, t),
      value: overview.distribution[s] || 0,
      itemStyle: { color: moodHexColors[s as 1 | 2 | 3 | 4 | 5] },
    }));
    return {
      tooltip: {
        ...tooltipBase,
        trigger: 'item',
        formatter: '{b}: <b>{c}</b> ({d}%)',
      },
      series: [
        {
          type: 'pie',
          radius: ['54%', '78%'],
          center: ['50%', '50%'],
          avoidLabelOverlap: true,
          itemStyle: {
            borderRadius: 6,
            borderColor: theme.surface,
            borderWidth: 2,
          },
          label: { show: false },
          emphasis: {
            scale: true,
            scaleSize: 4,
          },
          data,
        },
      ],
    };
  }, [overview.distribution, moodHexColors, tooltipBase, theme.surface, t]);

  // ---------------- CHART 3: WEEKDAY BAR / RADAR ----------------
  const weekdayOption: EChartsCoreOption = useMemo(() => {
    if (weekdayChartMode === 'radar') {
      return {
        tooltip: {
          ...tooltipBase,
          trigger: 'item',
        },
        radar: {
          radius: '68%',
          indicator: weekdayStats.map((w) => ({ name: w.label, max: 5 })),
          splitNumber: 4,
          axisName: { color: theme.textSecondary, fontSize: 12, fontWeight: 600 },
          splitLine: { lineStyle: { color: theme.outlineVariant, opacity: 0.45 } },
          splitArea: { areaStyle: { color: ['transparent'] } },
          axisLine: { lineStyle: { color: theme.outlineVariant, opacity: 0.45 } },
        },
        series: [
          {
            name: t('ui.stats.series.weekdayAvgMood'),
            type: 'radar',
            data: [
              {
                value: weekdayStats.map((w) => Number(w.avg.toFixed(2))),
                name: t('ui.stats.kpi.avgMood'),
                areaStyle: { color: 'rgba(186, 195, 255, 0.25)' },
                lineStyle: { color: theme.primary, width: 2.5 },
                itemStyle: { color: theme.primary },
              },
            ],
          },
        ],
      };
    }

    return {
      tooltip: {
        ...tooltipBase,
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        formatter: (raw: unknown) => {
          const items = Array.isArray(raw) ? raw : [];
          const idx = (items[0] as { dataIndex?: number })?.dataIndex ?? 0;
          const w = weekdayStats[idx];
          if (!w) return '';
          return `<b>${escapeHtml(w.label)}</b><br/>${escapeHtml(t('ui.stats.tooltip.avgMood'))}: <b>${w.count > 0 ? w.avg.toFixed(2) : '—'}</b> / 5<br/>${escapeHtml(t('ui.stats.tooltip.stdDev'))}: <b>${w.count > 1 ? w.stdDev.toFixed(2) : '—'}</b><br/>${escapeHtml(t('ui.stats.tooltip.entries'))}: <b>${w.count}</b>`;
        },
      },
      grid: { top: 24, left: 34, right: 16, bottom: 26 },
      xAxis: {
        type: 'category',
        data: weekdayStats.map((w) => w.label),
        axisLine: { lineStyle: { color: theme.outlineVariant } },
        axisLabel: { color: theme.textSecondary, fontSize: 12 },
      },
      yAxis: {
        type: 'value',
        min: 0,
        max: 5,
        interval: 1,
        axisLabel: { color: theme.textSecondary, fontSize: 11 },
        splitLine: { lineStyle: { color: theme.outlineVariant, opacity: 0.35, type: 'dashed' } },
      },
      series: [
        {
          type: 'bar',
          barMaxWidth: 32,
          data: weekdayStats.map((w) => {
            const rounded = Math.max(1, Math.min(5, Math.round(w.avg || 3))) as 1 | 2 | 3 | 4 | 5;
            return {
              value: Number(w.avg.toFixed(2)),
              itemStyle: {
                color: w.count > 0 ? moodHexColors[rounded] : theme.surfaceHigh,
                borderRadius: [8, 8, 2, 2],
              },
            };
          }),
          label: {
            show: true,
            position: 'top',
            formatter: (p: { value?: number }) => (p.value && p.value > 0 ? p.value.toFixed(1) : ''),
            color: theme.textPrimary,
            fontSize: 11,
            fontWeight: 700,
          },
        },
      ],
    };
  }, [weekdayChartMode, weekdayStats, tooltipBase, theme, moodHexColors, t]);

  // ---------------- CHART 4: CALENDAR HEATMAP ----------------
  const calendarHeatmapOption: EChartsCoreOption = useMemo(() => {
    const yearPrefix = `${selectedYear}-`;
    const yearEntries = applyStatsFilter(allSortedEntries, parsedFilter, tags).filter((e) =>
      e.date.startsWith(yearPrefix),
    );
    const data = yearEntries.map((e) => [e.date, e.score]);

    return {
      tooltip: {
        ...tooltipBase,
        formatter: (raw: unknown) => {
          const p = raw as { value?: [string, number] };
          if (!p.value) return '';
          const [date, score] = p.value;
          return `<b>${escapeHtml(date)}</b><br/>${escapeHtml(t('ui.stats.tooltip.mood'))}: <b>${score}/5 (${escapeHtml(getMoodLabel(score, t))})</b>${onSelectDate ? `<br/><span style="opacity:0.7;font-size:11px">${escapeHtml(t('ui.stats.tooltip.clickInspect'))}</span>` : ''}`;
        },
      },
      visualMap: {
        type: 'piecewise',
        orient: 'horizontal',
        left: 'center',
        bottom: 0,
        pieces: [
          { value: 1, label: getMoodLabel(1, t), color: moodHexColors[1] },
          { value: 2, label: getMoodLabel(2, t), color: moodHexColors[2] },
          { value: 3, label: getMoodLabel(3, t), color: moodHexColors[3] },
          { value: 4, label: getMoodLabel(4, t), color: moodHexColors[4] },
          { value: 5, label: getMoodLabel(5, t), color: moodHexColors[5] },
        ],
        textStyle: { color: theme.textSecondary, fontSize: 11 },
      },
      calendar: {
        top: 28,
        left: 34,
        right: 16,
        bottom: 42,
        range: String(selectedYear),
        cellSize: ['auto', 15],
        splitLine: { lineStyle: { color: theme.outlineVariant, width: 1, opacity: 0.45 } },
        itemStyle: {
          color: theme.surfaceHigh,
          borderColor: theme.surface,
          borderWidth: 2,
          borderRadius: 3,
        },
        yearLabel: { show: false },
        dayLabel: { color: theme.textSecondary, fontSize: 10.5, firstDay: 1 },
        monthLabel: { color: theme.textSecondary, fontSize: 11 },
      },
      series: [
        {
          type: 'heatmap',
          coordinateSystem: 'calendar',
          data,
        },
      ],
    };
  }, [selectedYear, allSortedEntries, parsedFilter, tags, tooltipBase, moodHexColors, theme, hasSelectDate, t]);

  // ---------------- CHART 5: INTRA-DAY VOLATILITY & SPREAD ----------------
  const volatilityOption: EChartsCoreOption = useMemo(() => {
    const recent = timeline.slice(-45);
    return {
      tooltip: {
        ...tooltipBase,
        trigger: 'axis',
        formatter: (raw: unknown) => {
          const items = Array.isArray(raw) ? raw : [];
          const idx = (items[0] as { dataIndex?: number })?.dataIndex ?? 0;
          const pt = recent[idx];
          if (!pt) return '';
          return `<b>${escapeHtml(pt.date)}</b><br/>${escapeHtml(t('ui.stats.tooltip.finalMood'))}: <b>${pt.score}/5</b><br/>${escapeHtml(t('ui.stats.tooltip.intraDayRange'))}: <b>${pt.minIntra} – ${pt.maxIntra}</b><br/>${escapeHtml(t('ui.stats.tooltip.spread'))}: <b>${pt.swing}</b> (${escapeHtml(t('ui.stats.tooltip.checkinsCount', { count: pt.intraCount }))})`;
        },
      },
      legend: {
        top: 0,
        left: 0,
        textStyle: { color: theme.textSecondary, fontSize: 11.5 },
      },
      grid: { top: 34, left: 34, right: 16, bottom: 28 },
      xAxis: {
        type: 'category',
        data: recent.map((p) => p.date),
        axisLine: { lineStyle: { color: theme.outlineVariant } },
        axisLabel: { color: theme.textSecondary, fontSize: 10.5 },
      },
      yAxis: {
        type: 'value',
        min: 1,
        max: 5,
        interval: 1,
        axisLabel: { color: theme.textSecondary, fontSize: 11 },
        splitLine: { lineStyle: { color: theme.outlineVariant, opacity: 0.35, type: 'dashed' } },
      },
      series: [
        {
          name: t('ui.stats.series.floor'),
          type: 'bar',
          stack: 'spread',
          silent: true,
          itemStyle: { color: 'transparent' },
          data: recent.map((p) => p.minIntra),
        },
        {
          name: t('ui.stats.series.intraDaySwing'),
          type: 'bar',
          stack: 'spread',
          barMaxWidth: 14,
          itemStyle: {
            color: 'rgba(229, 186, 216, 0.55)',
            borderRadius: 4,
          },
          data: recent.map((p) => Math.max(0, p.maxIntra - p.minIntra)),
        },
        {
          name: t('ui.stats.series.dailyScore'),
          type: 'line',
          smooth: 0.25,
          symbolSize: 6,
          lineStyle: { color: theme.primary, width: 2 },
          itemStyle: { color: theme.primary },
          data: recent.map((p) => ({ value: p.score, date: p.date })),
        },
      ],
    };
  }, [timeline, tooltipBase, theme, t]);

  // ---------------- CHART 6: WEEKDAY × MOOD SCORE HEATMAP ----------------
  const weekdayMatrixOption: EChartsCoreOption = useMemo(() => {
    const cells: [number, number, number][] = [];
    let maxCount = 1;
    weekdayStats.forEach((w, dIdx) => {
      w.scoreCounts.forEach((cnt, sIdx) => {
        cells.push([dIdx, sIdx, cnt]);
        if (cnt > maxCount) maxCount = cnt;
      });
    });

    return {
      tooltip: {
        ...tooltipBase,
        formatter: (raw: unknown) => {
          const p = raw as { value?: [number, number, number] };
          if (!p.value) return '';
          const [dIdx, sIdx, cnt] = p.value;
          const day = weekdayStats[dIdx];
          const pct = day && day.count > 0 ? Math.round((cnt / day.count) * 100) : 0;
          return `<b>${escapeHtml(day?.label)} · ${escapeHtml(getMoodLabel(sIdx + 1, t))} (${sIdx + 1}/5)</b><br/>${escapeHtml(t('ui.stats.tooltip.days'))}: <b>${cnt}</b> (${pct}% ${escapeHtml(t('ui.stats.tooltip.ofWeekday', { day: day?.label }))})`;
        },
      },
      grid: { top: 12, left: 68, right: 16, bottom: 28 },
      xAxis: {
        type: 'category',
        data: weekdayStats.map((w) => w.label),
        axisLine: { lineStyle: { color: theme.outlineVariant } },
        axisLabel: { color: theme.textSecondary, fontSize: 11.5 },
      },
      yAxis: {
        type: 'category',
        data: [1, 2, 3, 4, 5].map((s) => `${s} · ${getMoodLabel(s, t)}`),
        axisLine: { lineStyle: { color: theme.outlineVariant } },
        axisLabel: { color: theme.textSecondary, fontSize: 11 },
      },
      visualMap: {
        show: false,
        min: 0,
        max: maxCount,
        inRange: {
          color: theme.isLight
            ? ['#eeeaf4', '#c5cdef', '#7d8bd6', '#4e5992']
            : ['#21222a', '#353c63', '#6b79c7', '#bac3ff'],
        },
      },
      series: [
        {
          type: 'heatmap',
          data: cells,
          itemStyle: {
            borderColor: theme.surface,
            borderWidth: 3,
            borderRadius: 6,
          },
          label: {
            show: true,
            formatter: (p: { value?: [number, number, number] }) =>
              p.value && p.value[2] > 0 ? String(p.value[2]) : '',
            color: theme.textPrimary,
            fontSize: 11,
            fontWeight: 700,
          },
        },
      ],
    };
  }, [weekdayStats, tooltipBase, theme, t]);

  // ---------------- CHART 7: DIVERGING MOOD IMPACT BARS ----------------
  const sortedDriversForMode = useMemo(() => {
    if (impactMode === 'next_day') {
      return driverImpacts
        .filter((d) => d.nextDayDelta !== null)
        .sort((a, b) => (b.nextDayDelta ?? 0) - (a.nextDayDelta ?? 0));
    }
    return driverImpacts;
  }, [driverImpacts, impactMode]);

  const driverBarOption: EChartsCoreOption = useMemo(() => {
    const positives = sortedDriversForMode
      .filter((d) => (impactMode === 'next_day' ? (d.nextDayDelta ?? 0) >= 0 : d.delta >= 0))
      .slice(0, 8);
    const negatives = sortedDriversForMode
      .filter((d) => (impactMode === 'next_day' ? (d.nextDayDelta ?? 0) < 0 : d.delta < 0))
      .slice(-8);
    const combined = [...positives, ...negatives].reverse();

    return {
      tooltip: {
        ...tooltipBase,
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        formatter: (raw: unknown) => {
          const items = Array.isArray(raw) ? raw : [];
          const idx = (items[0] as { dataIndex?: number })?.dataIndex ?? 0;
          const d = combined[idx];
          if (!d) return '';
          const lines = [
            `<b>${escapeHtml(d.name)}</b> <span style="opacity:0.7">(${escapeHtml(t(`ui.stats.driverKind.${d.kind}`))})</span>`,
            `${escapeHtml(t('ui.stats.tooltip.sameDay'))}: <b>${formatDeltaBadge(d.delta)}</b> (${escapeHtml(t('ui.stats.tooltip.avgShort'))} ${d.avg.toFixed(2)}, n=${d.count})`,
          ];
          if (d.pearsonR !== null) {
            lines.push(
              `Pearson r: <b>${d.pearsonR >= 0 ? '+' : ''}${d.pearsonR.toFixed(2)}</b> (${escapeHtml(formatPValue(d.pValue))})`,
            );
          }
          const relMeta = reliabilityBadgeMeta(d.reliability, t);
          lines.push(`${escapeHtml(t('ui.stats.tooltip.confidence'))}: <b>${escapeHtml(relMeta.label)}</b>`);
          if (d.nextDayDelta !== null && d.nextDayAvg !== null) {
            lines.push(
              `${escapeHtml(t('ui.stats.tooltip.nextDayCarryover'))}: <b>${formatDeltaBadge(d.nextDayDelta)}</b> (${escapeHtml(t('ui.stats.tooltip.avgShort'))} ${d.nextDayAvg.toFixed(2)}, n=${d.nextDayCount})`,
            );
          }
          return lines.join('<br/>');
        },
      },
      grid: { top: 16, left: 120, right: 32, bottom: 24 },
      xAxis: {
        type: 'value',
        axisLabel: {
          color: theme.textSecondary,
          fontSize: 11,
          formatter: (v: number) => (v > 0 ? `+${v.toFixed(1)}` : v.toFixed(1)),
        },
        splitLine: { lineStyle: { color: theme.outlineVariant, opacity: 0.35, type: 'dashed' } },
      },
      yAxis: {
        type: 'category',
        data: combined.map((d) => d.name),
        axisLine: { lineStyle: { color: theme.outlineVariant } },
        axisLabel: { color: theme.textPrimary, fontSize: 11.5, width: 110, overflow: 'truncate' },
      },
      series: [
        {
          type: 'bar',
          barMaxWidth: 20,
          data: combined.map((d) => {
            const val = Number(
              (impactMode === 'next_day' ? (d.nextDayDelta ?? 0) : d.delta).toFixed(2),
            );
            const muted = d.reliability === 'low_sample';
            return {
              value: val,
              itemStyle: {
                color: val >= 0 ? '#2dd4bf' : '#f87171',
                opacity: muted ? 0.42 : 0.95,
                borderRadius: val >= 0 ? [0, 6, 6, 0] : [6, 0, 0, 6],
              },
            };
          }),
          label: {
            show: true,
            position: 'outside',
            formatter: (p: { value?: number }) =>
              typeof p.value === 'number'
                ? `${p.value >= 0 ? '+' : ''}${p.value.toFixed(2)}`
                : '',
            color: theme.textSecondary,
            fontSize: 10.5,
            fontWeight: 700,
          },
        },
      ],
    };
  }, [sortedDriversForMode, impactMode, tooltipBase, theme, t]);

  // ---------------- CHART 8: SAME-DAY VS NEXT-DAY SCATTER ----------------
  const lagScatterOption: EChartsCoreOption = useMemo(() => {
    const pts = driverImpacts.filter((d) => d.nextDayDelta !== null);
    return {
      tooltip: {
        ...tooltipBase,
        formatter: (raw: unknown) => {
          const d = (raw as { data?: { driver?: DriverImpact } })?.data?.driver;
          if (!d) return '';
          const relMeta = reliabilityBadgeMeta(d.reliability, t);
          return `<b>${escapeHtml(d.name)}</b> (n=${d.count}, ${escapeHtml(relMeta.label)})<br/>${escapeHtml(t('ui.stats.tooltip.sameDayDelta'))}: <b>${formatDeltaBadge(d.delta)}</b><br/>${escapeHtml(t('ui.stats.tooltip.nextDayDelta'))}: <b>${formatDeltaBadge(d.nextDayDelta)}</b>`;
        },
      },
      grid: { top: 24, left: 48, right: 24, bottom: 38 },
      xAxis: {
        name: t('ui.stats.tooltip.sameDayDelta'),
        nameLocation: 'middle',
        nameGap: 24,
        nameTextStyle: { color: theme.textSecondary, fontSize: 11 },
        type: 'value',
        axisLabel: { color: theme.textSecondary, fontSize: 10.5 },
        splitLine: { lineStyle: { color: theme.outlineVariant, opacity: 0.35, type: 'dashed' } },
      },
      yAxis: {
        name: t('ui.stats.tooltip.nextDayDelta'),
        nameTextStyle: { color: theme.textSecondary, fontSize: 11 },
        type: 'value',
        axisLabel: { color: theme.textSecondary, fontSize: 10.5 },
        splitLine: { lineStyle: { color: theme.outlineVariant, opacity: 0.35, type: 'dashed' } },
      },
      series: [
        {
          type: 'scatter',
          data: pts.map((d) => {
            const next = d.nextDayDelta ?? 0;
            const color =
              d.delta >= 0 && next >= 0
                ? '#2dd4bf'
                : d.delta < 0 && next < 0
                  ? '#f87171'
                  : '#f59e0b';
            return {
              value: [Number(d.delta.toFixed(2)), Number(next.toFixed(2))],
              symbolSize: Math.min(28, 10 + Math.sqrt(d.count) * 4),
              itemStyle: { color, opacity: d.reliability === 'low_sample' ? 0.38 : 0.88 },
              driver: d,
            };
          }),
          label: {
            show: pts.length <= 14,
            position: 'top',
            formatter: (p: { data?: { driver?: DriverImpact } }) => p.data?.driver?.name || '',
            color: theme.textSecondary,
            fontSize: 10,
          },
          markLine: {
            silent: true,
            symbol: 'none',
            lineStyle: { color: theme.outline, type: 'dashed', width: 1 },
            data: [{ xAxis: 0 }, { yAxis: 0 }],
          },
        },
      ],
    };
  }, [driverImpacts, tooltipBase, theme, t]);

  // ---------------- CHART 9: ACTIVITY -> EMOTION -> MOOD SANKEY ----------------
  const sankeyOption: EChartsCoreOption = useMemo(() => {
    const labelMap = new Map(sankeyData.nodes.map((n) => [n.name, n.label]));
    return {
      tooltip: {
        ...tooltipBase,
        trigger: 'item',
        formatter: (raw: unknown) => {
          const p = raw as {
            dataType?: string;
            name?: string;
            value?: number;
            data?: { source?: string; target?: string; value?: number };
          };
          if (p.dataType === 'edge' && p.data?.source && p.data?.target) {
            const srcLabel = escapeHtml(labelMap.get(p.data.source) || p.data.source);
            const tgtLabel = escapeHtml(labelMap.get(p.data.target) || p.data.target);
            return `<b>${srcLabel}</b> → <b>${tgtLabel}</b><br/>${escapeHtml(t('ui.stats.tooltip.coOccurrences'))}: <b>${p.data.value}</b>`;
          }
          const nodeLabel = escapeHtml(labelMap.get(p.name || '') || p.name);
          return `<b>${nodeLabel}</b><br/>${escapeHtml(t('ui.stats.tooltip.weight'))}: <b>${p.value ?? 0}</b>`;
        },
      },
      series: [
        {
          type: 'sankey',
          left: 12,
          right: 110,
          top: 12,
          bottom: 12,
          nodeWidth: 14,
          nodeGap: 12,
          emphasis: { focus: 'adjacency' },
          data: sankeyData.nodes.map((n) => ({
            name: n.name,
            depth: n.depth,
            itemStyle: n.itemStyle || {
              color: n.depth === 0 ? theme.primary : '#a78bfa',
            },
          })),
          links: sankeyData.links,
          lineStyle: {
            color: 'gradient',
            curveness: 0.45,
            opacity: 0.35,
          },
          label: {
            color: theme.textPrimary,
            fontSize: 11.5,
            formatter: (p: { name?: string }) => labelMap.get(p.name || '') || p.name || '',
          },
        },
      ],
    };
  }, [sankeyData, tooltipBase, theme, t]);

  // ---------------- CHART 10: HABIT VOLUME + MOOD OVERLAY ----------------
  const habitTimelineOption: EChartsCoreOption = useMemo(() => {
    if (!activeHabit) return {};
    const habitLabel = getLocalizedCategoryName(activeHabit.name, t);
    const series = activeHabit.dailySeries;
    const showZoom = series.length > 25;
    return {
      tooltip: {
        ...tooltipBase,
        trigger: 'axis',
        formatter: (raw: unknown) => {
          const items = Array.isArray(raw) ? raw : [];
          const idx = (items[0] as { dataIndex?: number })?.dataIndex ?? 0;
          const pt = series[idx];
          if (!pt) return '';
          return `<b>${escapeHtml(pt.date)}</b><br/>${escapeHtml(habitLabel)}: <b>${escapeHtml(formatHabitValue(pt.value, activeHabit.type, activeHabit.unit))}</b><br/>${escapeHtml(t('ui.stats.tooltip.mood'))}: <b>${pt.mood}/5</b>`;
        },
      },
      legend: { top: 0, left: 0, textStyle: { color: theme.textSecondary, fontSize: 11.5 } },
      grid: { top: 34, left: 46, right: 36, bottom: showZoom ? 54 : 26 },
      xAxis: {
        type: 'category',
        data: series.map((d) => d.date),
        axisLine: { lineStyle: { color: theme.outlineVariant } },
        axisLabel: { color: theme.textSecondary, fontSize: 10.5 },
      },
      yAxis: [
        {
          type: 'value',
          name: activeHabit.unit,
          nameTextStyle: { color: theme.textSecondary, fontSize: 10.5 },
          axisLabel: { color: theme.textSecondary, fontSize: 10.5 },
          splitLine: { lineStyle: { color: theme.outlineVariant, opacity: 0.35, type: 'dashed' } },
        },
        {
          type: 'value',
          min: 1,
          max: 5,
          interval: 1,
          axisLabel: { color: theme.textSecondary, fontSize: 10.5 },
          splitLine: { show: false },
        },
      ],
      dataZoom: showZoom
        ? [
            { type: 'inside', start: 50, end: 100 },
            {
              type: 'slider',
              height: 20,
              bottom: 6,
              borderColor: theme.outlineVariant,
              backgroundColor: theme.surface,
              fillerColor: 'rgba(186, 195, 255, 0.16)',
            },
          ]
        : undefined,
      series: [
        {
          name: habitLabel,
          type: 'bar',
          barMaxWidth: 22,
          itemStyle: { color: theme.primary, borderRadius: [6, 6, 0, 0], opacity: 0.85 },
          data: series.map((d) => ({ value: d.value, date: d.date })),
          markLine:
            activeHabit.goalValue !== null
              ? {
                  silent: true,
                  symbol: 'none',
                  lineStyle: { color: '#66bb6a', type: 'dashed', width: 1.8 },
                  label: {
                    formatter: `${t('ui.stats.series.goal')} ${formatHabitValue(
                      activeHabit.goalPeriod === 'weekly'
                        ? Number((activeHabit.goalValue / 7).toFixed(1))
                        : activeHabit.goalValue,
                      activeHabit.type,
                      activeHabit.unit,
                    )}${activeHabit.goalPeriod === 'weekly' ? t('ui.stats.series.perDayEq') : ''}`,
                    color: '#66bb6a',
                    fontSize: 10.5,
                    fontWeight: 700,
                    position: 'insideEndTop',
                  },
                  data: [
                    {
                      yAxis:
                        activeHabit.goalPeriod === 'weekly'
                          ? Number((activeHabit.goalValue / 7).toFixed(2))
                          : activeHabit.goalValue,
                    },
                  ],
                }
              : undefined,
        },
        {
          name: t('ui.stats.tooltip.mood'),
          type: 'line',
          yAxisIndex: 1,
          smooth: 0.3,
          symbolSize: 6,
          lineStyle: { color: '#2dd4bf', width: 2.2 },
          itemStyle: { color: '#2dd4bf' },
          data: series.map((d) => ({ value: d.mood, date: d.date })),
        },
      ],
    };
  }, [activeHabit, tooltipBase, theme, t]);

  // ---------------- CHART 11: HABIT DOSAGE VS MOOD ----------------
  const habitDosageOption: EChartsCoreOption = useMemo(() => {
    if (!activeHabit) return {};
    const buckets = activeHabit.dosageBuckets;
    return {
      tooltip: {
        ...tooltipBase,
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        formatter: (raw: unknown) => {
          const items = Array.isArray(raw) ? raw : [];
          const idx = (items[0] as { dataIndex?: number })?.dataIndex ?? 0;
          const b = buckets[idx];
          if (!b) return '';
          return `<b>${escapeHtml(b.label)}</b><br/>${escapeHtml(t('ui.stats.tooltip.avgMood'))}: <b>${b.avgMood.toFixed(2)}</b> / 5<br/>${escapeHtml(t('ui.stats.tooltip.days'))}: <b>${b.count}</b>`;
        },
      },
      grid: { top: 24, left: 36, right: 16, bottom: 30 },
      xAxis: {
        type: 'category',
        data: buckets.map((b) => b.label),
        axisLine: { lineStyle: { color: theme.outlineVariant } },
        axisLabel: { color: theme.textSecondary, fontSize: 11 },
      },
      yAxis: {
        type: 'value',
        min: 1,
        max: 5,
        interval: 1,
        axisLabel: { color: theme.textSecondary, fontSize: 11 },
        splitLine: { lineStyle: { color: theme.outlineVariant, opacity: 0.35, type: 'dashed' } },
      },
      series: [
        {
          type: 'bar',
          barMaxWidth: 38,
          data: buckets.map((b) => {
            const rounded = Math.max(1, Math.min(5, Math.round(b.avgMood))) as 1 | 2 | 3 | 4 | 5;
            return {
              value: b.avgMood,
              itemStyle: { color: moodHexColors[rounded], borderRadius: [8, 8, 2, 2] },
            };
          }),
          label: {
            show: true,
            position: 'top',
            formatter: (p: { dataIndex?: number }) => {
              const b = buckets[p.dataIndex ?? 0];
              return b ? `${b.avgMood.toFixed(2)} (n=${b.count})` : '';
            },
            color: theme.textPrimary,
            fontSize: 10.5,
            fontWeight: 700,
          },
        },
      ],
    };
  }, [activeHabit, tooltipBase, theme, moodHexColors, t]);

  // ---------------- CHART 12: BIOMETRICS TIMELINE + MOOD OVERLAY ----------------
  const biometricTimelineOption: EChartsCoreOption = useMemo(() => {
    const days = biometricStats.dailyJoined;
    const showZoom = days.length > 25;
    return {
      tooltip: {
        ...tooltipBase,
        trigger: 'axis',
        formatter: (raw: unknown) => {
          const items = Array.isArray(raw) ? raw : [];
          const idx = (items[0] as { dataIndex?: number })?.dataIndex ?? 0;
          const d = days[idx];
          if (!d) return '';
          const lines = [
            `<b>${escapeHtml(d.date)}</b> (${escapeHtml(t('ui.stats.tooltip.samplesCount', { count: d.sampleCount }))})`,
            `${escapeHtml(t('ui.stats.tooltip.restingP10'))}: <b>${d.restingBpm} bpm</b>`,
            `${escapeHtml(t('ui.stats.tooltip.avgShortCapital'))}: <b>${d.avgBpm.toFixed(1)} bpm</b> · ${escapeHtml(t('ui.stats.tooltip.peak'))}: <b>${d.maxBpm} bpm</b>`,
          ];
          if (d.mood !== null) {
            lines.push(`${escapeHtml(t('ui.stats.tooltip.mood'))}: <b>${d.mood}/5 (${escapeHtml(getMoodLabel(d.mood, t))})</b>`);
          }
          return lines.join('<br/>');
        },
      },
      legend: { top: 0, left: 0, textStyle: { color: theme.textSecondary, fontSize: 11.5 } },
      grid: { top: 36, left: 46, right: 38, bottom: showZoom ? 54 : 26 },
      xAxis: {
        type: 'category',
        data: days.map((d) => d.date),
        axisLine: { lineStyle: { color: theme.outlineVariant } },
        axisLabel: { color: theme.textSecondary, fontSize: 10.5 },
      },
      yAxis: [
        {
          type: 'value',
          name: 'BPM',
          scale: true,
          nameTextStyle: { color: theme.textSecondary, fontSize: 10.5 },
          axisLabel: { color: theme.textSecondary, fontSize: 10.5 },
          splitLine: { lineStyle: { color: theme.outlineVariant, opacity: 0.35, type: 'dashed' } },
        },
        {
          type: 'value',
          name: t('ui.stats.tooltip.mood'),
          min: 1,
          max: 5,
          interval: 1,
          nameTextStyle: { color: theme.textSecondary, fontSize: 10.5 },
          axisLabel: { color: theme.textSecondary, fontSize: 10.5 },
          splitLine: { show: false },
        },
      ],
      dataZoom: showZoom
        ? [
            { type: 'inside', start: 40, end: 100 },
            {
              type: 'slider',
              height: 20,
              bottom: 6,
              borderColor: theme.outlineVariant,
              backgroundColor: theme.surface,
              fillerColor: 'rgba(239, 83, 80, 0.14)',
            },
          ]
        : undefined,
      series: [
        {
          name: t('ui.stats.series.maxBpm'),
          type: 'line',
          smooth: 0.3,
          symbol: 'none',
          lineStyle: { color: '#ef5350', width: 1.5, type: 'dashed' },
          data: days.map((d) => d.maxBpm),
        },
        {
          name: t('ui.stats.series.avgBpm'),
          type: 'line',
          smooth: 0.3,
          symbolSize: 5,
          lineStyle: { color: '#ffa726', width: 2.2 },
          itemStyle: { color: '#ffa726' },
          data: days.map((d) => ({ value: d.avgBpm, date: d.date })),
        },
        {
          name: t('ui.stats.series.restingBpm'),
          type: 'line',
          smooth: 0.3,
          symbolSize: 5,
          lineStyle: { color: '#66bb6a', width: 2.2 },
          itemStyle: { color: '#66bb6a' },
          data: days.map((d) => ({ value: d.restingBpm, date: d.date })),
        },
        {
          name: t('ui.stats.tooltip.mood'),
          type: 'scatter',
          yAxisIndex: 1,
          symbolSize: 9,
          data: days.map((d) =>
            d.mood !== null
              ? {
                  value: d.mood,
                  date: d.date,
                  itemStyle: { color: moodHexColors[d.mood as 1 | 2 | 3 | 4 | 5] || theme.primary },
                }
              : null,
          ),
        },
      ],
    };
  }, [biometricStats.dailyJoined, tooltipBase, theme, moodHexColors, t]);

  // ---------------- CHART 13: BPM VS MOOD SCATTER + TRENDLINE ----------------
  const bpmScatterData =
    bpmMetric === 'resting' ? biometricStats.restingVsMood : biometricStats.avgVsMood;

  const bpmScatterOption: EChartsCoreOption = useMemo(() => {
    const label = bpmMetric === 'resting' ? t('ui.stats.series.restingBpm') : t('ui.stats.series.avgBpm');
    return {
      tooltip: {
        ...tooltipBase,
        formatter: (raw: unknown) => {
          const rec = (raw as { data?: { date?: string; value?: [number, number] } })?.data;
          if (!rec?.value) return '';
          return `<b>${escapeHtml(rec.date || '')}</b><br/>${escapeHtml(label)}: <b>${rec.value[0]} bpm</b><br/>${escapeHtml(t('ui.stats.tooltip.mood'))}: <b>${rec.value[1]}/5</b>`;
        },
      },
      grid: { top: 24, left: 42, right: 20, bottom: 38 },
      xAxis: {
        name: label,
        nameLocation: 'middle',
        nameGap: 24,
        nameTextStyle: { color: theme.textSecondary, fontSize: 11 },
        type: 'value',
        scale: true,
        axisLabel: { color: theme.textSecondary, fontSize: 10.5 },
        splitLine: { lineStyle: { color: theme.outlineVariant, opacity: 0.35, type: 'dashed' } },
      },
      yAxis: {
        name: t('ui.stats.tooltip.mood'),
        type: 'value',
        min: 1,
        max: 5,
        interval: 1,
        nameTextStyle: { color: theme.textSecondary, fontSize: 11 },
        axisLabel: { color: theme.textSecondary, fontSize: 10.5 },
        splitLine: { lineStyle: { color: theme.outlineVariant, opacity: 0.35, type: 'dashed' } },
      },
      series: [
        {
          name: t('ui.stats.tooltip.days'),
          type: 'scatter',
          symbolSize: 10,
          data: bpmScatterData.points.map((pt) => ({
            value: [pt.x, pt.y],
            date: pt.date,
            itemStyle: {
              color: moodHexColors[pt.y as 1 | 2 | 3 | 4 | 5] || theme.primary,
              opacity: 0.88,
            },
          })),
        },
        ...(bpmScatterData.regression
          ? [
              {
                name: t('ui.stats.series.trend'),
                type: 'line',
                symbol: 'none',
                silent: true,
                lineStyle: { color: theme.primary, width: 2, type: 'dashed' },
                data: bpmScatterData.regression.line,
              },
            ]
          : []),
      ],
    };
  }, [bpmMetric, bpmScatterData, tooltipBase, theme, moodHexColors, t]);

  // ---------------- CHART 14: DAILY HR ZONES STACKED BAR ----------------
  const hrZonesOption: EChartsCoreOption = useMemo(() => {
    const days = biometricStats.dailyJoined.slice(-30);
    return {
      tooltip: {
        ...tooltipBase,
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
      },
      legend: { top: 0, left: 0, textStyle: { color: theme.textSecondary, fontSize: 11 } },
      grid: { top: 34, left: 42, right: 16, bottom: 26 },
      xAxis: {
        type: 'category',
        data: days.map((d) => d.date),
        axisLine: { lineStyle: { color: theme.outlineVariant } },
        axisLabel: { color: theme.textSecondary, fontSize: 10.5 },
      },
      yAxis: {
        type: 'value',
        name: 'min',
        nameTextStyle: { color: theme.textSecondary, fontSize: 10.5 },
        axisLabel: { color: theme.textSecondary, fontSize: 10.5 },
        splitLine: { lineStyle: { color: theme.outlineVariant, opacity: 0.35, type: 'dashed' } },
      },
      series: [
        {
          name: t('ui.stats.series.zoneResting'),
          type: 'bar',
          stack: 'zones',
          itemStyle: { color: '#66bb6a' },
          data: days.map((d) => d.zoneRestingMin),
        },
        {
          name: t('ui.stats.series.zoneLight'),
          type: 'bar',
          stack: 'zones',
          itemStyle: { color: '#9ccc65' },
          data: days.map((d) => d.zoneLightMin),
        },
        {
          name: t('ui.stats.series.zoneCardio'),
          type: 'bar',
          stack: 'zones',
          itemStyle: { color: '#ffa726' },
          data: days.map((d) => d.zoneCardioMin),
        },
        {
          name: t('ui.stats.series.zonePeak'),
          type: 'bar',
          stack: 'zones',
          itemStyle: { color: '#ef5350', borderRadius: [4, 4, 0, 0] },
          data: days.map((d) => d.zonePeakMin),
        },
      ],
    };
  }, [biometricStats.dailyJoined, tooltipBase, theme, t]);

  // ---------------- CHART 15: TIME-OF-DAY MOOD CURVE ----------------
  const timeOfDayOption: EChartsCoreOption = useMemo(() => {
    const buckets = timeOfDayCurve.buckets;
    return {
      tooltip: {
        ...tooltipBase,
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        formatter: (raw: unknown) => {
          const items = Array.isArray(raw) ? raw : [];
          const idx = (items[0] as { dataIndex?: number })?.dataIndex ?? 0;
          const b = buckets[idx];
          if (!b) return '';
          return `<b>${escapeHtml(b.label)}</b> (${escapeHtml(b.rangeLabel)})<br/>${escapeHtml(t('ui.stats.tooltip.avgMood'))}: <b>${b.avgMood !== null ? b.avgMood.toFixed(2) : '—'}</b> / 5<br/>${escapeHtml(t('ui.stats.tooltip.checkins'))}: <b>${b.count}</b>`;
        },
      },
      grid: { top: 24, left: 36, right: 16, bottom: 32 },
      xAxis: {
        type: 'category',
        data: buckets.map((b) => `${b.label}\n${b.rangeLabel}`),
        axisLine: { lineStyle: { color: theme.outlineVariant } },
        axisLabel: { color: theme.textSecondary, fontSize: 10.5 },
      },
      yAxis: {
        type: 'value',
        min: 1,
        max: 5,
        interval: 1,
        axisLabel: { color: theme.textSecondary, fontSize: 11 },
        splitLine: { lineStyle: { color: theme.outlineVariant, opacity: 0.35, type: 'dashed' } },
      },
      series: [
        {
          type: 'bar',
          barMaxWidth: 42,
          data: buckets.map((b) => {
            const rounded = Math.max(1, Math.min(5, Math.round(b.avgMood || 3))) as 1 | 2 | 3 | 4 | 5;
            return {
              value: b.avgMood ?? 0,
              itemStyle: {
                color: b.count > 0 ? moodHexColors[rounded] : theme.surfaceHigh,
                borderRadius: [8, 8, 2, 2],
              },
            };
          }),
          label: {
            show: true,
            position: 'top',
            formatter: (p: { dataIndex?: number }) => {
              const b = buckets[p.dataIndex ?? 0];
              return b && b.avgMood !== null ? `${b.avgMood.toFixed(2)} (n=${b.count})` : '';
            },
            color: theme.textPrimary,
            fontSize: 10.5,
            fontWeight: 700,
          },
        },
      ],
    };
  }, [timeOfDayCurve.buckets, tooltipBase, theme, moodHexColors, t]);

  // ---------------- CHART 16: HABIT × HABIT & BIOMETRIC CORRELATION MATRIX ----------------
  const corrMatrixOption: EChartsCoreOption = useMemo(() => {
    const { labels, cells } = corrMatrix;
    return {
      tooltip: {
        ...tooltipBase,
        formatter: (raw: unknown) => {
          const p = raw as { data?: { cell?: (typeof cells)[number] } };
          const c = p?.data?.cell;
          if (!c) return '';
          const rowName = escapeHtml(labels[c.row] || '');
          const colName = escapeHtml(labels[c.col] || '');
          const relMeta = reliabilityBadgeMeta(c.reliability, t);
          const rStr = c.r !== null ? `${c.r >= 0 ? '+' : ''}${c.r.toFixed(2)}` : '—';
          return `<b>${rowName} × ${colName}</b><br/>Pearson r: <b>${rStr}</b> (${escapeHtml(formatPValue(c.pValue))})<br/>${escapeHtml(t('ui.stats.tooltip.matchedDays'))}: <b>${c.n}</b> · ${escapeHtml(relMeta.label)}`;
        },
      },
      grid: { top: 14, left: 94, right: 20, bottom: 54 },
      xAxis: {
        type: 'category',
        data: labels,
        axisLine: { lineStyle: { color: theme.outlineVariant } },
        axisLabel: { color: theme.textSecondary, fontSize: 10.5, rotate: 24 },
      },
      yAxis: {
        type: 'category',
        data: labels,
        axisLine: { lineStyle: { color: theme.outlineVariant } },
        axisLabel: { color: theme.textSecondary, fontSize: 10.5 },
      },
      visualMap: {
        min: -1,
        max: 1,
        calculable: false,
        orient: 'horizontal',
        left: 'center',
        bottom: 0,
        itemWidth: 12,
        itemHeight: 110,
        inRange: {
          color: ['#ef5350', '#7f4348', theme.surfaceHigh, '#2f7f77', '#2dd4bf'],
        },
        textStyle: { color: theme.textSecondary, fontSize: 10.5 },
      },
      series: [
        {
          type: 'heatmap',
          data: cells.map((c) => ({
            value: [c.col, c.row, c.r !== null ? Number(c.r.toFixed(2)) : 0],
            cell: c,
            itemStyle: {
              opacity: c.r === null ? 0.25 : c.reliability === 'low_sample' && c.row !== c.col ? 0.48 : 0.95,
              borderColor: theme.surface,
              borderWidth: 2,
              borderRadius: 4,
            },
          })),
          label: {
            show: true,
            formatter: (p: { data?: { cell?: (typeof cells)[number] } }) => {
              const c = p.data?.cell;
              if (!c || c.r === null) return '—';
              const star = c.row !== c.col && c.reliability === 'strong' ? '*' : '';
              return `${c.r.toFixed(2)}${star}`;
            },
            color: theme.textPrimary,
            fontSize: 10,
            fontWeight: 700,
          },
        },
      ],
    };
  }, [corrMatrix, tooltipBase, theme, t]);

  // ---------------- CHART 17: HRV (RMSSD) × MOOD TIMELINE ----------------
  const hrvTimelineOption: EChartsCoreOption = useMemo(() => {
    const rows = healthInsights.hrvTimeline;
    const showZoom = rows.length > 25;
    return {
      tooltip: {
        ...tooltipBase,
        trigger: 'axis',
        formatter: (raw: unknown) => {
          const items = Array.isArray(raw) ? raw : [];
          const idx = (items[0] as { dataIndex?: number })?.dataIndex ?? 0;
          const pt = rows[idx];
          if (!pt) return '';
          const lines = [
            `<b>${escapeHtml(pt.date)}</b>`,
            `HRV (RMSSD): <b>${pt.hrvMs.toFixed(1)} ms</b>`,
          ];
          if (pt.mood !== null) {
            lines.push(`${escapeHtml(t('ui.stats.tooltip.mood'))}: <b>${pt.mood}/5 (${escapeHtml(getMoodLabel(pt.mood, t))})</b>`);
          }
          return lines.join('<br/>');
        },
      },
      legend: { top: 0, left: 0, textStyle: { color: theme.textSecondary, fontSize: 11.5 } },
      grid: { top: 34, left: 46, right: 36, bottom: showZoom ? 54 : 26 },
      xAxis: {
        type: 'category',
        data: rows.map((r) => r.date),
        axisLine: { lineStyle: { color: theme.outlineVariant } },
        axisLabel: { color: theme.textSecondary, fontSize: 10.5 },
      },
      yAxis: [
        {
          type: 'value',
          name: 'ms',
          scale: true,
          nameTextStyle: { color: theme.textSecondary, fontSize: 10.5 },
          axisLabel: { color: theme.textSecondary, fontSize: 10.5 },
          splitLine: { lineStyle: { color: theme.outlineVariant, opacity: 0.35, type: 'dashed' } },
        },
        {
          type: 'value',
          name: t('ui.stats.tooltip.mood'),
          min: 1,
          max: 5,
          interval: 1,
          nameTextStyle: { color: theme.textSecondary, fontSize: 10.5 },
          axisLabel: { color: theme.textSecondary, fontSize: 10.5 },
          splitLine: { show: false },
        },
      ],
      dataZoom: showZoom
        ? [
            { type: 'inside', start: 40, end: 100 },
            {
              type: 'slider',
              height: 20,
              bottom: 6,
              borderColor: theme.outlineVariant,
              backgroundColor: theme.surface,
              fillerColor: 'rgba(45, 212, 191, 0.16)',
            },
          ]
        : undefined,
      series: [
        {
          name: 'HRV RMSSD (ms)',
          type: 'line',
          smooth: 0.3,
          symbolSize: 6,
          lineStyle: { color: '#2dd4bf', width: 2.3 },
          itemStyle: { color: '#2dd4bf' },
          data: rows.map((r) => ({ value: r.hrvMs, date: r.date })),
        },
        {
          name: t('ui.stats.tooltip.mood'),
          type: 'scatter',
          yAxisIndex: 1,
          symbolSize: 9,
          data: rows.map((r) =>
            r.mood !== null
              ? {
                  value: r.mood,
                  date: r.date,
                  itemStyle: { color: moodHexColors[r.mood as 1 | 2 | 3 | 4 | 5] || theme.primary },
                }
              : null,
          ),
        },
      ],
    };
  }, [healthInsights.hrvTimeline, tooltipBase, theme, moodHexColors, t]);

  // ---------------- CHART 18 & 19: SLEEP × MOOD & STEPS × MOOD SCATTERS ----------------
  const buildHealthScatterOption = (
    metricName: string,
    unitLabel: string,
    data: {
      points: { date: string; x: number; y: number }[];
      regression: { line: [[number, number], [number, number]] } | null;
    },
  ): EChartsCoreOption => ({
    tooltip: {
      ...tooltipBase,
      formatter: (raw: unknown) => {
        const rec = (raw as { data?: { date?: string; value?: [number, number] } })?.data;
        if (!rec?.value) return '';
        return `<b>${escapeHtml(rec.date || '')}</b><br/>${escapeHtml(metricName)}: <b>${rec.value[0]} ${escapeHtml(unitLabel)}</b><br/>${escapeHtml(t('ui.stats.tooltip.mood'))}: <b>${rec.value[1]}/5</b>`;
      },
    },
    grid: { top: 22, left: 42, right: 18, bottom: 38 },
    xAxis: {
      name: `${metricName} (${unitLabel})`,
      nameLocation: 'middle',
      nameGap: 24,
      nameTextStyle: { color: theme.textSecondary, fontSize: 11 },
      type: 'value',
      scale: true,
      axisLabel: { color: theme.textSecondary, fontSize: 10.5 },
      splitLine: { lineStyle: { color: theme.outlineVariant, opacity: 0.35, type: 'dashed' } },
    },
    yAxis: {
      name: t('ui.stats.tooltip.mood'),
      type: 'value',
      min: 1,
      max: 5,
      interval: 1,
      nameTextStyle: { color: theme.textSecondary, fontSize: 11 },
      axisLabel: { color: theme.textSecondary, fontSize: 10.5 },
      splitLine: { lineStyle: { color: theme.outlineVariant, opacity: 0.35, type: 'dashed' } },
    },
    series: [
      {
        name: t('ui.stats.tooltip.days'),
        type: 'scatter',
        symbolSize: 10,
        data: data.points.map((pt) => ({
          value: [pt.x, pt.y],
          date: pt.date,
          itemStyle: {
            color: moodHexColors[pt.y as 1 | 2 | 3 | 4 | 5] || theme.primary,
            opacity: 0.88,
          },
        })),
      },
      ...(data.regression
        ? [
            {
              name: t('ui.stats.series.trend'),
              type: 'line',
              symbol: 'none',
              silent: true,
              lineStyle: { color: theme.primary, width: 2, type: 'dashed' },
              data: data.regression.line,
            },
          ]
        : []),
    ],
  });

  const sleepScatterOption = useMemo(
    () => buildHealthScatterOption(t('defaultCategories.sleep'), 'h', healthInsights.sleepVsMood),
    [healthInsights.sleepVsMood, tooltipBase, theme, moodHexColors, t],
  );

  const stepsScatterOption = useMemo(
    () => buildHealthScatterOption(t('ui.stats.stepsLabel'), t('ui.stats.stepsUnit'), healthInsights.stepsVsMood),
    [healthInsights.stepsVsMood, tooltipBase, theme, moodHexColors, t],
  );

  return (
    <div className="telemetry-shell">
      {/* Persistent Compact Header + Global Date Range, Filter & Export */}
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
                {t('ui.stats.title')}
              </h2>
              <span
                className="m3-status-pill"
                style={{
                  background: 'var(--md-sys-color-surface-container)',
                  color: 'var(--md-sys-color-on-surface-variant)',
                }}
              >
                {t('ui.stats.loggedDaysCount', { count: overview.totalLogs })}
              </span>
              {parsedFilter.kind !== 'all' && (
                <button
                  type="button"
                  className="m3-chip selected"
                  style={{ padding: '3px 10px', fontSize: 11.5 }}
                  onClick={() => setFilterValue('all')}
                  title={t('ui.stats.clearFilter')}
                >
                  {t('ui.stats.filterPrefix')}{' '}
                  {parsedFilter.kind === 'category'
                    ? parsedFilter.label
                    : parsedFilter.value}
                  <span className="material-symbols-rounded" style={{ fontSize: 14 }}>
                    close
                  </span>
                </button>
              )}
            </div>
            <p className="m3-section-subtitle" style={{ marginTop: 3 }}>
              {t('ui.stats.subtitle')}
            </p>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
            {/* Date Range Segmented Bar */}
            <div className="segmented-group" role="group" aria-label={t('ui.stats.timeRangeAria')}>
              {(['30d', '90d', '1y', 'all'] as const).map((r) => (
                <button
                  key={r}
                  type="button"
                  className={`segmented-btn ${timeRange === r ? 'active' : ''}`}
                  onClick={() => setTimeRange(r)}
                >
                  {t(`ui.stats.range.${r}`)}
                </button>
              ))}
            </div>

            {/* Category / Tag / Emotion Filter */}
            <select
              aria-label={t('ui.stats.filterSelectAria')}
              value={filterValue}
              onChange={(e) => setFilterValue(e.target.value)}
              className="m3-select"
              style={{ width: 'auto', minWidth: 164, padding: '7px 10px', fontSize: 12.5 }}
            >
              <option value="all">{t('ui.stats.allEntries')}</option>
              {filterOptions.categories.length > 0 && (
                <optgroup label={t('ui.stats.optgroupCategories')}>
                  {filterOptions.categories.map((c) => (
                    <option key={c.id} value={`cat::${c.id}`}>
                      {getLocalizedCategoryName(c.name, t)}
                    </option>
                  ))}
                </optgroup>
              )}
              {filterOptions.tags.length > 0 && (
                <optgroup label={t('ui.stats.optgroupActivities')}>
                  {filterOptions.tags.map((tagName) => (
                    <option key={tagName} value={`tag::${tagName}`}>
                      {tagName}
                    </option>
                  ))}
                </optgroup>
              )}
              {filterOptions.emotions.length > 0 && (
                <optgroup label={t('ui.stats.optgroupEmotions')}>
                  {filterOptions.emotions.map((em) => (
                    <option key={em} value={`emo::${em}`}>
                      {em}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>

            {/* Export CSV / JSON */}
            <button
              type="button"
              className="m3-btn-outlined"
              style={{ padding: '7px 11px', fontSize: 12 }}
              onClick={handleExportCsv}
              disabled={filteredEntries.length === 0}
              title={t('ui.stats.exportCsvTitle')}
            >
              <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
                table_view
              </span>
              CSV
            </button>
            <button
              type="button"
              className="m3-btn-outlined"
              style={{ padding: '7px 11px', fontSize: 12 }}
              onClick={handleExportJson}
              disabled={filteredEntries.length === 0}
              title={t('ui.stats.exportJsonTitle')}
            >
              <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
                data_object
              </span>
              JSON
            </button>
          </div>
        </div>
      </div>

      {/* 4 M3 Segmented Sub-Tabs */}
      <div className="subtab-bar-wrap">
        <div className="subtab-scroll">
          <div className="segmented-group" role="tablist" aria-label={t('ui.stats.sectionsAria')}>
            {(
              [
                { id: 'overview', label: t('ui.stats.tabs.overview'), icon: 'dashboard' },
                { id: 'trends', label: t('ui.stats.tabs.trends'), icon: 'calendar_view_month' },
                { id: 'drivers', label: t('ui.stats.tabs.drivers'), icon: 'hub' },
                { id: 'habits', label: t('ui.stats.tabs.habits'), icon: 'ecg_heart' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeSubTab === tab.id}
                className={`segmented-btn ${activeSubTab === tab.id ? 'active' : ''}`}
                onClick={() => setActiveSubTab(tab.id)}
              >
                <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
                  {tab.icon}
                </span>
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {onSelectDate && (
          <span style={{ fontSize: 12, color: 'var(--md-sys-color-outline)' }}>
            {t('ui.stats.inspectTip')}
          </span>
        )}
      </div>

      {/* ================= SUB-TAB 1: OVERVIEW ================= */}
      {activeSubTab === 'overview' && (
        <>
          {/* Local Zero-Knowledge Recap Digest Card (Weekly / Monthly) */}
          {recapDigest && (
            <div
              className="m3-card"
              style={{
                padding: '16px 18px',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
                borderLeft: '3px solid var(--md-sys-color-primary)',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 10,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                  <span
                    className="material-symbols-rounded"
                    style={{ fontSize: 21, color: 'var(--md-sys-color-primary)' }}
                  >
                    auto_awesome
                  </span>
                  <h3 style={{ margin: 0, fontSize: 15.5, fontWeight: 700 }}>
                    {recapDigest.period === 'weekly'
                      ? t('ui.stats.recap.weeklyTitle')
                      : t('ui.stats.recap.monthlyTitle')}
                  </h3>
                  <span
                    className="m3-status-pill"
                    style={{
                      background: 'var(--md-sys-color-surface-container)',
                      color: 'var(--md-sys-color-on-surface-variant)',
                    }}
                  >
                    {t('ui.stats.recap.onDeviceBadge')}
                  </span>
                </div>
                <div className="segmented-group" role="group" aria-label={t('ui.stats.recap.periodAria')}>
                  <button
                    type="button"
                    className={`segmented-btn ${digestPeriod === 'weekly' ? 'active' : ''}`}
                    style={{ padding: '4px 10px', fontSize: 11.5 }}
                    onClick={() => setDigestPeriod('weekly')}
                  >
                    {t('ui.stats.recap.weeklyBtn')}
                  </button>
                  <button
                    type="button"
                    className={`segmented-btn ${digestPeriod === 'monthly' ? 'active' : ''}`}
                    style={{ padding: '4px 10px', fontSize: 11.5 }}
                    onClick={() => setDigestPeriod('monthly')}
                  >
                    {t('ui.stats.recap.monthlyBtn')}
                  </button>
                </div>
              </div>

              <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--md-sys-color-on-surface)' }}>
                {recapDigest.headline}
              </div>

              {recapDigest.summaryLines.length > 0 && (
                <ul
                  style={{
                    margin: 0,
                    paddingLeft: 18,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                    fontSize: 13,
                    color: 'var(--md-sys-color-on-surface-variant)',
                  }}
                >
                  {recapDigest.summaryLines.map((line, i) => (
                    <li key={i}>{line}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {/* 5 KPI Stat Tiles */}
          <div className="telemetry-stats-grid">
            <div className="m3-stat-tile">
              <span className="m3-stat-tile-label">
                <span className="material-symbols-rounded" style={{ fontSize: 15, color: 'var(--md-sys-color-primary)' }}>
                  analytics
                </span>
                {t('ui.stats.kpi.avgMood')}
              </span>
              <div className="m3-stat-tile-value">
                {overview.totalLogs > 0 ? overview.avgMood.toFixed(2) : '—'}
                <span className="m3-stat-tile-unit">/ 5</span>
              </div>
              <span
                style={{
                  fontSize: 11.5,
                  fontWeight: 600,
                  color:
                    overview.moodDelta === null
                      ? 'var(--md-sys-color-outline)'
                      : overview.moodDelta >= 0
                        ? '#2dd4bf'
                        : 'var(--md-sys-color-error)',
                }}
              >
                {overview.moodDelta !== null
                  ? t('ui.stats.kpi.vsPrior', { delta: formatDeltaBadge(overview.moodDelta), range: t(`ui.stats.range.${timeRange}`) })
                  : t('ui.stats.kpi.allTimeBaseline')}
              </span>
            </div>

            <div className="m3-stat-tile">
              <span className="m3-stat-tile-label">
                <span className="material-symbols-rounded" style={{ fontSize: 15, color: '#ffa726' }}>
                  local_fire_department
                </span>
                {t('ui.stats.kpi.currentStreak')}
              </span>
              <div className="m3-stat-tile-value">
                {overview.currentStreak}
                <span className="m3-stat-tile-unit">{t('ui.stats.kpi.daysUnit')}</span>
              </div>
              <span style={{ fontSize: 11.5, color: 'var(--md-sys-color-outline)' }}>
                {t('ui.stats.kpi.bestStreak', { count: overview.bestStreak })}
              </span>
            </div>

            <div className="m3-stat-tile">
              <span className="m3-stat-tile-label">
                <span className="material-symbols-rounded" style={{ fontSize: 15, color: '#66bb6a' }}>
                  event_available
                </span>
                {t('ui.stats.kpi.consistency')}
              </span>
              <div className="m3-stat-tile-value">
                {Math.round(overview.consistencyPct)}
                <span className="m3-stat-tile-unit">%</span>
              </div>
              <span style={{ fontSize: 11.5, color: 'var(--md-sys-color-outline)' }}>
                {t('ui.stats.kpi.ofDays', { logged: overview.totalLogs, total: rangeSlice.spanDays })}
              </span>
            </div>

            <div className="m3-stat-tile">
              <span className="m3-stat-tile-label">
                <span className="material-symbols-rounded" style={{ fontSize: 15, color: '#e5bad8' }}>
                  show_chart
                </span>
                {t('ui.stats.kpi.moodVolatility')}
              </span>
              <div className="m3-stat-tile-value">
                {overview.totalLogs > 1 ? overview.moodStdDev.toFixed(2) : '—'}
                <span className="m3-stat-tile-unit">σ</span>
              </div>
              <span style={{ fontSize: 11.5, color: 'var(--md-sys-color-outline)' }}>
                {overview.avgIntraDaySwing !== null
                  ? t('ui.stats.kpi.intraDaySpread', { val: overview.avgIntraDaySwing.toFixed(1) })
                  : t('ui.stats.kpi.lowerSteadier')}
              </span>
            </div>

            <div className="m3-stat-tile">
              <span className="m3-stat-tile-label">
                <span className="material-symbols-rounded" style={{ fontSize: 15, color: '#ef5350' }}>
                  favorite
                </span>
                {t('ui.stats.kpi.avgDailyHr')}
              </span>
              <div className="m3-stat-tile-value">
                {biometricStats.daysWithHr > 0 ? Math.round(biometricStats.avgDailyBpm) : '—'}
                <span className="m3-stat-tile-unit">bpm</span>
              </div>
              <span style={{ fontSize: 11.5, color: 'var(--md-sys-color-outline)' }}>
                {biometricStats.daysWithHr > 0
                  ? t('ui.stats.kpi.restingHr', { bpm: Math.round(biometricStats.avgRestingBpm) })
                  : hrLoading
                    ? t('ui.stats.kpi.loadingBiometrics')
                    : t('ui.stats.kpi.noHrSamples')}
              </span>
            </div>
          </div>

          {/* Hero Mood Timeline with 7d & 30d Moving Averages */}
          <div className="m3-card">
            <div className="m3-section-header">
              <div>
                <h3 className="m3-section-title">
                  <span className="material-symbols-rounded" style={{ color: 'var(--md-sys-color-primary)', fontSize: 20 }}>
                    monitoring
                  </span>
                  {t('ui.stats.overview.trajectoryTitle')}
                </h3>
                <p className="m3-section-subtitle">
                  {t('ui.stats.overview.trajectorySubtitle')}
                </p>
              </div>
            </div>

            {timeline.length < 2 ? (
              <div className="m3-surface-inset" style={{ textAlign: 'center', fontSize: 13, color: 'var(--md-sys-color-on-surface-variant)' }}>
                {t('ui.stats.overview.trajectoryEmpty')}
              </div>
            ) : (
              <EChartBox
                option={timelineOption}
                height={295}
                exportName={`mood-trajectory-${timeRange}`}
                onPointClick={handleChartPointClick}
                ariaLabel={t('ui.stats.overview.trajectoryAria')}
                resetKey={`${timeRange}-${filterValue}`}
              />
            )}
          </div>

          {/* 2-Column Row: Mood Distribution + Weekday Profile */}
          <div className="two-col-grid">
            <div className="m3-card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div className="m3-section-header" style={{ marginBottom: 0 }}>
                <div>
                  <h3 className="m3-section-title">
                    <span className="material-symbols-rounded" style={{ color: 'var(--md-sys-color-primary)', fontSize: 20 }}>
                      donut_large
                    </span>
                    {t('ui.stats.overview.distributionTitle')}
                  </h3>
                  <p className="m3-section-subtitle">{t('ui.stats.overview.distributionSubtitle')}</p>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(130px, 160px) 1fr', gap: 16, alignItems: 'center' }}>
                <EChartBox
                  option={distributionDonutOption}
                  height={180}
                  exportName={`mood-distribution-${timeRange}`}
                  ariaLabel={t('ui.stats.overview.distributionAria')}
                />
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {[5, 4, 3, 2, 1].map((s) => {
                    const count = overview.distribution[s] || 0;
                    const pct =
                      overview.totalLogs > 0 ? Math.round((count / overview.totalLogs) * 100) : 0;
                    return (
                      <div key={s} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <MoodIcon score={s} palette={palette} size={18} withBadge />
                        <div style={{ flex: 1 }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, fontWeight: 700, marginBottom: 3 }}>
                            <span>{getMoodLabel(s, t)}</span>
                            <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                              {count} ({pct}%)
                            </span>
                          </div>
                          <div
                            style={{
                              height: 6,
                              borderRadius: 99,
                              background: 'var(--md-sys-color-surface-container-high)',
                              overflow: 'hidden',
                            }}
                          >
                            <div
                              style={{
                                width: `${pct}%`,
                                height: '100%',
                                background: moodHexColors[s as 1 | 2 | 3 | 4 | 5],
                                borderRadius: 99,
                              }}
                            />
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="m3-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="m3-section-header" style={{ marginBottom: 0 }}>
                <div>
                  <h3 className="m3-section-title">
                    <span className="material-symbols-rounded" style={{ color: 'var(--md-sys-color-primary)', fontSize: 20 }}>
                      calendar_today
                    </span>
                    {t('ui.stats.overview.weekdayTitle')}
                  </h3>
                  <p className="m3-section-subtitle">{t('ui.stats.overview.weekdaySubtitle')}</p>
                </div>
                <div className="segmented-group">
                  <button
                    type="button"
                    className={`segmented-btn ${weekdayChartMode === 'bar' ? 'active' : ''}`}
                    style={{ padding: '4px 10px', fontSize: 11.5 }}
                    onClick={() => setWeekdayChartMode('bar')}
                  >
                    {t('ui.stats.overview.barsBtn')}
                  </button>
                  <button
                    type="button"
                    className={`segmented-btn ${weekdayChartMode === 'radar' ? 'active' : ''}`}
                    style={{ padding: '4px 10px', fontSize: 11.5 }}
                    onClick={() => setWeekdayChartMode('radar')}
                  >
                    {t('ui.stats.overview.radarBtn')}
                  </button>
                </div>
              </div>

              <EChartBox
                option={weekdayOption}
                height={215}
                exportName={`weekday-profile-${weekdayChartMode}`}
                ariaLabel={t('ui.stats.overview.weekdayAria')}
              />
            </div>
          </div>
        </>
      )}

      {/* ================= SUB-TAB 2: TRENDS & CALENDAR ================= */}
      {activeSubTab === 'trends' && (
        <>
          {/* Annual Calendar Mood Heatmap */}
          <div className="m3-card">
            <div className="m3-section-header">
              <div>
                <h3 className="m3-section-title">
                  <span className="material-symbols-rounded" style={{ color: 'var(--md-sys-color-primary)', fontSize: 20 }}>
                    calendar_view_month
                  </span>
                  {t('ui.stats.trends.heatmapTitle')}
                </h3>
                <p className="m3-section-subtitle">
                  {t('ui.stats.trends.heatmapSubtitle')}
                </p>
              </div>
              <div className="segmented-group">
                {availableYears.slice(0, 5).map((y) => (
                  <button
                    key={y}
                    type="button"
                    className={`segmented-btn ${selectedYear === y ? 'active' : ''}`}
                    style={{ padding: '4px 10px', fontSize: 12 }}
                    onClick={() => setSelectedYear(y)}
                  >
                    {y}
                  </button>
                ))}
              </div>
            </div>

            <EChartBox
              option={calendarHeatmapOption}
              height={220}
              exportName={`mood-calendar-heatmap-${selectedYear}`}
              onPointClick={handleChartPointClick}
              ariaLabel={t('ui.stats.trends.heatmapAria')}
            />
          </div>

          <div className="two-col-grid">
            {/* Intra-Day Mood Spread & Volatility */}
            <div className="m3-card">
              <div className="m3-section-header">
                <div>
                  <h3 className="m3-section-title">
                    <span className="material-symbols-rounded" style={{ color: 'var(--md-sys-color-primary)', fontSize: 20 }}>
                      candlestick_chart
                    </span>
                    {t('ui.stats.trends.spreadTitle')}
                  </h3>
                  <p className="m3-section-subtitle">
                    {overview.multiScoreDays > 0
                      ? t('ui.stats.trends.spreadSubtitle', {
                          count: overview.multiScoreDays,
                          avg: overview.avgIntraDaySwing?.toFixed(2),
                        })
                      : t('ui.stats.trends.spreadSubtitleEmpty')}
                  </p>
                </div>
              </div>

              {timeline.length < 2 ? (
                <div className="m3-surface-inset" style={{ textAlign: 'center', fontSize: 13, color: 'var(--md-sys-color-on-surface-variant)' }}>
                  {t('ui.stats.trends.spreadEmpty')}
                </div>
              ) : (
                <EChartBox
                  option={volatilityOption}
                  height={250}
                  exportName={`intraday-volatility-${timeRange}`}
                  onPointClick={handleChartPointClick}
                  ariaLabel={t('ui.stats.trends.spreadAria')}
                />
              )}
            </div>

            {/* Day-of-Week × Mood Score Frequency Matrix */}
            <div className="m3-card">
              <div className="m3-section-header">
                <div>
                  <h3 className="m3-section-title">
                    <span className="material-symbols-rounded" style={{ color: 'var(--md-sys-color-primary)', fontSize: 20 }}>
                      grid_on
                    </span>
                    {t('ui.stats.trends.weekdayMatrixTitle')}
                  </h3>
                  <p className="m3-section-subtitle">
                    {t('ui.stats.trends.weekdayMatrixSubtitle')}
                  </p>
                </div>
              </div>

              <EChartBox
                option={weekdayMatrixOption}
                height={250}
                exportName={`weekday-mood-matrix-${timeRange}`}
                ariaLabel={t('ui.stats.trends.weekdayMatrixAria')}
              />
            </div>
          </div>

          {/* Time-of-Day Mood Curve */}
          <div className="m3-card">
            <div className="m3-section-header">
              <div>
                <h3 className="m3-section-title">
                  <span className="material-symbols-rounded" style={{ color: 'var(--md-sys-color-primary)', fontSize: 20 }}>
                    schedule
                  </span>
                  {t('ui.stats.trends.todTitle')}
                </h3>
                <p className="m3-section-subtitle">
                  {timeOfDayCurve.totalTimestamped > 0
                    ? t('ui.stats.trends.todSubtitleWithCount', { count: timeOfDayCurve.totalTimestamped })
                    : t('ui.stats.trends.todSubtitle')}
                </p>
              </div>
            </div>

            {timeOfDayCurve.totalTimestamped === 0 ? (
              <div className="m3-surface-inset" style={{ textAlign: 'center', fontSize: 13, color: 'var(--md-sys-color-on-surface-variant)' }}>
                {t('ui.stats.trends.todEmpty')}
              </div>
            ) : (
              <EChartBox
                option={timeOfDayOption}
                height={240}
                exportName={`time-of-day-mood-${timeRange}`}
                ariaLabel={t('ui.stats.trends.todAria')}
              />
            )}
          </div>
        </>
      )}

      {/* ================= SUB-TAB 3: DRIVERS & CORRELATIONS ================= */}
      {activeSubTab === 'drivers' && (
        <>
          {/* Controls Strip */}
          <div
            className="m3-card"
            style={{
              padding: '12px 16px',
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
            }}
          >
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
              <div className="segmented-group" role="group" aria-label={t('ui.stats.drivers.impactModeAria')}>
                <button
                  type="button"
                  className={`segmented-btn ${impactMode === 'same_day' ? 'active' : ''}`}
                  style={{ padding: '5px 11px', fontSize: 12 }}
                  onClick={() => setImpactMode('same_day')}
                >
                  {t('ui.stats.drivers.sameDayImpact')}
                </button>
                <button
                  type="button"
                  className={`segmented-btn ${impactMode === 'next_day' ? 'active' : ''}`}
                  style={{ padding: '5px 11px', fontSize: 12 }}
                  onClick={() => setImpactMode('next_day')}
                >
                  {t('ui.stats.drivers.nextDayCarryover')}
                </button>
              </div>

              <div className="segmented-group" role="group" aria-label={t('ui.stats.drivers.driverScopeAria')}>
                {(
                  [
                    { id: 'all', label: t('ui.stats.drivers.scopeAll') },
                    { id: 'tags', label: t('defaultCategories.activities') },
                    { id: 'emotions', label: t('defaultCategories.emotions') },
                  ] as const
                ).map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    className={`segmented-btn ${driverScope === s.id ? 'active' : ''}`}
                    style={{ padding: '5px 10px', fontSize: 12 }}
                    onClick={() => setDriverScope(s.id)}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--md-sys-color-on-surface-variant)' }}>
                {t('ui.stats.drivers.minSamples')}
              </span>
              <div className="segmented-group" role="group" aria-label={t('ui.stats.drivers.minSamplesAria')}>
                {[1, 2, 3, 5].map((n) => (
                  <button
                    key={n}
                    type="button"
                    className={`segmented-btn ${minSamples === n ? 'active' : ''}`}
                    style={{ padding: '4px 9px', fontSize: 12 }}
                    onClick={() => setMinSamples(n)}
                  >
                    n ≥ {n}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* 2-Column Row: Diverging Impact Bar + Same-Day vs Next-Day Scatter */}
          <div className="two-col-grid">
            <div className="m3-card">
              <div className="m3-section-header">
                <div>
                  <h3 className="m3-section-title">
                    <span className="material-symbols-rounded" style={{ color: 'var(--md-sys-color-primary)', fontSize: 20 }}>
                      align_horizontal_center
                    </span>
                    {impactMode === 'same_day'
                      ? t('ui.stats.drivers.boostersTitle')
                      : t('ui.stats.drivers.carryoverTitle')}
                  </h3>
                  <p className="m3-section-subtitle">
                    {t('ui.stats.drivers.boostersSubtitle', { avg: overview.avgMood.toFixed(2), min: minSamples })}
                  </p>
                </div>
              </div>

              {sortedDriversForMode.length === 0 ? (
                <div className="m3-surface-inset" style={{ textAlign: 'center', fontSize: 13, color: 'var(--md-sys-color-on-surface-variant)' }}>
                  {t('ui.stats.drivers.boostersEmpty', { min: minSamples })}
                </div>
              ) : (
                <EChartBox
                  option={driverBarOption}
                  height={320}
                  exportName={`mood-drivers-${impactMode}`}
                  ariaLabel={t('ui.stats.drivers.boostersAria')}
                />
              )}
            </div>

            <div className="m3-card">
              <div className="m3-section-header">
                <div>
                  <h3 className="m3-section-title">
                    <span className="material-symbols-rounded" style={{ color: 'var(--md-sys-color-primary)', fontSize: 20 }}>
                      scatter_plot
                    </span>
                    {t('ui.stats.drivers.lagMatrixTitle')}
                  </h3>
                  <p className="m3-section-subtitle">
                    {t('ui.stats.drivers.lagMatrixSubtitle')}
                  </p>
                </div>
              </div>

              {driverImpacts.filter((d) => d.nextDayDelta !== null).length === 0 ? (
                <div className="m3-surface-inset" style={{ textAlign: 'center', fontSize: 13, color: 'var(--md-sys-color-on-surface-variant)' }}>
                  {t('ui.stats.drivers.lagMatrixEmpty')}
                </div>
              ) : (
                <EChartBox
                  option={lagScatterOption}
                  height={320}
                  exportName={`lag1-carryover-matrix-${timeRange}`}
                  ariaLabel={t('ui.stats.drivers.lagMatrixAria')}
                />
              )}
            </div>
          </div>

          {/* Activity -> Emotion -> Mood Sankey Flow */}
          <div className="m3-card">
            <div className="m3-section-header">
              <div>
                <h3 className="m3-section-title">
                  <span className="material-symbols-rounded" style={{ color: 'var(--md-sys-color-primary)', fontSize: 20 }}>
                    account_tree
                  </span>
                  {t('ui.stats.drivers.sankeyTitle')}
                </h3>
                <p className="m3-section-subtitle">
                  {t('ui.stats.drivers.sankeySubtitle')}
                </p>
              </div>
            </div>

            {sankeyData.links.length === 0 ? (
              <div className="m3-surface-inset" style={{ textAlign: 'center', fontSize: 13, color: 'var(--md-sys-color-on-surface-variant)' }}>
                {t('ui.stats.drivers.sankeyEmpty')}
              </div>
            ) : (
              <EChartBox
                option={sankeyOption}
                height={320}
                exportName={`activity-emotion-mood-sankey-${timeRange}`}
                ariaLabel={t('ui.stats.drivers.sankeyAria')}
              />
            )}
          </div>

          {/* Co-Occurring Tag Pairs */}
          <div className="m3-card">
            <div className="m3-section-header">
              <div>
                <h3 className="m3-section-title">
                  <span className="material-symbols-rounded" style={{ color: 'var(--md-sys-color-primary)', fontSize: 20 }}>
                    join_inner
                  </span>
                  {t('ui.stats.drivers.pairsTitle')}
                </h3>
                <p className="m3-section-subtitle">
                  {t('ui.stats.drivers.pairsSubtitle', { min: Math.max(2, minSamples) })}
                </p>
              </div>
            </div>

            {tagPairs.length === 0 ? (
              <div className="m3-surface-inset" style={{ textAlign: 'center', fontSize: 13, color: 'var(--md-sys-color-on-surface-variant)' }}>
                {t('ui.stats.drivers.pairsEmpty')}
              </div>
            ) : (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(250px, 1fr))',
                  gap: 10,
                }}
              >
                {tagPairs.slice(0, 12).map((item) => {
                  const pos = item.delta >= 0;
                  return (
                    <div
                      key={`${item.pair[0]}-${item.pair[1]}`}
                      className="m3-surface-inset"
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                        padding: '10px 12px',
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 13, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {item.pair[0]} + {item.pair[1]}
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--md-sys-color-outline)', marginTop: 2 }}>
                          {t('ui.stats.drivers.pairMeta', { count: item.count, avg: item.avgMood.toFixed(2) })}
                        </div>
                      </div>
                      <span
                        className="m3-status-pill"
                        style={{
                          background: pos
                            ? 'rgba(45, 212, 191, 0.16)'
                            : 'rgba(248, 113, 113, 0.16)',
                          color: pos ? '#2dd4bf' : 'var(--md-sys-color-error)',
                        }}
                      >
                        {formatDeltaBadge(item.delta)}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Mood Recovery & Rebound Model */}
          <div className="m3-card">
            <div className="m3-section-header">
              <div>
                <h3 className="m3-section-title">
                  <span className="material-symbols-rounded" style={{ color: '#2dd4bf', fontSize: 20 }}>
                    trending_up
                  </span>
                  {t('ui.stats.drivers.recoveryTitle')}
                </h3>
                <p className="m3-section-subtitle">
                  {t('ui.stats.drivers.recoverySubtitle')}
                </p>
              </div>
              {recoveryModel.lowDayCount > 0 && (
                <span
                  className="m3-status-pill"
                  style={{
                    background: 'var(--md-sys-color-surface-container)',
                    color: 'var(--md-sys-color-on-surface-variant)',
                  }}
                >
                  {t('ui.stats.drivers.baselineRebound', {
                    rate: Math.round(recoveryModel.baselineReboundRate * 100),
                    count: recoveryModel.lowDayCount,
                  })}
                </span>
              )}
            </div>

            {recoveryModel.predictors.length === 0 ? (
              <div className="m3-surface-inset" style={{ textAlign: 'center', fontSize: 13, color: 'var(--md-sys-color-on-surface-variant)' }}>
                {t('ui.stats.drivers.recoveryEmpty')}
              </div>
            ) : (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))',
                  gap: 10,
                }}
              >
                {recoveryModel.predictors.slice(0, 8).map((pred) => {
                  const rel = reliabilityBadgeMeta(pred.reliability, t);
                  const muted = pred.reliability === 'low_sample';
                  return (
                    <div
                      key={`${pred.kind}-${pred.name}`}
                      className="m3-surface-inset"
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                        padding: '10px 12px',
                        opacity: muted ? 0.65 : 1,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <span style={{ fontWeight: 700, fontSize: 13.5 }}>{pred.name}</span>
                        <span
                          className="m3-status-pill"
                          style={{
                            background: pred.liftPct >= 0 ? 'rgba(45, 212, 191, 0.16)' : 'rgba(248, 113, 113, 0.16)',
                            color: pred.liftPct >= 0 ? '#2dd4bf' : 'var(--md-sys-color-error)',
                          }}
                        >
                          {pred.liftPct >= 0 ? '+' : ''}
                          {t('ui.stats.drivers.liftPct', { pct: Math.round(pred.liftPct) })}
                        </span>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap', fontSize: 11.5 }}>
                        <span style={{ color: 'var(--md-sys-color-on-surface-variant)' }}>
                          {t('ui.stats.drivers.reboundPrefix')} <b>{Math.round(pred.reboundRate * 100)}%</b> ({pred.rebounds}/{pred.occurrences})
                        </span>
                        <span
                          style={{
                            padding: '1px 7px',
                            borderRadius: 999,
                            background: rel.bg,
                            color: rel.color,
                            fontSize: 10.5,
                            fontWeight: 700,
                          }}
                        >
                          {rel.label}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Habit × Habit & Biometric Correlation Matrix */}
          <div className="m3-card">
            <div className="m3-section-header">
              <div>
                <h3 className="m3-section-title">
                  <span className="material-symbols-rounded" style={{ color: 'var(--md-sys-color-primary)', fontSize: 20 }}>
                    grid_4x4
                  </span>
                  {t('ui.stats.drivers.matrixTitle')}
                </h3>
                <p className="m3-section-subtitle">
                  {t('ui.stats.drivers.matrixSubtitle')}
                </p>
              </div>
            </div>

            {corrMatrix.labels.length < 2 ? (
              <div className="m3-surface-inset" style={{ textAlign: 'center', fontSize: 13, color: 'var(--md-sys-color-on-surface-variant)' }}>
                {t('ui.stats.drivers.matrixEmpty')}
              </div>
            ) : (
              <EChartBox
                option={corrMatrixOption}
                height={Math.max(260, corrMatrix.labels.length * 44 + 80)}
                exportName={`correlation-matrix-${timeRange}`}
                ariaLabel={t('ui.stats.drivers.matrixAria')}
              />
            )}
          </div>
        </>
      )}

      {/* ================= SUB-TAB 4: HABITS & BIOMETRICS ================= */}
      {activeSubTab === 'habits' && (
        <>
          {/* Section A: Counter & Duration Habits */}
          <div className="m3-card" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div className="m3-section-header" style={{ marginBottom: 0 }}>
              <div>
                <h3 className="m3-section-title">
                  <span className="material-symbols-rounded" style={{ color: 'var(--md-sys-color-primary)', fontSize: 20 }}>
                    checklist
                  </span>
                  {t('ui.stats.habits.title')}
                </h3>
                <p className="m3-section-subtitle">
                  {t('ui.stats.habits.subtitle')}
                </p>
              </div>

              {habitAnalytics.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {habitAnalytics.map((h) => (
                    <button
                      key={h.id}
                      type="button"
                      className={`m3-chip ${activeHabit?.id === h.id ? 'selected' : ''}`}
                      onClick={() => setSelectedHabitId(h.id)}
                    >
                      {getLocalizedCategoryName(h.name, t)}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {!activeHabit ? (
              <div className="m3-surface-inset" style={{ textAlign: 'center', fontSize: 13, color: 'var(--md-sys-color-on-surface-variant)' }}>
                {t('ui.stats.habits.empty')}
              </div>
            ) : (
              <>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
                    gap: 10,
                  }}
                >
                  <div className="m3-stat-tile">
                    <span className="m3-stat-tile-label">{t('ui.stats.habits.totalVolume')}</span>
                    <div className="m3-stat-tile-value" style={{ fontSize: 21 }}>
                      {formatHabitValue(activeHabit.totalValue, activeHabit.type, activeHabit.unit)}
                    </div>
                    <span style={{ fontSize: 11.5, color: 'var(--md-sys-color-outline)' }}>
                      {t('ui.stats.habits.avgPerActiveDay', {
                        val: formatHabitValue(activeHabit.avgWhenActive, activeHabit.type, activeHabit.unit),
                      })}
                    </span>
                  </div>

                  <div className="m3-stat-tile">
                    <span className="m3-stat-tile-label">{t('ui.stats.habits.completionRate')}</span>
                    <div className="m3-stat-tile-value" style={{ fontSize: 21 }}>
                      {Math.round(activeHabit.completionPct)}%
                    </div>
                    <span style={{ fontSize: 11.5, color: 'var(--md-sys-color-outline)' }}>
                      {t('ui.stats.habits.activeDaysCount', { count: activeHabit.activeDays })}
                    </span>
                  </div>

                  <div className="m3-stat-tile">
                    <span className="m3-stat-tile-label">{t('ui.stats.habits.habitStreak')}</span>
                    <div className="m3-stat-tile-value" style={{ fontSize: 21 }}>
                      {activeHabit.currentStreak}{t('ui.stats.kpi.dayShort')}
                    </div>
                    <span style={{ fontSize: 11.5, color: 'var(--md-sys-color-outline)' }}>
                      {t('ui.stats.habits.bestStreak', { count: activeHabit.bestStreak })}
                    </span>
                  </div>

                  <div className="m3-stat-tile">
                    <span className="m3-stat-tile-label">{t('ui.stats.habits.moodCorrelation')}</span>
                    <div className="m3-stat-tile-value" style={{ fontSize: 21 }}>
                      {activeHabit.moodDelta !== null
                        ? formatDeltaBadge(activeHabit.moodDelta)
                        : '—'}
                    </div>
                    <span style={{ fontSize: 11.5, color: 'var(--md-sys-color-outline)' }}>
                      {activeHabit.pearsonR !== null
                        ? `r = ${activeHabit.pearsonR >= 0 ? '+' : ''}${activeHabit.pearsonR.toFixed(2)} (${formatPValue(activeHabit.pValue)})`
                        : t('ui.stats.habits.logMoreForR')}
                    </span>
                    <span
                      style={{
                        alignSelf: 'flex-start',
                        marginTop: 2,
                        padding: '1px 7px',
                        borderRadius: 999,
                        background: reliabilityBadgeMeta(activeHabit.reliability, t).bg,
                        color: reliabilityBadgeMeta(activeHabit.reliability, t).color,
                        fontSize: 10.5,
                        fontWeight: 700,
                      }}
                    >
                      {reliabilityBadgeMeta(activeHabit.reliability, t).label}
                    </span>
                  </div>

                  {activeHabit.goalCompletionPct !== null && activeHabit.goalValue !== null && (
                    <div className="m3-stat-tile">
                      <span className="m3-stat-tile-label">{t('ui.stats.habits.goalCompletion')}</span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 2 }}>
                        <svg width="42" height="42" viewBox="0 0 42 42" aria-hidden="true">
                          <circle
                            cx="21"
                            cy="21"
                            r="16"
                            fill="none"
                            stroke="var(--md-sys-color-surface-container-highest)"
                            strokeWidth="5"
                          />
                          <circle
                            cx="21"
                            cy="21"
                            r="16"
                            fill="none"
                            stroke={activeHabit.goalCompletionPct >= 75 ? '#66bb6a' : 'var(--md-sys-color-primary)'}
                            strokeWidth="5"
                            strokeLinecap="round"
                            strokeDasharray={`${(activeHabit.goalCompletionPct / 100) * 100.53} 100.53`}
                            transform="rotate(-90 21 21)"
                          />
                        </svg>
                        <div>
                          <div className="m3-stat-tile-value" style={{ fontSize: 20 }}>
                            {activeHabit.goalCompletionPct}%
                          </div>
                          <span style={{ fontSize: 11, color: 'var(--md-sys-color-outline)' }}>
                            {t('ui.stats.habits.daysMetGoal', { count: activeHabit.goalMetDays })}
                          </span>
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                <div className="two-col-grid">
                  <div className="m3-surface-inset">
                    <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 8 }}>
                      {t('ui.stats.habits.dailyVsMood', { name: getLocalizedCategoryName(activeHabit.name, t) })}
                    </div>
                    <EChartBox
                      option={habitTimelineOption}
                      height={250}
                      exportName={`habit-${activeHabit.name.toLowerCase().replace(/\s+/g, '-')}-trend`}
                      onPointClick={handleChartPointClick}
                      ariaLabel={t('ui.stats.habits.dailyVsMoodAria')}
                      resetKey={`${timeRange}-${activeHabit.id}`}
                    />
                  </div>

                  <div className="m3-surface-inset">
                    <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 8 }}>
                      {t('ui.stats.habits.dosageTitle')}
                    </div>
                    <EChartBox
                      option={habitDosageOption}
                      height={250}
                      exportName={`habit-${activeHabit.name.toLowerCase().replace(/\s+/g, '-')}-dosage`}
                      ariaLabel={t('ui.stats.habits.dosageAria')}
                    />
                  </div>
                </div>
              </>
            )}
          </div>

          {/* Section B: Biometrics × Mood */}
          <div className="m3-card" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div className="m3-section-header" style={{ marginBottom: 0 }}>
              <div>
                <h3 className="m3-section-title">
                  <span className="material-symbols-rounded" style={{ color: '#ef5350', fontSize: 20 }}>
                    ecg_heart
                  </span>
                  {t('ui.stats.biometrics.title')}
                </h3>
                <p className="m3-section-subtitle">
                  {t('ui.stats.biometrics.subtitle')}
                </p>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                {biometricStats.overlapDays > 0 && (
                  <span className="m3-status-pill" style={{ background: 'rgba(102, 187, 106, 0.14)', color: '#66bb6a' }}>
                    {t('ui.stats.biometrics.matchedDays', { count: biometricStats.overlapDays })}
                  </span>
                )}
                <button
                  type="button"
                  className="m3-btn-outlined"
                  onClick={handleRefreshBiometrics}
                  disabled={hrLoading}
                  style={{ padding: '5px 10px', fontSize: 12 }}
                  title={t('ui.stats.biometrics.refreshTitle')}
                >
                  <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
                    refresh
                  </span>
                  {hrLoading ? t('ui.stats.biometrics.refreshing') : t('ui.stats.biometrics.refresh')}
                </button>
              </div>
            </div>

            {hrError && (
              <div className="m3-banner m3-banner-error">
                <span className="material-symbols-rounded" style={{ fontSize: 17 }}>error</span>
                <span>{hrError}</span>
              </div>
            )}

            {biometricStats.daysWithHr === 0 ? (
              <div className="m3-surface-inset" style={{ textAlign: 'center', fontSize: 13, color: 'var(--md-sys-color-on-surface-variant)' }}>
                {hrLoading
                  ? t('ui.stats.biometrics.loadingHistory')
                  : t('ui.stats.biometrics.emptyHistory')}
              </div>
            ) : (
              <>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
                    gap: 10,
                  }}
                >
                  <div className="m3-stat-tile">
                    <span className="m3-stat-tile-label">{t('ui.stats.biometrics.avgResting')}</span>
                    <div className="m3-stat-tile-value" style={{ fontSize: 21 }}>
                      {Math.round(biometricStats.avgRestingBpm)}
                      <span className="m3-stat-tile-unit">bpm</span>
                    </div>
                  </div>
                  <div className="m3-stat-tile">
                    <span className="m3-stat-tile-label">{t('ui.stats.biometrics.avgDailyBpm')}</span>
                    <div className="m3-stat-tile-value" style={{ fontSize: 21 }}>
                      {Math.round(biometricStats.avgDailyBpm)}
                      <span className="m3-stat-tile-unit">bpm</span>
                    </div>
                  </div>
                  <div className="m3-stat-tile">
                    <span className="m3-stat-tile-label">{t('ui.stats.biometrics.peakRecorded')}</span>
                    <div className="m3-stat-tile-value" style={{ fontSize: 21 }}>
                      {biometricStats.peakBpm}
                      <span className="m3-stat-tile-unit">bpm</span>
                    </div>
                  </div>
                  <div className="m3-stat-tile">
                    <span className="m3-stat-tile-label">{t('ui.stats.biometrics.cardioPeakTime')}</span>
                    <div className="m3-stat-tile-value" style={{ fontSize: 21 }}>
                      {Math.round(
                        biometricStats.totalZoneMinutes.cardio +
                          biometricStats.totalZoneMinutes.peak,
                      )}
                      <span className="m3-stat-tile-unit">min</span>
                    </div>
                  </div>
                </div>

                <div className="m3-surface-inset">
                  <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 8 }}>
                    {t('ui.stats.biometrics.profileTitle')}
                  </div>
                  <EChartBox
                    option={biometricTimelineOption}
                    height={270}
                    exportName={`biometrics-mood-timeline-${timeRange}`}
                    onPointClick={handleChartPointClick}
                    ariaLabel={t('ui.stats.biometrics.profileAria')}
                    resetKey={timeRange}
                  />
                </div>

                <div className="two-col-grid">
                  <div className="m3-surface-inset">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span style={{ fontWeight: 700, fontSize: 13.5 }}>{t('ui.stats.biometrics.bpmVsMoodTitle')}</span>
                        {bpmScatterData.regression && (
                          <span
                            className="m3-status-pill"
                            style={{
                              background: reliabilityBadgeMeta(bpmScatterData.regression.reliability, t).bg,
                              color: reliabilityBadgeMeta(bpmScatterData.regression.reliability, t).color,
                            }}
                            title={reliabilityBadgeMeta(bpmScatterData.regression.reliability, t).label}
                          >
                            r = {bpmScatterData.regression.r >= 0 ? '+' : ''}
                            {bpmScatterData.regression.r.toFixed(2)} · {formatPValue(bpmScatterData.regression.pValue)}
                          </span>
                        )}
                      </div>
                      <div className="segmented-group">
                        <button
                          type="button"
                          className={`segmented-btn ${bpmMetric === 'resting' ? 'active' : ''}`}
                          style={{ padding: '3px 9px', fontSize: 11 }}
                          onClick={() => setBpmMetric('resting')}
                        >
                          {t('ui.stats.biometrics.restingBtn')}
                        </button>
                        <button
                          type="button"
                          className={`segmented-btn ${bpmMetric === 'avg' ? 'active' : ''}`}
                          style={{ padding: '3px 9px', fontSize: 11 }}
                          onClick={() => setBpmMetric('avg')}
                        >
                          {t('ui.stats.biometrics.averageBtn')}
                        </button>
                      </div>
                    </div>

                    {bpmScatterData.points.length < 2 ? (
                      <div style={{ padding: 24, textAlign: 'center', fontSize: 12.5, color: 'var(--md-sys-color-on-surface-variant)' }}>
                        {t('ui.stats.biometrics.bpmScatterEmpty')}
                      </div>
                    ) : (
                      <EChartBox
                        option={bpmScatterOption}
                        height={240}
                        exportName={`bpm-vs-mood-scatter-${bpmMetric}`}
                        onPointClick={handleChartPointClick}
                        ariaLabel={t('ui.stats.biometrics.bpmScatterAria')}
                      />
                    )}
                  </div>

                  <div className="m3-surface-inset">
                    <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 8 }}>
                      {t('ui.stats.biometrics.zonesTitle')}
                    </div>
                    <EChartBox
                      option={hrZonesOption}
                      height={240}
                      exportName={`hr-zones-${timeRange}`}
                      ariaLabel={t('ui.stats.biometrics.zonesAria')}
                    />
                  </div>
                </div>
              </>
            )}
          </div>

          {/* Section C: HRV (RMSSD), Sleep Duration & Steps × Mood */}
          <div className="m3-card" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div className="m3-section-header" style={{ marginBottom: 0 }}>
              <div>
                <h3 className="m3-section-title">
                  <span className="material-symbols-rounded" style={{ color: '#2dd4bf', fontSize: 20 }}>
                    monitor_heart
                  </span>
                  {t('ui.stats.health.title')}
                </h3>
                <p className="m3-section-subtitle">
                  {t('ui.stats.health.subtitle')}
                </p>
              </div>
            </div>

            {healthInsights.hrvTimeline.length > 0 && (
              <div className="m3-surface-inset">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginBottom: 8 }}>
                  <span style={{ fontWeight: 700, fontSize: 13.5 }}>
                    {t('ui.stats.health.hrvOverlayTitle')}
                  </span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    {healthInsights.hrvVsMood.avgHrvMs !== null && (
                      <span className="m3-status-pill" style={{ background: 'rgba(45, 212, 191, 0.14)', color: '#2dd4bf' }}>
                        {t('ui.stats.series.avgShort')} {healthInsights.hrvVsMood.avgHrvMs.toFixed(1)} ms
                      </span>
                    )}
                    {healthInsights.hrvVsMood.regression && (
                      <span
                        className="m3-status-pill"
                        style={{
                          background: reliabilityBadgeMeta(healthInsights.hrvVsMood.regression.reliability, t).bg,
                          color: reliabilityBadgeMeta(healthInsights.hrvVsMood.regression.reliability, t).color,
                        }}
                      >
                        r = {healthInsights.hrvVsMood.regression.r >= 0 ? '+' : ''}
                        {healthInsights.hrvVsMood.regression.r.toFixed(2)} · {formatPValue(healthInsights.hrvVsMood.regression.pValue)}
                      </span>
                    )}
                  </div>
                </div>
                <EChartBox
                  option={hrvTimelineOption}
                  height={240}
                  exportName={`hrv-mood-trend-${timeRange}`}
                  onPointClick={handleChartPointClick}
                  ariaLabel={t('ui.stats.health.hrvOverlayAria')}
                  resetKey={timeRange}
                />
              </div>
            )}

            {healthInsights.hrvTimeline.length === 0 &&
            healthInsights.sleepVsMood.points.length === 0 &&
            healthInsights.stepsVsMood.points.length === 0 ? (
              <div className="m3-surface-inset" style={{ textAlign: 'center', fontSize: 13, color: 'var(--md-sys-color-on-surface-variant)' }}>
                {t('ui.stats.health.empty')}
              </div>
            ) : (
              <div className="two-col-grid">
                <div className="m3-surface-inset">
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                    <span style={{ fontWeight: 700, fontSize: 13.5 }}>{t('ui.stats.health.sleepVsMoodTitle')}</span>
                    {healthInsights.sleepVsMood.regression && (
                      <span
                        className="m3-status-pill"
                        style={{
                          background: reliabilityBadgeMeta(healthInsights.sleepVsMood.regression.reliability, t).bg,
                          color: reliabilityBadgeMeta(healthInsights.sleepVsMood.regression.reliability, t).color,
                        }}
                      >
                        r = {healthInsights.sleepVsMood.regression.r >= 0 ? '+' : ''}
                        {healthInsights.sleepVsMood.regression.r.toFixed(2)} · {formatPValue(healthInsights.sleepVsMood.regression.pValue)}
                      </span>
                    )}
                  </div>
                  {healthInsights.sleepVsMood.points.length < 2 ? (
                    <div style={{ padding: 24, textAlign: 'center', fontSize: 12.5, color: 'var(--md-sys-color-on-surface-variant)' }}>
                      {t('ui.stats.health.sleepEmpty')}
                    </div>
                  ) : (
                    <EChartBox
                      option={sleepScatterOption}
                      height={230}
                      exportName={`sleep-vs-mood-${timeRange}`}
                      onPointClick={handleChartPointClick}
                      ariaLabel={t('ui.stats.health.sleepAria')}
                    />
                  )}
                </div>

                <div className="m3-surface-inset">
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                    <span style={{ fontWeight: 700, fontSize: 13.5 }}>{t('ui.stats.health.stepsVsMoodTitle')}</span>
                    {healthInsights.stepsVsMood.regression && (
                      <span
                        className="m3-status-pill"
                        style={{
                          background: reliabilityBadgeMeta(healthInsights.stepsVsMood.regression.reliability, t).bg,
                          color: reliabilityBadgeMeta(healthInsights.stepsVsMood.regression.reliability, t).color,
                        }}
                      >
                        r = {healthInsights.stepsVsMood.regression.r >= 0 ? '+' : ''}
                        {healthInsights.stepsVsMood.regression.r.toFixed(2)} · {formatPValue(healthInsights.stepsVsMood.regression.pValue)}
                      </span>
                    )}
                  </div>
                  {healthInsights.stepsVsMood.points.length < 2 ? (
                    <div style={{ padding: 24, textAlign: 'center', fontSize: 12.5, color: 'var(--md-sys-color-on-surface-variant)' }}>
                      {t('ui.stats.health.stepsEmpty')}
                    </div>
                  ) : (
                    <EChartBox
                      option={stepsScatterOption}
                      height={230}
                      exportName={`steps-vs-mood-${timeRange}`}
                      onPointClick={handleChartPointClick}
                      ariaLabel={t('ui.stats.health.stepsAria')}
                    />
                  )}
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
};
