import React from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computeHabitGoalProgress, DayDetailPanel } from '../DayDetailPanel';
import { DEFAULT_PALETTES } from '../../theme/palettes';
import { DayEntry, TagCategory } from '../../types/models';
import { computeHrvMetrics, parseBleHeartRateMeasurementFull } from '../../utils/hrv';
import { AuthService } from '../../services/authService';
import { E2eeService } from '../../services/e2eeService';
import { SyncService } from '../../services/syncService';

function b64(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

async function makePhraseSlot(passphrase: string) {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const baseKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  const kek = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 100_000, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['wrapKey', 'unwrapKey', 'encrypt', 'decrypt'],
  );
  const dek = await crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt'],
  );
  const rawJwk = await crypto.subtle.exportKey('jwk', dek);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const cipher = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    kek,
    new TextEncoder().encode(JSON.stringify(rawJwk)),
  );
  return {
    salt: b64(salt),
    iv: b64(iv),
    blob: b64(cipher),
    iterations: 100_000,
  };
}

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

describe('Sprint 4 Biometrics, HRV, Habit Goals, Timestamps & Encrypted Voice Memos', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    E2eeService.lock();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    E2eeService.lock();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('BLE GATT Heart Rate + RR-Interval Parser & HRV Math', () => {
    it('parses uint8 BPM + energy expended + multiple RR intervals and filters artifacts', () => {
      // Flags: bit 0 = 0 (uint8 BPM), bit 3 = 1 (Energy Expended present), bit 4 = 1 (RR present)
      // flags = 0x18 (0b00011000)
      // BPM = 72
      // Energy Expended = 0x0010 (16 kJ, skipped)
      // RR1 = 819 -> (819/1024)*1000 = 799.8 ms
      // RR2 = 870 -> (870/1024)*1000 = 849.6 ms
      // RR3 = 50  -> 48.8 ms (artifact < 250ms, must be ignored)
      const bytes = new Uint8Array([
        0x18,
        72,
        0x10,
        0x00,
        819 & 0xff,
        (819 >> 8) & 0xff,
        870 & 0xff,
        (870 >> 8) & 0xff,
        50,
        0,
      ]);
      const parsed = parseBleHeartRateMeasurementFull(bytes);
      expect(parsed.bpm).toBe(72);
      expect(parsed.rrIntervalsMs).toHaveLength(2);
      expect(parsed.rrIntervalsMs[0]).toBeCloseTo(799.8, 1);
      expect(parsed.rrIntervalsMs[1]).toBeCloseTo(849.6, 1);
    });

    it('parses uint16 BPM without RR intervals', () => {
      const bytes = new Uint8Array([0x01, 0x90, 0x00]); // 144 bpm
      const parsed = parseBleHeartRateMeasurementFull(bytes);
      expect(parsed.bpm).toBe(144);
      expect(parsed.rrIntervalsMs).toEqual([]);
    });

    it('computes accurate RMSSD, SDNN, and recovery status bands', () => {
      // Differences: +70, -70, +70, -70 => RMSSD = 70.0 ms (Optimal >= 60)
      const optimal = computeHrvMetrics([800, 870, 800, 870, 800]);
      expect(optimal).not.toBeNull();
      expect(optimal?.rmssd).toBeCloseTo(70, 1);
      expect(optimal?.recoveryStatus).toBe('Optimal');
      expect(optimal?.sdnn).toBeGreaterThan(30);

      // Differences: +45, -45, +45 => RMSSD = 45.0 ms (Balanced 35..59.9)
      const balanced = computeHrvMetrics([800, 845, 800, 845]);
      expect(balanced?.rmssd).toBeCloseTo(45, 1);
      expect(balanced?.recoveryStatus).toBe('Balanced');

      // Differences: +10, -10, +10 => RMSSD = 10.0 ms (Strained < 35)
      const strained = computeHrvMetrics([750, 760, 750, 760]);
      expect(strained?.rmssd).toBeCloseTo(10, 1);
      expect(strained?.recoveryStatus).toBe('Strained');

      expect(computeHrvMetrics([800])).toBeNull();
    });
  });

  describe('E2EE Encryption for Sprint 4 Fields & PAW1 Audio Envelope', () => {
    it('encrypts score_timestamps, audio_notes, health_metrics inside pawenc1 and strips outer plaintext', async () => {
      const slotData = await makePhraseSlot('sprint4-test-passphrase');
      vi.spyOn(AuthService, 'isAuthenticated').mockReturnValue(true);
      vi.spyOn(AuthService, 'getBackendUrl').mockReturnValue('http://test.local');
      vi.spyOn(AuthService, 'authenticatedFetch').mockImplementation(
        async (input: string) => {
          if (input.includes('/e2ee/slots')) {
            return new Response(
              JSON.stringify({
                slots: [{ slot: 'phrase', wrap_type: 'passphrase', data: slotData }],
              }),
              { status: 200 },
            );
          }
          return new Response('{}', { status: 200 });
        },
      );

      const unlocked = await E2eeService.unlockWithPassphrase('sprint4-test-passphrase');
      expect(unlocked).toBe(true);

      const entry = makeEntry({
        date: '2026-06-15',
        score: 4,
        scores: [3, 5],
        score_timestamps: [1781510400000, 1781532000000],
        audio_notes: [
          {
            id: 'audio-uuid-1',
            duration_ms: 12400,
            transcript: 'Evening reflection after walk',
            mime_type: 'audio/webm',
          },
        ],
        health_metrics: {
          sleep_minutes: 465,
          deep_sleep_min: 90,
          steps: 9420,
          hrv_rmssd_ms: 64.2,
          resting_hr: 58,
        },
        notes: 'Private journal note',
      });

      const wire = await E2eeService.encryptEntry(entry);
      expect(wire.is_encrypted).toBe(true);
      expect(typeof wire.payload).toBe('string');
      expect(String(wire.payload).startsWith('pawenc1:')).toBe(true);
      // Verify zero plaintext leakage on outer ciphertext-only row
      expect('notes' in wire).toBe(false);
      expect('score_timestamps' in wire).toBe(false);
      expect('audio_notes' in wire).toBe(false);
      expect('health_metrics' in wire).toBe(false);

      const decrypted = (await E2eeService.decryptPayload(
        String(wire.payload),
      )) as Partial<DayEntry>;
      expect(decrypted.score_timestamps).toEqual([1781510400000, 1781532000000]);
      expect(decrypted.audio_notes).toEqual(entry.audio_notes);
      expect(decrypted.health_metrics).toEqual(entry.health_metrics);

      // PAW1 audio bytes roundtrip + double-encrypt guard
      const rawAudio = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4, 5, 6]);
      const encryptedAudio = await E2eeService.encryptAudioBytes(rawAudio);
      expect(Array.from(encryptedAudio.slice(0, 4))).toEqual([0x50, 0x41, 0x57, 0x31]);
      const doubleChecked = await E2eeService.encryptAudioBytes(encryptedAudio);
      expect(doubleChecked).toEqual(encryptedAudio);
      const decryptedAudio = await E2eeService.decryptAudioBytes(encryptedAudio);
      expect(decryptedAudio).toEqual(rawAudio);
    });

    it('refuses SyncService.uploadAudio() when vault is active and locked', async () => {
      vi.spyOn(E2eeService, 'status', 'get').mockReturnValue('locked');
      vi.spyOn(E2eeService, 'isUnlocked', 'get').mockReturnValue(false);

      const blob = new Blob([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3])], {
        type: 'audio/webm',
      });
      await expect(SyncService.uploadAudio(blob, 3000)).rejects.toThrow(/Vault is locked/i);
    });
  });

  describe('Habit Goal Progress Calculations', () => {
    it('computes daily and ISO-weekly goal progress accurately', () => {
      const dailyWater: TagCategory = {
        id: 'cat_water',
        name: 'Water',
        description: '',
        type: 'counter',
        unit: 'glasses',
        goal_value: 8,
        goal_period: 'daily',
        is_default: false,
        created_at: 1,
        updated_at: 1,
        is_synced: true,
        is_deleted: false,
      };
      const dailyHalf = computeHabitGoalProgress(dailyWater, 4, '2026-06-17', []);
      expect(dailyHalf).toEqual({
        current: 4,
        target: 8,
        pct: 50,
        period: 'daily',
        achieved: false,
      });

      const dailyMet = computeHabitGoalProgress(dailyWater, 9, '2026-06-17', []);
      expect(dailyMet?.pct).toBe(100);
      expect(dailyMet?.achieved).toBe(true);

      const weeklyRun: TagCategory = {
        id: 'cat_run',
        name: 'Running',
        description: '',
        type: 'duration',
        goal_value: 120,
        goal_period: 'weekly',
        is_default: false,
        created_at: 1,
        updated_at: 1,
        is_synced: true,
        is_deleted: false,
      };
      // 2026-06-17 is Wednesday. ISO week is Mon 2026-06-15 .. Sun 2026-06-21.
      const allEntries: DayEntry[] = [
        makeEntry({ date: '2026-06-14', score: 4, habits: { Running: 60 } }), // Previous week (ignored)
        makeEntry({ date: '2026-06-15', score: 4, habits: { Running: 45 } }), // Same week Mon
        makeEntry({ date: '2026-06-17', score: 4, habits: { Running: 30 } }), // Current day (uses live draft value)
        makeEntry({ date: '2026-06-19', score: 5, habits: { cat_run: 50 } }), // Same week Fri (id fallback)
      ];
      const weekly = computeHabitGoalProgress(weeklyRun, 35, '2026-06-17', allEntries);
      expect(weekly).toEqual({
        current: 130, // 45 + 35 (live) + 50
        target: 120,
        pct: 100,
        period: 'weekly',
        achieved: true,
      });
    });
  });

  describe('DayDetailPanel Sprint 4 UI Integrations', () => {
    it('renders timestamped check-in HH:mm inputs, habit goal progress, health_metrics card, and VoiceMemosCard', async () => {
      const onSave = vi.fn<(entry: DayEntry) => Promise<void>>(async () => {});
      const morningMs = new Date(2026, 5, 17, 9, 30, 0, 0).getTime();

      const waterCat: TagCategory = {
        id: 'cat_water',
        name: 'Hydration',
        description: '',
        type: 'counter',
        unit: 'cups',
        goal_value: 8,
        goal_period: 'daily',
        is_default: false,
        created_at: 1,
        updated_at: 1,
        is_synced: true,
        is_deleted: false,
      };

      const entry = makeEntry({
        date: '2026-06-17',
        score: 4,
        scores: [4],
        score_timestamps: [morningMs],
        habits: { Hydration: 6 },
        health_metrics: {
          sleep_minutes: 450,
          deep_sleep_min: 95,
          rem_sleep_min: 105,
          steps: 10240,
          hrv_rmssd_ms: 62,
          resting_hr: 56,
        },
      });

      const { getByLabelText, getByText, getByRole } = render(
        <DayDetailPanel
          date="2026-06-17"
          entry={entry}
          allEntries={[entry]}
          palette={DEFAULT_PALETTES[0]}
          categories={[waterCat]}
          tags={[]}
          onSave={onSave}
          onDelete={async () => {}}
          onCreateTag={async () => {}}
          onClose={() => {}}
        />,
      );

      // 1. Check-in time chip renders formatted HH:mm and edits save updated score_timestamps
      const timeInput = getByLabelText('Check-in 1 time') as HTMLInputElement;
      expect(timeInput.value).toBe('09:30');
      fireEvent.change(timeInput, { target: { value: '10:15' } });

      // 2. Habit goal progress renders 6/8 cups (75%)
      expect(getByText(/Daily goal: 6\/8 cups/i)).toBeTruthy();
      const progress = getByRole('progressbar');
      expect(progress.getAttribute('aria-valuenow')).toBe('75');

      // 3. Synced Health & Biometrics summary card renders
      expect(getByText('Health & Biometrics')).toBeTruthy();
      expect(getByText('7h 30m')).toBeTruthy();
      expect(getByText('62 ms')).toBeTruthy();
      expect(getByText('56 bpm')).toBeTruthy();

      // 4. Voice Memos card renders
      expect(getByText('Voice Memos')).toBeTruthy();

      // 5. Saving passes updated score_timestamps
      fireEvent.click(getByText('Save Entry'));
      await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
      const savedEntry = onSave.mock.calls[0][0];
      expect(savedEntry.score_timestamps).toHaveLength(1);
      const savedDate = new Date(savedEntry.score_timestamps![0]);
      expect(savedDate.getHours()).toBe(10);
      expect(savedDate.getMinutes()).toBe(15);
    });
  });
});
