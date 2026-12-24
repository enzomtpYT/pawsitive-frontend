import { addDays, differenceInCalendarDays, format, getISODay, parseISO, subDays } from 'date-fns';
import i18n from '../i18n';
import { getLocalizedCategoryName } from './categoryI18n';
import { DayEntry, TagCategory, TagItem } from '../types/models';

export type StatsTimeRange = '30d' | '90d' | '1y' | 'all';

export interface DailyHeartRatePoint {
  date: string;
  min_bpm: number;
  avg_bpm: number;
  max_bpm: number;
  resting_bpm: number;
  sample_count: number;
  zone_resting_min: number;
  zone_light_min: number;
  zone_cardio_min: number;
  zone_peak_min: number;
  avg_hrv_rmssd?: number | null;
}

export type StatsFilter =
  | { kind: 'all' }
  | { kind: 'tag'; value: string }
  | { kind: 'emotion'; value: string }
  | { kind: 'category'; categoryId: string; label: string };

export interface RangeSlice {
  current: DayEntry[];
  previous: DayEntry[];
  spanDays: number;
  startDate: string | null;
  endDate: string;
}

export interface OverviewMetrics {
  totalLogs: number;
  avgMood: number;
  prevAvgMood: number | null;
  moodDelta: number | null;
  currentStreak: number;
  bestStreak: number;
  consistencyPct: number;
  moodStdDev: number;
  avgIntraDaySwing: number | null;
  multiScoreDays: number;
  distribution: Record<number, number>;
}

export interface TimelinePoint {
  date: string;
  score: number;
  ma7: number | null;
  ma30: number | null;
  minIntra: number;
  maxIntra: number;
  intraCount: number;
  swing: number;
}

export interface WeekdayStat {
  label: string;
  isoDay: number;
  avg: number;
  count: number;
  stdDev: number;
  scoreCounts: [number, number, number, number, number];
}

export type StatisticalReliability = 'strong' | 'moderate' | 'low_sample';

export interface DriverImpact {
  name: string;
  kind: 'tag' | 'emotion';
  count: number;
  avg: number;
  delta: number;
  pearsonR: number | null;
  pValue: number | null;
  reliability: StatisticalReliability;
  nextDayCount: number;
  nextDayAvg: number | null;
  nextDayDelta: number | null;
}

export interface SankeyNode {
  name: string;
  label: string;
  depth: number;
  itemStyle?: { color: string };
}

export interface SankeyLink {
  source: string;
  target: string;
  value: number;
}

export interface TagPairInsight {
  pair: [string, string];
  count: number;
  avgMood: number;
  delta: number;
}

interface HabitDosageBucket {
  label: string;
  count: number;
  avgMood: number;
}

export interface HabitAnalytics {
  id: string;
  name: string;
  type: 'counter' | 'duration';
  unit: string;
  goalValue: number | null;
  goalPeriod: 'daily' | 'weekly' | null;
  goalMetDays: number;
  goalCompletionPct: number | null;
  totalValue: number;
  activeDays: number;
  avgWhenActive: number;
  completionPct: number;
  currentStreak: number;
  bestStreak: number;
  moodWithHabit: number | null;
  moodWithoutHabit: number | null;
  moodDelta: number | null;
  pearsonR: number | null;
  pValue: number | null;
  reliability: StatisticalReliability;
  dailySeries: { date: string; value: number; mood: number }[];
  dosageBuckets: HabitDosageBucket[];
}

export interface LinearRegressionResult {
  slope: number;
  intercept: number;
  r: number;
  n: number;
  pValue: number | null;
  reliability: StatisticalReliability;
  line: [[number, number], [number, number]];
}

interface BiometricJoinedDay {
  date: string;
  minBpm: number;
  avgBpm: number;
  restingBpm: number;
  maxBpm: number;
  sampleCount: number;
  mood: number | null;
  zoneRestingMin: number;
  zoneLightMin: number;
  zoneCardioMin: number;
  zonePeakMin: number;
}

export interface BiometricAnalytics {
  daysWithHr: number;
  overlapDays: number;
  avgDailyBpm: number;
  avgRestingBpm: number;
  peakBpm: number;
  totalZoneMinutes: {
    resting: number;
    light: number;
    cardio: number;
    peak: number;
  };
  dailyJoined: BiometricJoinedDay[];
  restingVsMood: {
    points: { date: string; x: number; y: number }[];
    regression: LinearRegressionResult | null;
  };
  avgVsMood: {
    points: { date: string; x: number; y: number }[];
    regression: LinearRegressionResult | null;
  };
}

export function rangeToDays(range: StatsTimeRange): number | null {
  switch (range) {
    case '30d':
      return 30;
    case '90d':
      return 90;
    case '1y':
      return 365;
    case 'all':
    default:
      return null;
  }
}

export function getActiveSortedEntries(entries: DayEntry[]): DayEntry[] {
  return entries
    .filter((e) => !e.is_deleted && typeof e.score === 'number' && e.score >= 1 && e.score <= 5)
    .sort((a, b) => a.date.localeCompare(b.date));
}

export function filterEntriesByRange(
  sortedEntries: DayEntry[],
  range: StatsTimeRange,
  referenceDate: Date = new Date(),
): RangeSlice {
  const endDate = format(referenceDate, 'yyyy-MM-dd');
  const days = rangeToDays(range);

  if (days === null) {
    if (sortedEntries.length === 0) {
      return { current: [], previous: [], spanDays: 1, startDate: null, endDate };
    }
    const first = parseISO(sortedEntries[0].date);
    const spanDays = Math.max(1, differenceInCalendarDays(referenceDate, first) + 1);
    return {
      current: sortedEntries,
      previous: [],
      spanDays,
      startDate: sortedEntries[0].date,
      endDate,
    };
  }

  const startDt = subDays(referenceDate, days - 1);
  const startStr = format(startDt, 'yyyy-MM-dd');
  const prevEndDt = subDays(startDt, 1);
  const prevStartDt = subDays(prevEndDt, days - 1);
  const prevStartStr = format(prevStartDt, 'yyyy-MM-dd');
  const prevEndStr = format(prevEndDt, 'yyyy-MM-dd');

  const current = sortedEntries.filter((e) => e.date >= startStr && e.date <= endDate);
  const previous = sortedEntries.filter((e) => e.date >= prevStartStr && e.date <= prevEndStr);

  return {
    current,
    previous,
    spanDays: days,
    startDate: startStr,
    endDate,
  };
}

function resolveHabitEntryValue(
  habits: Record<string, number> | undefined,
  keys: { id: string; name: string },
): number {
  if (!habits) return 0;
  const direct =
    habits[keys.name] ??
    habits[keys.name.toLowerCase()] ??
    habits[keys.id];
  if (typeof direct === 'number' && Number.isFinite(direct)) {
    return Math.max(0, direct);
  }
  const targetLower = keys.name.trim().toLowerCase();
  if (targetLower) {
    for (const [k, v] of Object.entries(habits)) {
      if (
        k.trim().toLowerCase() === targetLower &&
        typeof v === 'number' &&
        Number.isFinite(v)
      ) {
        return Math.max(0, v);
      }
    }
  }
  return 0;
}

export function applyStatsFilter(
  entries: DayEntry[],
  filter: StatsFilter,
  tags: TagItem[],
): DayEntry[] {
  if (filter.kind === 'all') return entries;
  if (filter.kind === 'tag') {
    return entries.filter((e) => e.tags.includes(filter.value));
  }
  if (filter.kind === 'emotion') {
    return entries.filter((e) => e.emotions.includes(filter.value));
  }
  const catTagNames = new Set(
    tags
      .filter((t) => !t.is_deleted && t.category_id === filter.categoryId)
      .map((t) => t.name),
  );
  return entries.filter((e) => {
    const habitVal = resolveHabitEntryValue(e.habits, {
      id: filter.categoryId,
      name: filter.label,
    });
    if (habitVal > 0) return true;
    return (
      e.tags.some((t) => catTagNames.has(t)) ||
      e.emotions.some((em) => catTagNames.has(em))
    );
  });
}

