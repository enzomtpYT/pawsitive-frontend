import React from 'react';
import { fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OnThisDayCard } from '../OnThisDayCard';
import { StatsView } from '../StatsView';
import { shouldFireReminder } from '../../services/notificationService';
import { DEFAULT_PALETTES } from '../../theme/palettes';
import { DayEntry, Reminder, TagCategory } from '../../types/models';
import {
  classifyReliability,
  computeHabitBiometricMatrix,
  computeHealthBiometricInsights,
  computeMoodRecoveryModel,
  computePearsonPValue,
  computeRecapDigest,
  computeTimeOfDayMoodCurve,
  DailyHeartRatePoint,
  findOnThisDayMemories,
} from '../../utils/statsAnalytics';

function makeEntry(overrides: Partial<DayEntry> & { date: string; score: number }): DayEntry {
  return {
    id: crypto.randomUUID(),
    date: overrides.date,
    score: overrides.score,
    scores: overrides.scores ?? [overrides.score],
    score_timestamps: overrides.score_timestamps,
    palette_id: 'classic',
    notes: overrides.notes ?? null,
    tags: overrides.tags ?? [],
    emotions: overrides.emotions ?? [],
    images: overrides.images ?? [],
    audio_notes: overrides.audio_notes ?? [],
    health_metrics: overrides.health_metrics,
    habits: overrides.habits ?? {},
    created_at: 1000,
    updated_at: 1000,
    is_synced: true,
    is_deleted: false,
  };
}

function makeHabitCat(overrides: Partial<TagCategory> & { id: string; name: string }): TagCategory {
  return {
    id: overrides.id,
    name: overrides.name,
    description: '',
    type: overrides.type ?? 'counter',
    unit: overrides.unit ?? 'units',
    goal_value: overrides.goal_value ?? null,
    goal_period: overrides.goal_period ?? null,
    is_default: false,
    created_at: 1,
    updated_at: 1,
    is_synced: true,
    is_deleted: false,
  };
}

