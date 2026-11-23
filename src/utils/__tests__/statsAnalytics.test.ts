import { describe, expect, it } from 'vitest';
import { DayEntry, TagCategory } from '../../types/models';
import {
  buildAnalyticsCsv,
  computeActivityEmotionMoodSankey,
  computeBiometricCorrelation,
  computeDriverImpacts,
  computeHabitAnalytics,
  computeLinearRegression,
  computeMoodTimeline,
  computeOverviewMetrics,
  computePearsonCorrelation,
  DailyHeartRatePoint,
  filterEntriesByRange,
  getActiveSortedEntries,
} from '../statsAnalytics';

function makeEntry(overrides: Partial<DayEntry> & { date: string; score: number }): DayEntry {
  return {
    id: `entry_${overrides.date}`,
    date: overrides.date,
    score: overrides.score,
    scores: overrides.scores ?? [overrides.score],
    palette_id: 'classic',
    notes: null,
    tags: overrides.tags ?? [],
    emotions: overrides.emotions ?? [],
    images: [],
    habits: overrides.habits ?? {},
    created_at: 1000,
    updated_at: 1000,
    is_synced: true,
    is_deleted: false,
  };
}

describe('statsAnalytics engine', () => {
  it('computes Pearson correlation and linear regression accurately', () => {
    const rPos = computePearsonCorrelation([1, 2, 3, 4, 5], [2, 4, 6, 8, 10]);
    expect(rPos).toBeCloseTo(1, 5);

    const rNeg = computePearsonCorrelation([1, 2, 3, 4], [8, 6, 4, 2]);
    expect(rNeg).toBeCloseTo(-1, 5);

    expect(computePearsonCorrelation([1, 2], [2, 4])).toBeNull();
    expect(computePearsonCorrelation([5, 5, 5], [1, 2, 3])).toBeNull();

    const reg = computeLinearRegression([
      { x: 60, y: 5 },
      { x: 70, y: 4 },
      { x: 80, y: 3 },
      { x: 90, y: 2 },
    ]);
    expect(reg).not.toBeNull();
    expect(reg?.r).toBeCloseTo(-1, 5);
    expect(reg?.slope).toBeCloseTo(-0.1, 5);
  });

  it('computes overview streaks, consistency, period-over-period delta, and intra-day swing', () => {
    const ref = new Date('2026-05-10T12:00:00Z');
    const entries = getActiveSortedEntries([
      makeEntry({ date: '2026-04-05', score: 2 }),
      makeEntry({ date: '2026-04-06', score: 2 }),
      makeEntry({ date: '2026-05-08', score: 4, scores: [2, 5] }),
      makeEntry({ date: '2026-05-09', score: 5, scores: [4, 5] }),
      makeEntry({ date: '2026-05-10', score: 4, scores: [4] }),
    ]);

    const slice = filterEntriesByRange(entries, '30d', ref);
    expect(slice.current).toHaveLength(3);
    expect(slice.previous).toHaveLength(2);

    const overview = computeOverviewMetrics(
      slice.current,
      slice.previous,
      entries,
      slice.spanDays,
      ref,
    );
    expect(overview.currentStreak).toBe(3);
    expect(overview.bestStreak).toBe(3);
    expect(overview.avgMood).toBeCloseTo(13 / 3, 4);
    expect(overview.prevAvgMood).toBeCloseTo(2, 4);
    expect(overview.moodDelta).toBeCloseTo(13 / 3 - 2, 4);
    expect(overview.multiScoreDays).toBe(2);
    expect(overview.avgIntraDaySwing).toBeCloseTo(2, 4); // (3 + 1) / 2
  });

  it('computes rolling 7d moving averages on timeline', () => {
    const entries = [
      makeEntry({ date: '2026-05-01', score: 2 }),
      makeEntry({ date: '2026-05-02', score: 4 }),
      makeEntry({ date: '2026-05-03', score: 3 }),
      makeEntry({ date: '2026-05-04', score: 5 }),
    ];
    const tl = computeMoodTimeline(entries);
    expect(tl[0].ma7).toBeNull();
    expect(tl[2].ma7).toBeCloseTo(3, 2);
    expect(tl[3].ma7).toBeCloseTo(3.5, 2);
  });

  it('computes same-day and Lag-1 next-day driver impacts and acyclic Sankey DAG', () => {
    const entries = [
      makeEntry({ date: '2026-05-01', score: 5, tags: ['Run'], emotions: ['Joy'] }),
      makeEntry({ date: '2026-05-02', score: 4, tags: ['Work'], emotions: ['Calm'] }),
      makeEntry({ date: '2026-05-03', score: 5, tags: ['Run'], emotions: ['Joy'] }),
      makeEntry({ date: '2026-05-04', score: 4, tags: ['Late Night'], emotions: ['Tired'] }),
      makeEntry({ date: '2026-05-05', score: 2, tags: ['Work'], emotions: ['Tired'] }),
      makeEntry({ date: '2026-05-06', score: 3, tags: ['Late Night'], emotions: ['Calm'] }),
      makeEntry({ date: '2026-05-07', score: 1, tags: ['Work'], emotions: ['Stress'] }),
    ];

    const impacts = computeDriverImpacts(entries, 2, 'tags');
    const run = impacts.find((d) => d.name === 'Run');
    const late = impacts.find((d) => d.name === 'Late Night');
    expect(run).toBeDefined();
    expect(run!.delta).toBeGreaterThan(0);
    expect(run!.nextDayCount).toBe(2);
    expect(run!.nextDayAvg).toBe(4);

    expect(late).toBeDefined();
    expect(late!.nextDayCount).toBe(2);
    expect(late!.nextDayAvg).toBe(1.5); // Day after Late Night averaged 1.5!
    expect(late!.nextDayDelta!).toBeLessThan(0);

    const sankey = computeActivityEmotionMoodSankey(entries, {
      low: '#f00',
      neutral: '#ff0',
      good: '#0f0',
      great: '#0ff',
    });
    expect(sankey.nodes.length).toBeGreaterThan(0);
    expect(sankey.links.length).toBeGreaterThan(0);
    // All node names are layer-prefixed so no cycle can exist
    expect(sankey.nodes.every((n) => /^(act|emo|mood)::/.test(n.name))).toBe(true);
  });

  it('computes habit dosage buckets and biometric mood correlation + CSV export', () => {
    const categories: TagCategory[] = [
      {
        id: 'cat_walk',
        name: 'Walking',
        description: '',
        type: 'duration',
        unit: 'min',
        is_default: false,
        created_at: 1,
        updated_at: 1,
        is_synced: true,
        is_deleted: false,
      },
    ];
    const entries = [
      makeEntry({ date: '2026-05-01', score: 2, habits: { cat_walk: 0 } }),
      makeEntry({ date: '2026-05-02', score: 3, habits: { cat_walk: 20 } }),
      makeEntry({ date: '2026-05-03', score: 4, habits: { cat_walk: 45 } }),
      makeEntry({ date: '2026-05-04', score: 5, habits: { cat_walk: 70 } }),
    ];

    const habits = computeHabitAnalytics(entries, categories, 4, new Date('2026-05-04T12:00:00Z'));
    expect(habits).toHaveLength(1);
    expect(habits[0].totalValue).toBe(135);
    expect(habits[0].activeDays).toBe(3);
    expect(habits[0].currentStreak).toBe(3);
    expect(habits[0].pearsonR).toBeGreaterThan(0.95);
    expect(habits[0].dosageBuckets.length).toBeGreaterThanOrEqual(2);

    const dailyHr: DailyHeartRatePoint[] = [
      {
        date: '2026-05-01',
        min_bpm: 72,
        avg_bpm: 88,
        max_bpm: 130,
        resting_bpm: 74,
        sample_count: 100,
        zone_resting_min: 30,
        zone_light_min: 10,
        zone_cardio_min: 5,
        zone_peak_min: 0,
      },
      {
        date: '2026-05-02',
        min_bpm: 66,
        avg_bpm: 82,
        max_bpm: 120,
        resting_bpm: 68,
        sample_count: 100,
        zone_resting_min: 35,
        zone_light_min: 12,
        zone_cardio_min: 4,
        zone_peak_min: 0,
      },
      {
        date: '2026-05-03',
        min_bpm: 60,
        avg_bpm: 76,
        max_bpm: 148,
        resting_bpm: 62,
        sample_count: 100,
        zone_resting_min: 40,
        zone_light_min: 15,
        zone_cardio_min: 8,
        zone_peak_min: 3,
      },
    ];

    const bio = computeBiometricCorrelation(entries, dailyHr, '2026-05-01', '2026-05-04');
    expect(bio.daysWithHr).toBe(3);
    expect(bio.overlapDays).toBe(3);
    expect(bio.peakBpm).toBe(148);
    expect(bio.restingVsMood.regression?.r).toBeCloseTo(-1, 5);

    const csv = buildAnalyticsCsv(entries, dailyHr);
    expect(csv).toContain('date,mood_score,intra_day_scores');
    expect(csv).toContain('2026-05-03,4,4');
  });
});