export function computePearsonCorrelation(xs: number[], ys: number[]): number | null {
  const n = Math.min(xs.length, ys.length);
  if (n < 3) return null;

  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < n; i++) {
    sumX += xs[i];
    sumY += ys[i];
  }
  const meanX = sumX / n;
  const meanY = sumY / n;

  let num = 0;
  let denX = 0;
  let denY = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX;
    const dy = ys[i] - meanY;
    num += dx * dy;
    denX += dx * dx;
    denY += dy * dy;
  }
  if (denX === 0 || denY === 0) return null;
  const r = num / Math.sqrt(denX * denY);
  return Number.isFinite(r) ? Math.max(-1, Math.min(1, r)) : null;
}

/** Lanczos log-gamma approximation (accurate to ~1e-12 for z > 0). */
function logGamma(z: number): number {
  const coeffs = [
    76.18009172947146,
    -86.50532032941678,
    24.01409824083091,
    -1.231739572450155,
    0.001208650973866179,
    -0.000005395239384953,
  ];
  let x = z;
  let y = z;
  let tmp = x + 5.5;
  tmp -= (x + 0.5) * Math.log(tmp);
  let ser = 1.000000000190015;
  for (let j = 0; j < coeffs.length; j++) {
    y += 1;
    ser += coeffs[j] / y;
  }
  return -tmp + Math.log((2.5066282746310002 * ser) / x);
}

/** Continued fraction for regularized incomplete beta function I_x(a, b). */
function betacf(a: number, b: number, x: number): number {
  const MAX_ITER = 200;
  const EPS = 3e-7;
  const FPMIN = 1e-30;
  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= MAX_ITER; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    h *= d * c;
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < EPS) break;
  }
  return h;
}

function regularizedIncompleteBeta(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(
    logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x),
  );
  if (x < (a + 1) / (a + b + 2)) {
    return (bt * betacf(a, b, x)) / a;
  }
  return 1 - (bt * betacf(b, a, 1 - x)) / b;
}

/**
 * Exact two-tailed p-value for Pearson correlation `r` with sample size `n`
 * using Student's t-distribution (df = n - 2) via regularized incomplete beta.
 */
export function computePearsonPValue(r: number | null, n: number): number | null {
  if (r === null || !Number.isFinite(r) || n < 3) return null;
  const absR = Math.abs(r);
  if (absR >= 1 - 1e-12) return 0;
  if (absR <= 1e-12) return 1;
  const df = n - 2;
  const t2 = (absR * absR * df) / (1 - absR * absR);
  const x = df / (df + t2);
  const p = regularizedIncompleteBeta(x, df / 2, 0.5);
  return Number.isFinite(p) ? Math.max(0, Math.min(1, p)) : null;
}

/** Two-tailed normal p-value approximation via Abramowitz & Stegun erfc. */
function normalTwoTailedPValue(z: number): number {
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const poly =
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t +
      0.254829592) *
      t);
  const erfc = poly * Math.exp(-x * x);
  return Math.max(0, Math.min(1, erfc));
}

export function classifyReliability(
  pValue: number | null,
  n: number,
): StatisticalReliability {
  if (n < 7) return 'low_sample';
  if (pValue !== null && pValue < 0.05) return 'strong';
  return 'moderate';
}

export function computeLinearRegression(
  points: { x: number; y: number }[],
): LinearRegressionResult | null {
  if (points.length < 3) return null;
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const r = computePearsonCorrelation(xs, ys);
  if (r === null) return null;

  const n = points.length;
  const pValue = computePearsonPValue(r, n);
  const reliability = classifyReliability(pValue, n);
  const meanX = xs.reduce((a, b) => a + b, 0) / n;
  const meanY = ys.reduce((a, b) => a + b, 0) / n;
  let cov = 0;
  let varX = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX;
    cov += dx * (ys[i] - meanY);
    varX += dx * dx;
  }
  if (varX === 0) return null;
  const slope = cov / varX;
  const intercept = meanY - slope * meanX;
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);

  return {
    slope,
    intercept,
    r,
    n,
    pValue,
    reliability,
    line: [
      [minX, Number((slope * minX + intercept).toFixed(3))],
      [maxX, Number((slope * maxX + intercept).toFixed(3))],
    ],
  };
}

function computeStreaks(
  sortedDates: string[],
  referenceDate: Date = new Date(),
): { currentStreak: number; bestStreak: number } {
  if (sortedDates.length === 0) return { currentStreak: 0, bestStreak: 0 };

  let bestStreak = 1;
  let running = 1;
  for (let i = 1; i < sortedDates.length; i++) {
    const diff = differenceInCalendarDays(
      parseISO(sortedDates[i]),
      parseISO(sortedDates[i - 1]),
    );
    if (diff === 1) {
      running++;
      if (running > bestStreak) bestStreak = running;
    } else if (diff > 1) {
      running = 1;
    }
  }
  const diffFromToday = differenceInCalendarDays(
    referenceDate,
    parseISO(sortedDates[sortedDates.length - 1]),
  );
  const currentStreak = diffFromToday <= 1 ? running : 0;
  return { currentStreak, bestStreak };
}

export function computeOverviewMetrics(
  currentEntries: DayEntry[],
  previousEntries: DayEntry[],
  allEntries: DayEntry[],
  spanDays: number,
  referenceDate: Date = new Date(),
): OverviewMetrics {
  const distribution: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  const { currentStreak, bestStreak } = computeStreaks(
    allEntries.map((e) => e.date),
    referenceDate,
  );

  if (currentEntries.length === 0) {
    return {
      totalLogs: 0,
      avgMood: 0,
      prevAvgMood: null,
      moodDelta: null,
      currentStreak,
      bestStreak,
      consistencyPct: 0,
      moodStdDev: 0,
      avgIntraDaySwing: null,
      multiScoreDays: 0,
      distribution,
    };
  }

  let sum = 0;
  let swingSum = 0;
  let multiScoreDays = 0;
  for (const e of currentEntries) {
    distribution[e.score] = (distribution[e.score] || 0) + 1;
    sum += e.score;
    if (Array.isArray(e.scores) && e.scores.length >= 2) {
      const valid = e.scores.filter((s) => s >= 1 && s <= 5);
      if (valid.length >= 2) {
        swingSum += Math.max(...valid) - Math.min(...valid);
        multiScoreDays++;
      }
    }
  }

  const avgMood = sum / currentEntries.length;
  const variance =
    currentEntries.reduce((acc, e) => acc + (e.score - avgMood) ** 2, 0) /
    currentEntries.length;
  const moodStdDev = Math.sqrt(variance);

  const prevAvgMood =
    previousEntries.length > 0
      ? previousEntries.reduce((acc, e) => acc + e.score, 0) / previousEntries.length
      : null;
  const moodDelta = prevAvgMood !== null ? avgMood - prevAvgMood : null;
  const consistencyPct = Math.min(100, (currentEntries.length / Math.max(1, spanDays)) * 100);

  return {
    totalLogs: currentEntries.length,
    avgMood,
    prevAvgMood,
    moodDelta,
    currentStreak,
    bestStreak,
    consistencyPct,
    moodStdDev,
    avgIntraDaySwing: multiScoreDays > 0 ? swingSum / multiScoreDays : null,
    multiScoreDays,
    distribution,
  };
}

export function computeMoodTimeline(entries: DayEntry[]): TimelinePoint[] {
  return entries.map((e, idx) => {
    const window7 = entries.slice(Math.max(0, idx - 6), idx + 1);
    const window30 = entries.slice(Math.max(0, idx - 29), idx + 1);
    const ma7 =
      window7.length >= 3
        ? Number((window7.reduce((acc, item) => acc + item.score, 0) / window7.length).toFixed(2))
        : null;
    const ma30 =
      window30.length >= 7
        ? Number((window30.reduce((acc, item) => acc + item.score, 0) / window30.length).toFixed(2))
        : null;

    const validIntra =
      Array.isArray(e.scores) && e.scores.length > 0
        ? e.scores.filter((s) => s >= 1 && s <= 5)
        : [e.score];
    const minIntra = Math.min(...validIntra);
    const maxIntra = Math.max(...validIntra);

    return {
      date: e.date,
      score: e.score,
      ma7,
      ma30,
      minIntra,
      maxIntra,
      intraCount: validIntra.length,
      swing: maxIntra - minIntra,
    };
  });
}

