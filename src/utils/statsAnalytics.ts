import { addDays, differenceInCalendarDays, format, getISODay, parseISO, subDays } from 'date-fns';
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

export interface DriverImpact {
  name: string;
  kind: 'tag' | 'emotion';
  count: number;
  avg: number;
  delta: number;
  pearsonR: number | null;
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
  dailySeries: { date: string; value: number; mood: number }[];
  dosageBuckets: HabitDosageBucket[];
}

export interface LinearRegressionResult {
  slope: number;
  intercept: number;
  r: number;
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
    const habitVal = e.habits?.[filter.categoryId];
    if (typeof habitVal === 'number' && habitVal > 0) return true;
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

export function computeLinearRegression(
  points: { x: number; y: number }[],
): LinearRegressionResult | null {
  if (points.length < 3) return null;
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const r = computePearsonCorrelation(xs, ys);
  if (r === null) return null;

  const n = points.length;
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
  const labels = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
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
    impacts.push({
      name: item.name,
      kind: item.kind,
      count: item.indices.length,
      avg,
      delta: avg - baseline,
      pearsonR,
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

  const moodBucket = (score: number): { id: string; label: string; color: string } => {
    if (score <= 2) return { id: 'mood::low', label: 'Low (1–2)', color: moodColors.low };
    if (score === 3) return { id: 'mood::neutral', label: 'Okay (3)', color: moodColors.neutral };
    if (score === 4) return { id: 'mood::good', label: 'Good (4)', color: moodColors.good };
    return { id: 'mood::great', label: 'Great (5)', color: moodColors.great };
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
    { id: 'mood::great', label: 'Great (5)', color: moodColors.great },
    { id: 'mood::good', label: 'Good (4)', color: moodColors.good },
    { id: 'mood::neutral', label: 'Okay (3)', color: moodColors.neutral },
    { id: 'mood::low', label: 'Low (1–2)', color: moodColors.low },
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
  const catMap = new Map<string, TagCategory>();
  for (const c of categories) {
    if (!c.is_deleted && (c.type === 'counter' || c.type === 'duration')) {
      catMap.set(c.id, c);
    }
  }

  // Also discover any habit keys logged directly on entries
  const habitIds = new Set<string>(catMap.keys());
  for (const e of entries) {
    if (!e.habits) continue;
    for (const key of Object.keys(e.habits)) {
      if (typeof e.habits[key] === 'number' && e.habits[key] > 0) {
        habitIds.add(key);
      }
    }
  }

  const results: HabitAnalytics[] = [];
  for (const habitId of habitIds) {
    const cat = catMap.get(habitId);
    const type: 'counter' | 'duration' = cat?.type === 'duration' ? 'duration' : 'counter';
    const name = cat?.name || habitId;
    const unit = cat?.unit?.trim() || (type === 'duration' ? 'min' : 'count');

    const dailySeries = entries.map((e) => ({
      date: e.date,
      value: typeof e.habits?.[habitId] === 'number' ? Math.max(0, e.habits[habitId]) : 0,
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
  const str = String(val);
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
  URL.revokeObjectURL(url);
}
