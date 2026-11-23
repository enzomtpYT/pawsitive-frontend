import React from 'react';
import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { StatsView } from '../StatsView';
import { DEFAULT_PALETTES } from '../../theme/palettes';
import { DayEntry, TagCategory, TagItem } from '../../types/models';

const sampleCategories: TagCategory[] = [
  {
    id: 'cat_walk',
    name: 'Walking',
    description: 'Daily walk duration',
    type: 'duration',
    unit: 'min',
    is_default: false,
    created_at: 1,
    updated_at: 1,
    is_synced: true,
    is_deleted: false,
  },
];

const sampleTags: TagItem[] = [
  {
    id: 'tag_1',
    name: 'Coding',
    category_id: 'cat_act',
    is_custom: false,
    created_at: 1,
    updated_at: 1,
    is_synced: true,
    is_deleted: false,
  },
];

const todayIso = new Date().toISOString().slice(0, 10);
const yesterdayIso = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);

const sampleEntries: DayEntry[] = [
  {
    id: 'e1',
    date: yesterdayIso,
    score: 4,
    scores: [3, 4],
    palette_id: 'classic',
    notes: 'Good day',
    tags: ['Coding'],
    emotions: ['Calm'],
    images: [],
    habits: { cat_walk: 45 },
    created_at: 1,
    updated_at: 1,
    is_synced: true,
    is_deleted: false,
  },
  {
    id: 'e2',
    date: todayIso,
    score: 5,
    scores: [4, 5],
    palette_id: 'classic',
    notes: 'Great day',
    tags: ['Coding'],
    emotions: ['Joy'],
    images: [],
    habits: { cat_walk: 60 },
    created_at: 2,
    updated_at: 2,
    is_synced: true,
    is_deleted: false,
  },
];

describe('StatsView ECharts Analytics Studio', () => {
  it('renders Overview and switches cleanly across all 4 sub-tabs', () => {
    const { container, getByRole } = render(
      <StatsView
        entries={sampleEntries}
        palette={DEFAULT_PALETTES[0]}
        categories={sampleCategories}
        tags={sampleTags}
      />,
    );

    expect(container.textContent).toContain('Statistics & Insights');
    expect(container.textContent).toContain('Mood Trajectory & Moving Averages');
    expect(container.textContent).toContain('Average Mood');
    expect(container.textContent).toContain('Mood Volatility');

    // Trends & Calendar tab
    fireEvent.click(getByRole('tab', { name: /Trends & Calendar/i }));
    expect(container.textContent).toContain('Annual Mood Heatmap');
    expect(container.textContent).toContain('Intra-Day Mood Spread');
    expect(container.textContent).toContain('Weekday × Mood Matrix');

    // Drivers & Correlations tab
    fireEvent.click(getByRole('tab', { name: /Drivers & Correlations/i }));
    expect(container.textContent).toContain('Mood Boosters & Drainers');
    expect(container.textContent).toContain('Next-Day Carryover (Lag-1)');
    expect(container.textContent).toContain('Activity → Emotion → Mood Flow');

    // Habits & Biometrics tab
    fireEvent.click(getByRole('tab', { name: /Habits & Biometrics/i }));
    expect(container.textContent).toContain('Habit Volume & Dosage Correlation');
    expect(container.textContent).toContain('Walking');
    expect(container.textContent).toContain('Biometrics & Heart Rate Correlation');
  });
});