export function computeWeekdayMatrix(entries: DayEntry[]): WeekdayStat[] {
  const t = i18n.t.bind(i18n);
  const labels = [
    t('ui.stats.weekdays.mon', 'Mon'),
    t('ui.stats.weekdays.tue', 'Tue'),
    t('ui.stats.weekdays.wed', 'Wed'),
    t('ui.stats.weekdays.thu', 'Thu'),
    t('ui.stats.weekdays.fri', 'Fri'),
    t('ui.stats.weekdays.sat', 'Sat'),
    t('ui.stats.weekdays.sun', 'Sun'),
  ];
  const buckets: {
    scores: number[];
    scoreCounts: [number, number, number, number, number];
  }[] = Array.from({ length: 7 }, () => ({
    scores: [],
    scoreCounts: [0, 0, 0, 0, 0],
  }));

  for (const e of entries) {
    try {
      const dow = getISODay(parseISO(e.date)); // 1..7
      const bucket = buckets[dow - 1];
      if (!bucket) continue;
      bucket.scores.push(e.score);
      if (e.score >= 1 && e.score <= 5) {
        bucket.scoreCounts[e.score - 1] += 1;
      }
    } catch {
      // Ignore malformed dates
    }
  }

  return labels.map((label, idx) => {
    const b = buckets[idx];
    const count = b.scores.length;
    const avg = count > 0 ? b.scores.reduce((a, v) => a + v, 0) / count : 0;
    const variance =
      count > 1 ? b.scores.reduce((acc, v) => acc + (v - avg) ** 2, 0) / count : 0;
    return {
      label,
      isoDay: idx + 1,
      avg,
      count,
      stdDev: Math.sqrt(variance),
      scoreCounts: b.scoreCounts,
    };
  });
}

export function computeDriverImpacts(
  entries: DayEntry[],
  minSamples: number,
  scope: 'all' | 'tags' | 'emotions' = 'all',
): DriverImpact[] {
  if (entries.length === 0) return [];
  const baseline = entries.reduce((acc, e) => acc + e.score, 0) / entries.length;
  const byDate = new Map<string, DayEntry>();
  for (const e of entries) {
    byDate.set(e.date, e);
  }

  const allScores = entries.map((e) => e.score);
  const catalog = new Map<string, { name: string; kind: 'tag' | 'emotion'; indices: number[] }>();

  entries.forEach((e, idx) => {
    if (scope === 'all' || scope === 'tags') {
      for (const t of new Set(e.tags)) {
        const key = `tag::${t}`;
        const cur = catalog.get(key) || { name: t, kind: 'tag' as const, indices: [] };
        cur.indices.push(idx);
        catalog.set(key, cur);
      }
    }
    if (scope === 'all' || scope === 'emotions') {
      for (const em of new Set(e.emotions)) {
        const key = `emotion::${em}`;
        const cur = catalog.get(key) || { name: em, kind: 'emotion' as const, indices: [] };
        cur.indices.push(idx);
        catalog.set(key, cur);
      }
    }
  });

  const impacts: DriverImpact[] = [];
  for (const item of catalog.values()) {
    if (item.indices.length < minSamples) continue;

    const indexSet = new Set(item.indices);
    const presence = entries.map((_, idx) => (indexSet.has(idx) ? 1 : 0));
    const sum = item.indices.reduce((acc, idx) => acc + entries[idx].score, 0);
    const avg = sum / item.indices.length;
    const pearsonR = computePearsonCorrelation(presence, allScores);

    // Lag-1 Next-Day Carryover: score on calendar day t + 1
    let nextSum = 0;
    let nextCount = 0;
    for (const idx of item.indices) {
      try {
        const nextDateStr = format(addDays(parseISO(entries[idx].date), 1), 'yyyy-MM-dd');
        const nextEntry = byDate.get(nextDateStr);
        if (nextEntry) {
          nextSum += nextEntry.score;
          nextCount += 1;
        }
      } catch {
        // Skip invalid date
      }
    }

    const nextDayAvg = nextCount >= minSamples ? nextSum / nextCount : null;
    const pValue = computePearsonPValue(pearsonR, entries.length);
    const reliability = classifyReliability(pValue, item.indices.length);
    impacts.push({
      name: item.name,
      kind: item.kind,
      count: item.indices.length,
      avg,
      delta: avg - baseline,
      pearsonR,
      pValue,
      reliability,
      nextDayCount: nextCount,
      nextDayAvg,
      nextDayDelta: nextDayAvg !== null ? nextDayAvg - baseline : null,
    });
  }

  return impacts.sort((a, b) => b.delta - a.delta);
}

export function computeActivityEmotionMoodSankey(
  entries: DayEntry[],
  moodColors: { low: string; neutral: string; good: string; great: string },
): { nodes: SankeyNode[]; links: SankeyLink[] } {
  const actCounts = new Map<string, number>();
  const emoCounts = new Map<string, number>();

  for (const e of entries) {
    if (e.tags.length === 0 || e.emotions.length === 0) continue;
    for (const t of new Set(e.tags)) {
      actCounts.set(t, (actCounts.get(t) || 0) + 1);
    }
    for (const em of new Set(e.emotions)) {
      emoCounts.set(em, (emoCounts.get(em) || 0) + 1);
    }
  }

  const topActs = new Set(
    Array.from(actCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 7)
      .map(([name]) => name),
  );
  const topEmos = new Set(
    Array.from(emoCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 7)
      .map(([name]) => name),
  );

  if (topActs.size === 0 || topEmos.size === 0) {
    return { nodes: [], links: [] };
  }

  const actToEmo = new Map<string, number>();
  const emoToMood = new Map<string, number>();
  const usedActs = new Set<string>();
  const usedEmos = new Set<string>();
  const usedMoods = new Set<string>();

  const t = i18n.t.bind(i18n);
  const moodBucket = (score: number): { id: string; label: string; color: string } => {
    if (score <= 2) return { id: 'mood::low', label: t('ui.stats.sankey.low', 'Low (1–2)'), color: moodColors.low };
    if (score === 3) return { id: 'mood::neutral', label: t('ui.stats.sankey.neutral', 'Okay (3)'), color: moodColors.neutral };
    if (score === 4) return { id: 'mood::good', label: t('ui.stats.sankey.good', 'Good (4)'), color: moodColors.good };
    return { id: 'mood::great', label: t('ui.stats.sankey.great', 'Great (5)'), color: moodColors.great };
  };

  for (const e of entries) {
    const acts = Array.from(new Set(e.tags)).filter((t) => topActs.has(t));
    const emos = Array.from(new Set(e.emotions)).filter((em) => topEmos.has(em));
    if (acts.length === 0 || emos.length === 0) continue;
    const mb = moodBucket(e.score);

    for (const a of acts) {
      for (const em of emos) {
        const k1 = `act::${a}|||emo::${em}`;
        actToEmo.set(k1, (actToEmo.get(k1) || 0) + 1);
        usedActs.add(a);
        usedEmos.add(em);
      }
    }
    for (const em of emos) {
      const k2 = `emo::${em}|||${mb.id}`;
      emoToMood.set(k2, (emoToMood.get(k2) || 0) + 1);
      usedEmos.add(em);
      usedMoods.add(mb.id);
    }
  }

  const nodes: SankeyNode[] = [];
  for (const a of usedActs) {
    nodes.push({ name: `act::${a}`, label: a, depth: 0 });
  }
  for (const em of usedEmos) {
    nodes.push({ name: `emo::${em}`, label: em, depth: 1 });
  }
  const moodDefs: { id: string; label: string; color: string }[] = [
    { id: 'mood::great', label: t('ui.stats.sankey.great', 'Great (5)'), color: moodColors.great },
    { id: 'mood::good', label: t('ui.stats.sankey.good', 'Good (4)'), color: moodColors.good },
    { id: 'mood::neutral', label: t('ui.stats.sankey.neutral', 'Okay (3)'), color: moodColors.neutral },
    { id: 'mood::low', label: t('ui.stats.sankey.low', 'Low (1–2)'), color: moodColors.low },
  ];
  for (const m of moodDefs) {
    if (usedMoods.has(m.id)) {
      nodes.push({
        name: m.id,
        label: m.label,
        depth: 2,
        itemStyle: { color: m.color },
      });
    }
  }

  const links: SankeyLink[] = [];
  for (const [key, value] of actToEmo.entries()) {
    const [source, target] = key.split('|||');
    links.push({ source, target, value });
  }
  for (const [key, value] of emoToMood.entries()) {
    const [source, target] = key.split('|||');
    links.push({ source, target, value });
  }

  return { nodes, links };
}