describe('Wave 4 Stats Studio 2.0, Zero-Knowledge Digests, On This Day & Smart Reminders', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('Statistical Rigor: Student t p-values & Reliability Classification', () => {
    it('computes accurate two-tailed p-values and reliability tiers', () => {
      // Strong correlation with n=12: t = 0.85 * sqrt(10 / (1 - 0.7225)) = 5.10 -> p < 0.001
      const pStrong = computePearsonPValue(0.85, 12);
      expect(pStrong).not.toBeNull();
      expect(pStrong!).toBeLessThan(0.001);
      expect(classifyReliability(pStrong, 12)).toBe('strong');

      // Weak correlation with n=10: not statistically significant
      const pWeak = computePearsonPValue(0.15, 10);
      expect(pWeak).not.toBeNull();
      expect(pWeak!).toBeGreaterThan(0.5);
      expect(classifyReliability(pWeak, 10)).toBe('moderate');

      // Low sample size (n < 7) is always classified as low_sample regardless of p
      expect(classifyReliability(0.01, 5)).toBe('low_sample');
      expect(computePearsonPValue(0.9, 2)).toBeNull();
    });
  });

  describe('Mood Recovery & Rebound Model', () => {
    it('ranks tags, habits, sleep >= 7h, and HRV >= 50ms that predict rebounding from <=2 to >=4', () => {
      const walkCat = makeHabitCat({ id: 'cat_walk', name: 'Walk', type: 'duration', unit: 'min' });
      const entries: DayEntry[] = [
        // Low event 1: has Outdoors + Walk + 8h sleep + 60ms HRV -> rebounds to 5
        makeEntry({
          date: '2026-06-01',
          score: 2,
          tags: ['Outdoors'],
          habits: { Walk: 30 },
          health_metrics: { sleep_minutes: 480, hrv_rmssd_ms: 60 },
        }),
        makeEntry({ date: '2026-06-02', score: 5 }),
        // Low event 2: has Outdoors + Walk + 7.5h sleep -> rebounds to 4 on t+2
        makeEntry({
          date: '2026-06-05',
          score: 1,
          tags: ['Outdoors'],
          habits: { Walk: 25 },
          health_metrics: { sleep_minutes: 450, hrv_rmssd_ms: 55 },
        }),
        makeEntry({ date: '2026-06-06', score: 3 }),
        makeEntry({ date: '2026-06-07', score: 4 }),
        // Low event 3: has LateScreen, no rebound
        makeEntry({
          date: '2026-06-10',
          score: 2,
          tags: ['LateScreen'],
          health_metrics: { sleep_minutes: 300, hrv_rmssd_ms: 28 },
        }),
        makeEntry({ date: '2026-06-11', score: 2 }),
        // Low event 4: has LateScreen, no rebound
        makeEntry({
          date: '2026-06-14',
          score: 2,
          tags: ['LateScreen'],
          health_metrics: { sleep_minutes: 310, hrv_rmssd_ms: 30 },
        }),
        makeEntry({ date: '2026-06-15', score: 2 }),
      ];

      const model = computeMoodRecoveryModel(entries, [walkCat]);
      expect(model.lowDayCount).toBe(4);
      expect(model.baselineReboundRate).toBeCloseTo(0.5, 2);

      const outdoors = model.predictors.find((p) => p.name === 'Outdoors');
      const lateScreen = model.predictors.find((p) => p.name === 'LateScreen');
      const sleep7h = model.predictors.find((p) => p.kind === 'sleep');
      const hrv50 = model.predictors.find((p) => p.kind === 'hrv');

      expect(outdoors?.reboundRate).toBe(1);
      expect(outdoors?.liftPct).toBeCloseTo(50, 1);
      expect(sleep7h?.reboundRate).toBe(1);
      expect(hrv50?.reboundRate).toBe(1);
      expect(lateScreen?.reboundRate).toBe(0);
      expect(lateScreen?.liftPct).toBeCloseTo(-50, 1);
    });
  });

  describe('Habit × Habit & Biometric Correlation Matrix', () => {
    it('computes pairwise r and significance across Mood, habits, Sleep, Steps, and HRV', () => {
      const water = makeHabitCat({ id: 'cat_water', name: 'Water', type: 'counter', unit: 'cups' });
      const entries: DayEntry[] = Array.from({ length: 10 }, (_, idx) => {
        const day = String(idx + 1).padStart(2, '0');
        const score = idx % 5 + 1;
        return makeEntry({
          date: `2026-06-${day}`,
          score,
          habits: { Water: score * 2 },
          health_metrics: {
            sleep_minutes: 360 + score * 30,
            steps: 4000 + score * 1500,
            hrv_rmssd_ms: 30 + score * 10,
          },
        });
      });

      const matrix = computeHabitBiometricMatrix(entries, [water]);
      expect(matrix.labels).toEqual(['Mood', 'Water', 'Sleep (h)', 'Steps', 'HRV (ms)']);

      const moodWater = matrix.cells.find((c) => c.row === 0 && c.col === 1);
      expect(moodWater?.r).toBeCloseTo(1, 4);
      expect(moodWater?.reliability).toBe('strong');

      const moodSleep = matrix.cells.find((c) => c.row === 0 && c.col === 2);
      expect(moodSleep?.r).toBeCloseTo(1, 4);
    });
  });

  describe('Time-of-Day Mood Curve', () => {
    it('buckets timestamped check-ins into Morning, Afternoon, Evening, and Night', () => {
      const entries: DayEntry[] = [
        makeEntry({
          date: '2026-06-15',
          score: 4,
          scores: [5, 3, 4, 2],
          score_timestamps: [
            new Date(2026, 5, 15, 8, 30).getTime(), // Morning -> 5
            new Date(2026, 5, 15, 14, 0).getTime(), // Afternoon -> 3
            new Date(2026, 5, 15, 19, 15).getTime(), // Evening -> 4
            new Date(2026, 5, 15, 23, 45).getTime(), // Night -> 2
          ],
        }),
        makeEntry({
          date: '2026-06-16',
          score: 3,
          scores: [3],
          score_timestamps: [new Date(2026, 5, 16, 9, 0).getTime()], // Morning -> 3
        }),
      ];

      const curve = computeTimeOfDayMoodCurve(entries);
      expect(curve.totalTimestamped).toBe(5);
      expect(curve.buckets.find((b) => b.id === 'morning')).toMatchObject({ avgMood: 4, count: 2 });
      expect(curve.buckets.find((b) => b.id === 'afternoon')).toMatchObject({ avgMood: 3, count: 1 });
      expect(curve.buckets.find((b) => b.id === 'evening')).toMatchObject({ avgMood: 4, count: 1 });
      expect(curve.buckets.find((b) => b.id === 'night')).toMatchObject({ avgMood: 2, count: 1 });
    });
  });

  describe('Sleep, Steps & HRV × Mood Biometric Insights', () => {
    it('merges entry health_metrics HRV with backend dailyHr avg_hrv_rmssd and fits regressions', () => {
      const entries: DayEntry[] = [
        makeEntry({
          date: '2026-06-01',
          score: 2,
          health_metrics: { sleep_minutes: 330, steps: 3000, hrv_rmssd_ms: 32 },
        }),
        makeEntry({
          date: '2026-06-02',
          score: 3,
          health_metrics: { sleep_minutes: 420, steps: 6500 },
        }),
        makeEntry({
          date: '2026-06-03',
          score: 5,
          health_metrics: { sleep_minutes: 510, steps: 11000, hrv_rmssd_ms: 70 },
        }),
      ];
      const dailyHr: DailyHeartRatePoint[] = [
        {
          date: '2026-06-02',
          min_bpm: 55,
          avg_bpm: 72,
          max_bpm: 120,
          resting_bpm: 58,
          sample_count: 100,
          zone_resting_min: 60,
          zone_light_min: 30,
          zone_cardio_min: 10,
          zone_peak_min: 0,
          avg_hrv_rmssd: 50,
        },
      ];

      const insights = computeHealthBiometricInsights(entries, dailyHr);
      expect(insights.sleepVsMood.points).toHaveLength(3);
      expect(insights.sleepVsMood.regression?.r).toBeGreaterThan(0.95);
      expect(insights.stepsVsMood.points).toHaveLength(3);
      expect(insights.stepsVsMood.regression?.r).toBeGreaterThan(0.95);
      expect(insights.hrvTimeline).toHaveLength(3);
      expect(insights.hrvVsMood.avgHrvMs).toBeCloseTo(50.7, 1);
      expect(insights.hrvVsMood.regression?.r).toBeGreaterThan(0.95);
    });
  });

  describe('Local Zero-Knowledge Weekly/Monthly Recap Digest', () => {
    it('generates deterministic weekly recap with mood delta, consistency, booster, and biometric callouts', () => {
      const refDate = new Date(2026, 5, 20); // 2026-06-20
      const entries: DayEntry[] = [
        // Prior week: avg 2.5
        makeEntry({ date: '2026-06-10', score: 2 }),
        makeEntry({ date: '2026-06-11', score: 3 }),
        // Current week: avg 4.5
        makeEntry({
          date: '2026-06-15',
          score: 5,
          tags: ['Hiking'],
          health_metrics: { sleep_minutes: 480, hrv_rmssd_ms: 66 },
        }),
        makeEntry({
          date: '2026-06-16',
          score: 5,
          tags: ['Hiking'],
          health_metrics: { sleep_minutes: 470, hrv_rmssd_ms: 64 },
        }),
        makeEntry({ date: '2026-06-17', score: 4 }),
        makeEntry({ date: '2026-06-18', score: 4 }),
      ];

      const digest = computeRecapDigest(entries, [], 'weekly', refDate);
      expect(digest.loggedDays).toBe(4);
      expect(digest.avgMood).toBeCloseTo(4.5, 2);
      expect(digest.moodDelta).toBeCloseTo(2.0, 2);
      expect(digest.topBooster?.name).toBe('Hiking');
      expect(digest.sleepCallout).toContain('sleep');
      expect(digest.hrvCallout).toContain('HRV');
      expect(digest.headline).toContain('up +2.00');
    });
  });

  describe('On This Day Memory Flashback', () => {
    it('finds prior-year memories on the same MM-DD and renders clickable OnThisDayCard', () => {
      const onSelectDate = vi.fn();
      const entries: DayEntry[] = [
        makeEntry({ date: '2026-06-20', score: 4, notes: 'Today entry' }),
        makeEntry({
          date: '2025-06-20',
          score: 5,
          notes: 'Road trip along the coast',
          tags: ['Travel'],
        }),
        makeEntry({ date: '2024-06-20', score: 3, notes: 'Quiet rainy afternoon' }),
        makeEntry({ date: '2025-06-19', score: 4, notes: 'Wrong day' }),
      ];

      const found = findOnThisDayMemories(entries, '2026-06-20');
      expect(found.map((m) => m.yearsAgo)).toEqual([1, 2]);

      const { getByText } = render(
        <OnThisDayCard
          entries={entries}
          palette={DEFAULT_PALETTES[0]}
          todayStr="2026-06-20"
          onSelectDate={onSelectDate}
        />,
      );

      expect(getByText('On This Day')).toBeTruthy();
      expect(getByText(/1 year ago · 2025-06-20/i)).toBeTruthy();
      expect(getByText(/Road trip along the coast/i)).toBeTruthy();

      fireEvent.click(getByText(/Road trip along the coast/i));
      expect(onSelectDate).toHaveBeenCalledWith('2025-06-20');
    });
  });

  describe('Smart Reminders (days & skip_if_logged)', () => {
    it('honors ISO weekday filter and skip_if_logged flag', () => {
      const wednesdayEvening = new Date(2026, 5, 17, 20, 0, 0); // Wed = ISO day 3
      const rem: Reminder = {
        id: 'rem-1',
        title: 'Check-in',
        body: 'Log mood',
        time: '20:00',
        days: [1, 3, 5],
        skip_if_logged: true,
        is_enabled: true,
        created_at: 1,
        updated_at: 1,
        is_synced: true,
        is_deleted: false,
      };

      // Fires on matching day/time when today is NOT logged
      expect(shouldFireReminder(rem, wednesdayEvening, false)).toBe(true);
      // Skips when skip_if_logged=true and today IS already logged
      expect(shouldFireReminder(rem, wednesdayEvening, true)).toBe(false);
      // Skips on non-matching weekday (Thu = ISO day 4)
      const thursdayEvening = new Date(2026, 5, 18, 20, 0, 0);
      expect(shouldFireReminder(rem, thursdayEvening, false)).toBe(false);
      // Fires even if today logged when skip_if_logged=false
      expect(shouldFireReminder({ ...rem, skip_if_logged: false }, wednesdayEvening, true)).toBe(
        true,
      );
    });
  });

  describe('StatsView Studio 2.0 Integration', () => {
    it('renders Recap Digest, Time-of-Day curve, Recovery Model, Correlation Matrix, and Habit Goal completion', () => {
      const waterCat = makeHabitCat({
        id: 'cat_water',
        name: 'Hydration',
        type: 'counter',
        unit: 'cups',
        goal_value: 8,
        goal_period: 'daily',
      });
      const today = new Date();
      const fmt = (daysAgo: number) => {
        const d = new Date(today);
        d.setDate(d.getDate() - daysAgo);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      };

      const entries: DayEntry[] = [
        makeEntry({
          date: fmt(3),
          score: 2,
          scores: [2],
          score_timestamps: [new Date(2026, 5, 10, 9, 0).getTime()],
          tags: ['Walk'],
          habits: { Hydration: 4 },
          health_metrics: { sleep_minutes: 390, steps: 4500, hrv_rmssd_ms: 40 },
        }),
        makeEntry({
          date: fmt(2),
          score: 4,
          scores: [4],
          score_timestamps: [new Date(2026, 5, 11, 14, 0).getTime()],
          tags: ['Walk'],
          habits: { Hydration: 8 },
          health_metrics: { sleep_minutes: 460, steps: 9000, hrv_rmssd_ms: 62 },
        }),
        makeEntry({
          date: fmt(1),
          score: 5,
          scores: [5],
          score_timestamps: [new Date(2026, 5, 12, 19, 30).getTime()],
          tags: ['Walk'],
          habits: { Hydration: 9 },
          health_metrics: { sleep_minutes: 490, steps: 11200, hrv_rmssd_ms: 68 },
        }),
      ];

      const { getByText, getByRole } = render(
        <StatsView
          entries={entries}
          palette={DEFAULT_PALETTES[0]}
          categories={[waterCat]}
          tags={[]}
        />,
      );

      // Overview: Recap Digest Card
      expect(getByText('Weekly Recap Digest')).toBeTruthy();
      fireEvent.click(getByText('Monthly'));
      expect(getByText('Monthly Recap Digest')).toBeTruthy();

      // Trends tab: Time-of-Day Mood Curve
      fireEvent.click(getByRole('tab', { name: /Trends/i }));
      expect(getByText('Time-of-Day Mood Curve')).toBeTruthy();

      // Drivers tab: Mood Recovery Model + Correlation Matrix
      fireEvent.click(getByRole('tab', { name: /Drivers/i }));
      expect(getByText(/Mood Recovery & Rebound Model/i)).toBeTruthy();
      expect(getByText(/Habit & Biometric Correlation Matrix/i)).toBeTruthy();

      // Habits & Biometrics tab: Goal Completion Ring + HRV/Sleep/Steps cards
      fireEvent.click(getByRole('tab', { name: /Habits & Biometrics/i }));
      expect(getByText('Goal Completion')).toBeTruthy();
      expect(getByText(/HRV, Sleep & Activity Correlations/i)).toBeTruthy();
      expect(getByText(/Sleep Duration × Mood/i)).toBeTruthy();
      expect(getByText(/Steps × Mood/i)).toBeTruthy();
    });
  });
});
