import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { EChartsCoreOption } from 'echarts/core';
import { DayEntry, MoodPalette, TagCategory, TagItem } from '../types/models';
import { getMoodColorHex, MOOD_LABELS } from '../theme/palettes';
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

function reliabilityBadgeMeta(reliability: StatisticalReliability): {
  label: string;
  color: string;
  bg: string;
} {
  if (reliability === 'strong') {
    return {
      label: 'Strong (p < 0.05)',
      color: '#2dd4bf',
      bg: 'rgba(45, 212, 191, 0.16)',
    };
  }
  if (reliability === 'low_sample') {
    return {
      label: 'Low Sample (n < 7)',
      color: 'var(--md-sys-color-outline)',
      bg: 'var(--md-sys-color-surface-container-high)',
    };
  }
  return {
    label: 'Moderate',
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
          setHrError(`Biometrics unavailable (HTTP ${res.status})`);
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
      return { kind: 'category', categoryId: catId, label: cat?.name || catId };
    }
    return { kind: 'all' };
  }, [filterValue, categories]);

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
            `<div><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${color};margin-right:6px"></span>Mood: <b>${pt.score}/5 (${escapeHtml(MOOD_LABELS[pt.score] || '')})</b></div>`,
          ];
          if (pt.ma7 !== null) lines.push(`<div>7-Day MA: <b>${pt.ma7.toFixed(2)}</b></div>`);
          if (pt.ma30 !== null) lines.push(`<div>30-Day MA: <b>${pt.ma30.toFixed(2)}</b></div>`);
          if (pt.intraCount >= 2) {
            lines.push(`<div>Intra-day range: <b>${pt.minIntra}–${pt.maxIntra}</b> (${pt.intraCount} logs)</div>`);
          }
          if (onSelectDate) {
            lines.push(`<div style="margin-top:4px;opacity:0.7;font-size:11px">Click point to inspect entry</div>`);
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
          name: 'Daily Mood',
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
                    formatter: `Avg ${overview.avgMood.toFixed(2)}`,
                    color: theme.textSecondary,
                    fontSize: 10.5,
                    position: 'insideEndTop',
                  },
                  data: [{ yAxis: Number(overview.avgMood.toFixed(2)) }],
                }
              : undefined,
        },
        {
          name: '7d MA',
          type: 'line',
          smooth: 0.4,
          symbol: 'none',
          connectNulls: true,
          data: timeline.map((p) => p.ma7),
          lineStyle: { width: 2.4, color: '#2dd4bf' },
        },
        {
          name: '30d MA',
          type: 'line',
          smooth: 0.4,
          symbol: 'none',
          connectNulls: true,
          data: timeline.map((p) => p.ma30),
          lineStyle: { width: 2, type: 'dashed', color: '#f59e0b' },
        },
      ],
    };
  }, [timeline, tooltipBase, moodHexColors, theme, overview.avgMood, overview.totalLogs, hasSelectDate]);

  // ---------------- CHART 2: MOOD DISTRIBUTION DONUT ----------------
  const distributionDonutOption: EChartsCoreOption = useMemo(() => {
    const data = [5, 4, 3, 2, 1].map((s) => ({
      name: MOOD_LABELS[s],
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
  }, [overview.distribution, moodHexColors, tooltipBase, theme.surface]);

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
            name: 'Weekday Avg Mood',
            type: 'radar',
            data: [
              {
                value: weekdayStats.map((w) => Number(w.avg.toFixed(2))),
                name: 'Average Mood',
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
          return `<b>${escapeHtml(w.label)}</b><br/>Avg Mood: <b>${w.count > 0 ? w.avg.toFixed(2) : '—'}</b> / 5<br/>Std Dev: <b>${w.count > 1 ? w.stdDev.toFixed(2) : '—'}</b><br/>Entries: <b>${w.count}</b>`;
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
  }, [weekdayChartMode, weekdayStats, tooltipBase, theme, moodHexColors]);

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
          return `<b>${escapeHtml(date)}</b><br/>Mood: <b>${score}/5 (${escapeHtml(MOOD_LABELS[score] || '')})</b>${onSelectDate ? '<br/><span style="opacity:0.7;font-size:11px">Click to inspect</span>' : ''}`;
        },
      },
      visualMap: {
        type: 'piecewise',
        orient: 'horizontal',
        left: 'center',
        bottom: 0,
        pieces: [
          { value: 1, label: MOOD_LABELS[1], color: moodHexColors[1] },
          { value: 2, label: MOOD_LABELS[2], color: moodHexColors[2] },
          { value: 3, label: MOOD_LABELS[3], color: moodHexColors[3] },
          { value: 4, label: MOOD_LABELS[4], color: moodHexColors[4] },
          { value: 5, label: MOOD_LABELS[5], color: moodHexColors[5] },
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
  }, [selectedYear, allSortedEntries, parsedFilter, tags, tooltipBase, moodHexColors, theme, hasSelectDate]);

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
          return `<b>${escapeHtml(pt.date)}</b><br/>Final Mood: <b>${pt.score}/5</b><br/>Intra-Day Range: <b>${pt.minIntra} – ${pt.maxIntra}</b><br/>Spread: <b>${pt.swing}</b> (${pt.intraCount} check-in${pt.intraCount > 1 ? 's' : ''})`;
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
          name: 'Floor',
          type: 'bar',
          stack: 'spread',
          silent: true,
          itemStyle: { color: 'transparent' },
          data: recent.map((p) => p.minIntra),
        },
        {
          name: 'Intra-Day Swing',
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
          name: 'Daily Score',
          type: 'line',
          smooth: 0.25,
          symbolSize: 6,
          lineStyle: { color: theme.primary, width: 2 },
          itemStyle: { color: theme.primary },
          data: recent.map((p) => ({ value: p.score, date: p.date })),
        },
      ],
    };
  }, [timeline, tooltipBase, theme]);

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
          return `<b>${escapeHtml(day?.label)} · ${escapeHtml(MOOD_LABELS[sIdx + 1])} (${sIdx + 1}/5)</b><br/>Days: <b>${cnt}</b> (${pct}% of ${escapeHtml(day?.label)}s)`;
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
        data: [1, 2, 3, 4, 5].map((s) => `${s} · ${MOOD_LABELS[s]}`),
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
  }, [weekdayStats, tooltipBase, theme]);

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
            `<b>${escapeHtml(d.name)}</b> <span style="opacity:0.7">(${escapeHtml(d.kind)})</span>`,
            `Same-Day: <b>${formatDeltaBadge(d.delta)}</b> (avg ${d.avg.toFixed(2)}, n=${d.count})`,
          ];
          if (d.pearsonR !== null) {
            lines.push(
              `Pearson r: <b>${d.pearsonR >= 0 ? '+' : ''}${d.pearsonR.toFixed(2)}</b> (${escapeHtml(formatPValue(d.pValue))})`,
            );
          }
          const relMeta = reliabilityBadgeMeta(d.reliability);
          lines.push(`Confidence: <b>${escapeHtml(relMeta.label)}</b>`);
          if (d.nextDayDelta !== null && d.nextDayAvg !== null) {
            lines.push(
              `Next-Day Carryover: <b>${formatDeltaBadge(d.nextDayDelta)}</b> (avg ${d.nextDayAvg.toFixed(2)}, n=${d.nextDayCount})`,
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
  }, [sortedDriversForMode, impactMode, tooltipBase, theme]);

  // ---------------- CHART 8: SAME-DAY VS NEXT-DAY SCATTER ----------------
  const lagScatterOption: EChartsCoreOption = useMemo(() => {
    const pts = driverImpacts.filter((d) => d.nextDayDelta !== null);
    return {
      tooltip: {
        ...tooltipBase,
        formatter: (raw: unknown) => {
          const d = (raw as { data?: { driver?: DriverImpact } })?.data?.driver;
          if (!d) return '';
          const relMeta = reliabilityBadgeMeta(d.reliability);
          return `<b>${escapeHtml(d.name)}</b> (n=${d.count}, ${escapeHtml(relMeta.label)})<br/>Same-Day Δ: <b>${formatDeltaBadge(d.delta)}</b><br/>Next-Day Δ: <b>${formatDeltaBadge(d.nextDayDelta)}</b>`;
        },
      },
      grid: { top: 24, left: 48, right: 24, bottom: 38 },
      xAxis: {
        name: 'Same-Day Δ',
        nameLocation: 'middle',
        nameGap: 24,
        nameTextStyle: { color: theme.textSecondary, fontSize: 11 },
        type: 'value',
        axisLabel: { color: theme.textSecondary, fontSize: 10.5 },
        splitLine: { lineStyle: { color: theme.outlineVariant, opacity: 0.35, type: 'dashed' } },
      },
      yAxis: {
        name: 'Next-Day Δ',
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
  }, [driverImpacts, tooltipBase, theme]);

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
            return `<b>${srcLabel}</b> → <b>${tgtLabel}</b><br/>Co-occurrences: <b>${p.data.value}</b>`;
          }
          const nodeLabel = escapeHtml(labelMap.get(p.name || '') || p.name);
          return `<b>${nodeLabel}</b><br/>Weight: <b>${p.value ?? 0}</b>`;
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
  }, [sankeyData, tooltipBase, theme]);

  // ---------------- CHART 10: HABIT VOLUME + MOOD OVERLAY ----------------
  const habitTimelineOption: EChartsCoreOption = useMemo(() => {
    if (!activeHabit) return {};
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
          return `<b>${escapeHtml(pt.date)}</b><br/>${escapeHtml(activeHabit.name)}: <b>${escapeHtml(formatHabitValue(pt.value, activeHabit.type, activeHabit.unit))}</b><br/>Mood: <b>${pt.mood}/5</b>`;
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
          name: activeHabit.name,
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
                    formatter: `Goal ${formatHabitValue(
                      activeHabit.goalPeriod === 'weekly'
                        ? Number((activeHabit.goalValue / 7).toFixed(1))
                        : activeHabit.goalValue,
                      activeHabit.type,
                      activeHabit.unit,
                    )}${activeHabit.goalPeriod === 'weekly' ? '/d eq' : ''}`,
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
          name: 'Mood',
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
  }, [activeHabit, tooltipBase, theme]);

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
          return `<b>${escapeHtml(b.label)}</b><br/>Avg Mood: <b>${b.avgMood.toFixed(2)}</b> / 5<br/>Days: <b>${b.count}</b>`;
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
  }, [activeHabit, tooltipBase, theme, moodHexColors]);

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
            `<b>${escapeHtml(d.date)}</b> (${d.sampleCount} samples)`,
            `Resting (p10): <b>${d.restingBpm} bpm</b>`,
            `Avg: <b>${d.avgBpm.toFixed(1)} bpm</b> · Peak: <b>${d.maxBpm} bpm</b>`,
          ];
          if (d.mood !== null) {
            lines.push(`Mood: <b>${d.mood}/5 (${escapeHtml(MOOD_LABELS[d.mood] || '')})</b>`);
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
          name: 'Mood',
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
          name: 'Max BPM',
          type: 'line',
          smooth: 0.3,
          symbol: 'none',
          lineStyle: { color: '#ef5350', width: 1.5, type: 'dashed' },
          data: days.map((d) => d.maxBpm),
        },
        {
          name: 'Avg BPM',
          type: 'line',
          smooth: 0.3,
          symbolSize: 5,
          lineStyle: { color: '#ffa726', width: 2.2 },
          itemStyle: { color: '#ffa726' },
          data: days.map((d) => ({ value: d.avgBpm, date: d.date })),
        },
        {
          name: 'Resting BPM',
          type: 'line',
          smooth: 0.3,
          symbolSize: 5,
          lineStyle: { color: '#66bb6a', width: 2.2 },
          itemStyle: { color: '#66bb6a' },
          data: days.map((d) => ({ value: d.restingBpm, date: d.date })),
        },
        {
          name: 'Mood',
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
  }, [biometricStats.dailyJoined, tooltipBase, theme, moodHexColors]);

  // ---------------- CHART 13: BPM VS MOOD SCATTER + TRENDLINE ----------------
  const bpmScatterData =
    bpmMetric === 'resting' ? biometricStats.restingVsMood : biometricStats.avgVsMood;

  const bpmScatterOption: EChartsCoreOption = useMemo(() => {
    const label = bpmMetric === 'resting' ? 'Resting BPM' : 'Avg BPM';
    return {
      tooltip: {
        ...tooltipBase,
        formatter: (raw: unknown) => {
          const rec = (raw as { data?: { date?: string; value?: [number, number] } })?.data;
          if (!rec?.value) return '';
          return `<b>${escapeHtml(rec.date || '')}</b><br/>${escapeHtml(label)}: <b>${rec.value[0]} bpm</b><br/>Mood: <b>${rec.value[1]}/5</b>`;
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
        name: 'Mood',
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
          name: 'Days',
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
                name: 'Trend',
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
  }, [bpmMetric, bpmScatterData, tooltipBase, theme, moodHexColors]);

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
          name: 'Resting (<95)',
          type: 'bar',
          stack: 'zones',
          itemStyle: { color: '#66bb6a' },
          data: days.map((d) => d.zoneRestingMin),
        },
        {
          name: 'Light (95–119)',
          type: 'bar',
          stack: 'zones',
          itemStyle: { color: '#9ccc65' },
          data: days.map((d) => d.zoneLightMin),
        },
        {
          name: 'Cardio (120–144)',
          type: 'bar',
          stack: 'zones',
          itemStyle: { color: '#ffa726' },
          data: days.map((d) => d.zoneCardioMin),
        },
        {
          name: 'Peak (145+)',
          type: 'bar',
          stack: 'zones',
          itemStyle: { color: '#ef5350', borderRadius: [4, 4, 0, 0] },
          data: days.map((d) => d.zonePeakMin),
        },
      ],
    };
  }, [biometricStats.dailyJoined, tooltipBase, theme]);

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
          return `<b>${escapeHtml(b.label)}</b> (${escapeHtml(b.rangeLabel)})<br/>Avg Mood: <b>${b.avgMood !== null ? b.avgMood.toFixed(2) : '—'}</b> / 5<br/>Check-ins: <b>${b.count}</b>`;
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
  }, [timeOfDayCurve.buckets, tooltipBase, theme, moodHexColors]);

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
          const relMeta = reliabilityBadgeMeta(c.reliability);
          const rStr = c.r !== null ? `${c.r >= 0 ? '+' : ''}${c.r.toFixed(2)}` : '—';
          return `<b>${rowName} × ${colName}</b><br/>Pearson r: <b>${rStr}</b> (${escapeHtml(formatPValue(c.pValue))})<br/>Matched days: <b>${c.n}</b> · ${escapeHtml(relMeta.label)}`;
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
  }, [corrMatrix, tooltipBase, theme]);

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
            lines.push(`Mood: <b>${pt.mood}/5 (${escapeHtml(MOOD_LABELS[pt.mood] || '')})</b>`);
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
          name: 'Mood',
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
          name: 'Mood',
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
  }, [healthInsights.hrvTimeline, tooltipBase, theme, moodHexColors]);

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
        return `<b>${escapeHtml(rec.date || '')}</b><br/>${escapeHtml(metricName)}: <b>${rec.value[0]} ${escapeHtml(unitLabel)}</b><br/>Mood: <b>${rec.value[1]}/5</b>`;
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
      name: 'Mood',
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
        name: 'Days',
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
              name: 'Trend',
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
    () => buildHealthScatterOption('Sleep', 'h', healthInsights.sleepVsMood),
    [healthInsights.sleepVsMood, tooltipBase, theme, moodHexColors],
  );

  const stepsScatterOption = useMemo(
    () => buildHealthScatterOption('Steps', 'steps', healthInsights.stepsVsMood),
    [healthInsights.stepsVsMood, tooltipBase, theme, moodHexColors],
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
                Statistics &amp; Insights
              </h2>
              <span
                className="m3-status-pill"
                style={{
                  background: 'var(--md-sys-color-surface-container)',
                  color: 'var(--md-sys-color-on-surface-variant)',
                }}
              >
                {overview.totalLogs} logged day{overview.totalLogs === 1 ? '' : 's'}
              </span>
              {parsedFilter.kind !== 'all' && (
                <button
                  type="button"
                  className="m3-chip selected"
                  style={{ padding: '3px 10px', fontSize: 11.5 }}
                  onClick={() => setFilterValue('all')}
                  title="Clear active filter"
                >
                  Filter:{' '}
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
              Rolling trends, mood drivers, next-day carryover, habit dosage, and biometric correlations.
            </p>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
            {/* Date Range Segmented Bar */}
            <div className="segmented-group" role="group" aria-label="Time range">
              {(['30d', '90d', '1y', 'all'] as const).map((r) => (
                <button
                  key={r}
                  type="button"
                  className={`segmented-btn ${timeRange === r ? 'active' : ''}`}
                  onClick={() => setTimeRange(r)}
                >
                  {r.toUpperCase()}
                </button>
              ))}
            </div>

            {/* Category / Tag / Emotion Filter */}
            <select
              aria-label="Filter statistics by category, tag, or emotion"
              value={filterValue}
              onChange={(e) => setFilterValue(e.target.value)}
              className="m3-select"
              style={{ width: 'auto', minWidth: 164, padding: '7px 10px', fontSize: 12.5 }}
            >
              <option value="all">All Entries</option>
              {filterOptions.categories.length > 0 && (
                <optgroup label="Categories">
                  {filterOptions.categories.map((c) => (
                    <option key={c.id} value={`cat::${c.id}`}>
                      {c.name}
                    </option>
                  ))}
                </optgroup>
              )}
              {filterOptions.tags.length > 0 && (
                <optgroup label="Activities & Tags">
                  {filterOptions.tags.map((t) => (
                    <option key={t} value={`tag::${t}`}>
                      {t}
                    </option>
                  ))}
                </optgroup>
              )}
              {filterOptions.emotions.length > 0 && (
                <optgroup label="Emotions">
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
              title="Export filtered daily analytics as CSV"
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
              title="Export filtered analytics summary as JSON"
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
          <div className="segmented-group" role="tablist" aria-label="Statistics sections">
            {(
              [
                { id: 'overview', label: 'Overview', icon: 'dashboard' },
                { id: 'trends', label: 'Trends & Calendar', icon: 'calendar_view_month' },
                { id: 'drivers', label: 'Drivers & Correlations', icon: 'hub' },
                { id: 'habits', label: 'Habits & Biometrics', icon: 'ecg_heart' },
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
            Tip: Click any dated chart point or heatmap cell to inspect that day.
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
                    {recapDigest.period === 'weekly' ? 'Weekly' : 'Monthly'} Recap Digest
                  </h3>
                  <span
                    className="m3-status-pill"
                    style={{
                      background: 'var(--md-sys-color-surface-container)',
                      color: 'var(--md-sys-color-on-surface-variant)',
                    }}
                  >
                    100% On-Device · Zero-Knowledge
                  </span>
                </div>
                <div className="segmented-group" role="group" aria-label="Recap digest period">
                  <button
                    type="button"
                    className={`segmented-btn ${digestPeriod === 'weekly' ? 'active' : ''}`}
                    style={{ padding: '4px 10px', fontSize: 11.5 }}
                    onClick={() => setDigestPeriod('weekly')}
                  >
                    Weekly
                  </button>
                  <button
                    type="button"
                    className={`segmented-btn ${digestPeriod === 'monthly' ? 'active' : ''}`}
                    style={{ padding: '4px 10px', fontSize: 11.5 }}
                    onClick={() => setDigestPeriod('monthly')}
                  >
                    Monthly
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
                Average Mood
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
                  ? `${formatDeltaBadge(overview.moodDelta)} vs prior ${timeRange}`
                  : 'All-time baseline'}
              </span>
            </div>

            <div className="m3-stat-tile">
              <span className="m3-stat-tile-label">
                <span className="material-symbols-rounded" style={{ fontSize: 15, color: '#ffa726' }}>
                  local_fire_department
                </span>
                Current Streak
              </span>
              <div className="m3-stat-tile-value">
                {overview.currentStreak}
                <span className="m3-stat-tile-unit">days</span>
              </div>
              <span style={{ fontSize: 11.5, color: 'var(--md-sys-color-outline)' }}>
                Best streak: {overview.bestStreak}d
              </span>
            </div>

            <div className="m3-stat-tile">
              <span className="m3-stat-tile-label">
                <span className="material-symbols-rounded" style={{ fontSize: 15, color: '#66bb6a' }}>
                  event_available
                </span>
                Consistency
              </span>
              <div className="m3-stat-tile-value">
                {Math.round(overview.consistencyPct)}
                <span className="m3-stat-tile-unit">%</span>
              </div>
              <span style={{ fontSize: 11.5, color: 'var(--md-sys-color-outline)' }}>
                {overview.totalLogs} of {rangeSlice.spanDays} days
              </span>
            </div>

            <div className="m3-stat-tile">
              <span className="m3-stat-tile-label">
                <span className="material-symbols-rounded" style={{ fontSize: 15, color: '#e5bad8' }}>
                  show_chart
                </span>
                Mood Volatility
              </span>
              <div className="m3-stat-tile-value">
                {overview.totalLogs > 1 ? overview.moodStdDev.toFixed(2) : '—'}
                <span className="m3-stat-tile-unit">σ</span>
              </div>
              <span style={{ fontSize: 11.5, color: 'var(--md-sys-color-outline)' }}>
                {overview.avgIntraDaySwing !== null
                  ? `Intra-day spread: ${overview.avgIntraDaySwing.toFixed(1)}`
                  : 'Lower = steadier'}
              </span>
            </div>

            <div className="m3-stat-tile">
              <span className="m3-stat-tile-label">
                <span className="material-symbols-rounded" style={{ fontSize: 15, color: '#ef5350' }}>
                  favorite
                </span>
                Avg Daily HR
              </span>
              <div className="m3-stat-tile-value">
                {biometricStats.daysWithHr > 0 ? Math.round(biometricStats.avgDailyBpm) : '—'}
                <span className="m3-stat-tile-unit">bpm</span>
              </div>
              <span style={{ fontSize: 11.5, color: 'var(--md-sys-color-outline)' }}>
                {biometricStats.daysWithHr > 0
                  ? `Resting: ${Math.round(biometricStats.avgRestingBpm)} bpm`
                  : hrLoading
                    ? 'Loading biometrics...'
                    : 'No HR samples'}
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
                  Mood Trajectory &amp; Moving Averages
                </h3>
                <p className="m3-section-subtitle">
                  Daily mood scores overlaid with 7-day and 30-day rolling averages. Drag or scroll to zoom.
                </p>
              </div>
            </div>

            {timeline.length < 2 ? (
              <div className="m3-surface-inset" style={{ textAlign: 'center', fontSize: 13, color: 'var(--md-sys-color-on-surface-variant)' }}>
                Log at least 2 days in this window to unlock the Mood Trajectory chart.
              </div>
            ) : (
              <EChartBox
                option={timelineOption}
                height={295}
                exportName={`mood-trajectory-${timeRange}`}
                onPointClick={handleChartPointClick}
                ariaLabel="Mood trajectory and moving averages chart"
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
                    Mood Distribution
                  </h3>
                  <p className="m3-section-subtitle">Breakdown across all 5 mood levels</p>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(130px, 160px) 1fr', gap: 16, alignItems: 'center' }}>
                <EChartBox
                  option={distributionDonutOption}
                  height={180}
                  exportName={`mood-distribution-${timeRange}`}
                  ariaLabel="Mood distribution donut chart"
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
                            <span>{MOOD_LABELS[s]}</span>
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
                    Weekday Profile
                  </h3>
                  <p className="m3-section-subtitle">Average mood rhythm across Monday–Sunday</p>
                </div>
                <div className="segmented-group">
                  <button
                    type="button"
                    className={`segmented-btn ${weekdayChartMode === 'bar' ? 'active' : ''}`}
                    style={{ padding: '4px 10px', fontSize: 11.5 }}
                    onClick={() => setWeekdayChartMode('bar')}
                  >
                    Bars
                  </button>
                  <button
                    type="button"
                    className={`segmented-btn ${weekdayChartMode === 'radar' ? 'active' : ''}`}
                    style={{ padding: '4px 10px', fontSize: 11.5 }}
                    onClick={() => setWeekdayChartMode('radar')}
                  >
                    Radar
                  </button>
                </div>
              </div>

              <EChartBox
                option={weekdayOption}
                height={215}
                exportName={`weekday-profile-${weekdayChartMode}`}
                ariaLabel="Weekday mood profile chart"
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
                  Annual Mood Heatmap
                </h3>
                <p className="m3-section-subtitle">
                  Every logged day colored by your active mood palette. Click any tile to jump to that entry.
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
              ariaLabel="Annual calendar mood heatmap"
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
                    Intra-Day Mood Spread
                  </h3>
                  <p className="m3-section-subtitle">
                    {overview.multiScoreDays > 0
                      ? `Min–max intra-day swings across ${overview.multiScoreDays} multi-check-in day${overview.multiScoreDays === 1 ? '' : 's'} (avg spread ${overview.avgIntraDaySwing?.toFixed(2)}).`
                      : 'Add multiple mood check-ins on a day to visualize intra-day swings alongside daily trend.'}
                  </p>
                </div>
              </div>

              {timeline.length < 2 ? (
                <div className="m3-surface-inset" style={{ textAlign: 'center', fontSize: 13, color: 'var(--md-sys-color-on-surface-variant)' }}>
                  Need at least 2 logged days to chart intra-day spread.
                </div>
              ) : (
                <EChartBox
                  option={volatilityOption}
                  height={250}
                  exportName={`intraday-volatility-${timeRange}`}
                  onPointClick={handleChartPointClick}
                  ariaLabel="Intra-day mood spread chart"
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
                    Weekday × Mood Matrix
                  </h3>
                  <p className="m3-section-subtitle">
                    Frequency of each mood score (1–5) by day of the week.
                  </p>
                </div>
              </div>

              <EChartBox
                option={weekdayMatrixOption}
                height={250}
                exportName={`weekday-mood-matrix-${timeRange}`}
                ariaLabel="Weekday by mood score frequency heatmap"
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
                  Time-of-Day Mood Curve
                </h3>
                <p className="m3-section-subtitle">
                  Average mood across Morning, Afternoon, Evening, and Night from timestamped check-ins
                  {timeOfDayCurve.totalTimestamped > 0
                    ? ` (${timeOfDayCurve.totalTimestamped} timestamped check-ins).`
                    : '.'}
                </p>
              </div>
            </div>

            {timeOfDayCurve.totalTimestamped === 0 ? (
              <div className="m3-surface-inset" style={{ textAlign: 'center', fontSize: 13, color: 'var(--md-sys-color-on-surface-variant)' }}>
                Log timestamped mood check-ins to unlock your circadian Morning–Night mood curve.
              </div>
            ) : (
              <EChartBox
                option={timeOfDayOption}
                height={240}
                exportName={`time-of-day-mood-${timeRange}`}
                ariaLabel="Time-of-day mood curve chart"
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
              <div className="segmented-group" role="group" aria-label="Impact timing mode">
                <button
                  type="button"
                  className={`segmented-btn ${impactMode === 'same_day' ? 'active' : ''}`}
                  style={{ padding: '5px 11px', fontSize: 12 }}
                  onClick={() => setImpactMode('same_day')}
                >
                  Same-Day Impact
                </button>
                <button
                  type="button"
                  className={`segmented-btn ${impactMode === 'next_day' ? 'active' : ''}`}
                  style={{ padding: '5px 11px', fontSize: 12 }}
                  onClick={() => setImpactMode('next_day')}
                >
                  Next-Day Carryover (Lag-1)
                </button>
              </div>

              <div className="segmented-group" role="group" aria-label="Driver scope">
                {(
                  [
                    { id: 'all', label: 'All' },
                    { id: 'tags', label: 'Activities' },
                    { id: 'emotions', label: 'Emotions' },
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
                Min samples:
              </span>
              <div className="segmented-group" role="group" aria-label="Minimum samples">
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
                      ? 'Mood Boosters & Drainers'
                      : 'Next-Day Carryover Impact'}
                  </h3>
                  <p className="m3-section-subtitle">
                    Delta from baseline ({overview.avgMood.toFixed(2)}) for tags &amp; emotions with n ≥ {minSamples}. Low-sample (n &lt; 7) bars are visually muted.
                  </p>
                </div>
              </div>

              {sortedDriversForMode.length === 0 ? (
                <div className="m3-surface-inset" style={{ textAlign: 'center', fontSize: 13, color: 'var(--md-sys-color-on-surface-variant)' }}>
                  No tags or emotions meet n ≥ {minSamples} in this range. Lower the sample threshold or log more days.
                </div>
              ) : (
                <EChartBox
                  option={driverBarOption}
                  height={320}
                  exportName={`mood-drivers-${impactMode}`}
                  ariaLabel="Diverging mood impact bar chart"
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
                    Same-Day vs. Next-Day Matrix
                  </h3>
                  <p className="m3-section-subtitle">
                    Top-right boosts both today &amp; tomorrow; bottom-right feels good today but dips tomorrow.
                  </p>
                </div>
              </div>

              {driverImpacts.filter((d) => d.nextDayDelta !== null).length === 0 ? (
                <div className="m3-surface-inset" style={{ textAlign: 'center', fontSize: 13, color: 'var(--md-sys-color-on-surface-variant)' }}>
                  Log consecutive days with tags or emotions to calculate next-day carryover.
                </div>
              ) : (
                <EChartBox
                  option={lagScatterOption}
                  height={320}
                  exportName={`lag1-carryover-matrix-${timeRange}`}
                  ariaLabel="Same-day versus next-day carryover scatter plot"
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
                  Activity → Emotion → Mood Flow
                </h3>
                <p className="m3-section-subtitle">
                  Traces how your most frequent activities connect to emotions and final mood levels.
                </p>
              </div>
            </div>

            {sankeyData.links.length === 0 ? (
              <div className="m3-surface-inset" style={{ textAlign: 'center', fontSize: 13, color: 'var(--md-sys-color-on-surface-variant)' }}>
                Log entries containing both activity tags and emotions to generate the Sankey flow diagram.
              </div>
            ) : (
              <EChartBox
                option={sankeyOption}
                height={320}
                exportName={`activity-emotion-mood-sankey-${timeRange}`}
                ariaLabel="Activity to emotion to mood Sankey flow diagram"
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
                  Strongest Tag &amp; Emotion Combinations
                </h3>
                <p className="m3-section-subtitle">
                  Pairs appearing together on at least {Math.max(2, minSamples)} days, ranked by mood impact magnitude.
                </p>
              </div>
            </div>

            {tagPairs.length === 0 ? (
              <div className="m3-surface-inset" style={{ textAlign: 'center', fontSize: 13, color: 'var(--md-sys-color-on-surface-variant)' }}>
                Not enough co-occurring pairs yet in this date range.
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
                          {item.count} days · avg {item.avgMood.toFixed(2)}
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
                  Mood Recovery &amp; Rebound Model
                </h3>
                <p className="m3-section-subtitle">
                  After low days (mood ≤ 2), ranks tags, habits, sleep (≥ 7h), and HRV (≥ 50 ms) that predict rebounding to ≥ 4 within 1–2 days.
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
                  Baseline rebound: {Math.round(recoveryModel.baselineReboundRate * 100)}% ({recoveryModel.lowDayCount} low days)
                </span>
              )}
            </div>

            {recoveryModel.predictors.length === 0 ? (
              <div className="m3-surface-inset" style={{ textAlign: 'center', fontSize: 13, color: 'var(--md-sys-color-on-surface-variant)' }}>
                Not enough low-mood follow-up pairs yet to rank rebound predictors.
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
                  const rel = reliabilityBadgeMeta(pred.reliability);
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
                          {Math.round(pred.liftPct)}% lift
                        </span>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap', fontSize: 11.5 }}>
                        <span style={{ color: 'var(--md-sys-color-on-surface-variant)' }}>
                          Rebound: <b>{Math.round(pred.reboundRate * 100)}%</b> ({pred.rebounds}/{pred.occurrences})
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
                  Habit &amp; Biometric Correlation Matrix
                </h3>
                <p className="m3-section-subtitle">
                  Pairwise Pearson r across Mood, habits, Sleep, Steps, HRV, and Resting HR (* denotes p &lt; 0.05; low-sample cells muted).
                </p>
              </div>
            </div>

            {corrMatrix.labels.length < 2 ? (
              <div className="m3-surface-inset" style={{ textAlign: 'center', fontSize: 13, color: 'var(--md-sys-color-on-surface-variant)' }}>
                Track at least one habit or biometric metric alongside mood on 3+ days to generate the correlation matrix.
              </div>
            ) : (
              <EChartBox
                option={corrMatrixOption}
                height={Math.max(260, corrMatrix.labels.length * 44 + 80)}
                exportName={`correlation-matrix-${timeRange}`}
                ariaLabel="Habit and biometric correlation matrix heatmap"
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
                  Habit Volume &amp; Dosage Correlation
                </h3>
                <p className="m3-section-subtitle">
                  Track consistency, streaks, and how habit dosage relates to daily mood.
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
                      {h.name}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {!activeHabit ? (
              <div className="m3-surface-inset" style={{ textAlign: 'center', fontSize: 13, color: 'var(--md-sys-color-on-surface-variant)' }}>
                Create a Counter or Duration habit in Settings → Tracking and log entries to unlock habit analytics.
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
                    <span className="m3-stat-tile-label">Total Volume</span>
                    <div className="m3-stat-tile-value" style={{ fontSize: 21 }}>
                      {formatHabitValue(activeHabit.totalValue, activeHabit.type, activeHabit.unit)}
                    </div>
                    <span style={{ fontSize: 11.5, color: 'var(--md-sys-color-outline)' }}>
                      Avg {formatHabitValue(activeHabit.avgWhenActive, activeHabit.type, activeHabit.unit)} / active day
                    </span>
                  </div>

                  <div className="m3-stat-tile">
                    <span className="m3-stat-tile-label">Completion Rate</span>
                    <div className="m3-stat-tile-value" style={{ fontSize: 21 }}>
                      {Math.round(activeHabit.completionPct)}%
                    </div>
                    <span style={{ fontSize: 11.5, color: 'var(--md-sys-color-outline)' }}>
                      {activeHabit.activeDays} active days
                    </span>
                  </div>

                  <div className="m3-stat-tile">
                    <span className="m3-stat-tile-label">Habit Streak</span>
                    <div className="m3-stat-tile-value" style={{ fontSize: 21 }}>
                      {activeHabit.currentStreak}d
                    </div>
                    <span style={{ fontSize: 11.5, color: 'var(--md-sys-color-outline)' }}>
                      Best: {activeHabit.bestStreak}d
                    </span>
                  </div>

                  <div className="m3-stat-tile">
                    <span className="m3-stat-tile-label">Mood Correlation</span>
                    <div className="m3-stat-tile-value" style={{ fontSize: 21 }}>
                      {activeHabit.moodDelta !== null
                        ? formatDeltaBadge(activeHabit.moodDelta)
                        : '—'}
                    </div>
                    <span style={{ fontSize: 11.5, color: 'var(--md-sys-color-outline)' }}>
                      {activeHabit.pearsonR !== null
                        ? `r = ${activeHabit.pearsonR >= 0 ? '+' : ''}${activeHabit.pearsonR.toFixed(2)} (${formatPValue(activeHabit.pValue)})`
                        : 'Log more days for r'}
                    </span>
                    <span
                      style={{
                        alignSelf: 'flex-start',
                        marginTop: 2,
                        padding: '1px 7px',
                        borderRadius: 999,
                        background: reliabilityBadgeMeta(activeHabit.reliability).bg,
                        color: reliabilityBadgeMeta(activeHabit.reliability).color,
                        fontSize: 10.5,
                        fontWeight: 700,
                      }}
                    >
                      {reliabilityBadgeMeta(activeHabit.reliability).label}
                    </span>
                  </div>

                  {activeHabit.goalCompletionPct !== null && activeHabit.goalValue !== null && (
                    <div className="m3-stat-tile">
                      <span className="m3-stat-tile-label">Goal Completion</span>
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
                            {activeHabit.goalMetDays} days met goal
                          </span>
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                <div className="two-col-grid">
                  <div className="m3-surface-inset">
                    <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 8 }}>
                      Daily {activeHabit.name} vs. Mood
                    </div>
                    <EChartBox
                      option={habitTimelineOption}
                      height={250}
                      exportName={`habit-${activeHabit.name.toLowerCase().replace(/\s+/g, '-')}-trend`}
                      onPointClick={handleChartPointClick}
                      ariaLabel="Habit daily volume and mood overlay chart"
                      resetKey={`${timeRange}-${activeHabit.id}`}
                    />
                  </div>

                  <div className="m3-surface-inset">
                    <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 8 }}>
                      Dosage Tier vs. Average Mood
                    </div>
                    <EChartBox
                      option={habitDosageOption}
                      height={250}
                      exportName={`habit-${activeHabit.name.toLowerCase().replace(/\s+/g, '-')}-dosage`}
                      ariaLabel="Habit dosage tier versus average mood chart"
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
                  Biometrics &amp; Heart Rate Correlation
                </h3>
                <p className="m3-section-subtitle">
                  Daily Resting (p10), Average, and Peak BPM joined with your daily mood logs.
                </p>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                {biometricStats.overlapDays > 0 && (
                  <span className="m3-status-pill" style={{ background: 'rgba(102, 187, 106, 0.14)', color: '#66bb6a' }}>
                    {biometricStats.overlapDays} matched day{biometricStats.overlapDays === 1 ? '' : 's'}
                  </span>
                )}
                <button
                  type="button"
                  className="m3-btn-outlined"
                  onClick={handleRefreshBiometrics}
                  disabled={hrLoading}
                  style={{ padding: '5px 10px', fontSize: 12 }}
                  title="Invalidate cache and refresh biometric statistics"
                >
                  <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
                    refresh
                  </span>
                  {hrLoading ? 'Refreshing...' : 'Refresh'}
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
                  ? 'Loading daily heart rate history...'
                  : 'No daily heart rate history recorded in this window yet. Pair your Wear OS watch or BLE monitor in Settings → Wearables or Heart Rate.'}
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
                    <span className="m3-stat-tile-label">Avg Resting (p10)</span>
                    <div className="m3-stat-tile-value" style={{ fontSize: 21 }}>
                      {Math.round(biometricStats.avgRestingBpm)}
                      <span className="m3-stat-tile-unit">bpm</span>
                    </div>
                  </div>
                  <div className="m3-stat-tile">
                    <span className="m3-stat-tile-label">Avg Daily BPM</span>
                    <div className="m3-stat-tile-value" style={{ fontSize: 21 }}>
                      {Math.round(biometricStats.avgDailyBpm)}
                      <span className="m3-stat-tile-unit">bpm</span>
                    </div>
                  </div>
                  <div className="m3-stat-tile">
                    <span className="m3-stat-tile-label">Peak Recorded</span>
                    <div className="m3-stat-tile-value" style={{ fontSize: 21 }}>
                      {biometricStats.peakBpm}
                      <span className="m3-stat-tile-unit">bpm</span>
                    </div>
                  </div>
                  <div className="m3-stat-tile">
                    <span className="m3-stat-tile-label">Cardio + Peak Time</span>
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
                    Daily Heart Rate Profile &amp; Mood Overlay
                  </div>
                  <EChartBox
                    option={biometricTimelineOption}
                    height={270}
                    exportName={`biometrics-mood-timeline-${timeRange}`}
                    onPointClick={handleChartPointClick}
                    ariaLabel="Daily heart rate profile overlaid with mood"
                    resetKey={timeRange}
                  />
                </div>

                <div className="two-col-grid">
                  <div className="m3-surface-inset">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span style={{ fontWeight: 700, fontSize: 13.5 }}>BPM vs. Mood</span>
                        {bpmScatterData.regression && (
                          <span
                            className="m3-status-pill"
                            style={{
                              background: reliabilityBadgeMeta(bpmScatterData.regression.reliability).bg,
                              color: reliabilityBadgeMeta(bpmScatterData.regression.reliability).color,
                            }}
                            title={reliabilityBadgeMeta(bpmScatterData.regression.reliability).label}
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
                          Resting
                        </button>
                        <button
                          type="button"
                          className={`segmented-btn ${bpmMetric === 'avg' ? 'active' : ''}`}
                          style={{ padding: '3px 9px', fontSize: 11 }}
                          onClick={() => setBpmMetric('avg')}
                        >
                          Average
                        </button>
                      </div>
                    </div>

                    {bpmScatterData.points.length < 2 ? (
                      <div style={{ padding: 24, textAlign: 'center', fontSize: 12.5, color: 'var(--md-sys-color-on-surface-variant)' }}>
                        Need at least 2 days with both heart rate and mood logs to plot correlation.
                      </div>
                    ) : (
                      <EChartBox
                        option={bpmScatterOption}
                        height={240}
                        exportName={`bpm-vs-mood-scatter-${bpmMetric}`}
                        onPointClick={handleChartPointClick}
                        ariaLabel="Heart rate versus mood scatter plot"
                      />
                    )}
                  </div>

                  <div className="m3-surface-inset">
                    <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 8 }}>
                      Daily Heart Rate Zones (Minutes)
                    </div>
                    <EChartBox
                      option={hrZonesOption}
                      height={240}
                      exportName={`hr-zones-${timeRange}`}
                      ariaLabel="Daily heart rate zones stacked bar chart"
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
                  HRV, Sleep &amp; Activity Correlations
                </h3>
                <p className="m3-section-subtitle">
                  Combines synced Health metrics and BLE/Wearable HRV (RMSSD) with daily mood.
                </p>
              </div>
            </div>

            {healthInsights.hrvTimeline.length > 0 && (
              <div className="m3-surface-inset">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginBottom: 8 }}>
                  <span style={{ fontWeight: 700, fontSize: 13.5 }}>
                    HRV (RMSSD) × Mood Trend Overlay
                  </span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    {healthInsights.hrvVsMood.avgHrvMs !== null && (
                      <span className="m3-status-pill" style={{ background: 'rgba(45, 212, 191, 0.14)', color: '#2dd4bf' }}>
                        Avg {healthInsights.hrvVsMood.avgHrvMs.toFixed(1)} ms
                      </span>
                    )}
                    {healthInsights.hrvVsMood.regression && (
                      <span
                        className="m3-status-pill"
                        style={{
                          background: reliabilityBadgeMeta(healthInsights.hrvVsMood.regression.reliability).bg,
                          color: reliabilityBadgeMeta(healthInsights.hrvVsMood.regression.reliability).color,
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
                  ariaLabel="HRV RMSSD versus mood trend overlay chart"
                  resetKey={timeRange}
                />
              </div>
            )}

            {healthInsights.hrvTimeline.length === 0 &&
            healthInsights.sleepVsMood.points.length === 0 &&
            healthInsights.stepsVsMood.points.length === 0 ? (
              <div className="m3-surface-inset" style={{ textAlign: 'center', fontSize: 13, color: 'var(--md-sys-color-on-surface-variant)' }}>
                Sync Sleep, Steps, or HRV metrics from the mobile app or BLE heart rate monitor to unlock these correlations.
              </div>
            ) : (
              <div className="two-col-grid">
                <div className="m3-surface-inset">
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                    <span style={{ fontWeight: 700, fontSize: 13.5 }}>Sleep Duration × Mood</span>
                    {healthInsights.sleepVsMood.regression && (
                      <span
                        className="m3-status-pill"
                        style={{
                          background: reliabilityBadgeMeta(healthInsights.sleepVsMood.regression.reliability).bg,
                          color: reliabilityBadgeMeta(healthInsights.sleepVsMood.regression.reliability).color,
                        }}
                      >
                        r = {healthInsights.sleepVsMood.regression.r >= 0 ? '+' : ''}
                        {healthInsights.sleepVsMood.regression.r.toFixed(2)} · {formatPValue(healthInsights.sleepVsMood.regression.pValue)}
                      </span>
                    )}
                  </div>
                  {healthInsights.sleepVsMood.points.length < 2 ? (
                    <div style={{ padding: 24, textAlign: 'center', fontSize: 12.5, color: 'var(--md-sys-color-on-surface-variant)' }}>
                      Need at least 2 days with synced sleep duration and mood.
                    </div>
                  ) : (
                    <EChartBox
                      option={sleepScatterOption}
                      height={230}
                      exportName={`sleep-vs-mood-${timeRange}`}
                      onPointClick={handleChartPointClick}
                      ariaLabel="Sleep duration versus mood scatter plot"
                    />
                  )}
                </div>

                <div className="m3-surface-inset">
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                    <span style={{ fontWeight: 700, fontSize: 13.5 }}>Steps × Mood</span>
                    {healthInsights.stepsVsMood.regression && (
                      <span
                        className="m3-status-pill"
                        style={{
                          background: reliabilityBadgeMeta(healthInsights.stepsVsMood.regression.reliability).bg,
                          color: reliabilityBadgeMeta(healthInsights.stepsVsMood.regression.reliability).color,
                        }}
                      >
                        r = {healthInsights.stepsVsMood.regression.r >= 0 ? '+' : ''}
                        {healthInsights.stepsVsMood.regression.r.toFixed(2)} · {formatPValue(healthInsights.stepsVsMood.regression.pValue)}
                      </span>
                    )}
                  </div>
                  {healthInsights.stepsVsMood.points.length < 2 ? (
                    <div style={{ padding: 24, textAlign: 'center', fontSize: 12.5, color: 'var(--md-sys-color-on-surface-variant)' }}>
                      Need at least 2 days with synced daily steps and mood.
                    </div>
                  ) : (
                    <EChartBox
                      option={stepsScatterOption}
                      height={230}
                      exportName={`steps-vs-mood-${timeRange}`}
                      onPointClick={handleChartPointClick}
                      ariaLabel="Daily steps versus mood scatter plot"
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