export function computeTagCoOccurrencePairs(
  entries: DayEntry[],
  minSamples: number,
): TagPairInsight[] {
  if (entries.length === 0) return [];
  const baseline = entries.reduce((acc, e) => acc + e.score, 0) / entries.length;
  const pairMap = new Map<string, { pair: [string, string]; sum: number; count: number }>();

  for (const e of entries) {
    const combined = Array.from(new Set([...e.tags, ...e.emotions])).sort();
    for (let i = 0; i < combined.length; i++) {
      for (let j = i + 1; j < combined.length; j++) {
        const key = `${combined[i]}|||${combined[j]}`;
        const cur = pairMap.get(key) || {
          pair: [combined[i], combined[j]] as [string, string],
          sum: 0,
          count: 0,
        };
        cur.sum += e.score;
        cur.count += 1;
        pairMap.set(key, cur);
      }
    }
  }

  return Array.from(pairMap.values())
    .filter((p) => p.count >= Math.max(2, minSamples))
    .map((p) => {
      const avgMood = p.sum / p.count;
      return {
        pair: p.pair,
        count: p.count,
        avgMood,
        delta: avgMood - baseline,
      };
    })
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
}

export function computeHabitAnalytics(
  entries: DayEntry[],
  categories: TagCategory[],
  spanDays: number,
  referenceDate: Date = new Date(),
): HabitAnalytics[] {
  const activeHabitCats: TagCategory[] = [];
  const claimedLowerKeys = new Set<string>();
  const claimedIds = new Set<string>();

  for (const c of categories) {
    if (!c.is_deleted && (c.type === 'counter' || c.type === 'duration')) {
      activeHabitCats.push(c);
      claimedIds.add(c.id);
      const normName = c.name.trim().toLowerCase();
      if (normName) claimedLowerKeys.add(normName);
      claimedLowerKeys.add(c.id.trim().toLowerCase());
    }
  }

  // Build unified list of habit descriptors: configured categories first, then orphan keys
  const habitDescriptors: Array<{
    id: string;
    name: string;
    type: 'counter' | 'duration';
    unit: string;
    goalValue: number | null;
    goalPeriod: 'daily' | 'weekly' | null;
    getValue: (e: DayEntry) => number;
  }> = activeHabitCats.map((cat) => ({
    id: cat.id,
    name: cat.name,
    type: cat.type === 'duration' ? 'duration' : 'counter',
    unit: cat.unit?.trim() || (cat.type === 'duration' ? 'min' : 'count'),
    goalValue:
      typeof cat.goal_value === 'number' && Number.isFinite(cat.goal_value) && cat.goal_value > 0
        ? cat.goal_value
        : null,
    goalPeriod:
      typeof cat.goal_value === 'number' && cat.goal_value > 0
        ? cat.goal_period === 'weekly'
          ? 'weekly'
          : 'daily'
        : null,
    getValue: (e) => resolveHabitEntryValue(e.habits, { id: cat.id, name: cat.name }),
  }));

  // Discover any standalone habit keys logged directly on entries that don't match any category
  const orphanKeys = new Set<string>();
  for (const e of entries) {
    if (!e.habits) continue;
    for (const key of Object.keys(e.habits)) {
      const val = e.habits[key];
      if (typeof val !== 'number' || val <= 0) continue;
      if (claimedIds.has(key) || claimedLowerKeys.has(key.trim().toLowerCase())) {
        continue;
      }
      orphanKeys.add(key);
    }
  }
  for (const key of orphanKeys) {
    habitDescriptors.push({
      id: key,
      name: key,
      type: 'counter',
      unit: 'count',
      goalValue: null,
      goalPeriod: null,
      getValue: (e) =>
        typeof e.habits?.[key] === 'number' && Number.isFinite(e.habits[key])
          ? Math.max(0, e.habits[key])
          : 0,
    });
  }

  const results: HabitAnalytics[] = [];
  for (const desc of habitDescriptors) {
    const { id: habitId, name, type, unit, goalValue, goalPeriod } = desc;

    const dailySeries = entries.map((e) => ({
      date: e.date,
      value: desc.getValue(e),
      mood: e.score,
    }));

    const active = dailySeries.filter((d) => d.value > 0);
    const inactive = dailySeries.filter((d) => d.value === 0);
    const totalValue = active.reduce((acc, d) => acc + d.value, 0);
    const avgWhenActive = active.length > 0 ? totalValue / active.length : 0;
    const completionPct = Math.min(100, (active.length / Math.max(1, spanDays)) * 100);
    const { currentStreak, bestStreak } = computeStreaks(
      active.map((d) => d.date),
      referenceDate,
    );

    const moodWithHabit =
      active.length > 0 ? active.reduce((acc, d) => acc + d.mood, 0) / active.length : null;
    const moodWithoutHabit =
      inactive.length > 0
        ? inactive.reduce((acc, d) => acc + d.mood, 0) / inactive.length
        : null;
    const moodDelta =
      moodWithHabit !== null && moodWithoutHabit !== null
        ? moodWithHabit - moodWithoutHabit
        : null;

    const pearsonR = computePearsonCorrelation(
      dailySeries.map((d) => d.value),
      dailySeries.map((d) => d.mood),
    );
    const pValue = computePearsonPValue(pearsonR, dailySeries.length);
    const reliability = classifyReliability(pValue, active.length);
    const dailyGoalThreshold =
      goalValue !== null ? (goalPeriod === 'weekly' ? goalValue / 7 : goalValue) : null;
    const goalMetDays =
      dailyGoalThreshold !== null
        ? dailySeries.filter((d) => d.value >= dailyGoalThreshold).length
        : 0;
    const goalCompletionPct =
      dailyGoalThreshold !== null && dailySeries.length > 0
        ? Math.min(100, Math.round((goalMetDays / dailySeries.length) * 100))
        : null;

    // Build dosage buckets: None (0) + Low / Medium / High quantiles of active values
    const dosageBuckets: HabitDosageBucket[] = [];
    if (inactive.length > 0) {
      dosageBuckets.push({
        label: `0 ${unit}`,
        count: inactive.length,
        avgMood: Number(
          (inactive.reduce((acc, d) => acc + d.mood, 0) / inactive.length).toFixed(2),
        ),
      });
    }
    if (active.length > 0) {
      const sortedVals = active.map((d) => d.value).sort((a, b) => a - b);
      const uniqueVals = Array.from(new Set(sortedVals));
      if (uniqueVals.length <= 3) {
        for (const v of uniqueVals) {
          const subset = active.filter((d) => d.value === v);
          dosageBuckets.push({
            label: `${formatHabitValue(v, type, unit)}`,
            count: subset.length,
            avgMood: Number(
              (subset.reduce((acc, d) => acc + d.mood, 0) / subset.length).toFixed(2),
            ),
          });
        }
      } else {
        const q1 = sortedVals[Math.floor(sortedVals.length / 3)];
        const q2 = sortedVals[Math.floor((sortedVals.length * 2) / 3)];
        const low = active.filter((d) => d.value <= q1);
        const mid = active.filter((d) => d.value > q1 && d.value <= q2);
        const high = active.filter((d) => d.value > q2);
        if (low.length > 0) {
          dosageBuckets.push({
            label: `≤ ${formatHabitValue(q1, type, unit)}`,
            count: low.length,
            avgMood: Number((low.reduce((a, d) => a + d.mood, 0) / low.length).toFixed(2)),
          });
        }
        if (mid.length > 0) {
          dosageBuckets.push({
            label: `${formatHabitValue(q1, type, unit)}–${formatHabitValue(q2, type, unit)}`,
            count: mid.length,
            avgMood: Number((mid.reduce((a, d) => a + d.mood, 0) / mid.length).toFixed(2)),
          });
        }
        if (high.length > 0) {
          dosageBuckets.push({
            label: `> ${formatHabitValue(q2, type, unit)}`,
            count: high.length,
            avgMood: Number((high.reduce((a, d) => a + d.mood, 0) / high.length).toFixed(2)),
          });
        }
      }
    }

    results.push({
      id: habitId,
      name,
      type,
      unit,
      goalValue,
      goalPeriod,
      goalMetDays,
      goalCompletionPct,
      totalValue,
      activeDays: active.length,
      avgWhenActive,
      completionPct,
      currentStreak,
      bestStreak,
      moodWithHabit,
      moodWithoutHabit,
      moodDelta,
      pearsonR,
      pValue,
      reliability,
      dailySeries,
      dosageBuckets,
    });
  }

  return results.sort((a, b) => b.activeDays - a.activeDays);
}

