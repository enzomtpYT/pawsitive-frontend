import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocalDatabase } from '../../db/localDatabase';
import { AuthService } from '../../services/authService';
import { E2eeService } from '../../services/e2eeService';
import {
  compareSemver,
  evaluateServerCompatibility,
  SyncService,
} from '../../services/syncService';
import { DayEntry, TagCategory } from '../../types/models';
import {
  isDisplayablePhotoRef,
  resolvePhotoUrlAsync,
  resolveSafePhotoTarget,
} from '../photoResolver';
import { escapeHtml, parseSafeOverlayStyles } from '../security';
import {
  applyStatsFilter,
  buildAnalyticsCsv,
  computeHabitAnalytics,
} from '../statsAnalytics';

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
    is_synced: overrides.is_synced ?? false,
    is_deleted: overrides.is_deleted ?? false,
  };
}

describe('Sprint 1 Security & Functional Hardening Tests', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    E2eeService.setStatus('off');
    vi.restoreAllMocks();
  });

  describe('C7: ECharts HTML Escaping', () => {
    it('escapes dangerous HTML/script payloads in tag, emotion, and habit names', () => {
      const xss = `<img src=x onerror="alert('xss')">&<script>evil()</script>`;
      const escaped = escapeHtml(xss);
      expect(escaped).not.toContain('<img');
      expect(escaped).not.toContain('<script');
      expect(escaped).toBe(
        '&lt;img src=x onerror=&quot;alert(&#39;xss&#39;)&quot;&gt;&amp;&lt;script&gt;evil()&lt;/script&gt;',
      );
      expect(escapeHtml(null)).toBe('');
      expect(escapeHtml(undefined)).toBe('');
    });
  });

  describe('H7: Safe Overlay CSS Property Allowlist Sanitizer', () => {
    it('allows safe text-shadow, letter-spacing, font-weight, opacity, and safe filter', () => {
      const styles = parseSafeOverlayStyles(
        '.telemetry-widget-overlay { text-shadow: 0 0 10px #00E5FF; letter-spacing: 2px; font-weight: 900; opacity: 0.9; filter: drop-shadow(0 2px 6px rgba(0, 0, 0, 0.5)); }',
      );
      expect(styles.textShadow).toBe('0 0 10px #00E5FF');
      expect(styles.letterSpacing).toBe('2px');
      expect(styles.fontWeight).toBe(900);
      expect(styles.opacity).toBe(0.9);
      expect(styles.filter).toBe('drop-shadow(0 2px 6px rgba(0, 0, 0, 0.5))');
    });

    it('strips @import, url(), expression(), </style> breakouts, and non-allowlisted properties', () => {
      const malicious = `
        @import url("https://evil.example/steal.css");
        body { background: url(https://evil.example/leak); position: fixed; }
        </style><script>alert(1)</script><style>
        .telemetry-widget-overlay {
          filter: url(#evil);
          text-shadow: expression(alert(1));
          letter-spacing: 1px;
        }
      `;
      const styles = parseSafeOverlayStyles(malicious);
      expect(styles.filter).toBeUndefined();
      expect(styles.textShadow).toBeUndefined();
      expect(styles.letterSpacing).toBe('1px');
      expect((styles as Record<string, unknown>).background).toBeUndefined();
      expect((styles as Record<string, unknown>).position).toBeUndefined();
    });
  });

  describe('C8: photoResolver Origin Guard', () => {
    it('permits same-origin /api/ and backend-origin URLs and rejects cross-origin or non-http(s) URLs', async () => {
      const backend = 'https://journal.example.com/api/v1';

      expect(resolveSafePhotoTarget('/api/v1/media/photos/abc123', backend)).toEqual({
        fetchUrl: 'https://journal.example.com/api/v1/media/photos/abc123',
        sameOrigin: true,
      });
      expect(
        resolveSafePhotoTarget('https://journal.example.com/api/v1/media/photos/abc123', backend),
      ).toEqual({
        fetchUrl: 'https://journal.example.com/api/v1/media/photos/abc123',
        sameOrigin: true,
      });

      // Cross-origin attacker URL must be rejected so Bearer/cookies are never sent
      expect(resolveSafePhotoTarget('https://attacker.evil/track.png', backend)).toBeNull();
      expect(resolveSafePhotoTarget('http://journal.example.com/api/v1/media/photos/abc', backend)).toBeNull();
      expect(resolveSafePhotoTarget('javascript:alert(1)', backend)).toBeNull();
      expect(resolveSafePhotoTarget('file:///etc/passwd', backend)).toBeNull();

      // SVG data URIs rejected, raster PNG data URI allowed
      expect(isDisplayablePhotoRef('data:image/svg+xml;base64,PHN2Zz4=', backend)).toBe(false);
      expect(isDisplayablePhotoRef('data:image/png;base64,iVBORw0KGgo=', backend)).toBe(true);

      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      AuthService.setBackendUrl(backend);
      const resolved = await resolvePhotoUrlAsync('https://attacker.evil/steal-token.jpg');
      expect(resolved).toBe('');
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  describe('C5: Locked-Vault Outbound Sync & Photo Upload Refusal', () => {
    it('withholds entries, categories, custom_tags, custom_palettes, and reminders from /sync/push when locked', async () => {
      AuthService.saveCookieSession({
        id: 'u1',
        email: 'u@example.com',
        username: 'u1',
        avatar_url: null,
        created_at: 1,
        updated_at: 1,
      });
      E2eeService.lock(); // status = 'locked', isUnlocked = false

      vi.spyOn(LocalDatabase, 'getAllEntries').mockResolvedValue([
        makeEntry({ date: '2026-05-01', score: 4, notes: 'Top secret diary note', is_synced: false }),
      ]);
      vi.spyOn(LocalDatabase, 'getCategories').mockResolvedValue([
        {
          id: 'cat1',
          name: 'Secret Category',
          description: '',
          type: 'tag',
          is_default: false,
          created_at: 1,
          updated_at: 1,
          is_synced: false,
          is_deleted: false,
        },
      ]);
      vi.spyOn(LocalDatabase, 'getTags').mockResolvedValue([
        {
          id: 't1',
          name: 'Secret Tag',
          category_id: 'cat1',
          is_custom: true,
          created_at: 1,
          updated_at: 1,
          is_synced: false,
          is_deleted: false,
        },
      ]);
      vi.spyOn(LocalDatabase, 'getCustomPalettes').mockResolvedValue([
        {
          id: 'p1',
          name: 'My Palette',
          colors: [1, 2, 3, 4, 5],
          is_custom: true,
          is_synced: false,
          is_deleted: false,
        },
      ]);
      vi.spyOn(LocalDatabase, 'getReminders').mockResolvedValue([
        {
          id: 'r1',
          title: 'Daily',
          body: 'Secret reminder',
          time: '20:00',
          days: [1, 2, 3, 4, 5, 6, 7],
          is_enabled: true,
          created_at: 1,
          updated_at: 1,
          is_synced: false,
          is_deleted: false,
        },
      ]);
      vi.spyOn(LocalDatabase, 'getSettings').mockResolvedValue({
        theme_mode: 'dark',
        is_amoled: false,
        active_palette_id: 'classic',
        biometric_lock_enabled: false,
        extra_prefs: {},
        updated_at: 10,
        is_synced: true,
      });
      vi.spyOn(LocalDatabase, 'getLastSyncTimestamp').mockResolvedValue(0);
      vi.spyOn(LocalDatabase, 'setLastSyncTimestamp').mockResolvedValue();
      vi.spyOn(LocalDatabase, 'upsertSyncedEntriesBatch').mockResolvedValue(0);
      vi.spyOn(LocalDatabase, 'upsertSyncedTagsBatch').mockResolvedValue();

      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = String(input);
        if (url.includes('/sync/push')) {
          throw new Error('Should not push any journal/taxonomy/palette/reminder records while locked!');
        }
        return new Response(
          JSON.stringify({
            entries: [],
            categories: [],
            custom_tags: [],
            custom_palettes: [],
            reminders: [],
            total_server_entries: 0,
            server_timestamp: 5000,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      });

      const res = await SyncService.syncAll(false);
      expect(res.success).toBe(true);
      expect(res.pushedEntries).toBe(0);
      // Only GET /sync/pull should be called; zero POST /sync/push calls (including self-heal!)
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(String(fetchSpy.mock.calls[0][0])).toContain('/sync/pull');
    });

    it('refuses uploadPhoto() when vault is locked and validates MIME type & 10 MB size cap', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      const pngFile = new File([new Uint8Array([1, 2, 3])], 'pic.png', { type: 'image/png' });

      E2eeService.lock();
      await expect(SyncService.uploadPhoto(pngFile)).rejects.toThrow(/vault is locked/i);
      expect(fetchSpy).not.toHaveBeenCalled();

      // When vault is off, reject SVG and oversized files
      E2eeService.setStatus('off');
      const svgFile = new File(['<svg></svg>'], 'xss.svg', { type: 'image/svg+xml' });
      await expect(SyncService.uploadPhoto(svgFile)).rejects.toThrow(/unsupported image format/i);

      const hugeFile = new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'huge.jpg', {
        type: 'image/jpeg',
      });
      await expect(SyncService.uploadPhoto(hugeFile)).rejects.toThrow(/10 MB/i);
    });
  });

  describe('CSV Formula Injection Neutralization', () => {
    it('prefixes formula-triggering characters (=, +, -, @, tab, CR) in exported CSV cells', () => {
      const entries = [
        makeEntry({
          date: '2026-05-01',
          score: 4,
          tags: ['=CMD|" /C calc"!A0', '+SUM(1,2)'],
          emotions: ['@EVIL()', '-1+1'],
        }),
      ];
      const csv = buildAnalyticsCsv(entries, []);
      const dataRow = csv.split('\n')[1];
      expect(dataRow).toContain(`"'=CMD|"" /C calc""!A0|+SUM(1,2)"`);
      expect(dataRow).toContain(`'@EVIL()|-1+1`);
    });
  });

  describe('Habit Analytics Key Mismatch Fix (cat.name & cat.id)', () => {
    it('resolves habits stored by cat.name, lowercase cat.name, and cat.id without duplication', () => {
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
      const entries = [
        makeEntry({ date: '2026-05-01', score: 3, habits: { 'Water Intake': 6 } }),
        makeEntry({ date: '2026-05-02', score: 4, habits: { cat_water: 8 } }),
        makeEntry({ date: '2026-05-03', score: 5, habits: { 'water intake': 10 } }),
      ];

      const analytics = computeHabitAnalytics(entries, categories, 3, new Date('2026-05-03T12:00:00Z'));
      expect(analytics).toHaveLength(1);
      expect(analytics[0].id).toBe('cat_water');
      expect(analytics[0].name).toBe('Water Intake');
      expect(analytics[0].unit).toBe('cups');
      expect(analytics[0].activeDays).toBe(3);
      expect(analytics[0].totalValue).toBe(24);

      const filtered = applyStatsFilter(
        entries,
        { kind: 'category', categoryId: 'cat_water', label: 'Water Intake' },
        [],
      );
      expect(filtered).toHaveLength(3);
    });
  });

  describe('Protocol & min_client_version SemVer Compatibility Handshake', () => {
    it('compares semver strings and flags incompatible min_client_version or protocol_version', () => {
      expect(compareSemver('1.2.0', '1.2.0')).toBe(0);
      expect(compareSemver('1.2.0', '1.2.1')).toBe(-1);
      expect(compareSemver('1.10.0', '1.2.9')).toBe(1);

      expect(
        evaluateServerCompatibility('1.2.0', {
          version: '1.2.0',
          protocol_version: 1,
          min_client_version: '1.2.0',
        }).status,
      ).toBe('match');

      expect(
        evaluateServerCompatibility('1.2.0', {
          version: '1.3.0',
          protocol_version: 1,
          min_client_version: '1.2.1',
        }).status,
      ).toBe('incompatible');

      expect(
        evaluateServerCompatibility('1.2.0', {
          version: '1.2.0',
          protocol_version: 2,
          min_client_version: '1.0.0',
        }).status,
      ).toBe('incompatible');

      expect(
        evaluateServerCompatibility('1.2.0', {
          version: '1.3.2',
          protocol_version: 1,
          min_client_version: '1.1.0',
        }).status,
      ).toBe('compatible');
    });
  });
});
