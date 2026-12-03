import React from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommandPalette } from '../CommandPalette';
import { CalendarView } from '../CalendarView';
import { applyMarkdownFormat, DayDetailPanel } from '../DayDetailPanel';
import { DiaryView } from '../DiaryView';
import { HeartRateView } from '../HeartRateView';
import { VaultUnlockModal } from '../VaultUnlockModal';
import {
  buildWidgetOverlayUrl,
  resolveActiveImageThreshold,
  WidgetOverlayView,
} from '../WidgetOverlayView';
import { E2eeService } from '../../services/e2eeService';
import { pruneStaleNotificationKeys } from '../../services/notificationService';
import { DEFAULT_PALETTES } from '../../theme/palettes';
import { DayEntry, TagCategory } from '../../types/models';
import { buildRouteUrl, parseRouteFromLocation } from '../../utils/urlRouting';

function makeEntry(overrides: Partial<DayEntry> & { date: string; score: number }): DayEntry {
  return {
    id: crypto.randomUUID(),
    date: overrides.date,
    score: overrides.score,
    scores: overrides.scores ?? [overrides.score],
    palette_id: 'classic',
    notes: overrides.notes ?? null,
    tags: overrides.tags ?? [],
    emotions: overrides.emotions ?? [],
    images: overrides.images ?? [],
    habits: overrides.habits ?? {},
    created_at: 1000,
    updated_at: 1000,
    is_synced: true,
    is_deleted: false,
  };
}