export function formatHabitValue(
  value: number,
  type: 'counter' | 'duration',
  unit: string,
): string {
  if (type === 'duration') {
    const mins = Math.round(value);
    if (mins >= 60) {
      const h = Math.floor(mins / 60);
      const m = mins % 60;
      return m > 0 ? `${h}h ${m}m` : `${h}h`;
    }
    return `${mins}m`;
  }
  const rounded = Number.isInteger(value) ? String(value) : value.toFixed(1);
  return unit && unit !== 'count' ? `${rounded} ${unit}` : rounded;
}

export function computeBiometricCorrelation(
  entries: DayEntry[],
  dailyHr: DailyHeartRatePoint[],
  startDate: string | null,
  endDate: string,
): BiometricAnalytics {
  const entryMap = new Map<string, DayEntry>();
  for (const e of entries) {
    entryMap.set(e.date, e);
  }

  const filteredHr = dailyHr
    .filter((d) => (!startDate || d.date >= startDate) && d.date <= endDate)
    .sort((a, b) => a.date.localeCompare(b.date));

  if (filteredHr.length === 0) {
    return {
      daysWithHr: 0,
      overlapDays: 0,
      avgDailyBpm: 0,
      avgRestingBpm: 0,
      peakBpm: 0,
      totalZoneMinutes: { resting: 0, light: 0, cardio: 0, peak: 0 },
      dailyJoined: [],
      restingVsMood: { points: [], regression: null },
      avgVsMood: { points: [], regression: null },
    };
  }

  const dailyJoined: BiometricJoinedDay[] = [];
  const restingPts: { date: string; x: number; y: number }[] = [];
  const avgPts: { date: string; x: number; y: number }[] = [];
  let sumAvg = 0;
  let sumResting = 0;
  let peakBpm = 0;
  const totalZoneMinutes = { resting: 0, light: 0, cardio: 0, peak: 0 };

  for (const hr of filteredHr) {
    const entry = entryMap.get(hr.date);
    const mood = entry ? entry.score : null;

    dailyJoined.push({
      date: hr.date,
      minBpm: hr.min_bpm,
      avgBpm: hr.avg_bpm,
      restingBpm: hr.resting_bpm,
      maxBpm: hr.max_bpm,
      sampleCount: hr.sample_count,
      mood,
      zoneRestingMin: hr.zone_resting_min,
      zoneLightMin: hr.zone_light_min,
      zoneCardioMin: hr.zone_cardio_min,
      zonePeakMin: hr.zone_peak_min,
    });

    sumAvg += hr.avg_bpm;
    sumResting += hr.resting_bpm;
    if (hr.max_bpm > peakBpm) peakBpm = hr.max_bpm;
    totalZoneMinutes.resting += hr.zone_resting_min;
    totalZoneMinutes.light += hr.zone_light_min;
    totalZoneMinutes.cardio += hr.zone_cardio_min;
    totalZoneMinutes.peak += hr.zone_peak_min;

    if (mood !== null) {
      restingPts.push({ date: hr.date, x: hr.resting_bpm, y: mood });
      avgPts.push({ date: hr.date, x: hr.avg_bpm, y: mood });
    }
  }

  return {
    daysWithHr: filteredHr.length,
    overlapDays: restingPts.length,
    avgDailyBpm: sumAvg / filteredHr.length,
    avgRestingBpm: sumResting / filteredHr.length,
    peakBpm,
    totalZoneMinutes: {
      resting: Number(totalZoneMinutes.resting.toFixed(1)),
      light: Number(totalZoneMinutes.light.toFixed(1)),
      cardio: Number(totalZoneMinutes.cardio.toFixed(1)),
      peak: Number(totalZoneMinutes.peak.toFixed(1)),
    },
    dailyJoined,
    restingVsMood: {
      points: restingPts,
      regression: computeLinearRegression(restingPts),
    },
    avgVsMood: {
      points: avgPts,
      regression: computeLinearRegression(avgPts),
    },
  };
}

function escapeCsvField(val: string | number | null | undefined): string {
  if (val === null || val === undefined) return '';
  let str = String(val);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildAnalyticsCsv(
  entries: DayEntry[],
  dailyHr: DailyHeartRatePoint[],
): string {
  const hrMap = new Map<string, DailyHeartRatePoint>();
  for (const hr of dailyHr) {
    hrMap.set(hr.date, hr);
  }

  const header = [
    'date',
    'mood_score',
    'intra_day_scores',
    'tags',
    'emotions',
    'habits_json',
    'resting_bpm',
    'avg_bpm',
    'max_bpm',
    'hr_samples',
  ];

  const rows = entries.map((e) => {
    const hr = hrMap.get(e.date);
    return [
      e.date,
      e.score,
      (e.scores || []).join('|'),
      (e.tags || []).join('|'),
      (e.emotions || []).join('|'),
      JSON.stringify(e.habits || {}),
      hr?.resting_bpm ?? '',
      hr?.avg_bpm ?? '',
      hr?.max_bpm ?? '',
      hr?.sample_count ?? '',
    ]
      .map(escapeCsvField)
      .join(',');
  });

  return [header.join(','), ...rows].join('\n');
}

export function triggerFileDownload(
  filename: string,
  content: string,
  mimeType: string,
): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------------- STATS STUDIO 2.0 ANALYTICS ENGINES ----------------

interface RecoveryPredictor {
  name: string;
  kind: 'tag' | 'habit' | 'sleep' | 'hrv';
  reboundRate: number;
  baselineReboundRate: number;
  liftPct: number;
  occurrences: number;
  rebounds: number;
  pValue: number | null;
  reliability: StatisticalReliability;
}

export interface MoodRecoveryResult {
  lowDayCount: number;
  baselineReboundRate: number;
  predictors: RecoveryPredictor[];
}

function resolveDayHrvMs(
  entry: DayEntry | undefined,
  hrPoint: DailyHeartRatePoint | undefined,
): number | null {
  const eVal = entry?.health_metrics?.hrv_rmssd_ms;
  if (typeof eVal === 'number' && Number.isFinite(eVal) && eVal > 0) return eVal;
  const sVal = hrPoint?.avg_hrv_rmssd;
  if (typeof sVal === 'number' && Number.isFinite(sVal) && sVal > 0) return sVal;
  return null;
}

/**
 * Mood Recovery & Rebound Model:
 * After low mood days (score <= 2) with follow-up on t+1 or t+2, ranks which
 * tags, habits, sleep durations (>=7h), or HRV levels (>=50ms) predict a rebound
 * to score >= 4 within 1-2 days.
 */
export function computeMoodRecoveryModel(
  entries: DayEntry[],
  categories: TagCategory[],
  dailyHr: DailyHeartRatePoint[] = [],
): MoodRecoveryResult {
  const byDate = new Map<string, DayEntry>();
  for (const e of entries) {
    if (!e.is_deleted) byDate.set(e.date, e);
  }
  const hrByDate = new Map<string, DailyHeartRatePoint>();
  for (const hr of dailyHr) {
    hrByDate.set(hr.date, hr);
  }

  const habitCats = categories.filter(
    (c) => !c.is_deleted && (c.type === 'counter' || c.type === 'duration'),
  );

  interface LowEvent {
    rebounded: boolean;
    factors: Set<string>;
  }
  const factorMeta = new Map<string, { name: string; kind: RecoveryPredictor['kind'] }>();
  const events: LowEvent[] = [];

  for (const e of entries) {
    if (e.is_deleted || e.score > 2) continue;
    let d1Str: string;
    let d2Str: string;
    try {
      const dt = parseISO(e.date);
      d1Str = format(addDays(dt, 1), 'yyyy-MM-dd');
      d2Str = format(addDays(dt, 2), 'yyyy-MM-dd');
    } catch {
      continue;
    }
    const next1 = byDate.get(d1Str);
    const next2 = byDate.get(d2Str);
    if (!next1 && !next2) continue;

    const maxFollow = Math.max(next1?.score ?? 0, next2?.score ?? 0);
    const rebounded = maxFollow >= 4;
    const factors = new Set<string>();

    const windowEntries = [e, next1].filter((x): x is DayEntry => Boolean(x));
    for (const we of windowEntries) {
      for (const tag of we.tags) {
        const key = `tag::${tag}`;
        factors.add(key);
        factorMeta.set(key, { name: tag, kind: 'tag' });
      }
      for (const cat of habitCats) {
        if (resolveHabitEntryValue(we.habits, { id: cat.id, name: cat.name }) > 0) {
          const key = `habit::${cat.name}`;
          factors.add(key);
          factorMeta.set(key, { name: cat.name, kind: 'habit' });
        }
      }
      if (
        typeof we.health_metrics?.sleep_minutes === 'number' &&
        we.health_metrics.sleep_minutes >= 420
      ) {
        factors.add('sleep::7h+');
        factorMeta.set('sleep::7h+', { name: 'Sleep ≥ 7h', kind: 'sleep' });
      }
      const hrv = resolveDayHrvMs(we, hrByDate.get(we.date));
      if (hrv !== null && hrv >= 50) {
        factors.add('hrv::50ms+');
        factorMeta.set('hrv::50ms+', { name: 'HRV ≥ 50 ms', kind: 'hrv' });
      }
    }

    events.push({ rebounded, factors });
  }

  const lowDayCount = events.length;
  if (lowDayCount === 0) {
    return { lowDayCount: 0, baselineReboundRate: 0, predictors: [] };
  }

  const totalRebounds = events.filter((ev) => ev.rebounded).length;
  const baselineReboundRate = totalRebounds / lowDayCount;

  const predictors: RecoveryPredictor[] = [];
  for (const [key, meta] of factorMeta.entries()) {
    let occ = 0;
    let reb = 0;
    for (const ev of events) {
      if (ev.factors.has(key)) {
        occ += 1;
        if (ev.rebounded) reb += 1;
      }
    }
    if (occ < 2) continue;
    const reboundRate = reb / occ;
    const liftPct = (reboundRate - baselineReboundRate) * 100;

    // Two-proportion z-test comparing rebound rate with vs without factor
    const withoutOcc = lowDayCount - occ;
    let pValue: number | null = null;
    if (withoutOcc >= 2) {
      const withoutReb = totalRebounds - reb;
      const p1 = reb / occ;
      const p2 = withoutReb / withoutOcc;
      const pPool = totalRebounds / lowDayCount;
      const se = Math.sqrt(pPool * (1 - pPool) * (1 / occ + 1 / withoutOcc));
      pValue = se > 0 ? normalTwoTailedPValue((p1 - p2) / se) : 1;
    }

    predictors.push({
      name: meta.name,
      kind: meta.kind,
      reboundRate,
      baselineReboundRate,
      liftPct,
      occurrences: occ,
      rebounds: reb,
      pValue,
      reliability: classifyReliability(pValue, occ),
    });
  }

  predictors.sort((a, b) => b.liftPct - a.liftPct || b.occurrences - a.occurrences);
  return {
    lowDayCount,
    baselineReboundRate,
    predictors,
  };
}

interface CorrelationMatrixCell {
  row: number;
  col: number;
  r: number | null;
  pValue: number | null;
  n: number;
  reliability: StatisticalReliability;
}

export interface CorrelationMatrixResult {
  labels: string[];
  cells: CorrelationMatrixCell[];
}

/**
 * Pairwise Pearson correlation matrix across Mood, active habits, and synced
 * biometrics (Sleep, Steps, HRV, Resting BPM).
 */
export function computeHabitBiometricMatrix(
  entries: DayEntry[],
  categories: TagCategory[],
  dailyHr: DailyHeartRatePoint[] = [],
): CorrelationMatrixResult {
  const hrByDate = new Map<string, DailyHeartRatePoint>();
  for (const hr of dailyHr) hrByDate.set(hr.date, hr);

  const activeEntries = entries.filter((e) => !e.is_deleted);
  if (activeEntries.length < 3) {
    return { labels: [], cells: [] };
  }

  interface MetricVector {
    label: string;
    values: Array<number | null>;
  }

  const t = i18n.t.bind(i18n);
  const vectors: MetricVector[] = [
    { label: t('ui.stats.matrix.mood', 'Mood'), values: activeEntries.map((e) => e.score) },
  ];

  // Include up to 6 active habit categories with at least 2 non-zero days
  const habitCats = categories
    .filter((c) => !c.is_deleted && (c.type === 'counter' || c.type === 'duration'))
    .slice(0, 6);
  for (const cat of habitCats) {
    const vals = activeEntries.map((e) =>
      resolveHabitEntryValue(e.habits, { id: cat.id, name: cat.name }),
    );
    const nonZero = vals.filter((v) => v > 0).length;
    if (nonZero >= 2) {
      vectors.push({ label: getLocalizedCategoryName(cat.name, t), values: vals });
    }
  }

  // Biometric vectors included when >= 3 valid observations exist
  const sleepVals = activeEntries.map((e) =>
    typeof e.health_metrics?.sleep_minutes === 'number' && e.health_metrics.sleep_minutes > 0
      ? Number((e.health_metrics.sleep_minutes / 60).toFixed(2))
      : null,
  );
  if (sleepVals.filter((v) => v !== null).length >= 3) {
    vectors.push({ label: t('ui.stats.matrix.sleep', 'Sleep (h)'), values: sleepVals });
  }

  const stepVals = activeEntries.map((e) =>
    typeof e.health_metrics?.steps === 'number' && e.health_metrics.steps > 0
      ? e.health_metrics.steps
      : null,
  );
  if (stepVals.filter((v) => v !== null).length >= 3) {
    vectors.push({ label: t('ui.stats.matrix.steps', 'Steps'), values: stepVals });
  }

  const hrvVals = activeEntries.map((e) => resolveDayHrvMs(e, hrByDate.get(e.date)));
  if (hrvVals.filter((v) => v !== null).length >= 3) {
    vectors.push({ label: t('ui.stats.matrix.hrv', 'HRV (ms)'), values: hrvVals });
  }

  const restHrVals = activeEntries.map((e) => {
    const hm = e.health_metrics?.resting_hr;
    if (typeof hm === 'number' && Number.isFinite(hm) && hm > 0) return hm;
    const hr = hrByDate.get(e.date)?.resting_bpm;
    return typeof hr === 'number' && Number.isFinite(hr) && hr > 0 ? hr : null;
  });
  if (restHrVals.filter((v) => v !== null).length >= 3) {
    vectors.push({ label: t('ui.stats.matrix.restingHr', 'Resting HR'), values: restHrVals });
  }

  if (vectors.length < 2) {
    return { labels: [], cells: [] };
  }

  const cells: CorrelationMatrixCell[] = [];
  for (let row = 0; row < vectors.length; row++) {
    for (let col = 0; col < vectors.length; col++) {
      if (row === col) {
        const n = vectors[row].values.filter((v) => v !== null).length;
        cells.push({
          row,
          col,
          r: 1,
          pValue: 0,
          n,
          reliability: n < 7 ? 'low_sample' : 'strong',
        });
        continue;
      }
      const xs: number[] = [];
      const ys: number[] = [];
      for (let i = 0; i < activeEntries.length; i++) {
        const vx = vectors[row].values[i];
        const vy = vectors[col].values[i];
        if (vx !== null && vy !== null) {
          xs.push(vx);
          ys.push(vy);
        }
      }
      const r = computePearsonCorrelation(xs, ys);
      const pValue = computePearsonPValue(r, xs.length);
      cells.push({
        row,
        col,
        r,
        pValue,
        n: xs.length,
        reliability: classifyReliability(pValue, xs.length),
      });
    }
  }

  return {
    labels: vectors.map((v) => v.label),
    cells,
  };
}

export interface TimeOfDayBucket {
  id: 'morning' | 'afternoon' | 'evening' | 'night';
  label: string;
  rangeLabel: string;
  avgMood: number | null;
  count: number;
}

/**
 * Computes average mood by time-of-day window using `score_timestamps` paired
 * with `scores`.
 */
export function computeTimeOfDayMoodCurve(entries: DayEntry[]): {
  totalTimestamped: number;
  buckets: TimeOfDayBucket[];
} {
  const t = i18n.t.bind(i18n);
  const defs: Array<{ id: TimeOfDayBucket['id']; label: string; rangeLabel: string }> = [
    { id: 'morning', label: t('ui.stats.tod.morning', 'Morning'), rangeLabel: '05:00–11:59' },
    { id: 'afternoon', label: t('ui.stats.tod.afternoon', 'Afternoon'), rangeLabel: '12:00–16:59' },
    { id: 'evening', label: t('ui.stats.tod.evening', 'Evening'), rangeLabel: '17:00–21:59' },
    { id: 'night', label: t('ui.stats.tod.night', 'Night'), rangeLabel: '22:00–04:59' },
  ];
  const sums = [0, 0, 0, 0];
  const counts = [0, 0, 0, 0];
  let totalTimestamped = 0;

  for (const e of entries) {
    const timestamps = e.score_timestamps;
    if (e.is_deleted || !Array.isArray(timestamps) || timestamps.length === 0) {
      continue;
    }
    const scores = e.scores && e.scores.length > 0 ? e.scores : [e.score];
    const len = Math.min(scores.length, timestamps.length);
    for (let i = 0; i < len; i++) {
      const ts: number = timestamps[i];
      const sc: number = scores[i];
      if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) continue;
      if (typeof sc !== 'number' || sc < 1 || sc > 5) continue;
      const dt = new Date(ts);
      if (Number.isNaN(dt.getTime())) continue;
      const hr = dt.getHours();
      const idx = hr >= 5 && hr < 12 ? 0 : hr >= 12 && hr < 17 ? 1 : hr >= 17 && hr < 22 ? 2 : 3;
      sums[idx] += sc;
      counts[idx] += 1;
      totalTimestamped += 1;
    }
  }

  return {
    totalTimestamped,
    buckets: defs.map((def, i) => ({
      ...def,
      avgMood: counts[i] > 0 ? Number((sums[i] / counts[i]).toFixed(2)) : null,
      count: counts[i],
    })),
  };
}