describe('Sprint 3 Power-User QoL, Mobile Parity, OBS v2 & Accessibility', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('URL Deep-Linking', () => {
    it('parses and builds routes with tab, date, statsTab, and statsRange', () => {
      const parsed = parseRouteFromLocation(
        '/',
        '?tab=stats&date=2026-05-10&statsTab=drivers&statsRange=30d',
      );
      expect(parsed).toEqual({
        tab: 'stats',
        date: '2026-05-10',
        statsTab: 'drivers',
        statsRange: '30d',
      });

      expect(parseRouteFromLocation('/ui/widgets', '')).toEqual({
        tab: 'heart_rate',
        date: undefined,
        statsTab: undefined,
        statsRange: undefined,
      });

      const url = buildRouteUrl({
        tab: 'stats',
        date: '2026-05-10',
        statsTab: 'drivers',
        statsRange: '30d',
      });
      expect(url).toBe('/?tab=stats&date=2026-05-10&statsTab=drivers&statsRange=30d');
      expect(buildRouteUrl({ tab: 'calendar' })).toBe('/');
    });
  });

  describe('Command Palette', () => {
    it('supports searching journal notes, jumping to ISO dates, quick mood, and locking vault', () => {
      const onClose = vi.fn();
      const onNavigateTab = vi.fn();
      const onSelectDate = vi.fn();
      const onQuickLogMood = vi.fn();
      const onLockVault = vi.fn();
      const onSwitchTheme = vi.fn();
      const onSyncNow = vi.fn();

      const entries = [
        makeEntry({ date: '2026-05-03', score: 5, notes: 'Hiked mountain trail at sunrise' }),
      ];

      const { getByLabelText, getByText } = render(
        <CommandPalette
          isOpen
          onClose={onClose}
          entries={entries}
          todayStr="2026-05-10"
          vaultUnlocked
          onNavigateTab={onNavigateTab}
          onSelectDate={onSelectDate}
          onQuickLogMood={onQuickLogMood}
          onLockVault={onLockVault}
          onSwitchTheme={onSwitchTheme}
          onSyncNow={onSyncNow}
        />,
      );

      const input = getByLabelText('Search commands and journal entries');

      // Search journal notes
      fireEvent.change(input, { target: { value: 'mountain trail' } });
      fireEvent.click(getByText(/2026-05-03/));
      expect(onSelectDate).toHaveBeenCalledWith('2026-05-03');
      expect(onClose).toHaveBeenCalled();

      // Jump directly to a typed date
      fireEvent.change(input, { target: { value: '2026-04-01' } });
      fireEvent.click(getByText('Open 2026-04-01'));
      expect(onSelectDate).toHaveBeenCalledWith('2026-04-01');

      // Lock vault action
      fireEvent.change(input, { target: { value: 'lock e2ee' } });
      fireEvent.click(getByText('Lock E2EE Vault'));
      expect(onLockVault).toHaveBeenCalledTimes(1);
    });
  });

  describe('Recovery Kit UI in VaultUnlockModal', () => {
    it('switches to Recovery Kit tab and calls E2eeService.unlockWithRecoveryKit', async () => {
      const unlockSpy = vi.spyOn(E2eeService, 'unlockWithRecoveryKit').mockResolvedValueOnce(true);
      const onUnlocked = vi.fn().mockResolvedValue(undefined);
      const onClose = vi.fn();

      const { getByRole, getByLabelText } = render(
        <VaultUnlockModal isOpen onClose={onClose} onUnlocked={onUnlocked} />,
      );

      fireEvent.click(getByRole('tab', { name: /Recovery Kit/i }));
      fireEvent.change(getByLabelText('Recovery kit JSON'), {
        target: { value: '{"version":1,"phrase":{"salt":"a","iv":"b","blob":"c"}}' },
      });
      fireEvent.change(getByLabelText('Vault password'), {
        target: { value: 'my-secret-passphrase' },
      });
      fireEvent.click(getByRole('button', { name: /Unlock with Kit/i }));

      await waitFor(() => {
        expect(unlockSpy).toHaveBeenCalledWith(
          '{"version":1,"phrase":{"salt":"a","iv":"b","blob":"c"}}',
          'my-secret-passphrase',
        );
        expect(onUnlocked).toHaveBeenCalledTimes(1);
        expect(onClose).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe('Markdown Toolbar in DayDetailPanel', () => {
    it('formats bold, italic, strike, bullet, numbered, and link selections accurately', () => {
      expect(applyMarkdownFormat('hello world', 6, 11, 'bold').nextText).toBe('hello **world**');
      expect(applyMarkdownFormat('hello world', 6, 11, 'italic').nextText).toBe('hello *world*');
      expect(applyMarkdownFormat('hello world', 6, 11, 'strike').nextText).toBe('hello ~~world~~');
      expect(applyMarkdownFormat('item1\nitem2', 0, 11, 'bullet').nextText).toBe('- item1\n- item2');
      expect(applyMarkdownFormat('a\nb', 0, 3, 'numbered').nextText).toBe('1. a\n2. b');
      expect(applyMarkdownFormat('docs', 0, 4, 'link').nextText).toBe('[docs](https://)');
    });

    it('renders formatting toolbar in DayDetailPanel Edit mode and applies bold to notes', () => {
      const { getByRole, getByPlaceholderText } = render(
        <DayDetailPanel
          date="2026-05-10"
          entry={null}
          palette={DEFAULT_PALETTES[0]}
          categories={[]}
          tags={[]}
          onSave={vi.fn().mockResolvedValue(undefined)}
          onDelete={vi.fn().mockResolvedValue(undefined)}
          onCreateTag={vi.fn().mockResolvedValue(undefined)}
          onClose={vi.fn()}
        />,
      );

      fireEvent.click(getByRole('button', { name: 'Edit' }));
      expect(getByRole('toolbar', { name: 'Markdown formatting toolbar' })).not.toBeNull();

      const textarea = getByPlaceholderText(/Markdown supported/i) as HTMLTextAreaElement;
      fireEvent.click(getByRole('button', { name: 'Bold' }));
      expect(textarea.value).toBe('**bold text**');
    });
  });

  describe('DiaryView Mobile Parity & Bulk Actions', () => {
    it('renders photo thumbnails, habit pills, >12 tags, date filtering, and bulk tagging', async () => {
      const categories: TagCategory[] = [
        {
          id: 'cat_water',
          name: 'Water Intake',
          description: '',
          type: 'counter',
          unit: 'cups',
          is_default: false,
          created_at: 1,
          updated_at: 1,
          is_synced: true,
          is_deleted: false,
        },
      ];
      const manyTags = Array.from({ length: 15 }, (_, i) => `Tag${i + 1}`);
      const entries: DayEntry[] = [
        makeEntry({
          date: '2026-05-01',
          score: 4,
          scores: [2, 4, 5],
          notes: 'Sunny day',
          tags: manyTags,
          habits: { 'Water Intake': 7 },
          images: ['data:image/png;base64,iVBORw0KGgo='],
        }),
        makeEntry({
          date: '2026-05-08',
          score: 5,
          notes: 'Calm evening',
          tags: ['Tag1'],
        }),
      ];

      const onBulkTag = vi.fn().mockResolvedValue(undefined);
      const { container, getByRole, getByLabelText, getByText } = render(
        <DiaryView
          entries={entries}
          palette={DEFAULT_PALETTES[0]}
          categories={categories}
          selectedDate="2026-05-01"
          onSelectDate={vi.fn()}
          onBulkTag={onBulkTag}
        />,
      );

      // Habit summary pill & photo thumbnail & all 15 tags rendered (no 12-tag cap)
      expect(container.textContent).toContain('Water Intake: 7 cups');
      expect(container.querySelector('img[alt*="Memory 1"]')).not.toBeNull();
      expect(container.textContent).toContain('#Tag15');

      // Date range filter
      fireEvent.change(getByLabelText('Filter from date'), { target: { value: '2026-05-05' } });
      expect(container.textContent).toContain('Calm evening');
      expect(container.textContent).not.toContain('Sunny day');

      // Bulk selection & bulk tag
      fireEvent.click(getByRole('button', { name: /Select/i }));
      fireEvent.click(getByText(/Select All/i));
      fireEvent.change(getByLabelText('Bulk tag name'), { target: { value: 'Reviewed' } });
      fireEvent.click(getByRole('button', { name: 'Add Tag' }));

      await waitFor(() => {
        expect(onBulkTag).toHaveBeenCalledWith(['2026-05-08'], 'Reviewed');
      });
    });
  });

  describe('CalendarView Accessibility', () => {
    it('renders calendar day cells as semantic buttons with aria-labels and Today button', () => {
      const onSelectDate = vi.fn();
      const { container, getByTitle } = render(
        <CalendarView
          entries={[]}
          palette={DEFAULT_PALETTES[0]}
          selectedDate="2026-05-10"
          onSelectDate={onSelectDate}
          onRefresh={vi.fn()}
        />,
      );

      const dayButtons = container.querySelectorAll('button.day-cell');
      expect(dayButtons.length).toBeGreaterThan(27);
      expect(dayButtons[0].getAttribute('aria-label')).toBeTruthy();

      fireEvent.click(getByTitle('Jump to Today'));
      expect(onSelectDate).toHaveBeenCalledTimes(1);
    });
  });

  describe('OBS Overlay Studio v2 (Edit, Thresholds, Share Token)', () => {
    it('builds token-aware overlay URLs and resolves safe BPM image thresholds', () => {
      expect(buildWidgetOverlayUrl('https://obs.example', 'w-1', null)).toBe(
        'https://obs.example/widget/view/w-1',
      );
      expect(buildWidgetOverlayUrl('https://obs.example', 'w-1', 'sec_tok_9')).toBe(
        'https://obs.example/widget/view/w-1?token=sec_tok_9',
      );

      const thresholds = [
        { min_bpm: 100, image_url: 'https://cdn.example/warm.png' },
        { min_bpm: 140, image_url: 'https://cdn.example/fire.png' },
        { min_bpm: 150, image_url: 'javascript:alert(1)' },
      ];
      expect(resolveActiveImageThreshold(80, thresholds)).toBeNull();
      expect(resolveActiveImageThreshold(120, thresholds)).toBe('https://cdn.example/warm.png');
      expect(resolveActiveImageThreshold(165, thresholds)).toBe('https://cdn.example/fire.png');
    });

    it('renders matched image_thresholds in WidgetOverlayView', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          widget: {
            id: 'w-img-1',
            name: 'Fire Overlay',
            configuration: {
              show_heart_animation: true,
              show_bpm_label: true,
              font_size: 64,
              image_thresholds: [
                { min_bpm: 130, image_url: 'https://cdn.example/high-hr.png' },
              ],
            },
          },
          latest_heart_rate: 148,
        }),
      } as unknown as Response);

      const { findByText, container } = render(<WidgetOverlayView widgetId="w-img-1" />);
      await findByText('148');

      const img = container.querySelector('img.telemetry-widget-threshold-img');
      expect(img).not.toBeNull();
      expect(img?.getAttribute('src')).toBe('https://cdn.example/high-hr.png');
      expect(fetchSpy).toHaveBeenCalled();
    });

    it('supports in-place overlay editing via PUT /widgets/{id} and share token rotation', async () => {
      const existingWidget = {
        id: 'w-edit-42',
        name: 'My Stream HR',
        type: 'heart_rate',
        share_token: 'tok_v1',
        created_at: 1,
        updated_at: 1,
        configuration: {
          text_color: '#00E5FF',
          font_family: 'Inter, system-ui, sans-serif',
          font_size: 96,
          show_heart_animation: true,
          show_bpm_label: true,
          background_color: 'transparent',
          range_colors: [],
          image_thresholds: [],
          sound_alert_bpm: 155,
          sound_url: null,
          custom_css: null,
        },
      };

      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = String(input);
        if (url.includes('/widgets/w-edit-42/rotate-token') && init?.method === 'POST') {
          return new Response(
            JSON.stringify({ widget: { ...existingWidget, share_token: 'tok_v2' } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/widgets/w-edit-42') && init?.method === 'PUT') {
          return new Response(
            JSON.stringify({ widget: { ...existingWidget, name: 'My Stream HR' } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/widgets')) {
          return new Response(JSON.stringify([existingWidget]), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
      });

      const { getByRole, findByText } = render(<HeartRateView />);
      fireEvent.click(getByRole('tab', { name: /OBS Overlays/i }));
      await findByText('My Stream HR');

      // Click Edit and save in-place -> PUT /widgets/w-edit-42
      fireEvent.click(getByRole('button', { name: /^edit\s*Edit$/i }));
      fireEvent.click(getByRole('button', { name: /Save Changes/i }));

      await waitFor(() => {
        const putCall = fetchSpy.mock.calls.find(
          ([u, init]) => String(u).includes('/widgets/w-edit-42') && init?.method === 'PUT',
        );
        expect(putCall).toBeDefined();
      });

      // Click Rotate Token -> POST /widgets/w-edit-42/rotate-token
      fireEvent.click(getByRole('button', { name: /Rotate Token/i }));
      await waitFor(() => {
        const rotCall = fetchSpy.mock.calls.find(
          ([u, init]) =>
            String(u).includes('/widgets/w-edit-42/rotate-token') && init?.method === 'POST',
        );
        expect(rotCall).toBeDefined();
      });
    });
  });

  describe('Notification Service Stale Key Cleanup', () => {
    it('prunes localStorage notification dedupe keys older than 14 days while keeping recent keys', () => {
      localStorage.setItem('pawsitive_nudge_2025-01-01', 'fired');
      localStorage.setItem('pawsitive_rem_fired_2025-02-01_rem1_20:00', '123');
      localStorage.setItem('pawsitive_nudge_2026-05-09', 'fired');
      localStorage.setItem('unrelated_key', 'keep');

      const removed = pruneStaleNotificationKeys(new Date('2026-05-10T12:00:00Z'), 14);
      expect(removed).toBe(2);
      expect(localStorage.getItem('pawsitive_nudge_2025-01-01')).toBeNull();
      expect(localStorage.getItem('pawsitive_rem_fired_2025-02-01_rem1_20:00')).toBeNull();
      expect(localStorage.getItem('pawsitive_nudge_2026-05-09')).toBe('fired');
      expect(localStorage.getItem('unrelated_key')).toBe('keep');
    });
  });
});