export interface HealthBiometricInsights {
  sleepVsMood: {
    points: { date: string; x: number; y: number }[];
    regression: LinearRegressionResult | null;
    avgSleepHours: number | null;
  };
  stepsVsMood: {
    points: { date: string; x: number; y: number }[];
    regression: LinearRegressionResult | null;
    avgSteps: number | null;
  };
  hrvVsMood: {
    points: { date: string; x: number; y: number }[];
    regression: LinearRegressionResult | null;
    avgHrvMs: number | null;
  };
  hrvTimeline: { date: string; hrvMs: number; mood: number | null }[];
}

/**
 * Computes Sleep × Mood, Steps × Mood, and HRV (RMSSD) × Mood correlations &
 * timeline by combining synced `entry.health_metrics` with backend `dailyHr`.
 */
export function computeHealthBiometricInsights(
  entries: DayEntry[],
  dailyHr: DailyHeartRatePoint[],
): HealthBiometricInsights {
  const entryMap = new Map<string, DayEntry>();
  for (const e of entries) {
    if (!e.is_deleted) entryMap.set(e.date, e);
  }
  const hrMap = new Map<string, DailyHeartRatePoint>();
  for (const hr of dailyHr) hrMap.set(hr.date, hr);

  const allDates = Array.from(new Set([...entryMap.keys(), ...hrMap.keys()])).sort((a, b) =>
    a.localeCompare(b),
  );

  const sleepPts: { date: string; x: number; y: number }[] = [];
  const stepPts: { date: string; x: number; y: number }[] = [];
  const hrvPts: { date: string; x: number; y: number }[] = [];
  const hrvTimeline: { date: string; hrvMs: number; mood: number | null }[] = [];

  for (const date of allDates) {
    const entry = entryMap.get(date);
    const hr = hrMap.get(date);
    const mood = entry ? entry.score : null;

    if (
      entry &&
      typeof entry.health_metrics?.sleep_minutes === 'number' &&
      entry.health_metrics.sleep_minutes > 0
    ) {
      sleepPts.push({
        date,
        x: Number((entry.health_metrics.sleep_minutes / 60).toFixed(2)),
        y: entry.score,
      });
    }

    if (
      entry &&
      typeof entry.health_metrics?.steps === 'number' &&
      entry.health_metrics.steps > 0
    ) {
      stepPts.push({
        date,
        x: Math.round(entry.health_metrics.steps),
        y: entry.score,
      });
    }

    const hrvMs = resolveDayHrvMs(entry, hr);
    if (hrvMs !== null) {
      const rounded = Number(hrvMs.toFixed(1));
      hrvTimeline.push({ date, hrvMs: rounded, mood });
      if (mood !== null) {
        hrvPts.push({ date, x: rounded, y: mood });
      }
    }
  }

  return {
    sleepVsMood: {
      points: sleepPts,
      regression: computeLinearRegression(sleepPts),
      avgSleepHours:
        sleepPts.length > 0
          ? Number((sleepPts.reduce((s, p) => s + p.x, 0) / sleepPts.length).toFixed(2))
          : null,
    },
    stepsVsMood: {
      points: stepPts,
      regression: computeLinearRegression(stepPts),
      avgSteps:
        stepPts.length > 0
          ? Math.round(stepPts.reduce((s, p) => s + p.x, 0) / stepPts.length)
          : null,
    },
    hrvVsMood: {
      points: hrvPts,
      regression: computeLinearRegression(hrvPts),
      avgHrvMs:
        hrvTimeline.length > 0
          ? Number(
              (
                hrvTimeline.reduce((s, p) => s + p.hrvMs, 0) / hrvTimeline.length
              ).toFixed(1),
            )
          : null,
    },
    hrvTimeline,
  };
}

export interface RecapDigest {
  period: 'weekly' | 'monthly';
  periodLabel: string;
  loggedDays: number;
  spanDays: number;
  consistencyPct: number;
  avgMood: number | null;
  prevAvgMood: number | null;
  moodDelta: number | null;
  bestWeekday: { label: string; avg: number } | null;
  topBooster: {
    name: string;
    delta: number;
    count: number;
    reliability: StatisticalReliability;
  } | null;
  sleepCallout: string | null;
  hrvCallout: string | null;
  headline: string;
  summaryLines: string[];
}

/**
 * 100% client-side, deterministic zero-knowledge Weekly or Monthly Recap Digest.
 */
export function computeRecapDigest(
  allSortedEntries: DayEntry[],
  dailyHr: DailyHeartRatePoint[],
  period: 'weekly' | 'monthly',
  referenceDate: Date = new Date(),
): RecapDigest {
  const t = i18n.t.bind(i18n);
  const spanDays = period === 'weekly' ? 7 : 30;
  const periodLabel =
    period === 'weekly'
      ? t('ui.stats.recap.past7Days', 'Past 7 Days')
      : t('ui.stats.recap.past30Days', 'Past 30 Days');
  const endDate = format(referenceDate, 'yyyy-MM-dd');
  const startDt = subDays(referenceDate, spanDays - 1);
  const startStr = format(startDt, 'yyyy-MM-dd');
  const prevEndDt = subDays(startDt, 1);
  const prevStartStr = format(subDays(prevEndDt, spanDays - 1), 'yyyy-MM-dd');
  const prevEndStr = format(prevEndDt, 'yyyy-MM-dd');

  const current = allSortedEntries.filter(
    (e) => !e.is_deleted && e.date >= startStr && e.date <= endDate,
  );
  const previous = allSortedEntries.filter(
    (e) => !e.is_deleted && e.date >= prevStartStr && e.date <= prevEndStr,
  );

  const loggedDays = current.length;
  const consistencyPct = Math.min(100, Math.round((loggedDays / spanDays) * 100));
  const avgMood =
    loggedDays > 0
      ? Number((current.reduce((a, e) => a + e.score, 0) / loggedDays).toFixed(2))
      : null;
  const prevAvgMood =
    previous.length > 0
      ? Number((previous.reduce((a, e) => a + e.score, 0) / previous.length).toFixed(2))
      : null;
  const moodDelta =
    avgMood !== null && prevAvgMood !== null
      ? Number((avgMood - prevAvgMood).toFixed(2))
      : null;

  const weekdays = computeWeekdayMatrix(current).filter((w) => w.count > 0);
  const bestDayRaw = weekdays.sort((a, b) => b.avg - a.avg)[0] ?? null;
  const bestWeekday = bestDayRaw
    ? { label: bestDayRaw.label, avg: Number(bestDayRaw.avg.toFixed(2)) }
    : null;

  const drivers = computeDriverImpacts(current, 2, 'all').filter((d) => d.delta > 0);
  const strongDriver = drivers.find((d) => d.reliability === 'strong') ?? drivers[0] ?? null;
  const topBooster = strongDriver
    ? {
        name: strongDriver.name,
        delta: Number(strongDriver.delta.toFixed(2)),
        count: strongDriver.count,
        reliability: strongDriver.reliability,
      }
    : null;

  const periodHr = dailyHr.filter((d) => d.date >= startStr && d.date <= endDate);
  const health = computeHealthBiometricInsights(current, periodHr);
  const sleepCallout =
    health.sleepVsMood.avgSleepHours !== null
      ? t('ui.stats.recap.sleepCallout', {
          hours: health.sleepVsMood.avgSleepHours.toFixed(1),
          corr: health.sleepVsMood.regression
            ? t('ui.stats.recap.sleepCorr', {
                r: `${health.sleepVsMood.regression.r >= 0 ? '+' : ''}${health.sleepVsMood.regression.r.toFixed(2)}`,
              })
            : '',
          defaultValue: `Averaged ${health.sleepVsMood.avgSleepHours.toFixed(1)}h sleep${
            health.sleepVsMood.regression
              ? ` (r = ${health.sleepVsMood.regression.r >= 0 ? '+' : ''}${health.sleepVsMood.regression.r.toFixed(2)} with mood)`
              : ''
          }.`,
        })
      : null;
  const hrvCallout =
    health.hrvVsMood.avgHrvMs !== null
      ? t('ui.stats.recap.hrvCallout', {
          hrv: health.hrvVsMood.avgHrvMs.toFixed(0),
          count: health.hrvTimeline.length,
          defaultValue: `Mean HRV RMSSD was ${health.hrvVsMood.avgHrvMs.toFixed(0)} ms across ${health.hrvTimeline.length} day${health.hrvTimeline.length === 1 ? '' : 's'}.`,
        })
      : null;

  const summaryLines: string[] = [];
  if (avgMood === null) {
    return {
      period,
      periodLabel,
      loggedDays: 0,
      spanDays,
      consistencyPct: 0,
      avgMood: null,
      prevAvgMood,
      moodDelta: null,
      bestWeekday: null,
      topBooster: null,
      sleepCallout,
      hrvCallout,
      headline: t('ui.stats.recap.noEntriesHeadline', {
        period: periodLabel.toLowerCase(),
        defaultValue: `No entries logged in the ${periodLabel.toLowerCase()} yet.`,
      }),
      summaryLines: [
        t(
          'ui.stats.recap.noEntriesLine',
          'Log a few days to generate your private on-device recap digest.',
        ),
      ],
    };
  }

  let headline = t('ui.stats.recap.headlineAvg', {
    avg: avgMood.toFixed(2),
    logged: loggedDays,
    span: spanDays,
    pct: consistencyPct,
    defaultValue: `Average mood ${avgMood.toFixed(2)}/5 across ${loggedDays}/${spanDays} days (${consistencyPct}% consistency)`,
  });
  if (moodDelta !== null) {
    if (moodDelta >= -0.05 && moodDelta <= 0.05) {
      headline = t('ui.stats.recap.headlineSteady', {
        avg: avgMood.toFixed(2),
        pct: consistencyPct,
        defaultValue: `Mood held steady at ${avgMood.toFixed(2)}/5 (${consistencyPct}% consistency)`,
      });
    } else {
      const dir =
        moodDelta > 0.05
          ? t('ui.stats.recap.dirUp', 'up')
          : t('ui.stats.recap.dirDown', 'down');
      headline = t('ui.stats.recap.headlineTrend', {
        dir,
        delta: `${moodDelta >= 0 ? '+' : ''}${moodDelta.toFixed(2)}`,
        avg: avgMood.toFixed(2),
        defaultValue: `Mood trended ${dir} ${moodDelta >= 0 ? '+' : ''}${moodDelta.toFixed(2)} to ${avgMood.toFixed(2)}/5`,
      });
    }
  }

  if (bestWeekday) {
    summaryLines.push(
      t('ui.stats.recap.bestWeekdayLine', {
        day: bestWeekday.label,
        avg: bestWeekday.avg.toFixed(2),
        defaultValue: `Best day of the week: ${bestWeekday.label} (${bestWeekday.avg.toFixed(2)}/5 avg).`,
      }),
    );
  }
  if (topBooster) {
    const conf =
      topBooster.reliability === 'strong'
        ? 'p < 0.05'
        : topBooster.reliability === 'low_sample'
          ? t('ui.stats.recap.confLowSample', {
              count: topBooster.count,
              defaultValue: `n=${topBooster.count}, low sample`,
            })
          : `n=${topBooster.count}`;
    summaryLines.push(
      t('ui.stats.recap.topBoosterLine', {
        name: topBooster.name,
        delta: topBooster.delta.toFixed(2),
        conf,
        defaultValue: `Top mood booster: "${topBooster.name}" (+${topBooster.delta.toFixed(2)} vs baseline, ${conf}).`,
      }),
    );
  }
  if (sleepCallout) summaryLines.push(sleepCallout);
  if (hrvCallout) summaryLines.push(hrvCallout);

  return {
    period,
    periodLabel,
    loggedDays,
    spanDays,
    consistencyPct,
    avgMood,
    prevAvgMood,
    moodDelta,
    bestWeekday,
    topBooster,
    sleepCallout,
    hrvCallout,
    headline,
    summaryLines,
  };
}

export interface OnThisDayMemory {
  yearsAgo: number;
  entry: DayEntry;
}

/**
 * Finds non-deleted entries from 1+ years ago on the same calendar month-day (MM-DD).
 */
export function findOnThisDayMemories(
  entries: DayEntry[],
  todayStr: string,
): OnThisDayMemory[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(todayStr)) return [];
  const todayYear = parseInt(todayStr.slice(0, 4), 10);
  const mmdd = todayStr.slice(5);
  const memories: OnThisDayMemory[] = [];
  for (const e of entries) {
    if (e.is_deleted || !/^\d{4}-\d{2}-\d{2}$/.test(e.date)) continue;
    if (e.date.slice(5) !== mmdd) continue;
    const entryYear = parseInt(e.date.slice(0, 4), 10);
    if (entryYear < todayYear) {
      memories.push({ yearsAgo: todayYear - entryYear, entry: e });
    }
  }
  return memories.sort((a, b) => a.yearsAgo - b.yearsAgo);
}
