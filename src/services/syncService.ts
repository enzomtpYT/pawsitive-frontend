import { LocalDatabase } from '../db/localDatabase';
import {
  AudioAttachment,
  DayEntry,
  GoalPeriod,
  HealthMetrics,
  MoodPalette,
  Reminder,
  TagCategory,
  TagItem,
  ThemeMode,
  UserSettings,
} from '../types/models';
import { isDisplayablePhotoRef } from '../utils/photoResolver';
import { AuthService } from './authService';
import { E2eeService } from './e2eeService';

/** Margin (ms) rewound past the oldest blocked encrypted row when the vault is locked. */
const SYNC_CURSOR_MARGIN = 70_000;
const CLIENT_VERSION = '1.3.0';
const EXPECTED_PROTOCOL_VERSION = 1;
const MAX_BACKUP_BYTES = 25 * 1024 * 1024;
const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
const MAX_AUDIO_BYTES = 15 * 1024 * 1024;

const ALLOWED_PHOTO_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
  'image/heic',
  'image/heif',
]);

export interface SyncStatusResult {
  success: boolean;
  pushedEntries: number;
  pulledEntries: number;
  serverTimestamp: number;
  error?: string;
}

export interface ServerCompatibilityResult {
  reachable: boolean;
  serverVersion?: string;
  protocolVersion?: number;
  minClientVersion?: string;
  status: 'match' | 'compatible' | 'incompatible' | 'offline';
  details: string;
}

type PulledCategory = Omit<TagCategory, 'type'> & {
  type: TagCategory['type'] | 'tags';
};

export function compareSemver(a: string, b: string): number {
  const parse = (v: string): [number, number, number] => {
    const clean = v.trim().replace(/^v/i, '').split('-')[0] || '0.0.0';
    const parts = clean.split('.').map((p) => {
      const n = parseInt(p, 10);
      return Number.isFinite(n) && n >= 0 ? n : 0;
    });
    return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
  };
  const [aMaj, aMin, aPat] = parse(a);
  const [bMaj, bMin, bPat] = parse(b);
  if (aMaj !== bMaj) return aMaj > bMaj ? 1 : -1;
  if (aMin !== bMin) return aMin > bMin ? 1 : -1;
  if (aPat !== bPat) return aPat > bPat ? 1 : -1;
  return 0;
}

export function evaluateServerCompatibility(
  clientVersion: string,
  data: {
    version?: string;
    protocol_version?: number;
    min_client_version?: string;
  },
): ServerCompatibilityResult {
  const serverVersion = data.version || clientVersion;
  const protocolVersion = data.protocol_version ?? EXPECTED_PROTOCOL_VERSION;
  const minClientVersion = data.min_client_version ?? '1.0.0';

  const cMajor = parseInt(clientVersion.split('.')[0] ?? '0', 10) || 0;
  const sMajor = parseInt(serverVersion.split('.')[0] ?? '0', 10) || 0;

  let status: 'match' | 'compatible' | 'incompatible' = 'compatible';
  let details = 'Compatible with server';

  if (protocolVersion !== EXPECTED_PROTOCOL_VERSION) {
    status = 'incompatible';
    details = `Protocol version mismatch (Client v${EXPECTED_PROTOCOL_VERSION} vs Server v${protocolVersion})`;
  } else if (compareSemver(clientVersion, minClientVersion) < 0) {
    status = 'incompatible';
    details = `Update required: Client v${clientVersion} is below server minimum v${minClientVersion}`;
  } else if (cMajor !== sMajor) {
    status = 'incompatible';
    details = `Major version mismatch (Client v${clientVersion} vs Server v${serverVersion})`;
  } else if (compareSemver(clientVersion, serverVersion) === 0) {
    status = 'match';
    details = 'Exact version match';
  } else {
    status = 'compatible';
    details = `Minor/patch difference (Client v${clientVersion} vs Server v${serverVersion})`;
  }

  return {
    reachable: true,
    serverVersion,
    protocolVersion,
    minClientVersion,
    status,
    details,
  };
}

function sanitizeImportedImages(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const backendUrl = AuthService.getBackendUrl();
  return raw
    .map((item) => (typeof item === 'string' ? item.trim() : ''))
    .filter((ref) => Boolean(ref) && isDisplayablePhotoRef(ref, backendUrl));
}

function sanitizeNumberRecord(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    const num = Number(v);
    if (Number.isFinite(num) && num >= 0) {
      out[k] = num;
    }
  }
  return out;
}

function sanitizeStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return Array.from(
    new Set(
      raw
        .map((s) => (typeof s === 'string' ? s.trim() : ''))
        .filter((s) => s.length > 0),
    ),
  );
}

function isValidThemeMode(value: unknown): value is ThemeMode {
  return value === 'system' || value === 'light' || value === 'dark' || value === 'amoled';
}

function isValidCategoryType(value: unknown): value is TagCategory['type'] {
  return (
    value === 'tag' ||
    value === 'sport' ||
    value === 'nested' ||
    value === 'counter' ||
    value === 'duration'
  );
}

function isValidGoalPeriod(value: unknown): value is GoalPeriod {
  return value === 'daily' || value === 'weekly';
}

function sanitizeScoreTimestamps(raw: unknown): number[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const nums = raw
    .map((n) => Number(n))
    .filter((n) => Number.isFinite(n) && n >= 0)
    .slice(0, 100);
  return nums.length > 0 ? nums : undefined;
}

function sanitizeAudioNotes(raw: unknown): AudioAttachment[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: AudioAttachment[] = [];
  for (const item of raw.slice(0, 30)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : '';
    if (!id) continue;
    const durationMs = Number(rec.duration_ms);
    out.push({
      id,
      url: typeof rec.url === 'string' && rec.url.trim() ? rec.url.trim() : undefined,
      duration_ms: Number.isFinite(durationMs) && durationMs >= 0 ? Math.round(durationMs) : 0,
      transcript: typeof rec.transcript === 'string' ? rec.transcript : null,
      mime_type: typeof rec.mime_type === 'string' ? rec.mime_type : null,
      created_at:
        typeof rec.created_at === 'number' && Number.isFinite(rec.created_at)
          ? rec.created_at
          : undefined,
    });
  }
  return out.length > 0 ? out : undefined;
}

function sanitizeHealthMetrics(raw: unknown): HealthMetrics | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const rec = raw as Record<string, unknown>;
  const out: HealthMetrics = {};
  const keys: Array<keyof HealthMetrics> = [
    'sleep_minutes',
    'deep_sleep_min',
    'rem_sleep_min',
    'steps',
    'active_kcal',
    'hrv_rmssd_ms',
    'resting_hr',
  ];
  for (const k of keys) {
    const val = rec[k];
    if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
      out[k] = val;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export const SyncService = {
  /**
   * Performs a bidirectional Last-Write-Wins (LWW) delta sync with the backend:
   * 1. Pushes any local unsynced mutations (`is_synced === false`) via `POST /api/v1/sync/push`
   * 2. Pulls remote delta changes since `last_sync_timestamp` via `GET /api/v1/sync/pull?since=...`
   */
  async syncAll(forceFullPull = false): Promise<SyncStatusResult> {
    if (!AuthService.isAuthenticated()) {
      return {
        success: false,
        pushedEntries: 0,
        pulledEntries: 0,
        serverTimestamp: 0,
        error: 'Not authenticated',
      };
    }

    const baseUrl = AuthService.getBackendUrl();

    try {
      // 1. Gather dirty local records in parallel (or all records when forceFullPull is requested)
      const [
        allEntries,
        allCategories,
        allTags,
        allPalettes,
        allReminders,
        settings,
      ] = await Promise.all([
        LocalDatabase.getAllEntries(true),
        LocalDatabase.getCategories(true),
        LocalDatabase.getTags(true),
        LocalDatabase.getCustomPalettes(true),
        LocalDatabase.getReminders(true),
        LocalDatabase.getSettings(),
      ]);

      const unsyncedEntries = forceFullPull
        ? allEntries
        : allEntries.filter((e) => !e.is_synced);
      const unsyncedCategories = forceFullPull
        ? allCategories
        : allCategories.filter((c) => !c.is_synced);
      const unsyncedTags = forceFullPull ? allTags : allTags.filter((t) => !t.is_synced);
      const unsyncedPalettes = forceFullPull
        ? allPalettes
        : allPalettes.filter((p) => !p.is_synced);
      const unsyncedReminders = forceFullPull
        ? allReminders
        : allReminders.filter((r) => !r.is_synced);
      const unsyncedSettings =
        settings.is_synced === false || (forceFullPull && settings.updated_at > 0)
          ? settings
          : null;

      let pushedEntriesCount = 0;

      // C5 Hard Gate: When E2EE vault is active but locked, withhold ALL outbound
      // journal/taxonomy/palette/reminder pushes so nothing ever leaks in plaintext.
      const vaultActive = E2eeService.status !== 'off';
      const vaultLocked = vaultActive && !E2eeService.isUnlocked;

      const outboundEntries = vaultLocked
        ? []
        : vaultActive
          ? await Promise.all(unsyncedEntries.map((e) => E2eeService.encryptEntry(e)))
          : unsyncedEntries;

      const outboundCategories = vaultLocked ? [] : unsyncedCategories;
      const outboundTags = vaultLocked ? [] : unsyncedTags;
      const outboundPalettes = vaultLocked ? [] : unsyncedPalettes;
      const outboundReminders = vaultLocked ? [] : unsyncedReminders;

      const hasDirtyRecords =
        outboundEntries.length > 0 ||
        outboundCategories.length > 0 ||
        outboundTags.length > 0 ||
        outboundPalettes.length > 0 ||
        outboundReminders.length > 0 ||
        unsyncedSettings !== null;

      if (hasDirtyRecords) {
        const mappedCategories = await Promise.all(
          outboundCategories.map(async (c) => ({
            ...c,
            name:
              vaultActive && E2eeService.isUnlocked
                ? await E2eeService.encryptString(c.name)
                : c.name,
            type: c.type === 'tag' ? 'tags' : c.type,
            sort_order: c.sort_order ?? 0,
          })),
        );

        const mappedTags = await Promise.all(
          outboundTags.map(async (t) => ({
            ...t,
            name:
              vaultActive && E2eeService.isUnlocked
                ? await E2eeService.encryptString(t.name)
                : t.name,
          })),
        );

        const mappedReminders = await Promise.all(
          outboundReminders.map(async (r) => {
            const [h, m] = (r.time || '20:00').split(':').map((n) => parseInt(n, 10) || 0);
            const text = r.body || r.title || 'How was your day today?';
            const cleanDays = Array.from(
              new Set((r.days || []).filter((d) => Number.isInteger(d) && d >= 1 && d <= 7)),
            ).sort((a, b) => a - b);
            return {
              id: r.id,
              hour: h,
              minute: m,
              message:
                vaultActive && E2eeService.isUnlocked
                  ? await E2eeService.encryptReminderMessage(text)
                  : text,
              days: cleanDays.length > 0 ? cleanDays : [1, 2, 3, 4, 5, 6, 7],
              skip_if_logged: Boolean(r.skip_if_logged),
              is_enabled: r.is_enabled,
              updated_at: r.updated_at,
              is_deleted: r.is_deleted,
            };
          }),
        );

        const pushRes = await AuthService.authenticatedFetch(`${baseUrl}/sync/push`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            entries: outboundEntries,
            categories: mappedCategories,
            custom_tags: mappedTags,
            custom_palettes: outboundPalettes,
            reminders: mappedReminders,
            settings: unsyncedSettings,
          }),
        });

        if (!pushRes.ok) {
          const errDetail = await pushRes.text().catch(() => '');
          throw new Error(`Push failed with HTTP ${pushRes.status}: ${errDetail}`);
        }

        const pushBody = (await pushRes.json().catch(() => ({}))) as {
          rejected_entry_ids?: string[];
          rejected_ids?: string[];
        };
        const rejectedIds = new Set<string>([
          ...(pushBody.rejected_entry_ids ?? []),
          ...(pushBody.rejected_ids ?? []),
        ]);
        const acceptedEntries = outboundEntries.filter((e) => !rejectedIds.has(e.id));

        pushedEntriesCount = acceptedEntries.length;
        await LocalDatabase.markPushedSynced({
          entryDates: acceptedEntries.map((e) => e.date),
          categoryIds: outboundCategories.map((c) => c.id),
          tagIds: outboundTags.map((t) => t.id),
          paletteIds: outboundPalettes.map((p) => p.id),
          reminderIds: outboundReminders.map((r) => r.id),
          settingsSynced: unsyncedSettings !== null,
        });
      }

      // 2. Pull delta changes since lastSync
      const since = forceFullPull ? 0 : await LocalDatabase.getLastSyncTimestamp();
      const pullRes = await AuthService.authenticatedFetch(`${baseUrl}/sync/pull?since=${since}`, {
        method: 'GET',
      });

      if (!pullRes.ok) {
        throw new Error(`Pull failed with HTTP ${pullRes.status}`);
      }

      const pullData = (await pullRes.json()) as {
        entries?: DayEntry[];
        categories?: PulledCategory[];
        custom_tags?: TagItem[];
        custom_palettes?: MoodPalette[];
        reminders?: Array<{
          id: string;
          hour: number;
          minute: number;
          message: string;
          days?: number[];
          skip_if_logged?: boolean;
          is_enabled: boolean;
          updated_at: number;
          is_deleted: boolean;
        }>;
        settings?: UserSettings | null;
        total_server_entries?: number;
        server_timestamp?: number;
      };

      const blockedEncrypted: DayEntry[] = [];
      const decryptedEntries = (
        await Promise.all(
          (pullData.entries ?? []).map(async (entry): Promise<DayEntry | null> => {
            if (entry.is_encrypted && entry.payload) {
              if (!E2eeService.isUnlocked) {
                blockedEncrypted.push(entry);
                return null; // Vault locked: leave local plaintext untouched
              }
              try {
                const decryptedJournal = await E2eeService.decryptPayload<{
                  score: number;
                  scores: number[];
                  score_timestamps?: number[];
                  palette_id?: string;
                  notes: string | null;
                  tags: string[];
                  emotions: string[];
                  habits: Record<string, number>;
                  images: string[];
                  audio_notes?: AudioAttachment[];
                  health_metrics?: HealthMetrics;
                }>(entry.payload);
                const { is_encrypted: _enc, payload: _payload, ...meta } = entry;
                return {
                  ...meta,
                  score: decryptedJournal.score,
                  scores: decryptedJournal.scores,
                  score_timestamps: sanitizeScoreTimestamps(decryptedJournal.score_timestamps),
                  palette_id: decryptedJournal.palette_id ?? 'classic',
                  notes: decryptedJournal.notes,
                  tags: decryptedJournal.tags,
                  emotions: decryptedJournal.emotions,
                  habits: decryptedJournal.habits,
                  images: decryptedJournal.images,
                  audio_notes: sanitizeAudioNotes(decryptedJournal.audio_notes),
                  health_metrics: sanitizeHealthMetrics(decryptedJournal.health_metrics),
                };
              } catch {
                blockedEncrypted.push(entry);
                return null;
              }
            }
            return entry;
          }),
        )
      ).filter((e): e is DayEntry => e !== null);

      const pulledEntriesCount = await LocalDatabase.upsertSyncedEntriesBatch(
        decryptedEntries,
        forceFullPull,
      );

      // Self-healing check: only permitted when vault is NOT locked (off or unlocked)
      if (
        !forceFullPull &&
        !vaultLocked &&
        typeof pullData.total_server_entries === 'number'
      ) {
        const activeLocalEntries = await LocalDatabase.getAllEntries(false);
        if (activeLocalEntries.length < pullData.total_server_entries) {
          // Server has more active entries than local IndexedDB (e.g. cursor advanced past
          // an entry or browser DB was partially cleared) — perform a full downsync pull.
          return await this.syncAll(true);
        }
        if (activeLocalEntries.length > pullData.total_server_entries) {
          const allLocalWithDeleted = await LocalDatabase.getAllEntries(true);
          const healOutbound =
            vaultActive && E2eeService.isUnlocked
              ? await Promise.all(
                  allLocalWithDeleted.map((e) => E2eeService.encryptEntry(e)),
                )
              : allLocalWithDeleted;
          const healRes = await AuthService.authenticatedFetch(`${baseUrl}/sync/push`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ entries: healOutbound }),
          });
          if (healRes.ok) {
            pushedEntriesCount += healOutbound.length;
            await LocalDatabase.markPushedSynced({
              entryDates: allLocalWithDeleted.map((e) => e.date),
            });
          }
        }
      }

      for (const cat of pullData.categories ?? []) {
        let name = cat.name;
        if (name.startsWith(E2eeService.payloadPrefix())) {
          if (!E2eeService.isUnlocked) {
            continue; // Vault locked: keep pre-existing local category
          }
          try {
            name = await E2eeService.decryptString(name);
            if (name.startsWith(E2eeService.payloadPrefix())) {
              continue;
            }
          } catch {
            continue;
          }
        }
        await LocalDatabase.upsertSyncedCategory({
          ...cat,
          name,
          type: cat.type === 'tags' ? 'tag' : cat.type,
          sort_order: cat.sort_order ?? 0,
        });
      }

      const decryptedTags = (
        await Promise.all(
          (pullData.custom_tags ?? []).map(async (tag): Promise<TagItem | null> => {
            let name = tag.name;
            if (name.startsWith(E2eeService.payloadPrefix())) {
              if (!E2eeService.isUnlocked) {
                return null;
              }
              try {
                name = await E2eeService.decryptString(name);
                if (name.startsWith(E2eeService.payloadPrefix())) {
                  return null;
                }
              } catch {
                return null;
              }
            }
            return { ...tag, name };
          }),
        )
      ).filter((t): t is TagItem => t !== null);
      await LocalDatabase.upsertSyncedTagsBatch(decryptedTags);

      for (const pal of pullData.custom_palettes ?? []) {
        await LocalDatabase.upsertSyncedPalette(pal);
      }

      for (const rem of pullData.reminders ?? []) {
        const timeStr = `${String(rem.hour).padStart(2, '0')}:${String(rem.minute).padStart(2, '0')}`;
        const encrypted =
          E2eeService.status !== 'off' &&
          rem.message.startsWith(E2eeService.payloadPrefix());
        if (encrypted && !E2eeService.isUnlocked) {
          continue;
        }
        let bodyText = rem.message;
        if (encrypted) {
          try {
            bodyText = await E2eeService.decryptReminderMessage(rem.message);
          } catch {
            continue;
          }
        }
        const existingLocalRem = allReminders.find((lr) => lr.id === rem.id);
        const rawDays =
          Array.isArray(rem.days) && rem.days.length > 0
            ? rem.days
            : existingLocalRem?.days && existingLocalRem.days.length > 0
              ? existingLocalRem.days
              : [1, 2, 3, 4, 5, 6, 7];
        const resolvedDays = Array.from(
          new Set(rawDays.filter((d) => Number.isInteger(d) && d >= 1 && d <= 7)),
        ).sort((a, b) => a - b);
        const resolvedSkipIfLogged =
          typeof rem.skip_if_logged === 'boolean'
            ? rem.skip_if_logged
            : Boolean(existingLocalRem?.skip_if_logged);
        await LocalDatabase.upsertSyncedReminder({
          id: rem.id,
          title: 'Daily Reminder',
          body: bodyText,
          time: timeStr,
          days: resolvedDays.length > 0 ? resolvedDays : [1, 2, 3, 4, 5, 6, 7],
          skip_if_logged: resolvedSkipIfLogged,
          is_enabled: rem.is_enabled,
          created_at: rem.updated_at,
          updated_at: rem.updated_at,
          is_synced: true,
          is_deleted: rem.is_deleted,
        });
      }

      if (pullData.settings) {
        await LocalDatabase.upsertSyncedSettings(pullData.settings);
      }

      const serverTs = pullData.server_timestamp || Date.now();
      if (blockedEncrypted.length > 0) {
        const oldest = Math.min(...blockedEncrypted.map((e) => e.updated_at));
        await LocalDatabase.setLastSyncTimestamp(Math.max(0, oldest - SYNC_CURSOR_MARGIN));
      } else {
        await LocalDatabase.setLastSyncTimestamp(serverTs);
      }

      return {
        success: true,
        pushedEntries: pushedEntriesCount,
        pulledEntries: pulledEntriesCount,
        serverTimestamp: serverTs,
      };
    } catch (err) {
      return {
        success: false,
        pushedEntries: 0,
        pulledEntries: 0,
        serverTimestamp: 0,
        error: err instanceof Error ? err.message : 'Sync failed',
      };
    }
  },

  /**
   * User-triggered E2EE enable: creates the vault (passphrase + device + kit),
   * then re-pushes the entire journal so every server row becomes ciphertext-only.
   */
  async enableJournalEncryption(passphrase: string): Promise<void> {
    await E2eeService.createVault(passphrase);
    await LocalDatabase.markEntriesUnsynced();
    await this.syncAll(true);
  },

  /**
   * User-triggered E2EE disable: requires an unlocked vault, lifts the server
   * plaintext-drop policy (`force_reset=true`), re-pushes the whole journal as
   * plaintext, then tears the vault down.
   */
  async disableJournalEncryption(): Promise<void> {
    if (E2eeService.status !== 'unlocked' || !E2eeService.isUnlocked) {
      throw new Error('Unlock your E2EE vault before disabling encryption.');
    }
    await E2eeService.pushSlots(
      [{ slot: 'state', wrap_type: 'state', data: { enabled: false } }],
      true,
    );
    await LocalDatabase.markEntriesUnsynced();
    E2eeService.setStatus('off');
    const syncRes = await this.syncAll(true);
    if (!syncRes.success) {
      E2eeService.setStatus('unlocked');
      throw new Error('Failed to sync plaintext entries to server prior to vault teardown');
    }
    await E2eeService.teardownVault();
  },

  async hasLocalDirtyRecords(): Promise<boolean> {
    return await LocalDatabase.hasUnsyncedChanges();
  },

  async checkServerChanges(): Promise<{
    hasChanges: boolean;
    totalEntries: number;
    serverTimestamp: number;
  } | null> {
    if (!AuthService.isAuthenticated()) return null;

    const baseUrl = AuthService.getBackendUrl();
    const since = await LocalDatabase.getLastSyncTimestamp();

    try {
      const res = await AuthService.authenticatedFetch(`${baseUrl}/sync/status?since=${since}`, {
        method: 'GET',
      });
      if (!res.ok) return null;
      const data = (await res.json()) as {
        has_changes: boolean;
        latest_server_timestamp: number;
        total_server_entries: number;
      };
      return {
        hasChanges: data.has_changes,
        totalEntries: data.total_server_entries,
        serverTimestamp: data.latest_server_timestamp,
      };
    } catch {
      return null;
    }
  },

  async syncIfChanged(): Promise<{ ranSync: boolean; status?: SyncStatusResult }> {
    const isDirty = await this.hasLocalDirtyRecords();
    if (isDirty) {
      const res = await this.syncAll(false);
      return { ranSync: true, status: res };
    }

    const serverStatus = await this.checkServerChanges();
    if (serverStatus) {
      if (serverStatus.hasChanges) {
        const res = await this.syncAll(false);
        return { ranSync: true, status: res };
      }
      const activeLocalEntries = await LocalDatabase.getAllEntries(false);
      if (activeLocalEntries.length < serverStatus.totalEntries) {
        const res = await this.syncAll(true);
        return { ranSync: true, status: res };
      }
    }

    return { ranSync: false };
  },

  /**
   * Validates and uploads an image file to `/api/v1/media/photos`.
   * C5 Hard Gate: refuses (throws) when the E2EE vault is active and locked —
   * never falls back to plaintext upload or unencrypted data URI while locked.
   */
  async uploadPhoto(file: File, entryId?: string): Promise<string> {
    if (E2eeService.status !== 'off' && !E2eeService.isUnlocked) {
      throw new Error('Vault is locked. Unlock your vault before uploading photos.');
    }

    const mime = (file.type || '').toLowerCase();
    if (!ALLOWED_PHOTO_MIME_TYPES.has(mime)) {
      throw new Error(
        `Unsupported image format "${file.type || 'unknown'}". Allowed formats: JPEG, PNG, WebP, GIF, AVIF, HEIC.`,
      );
    }

    if (file.size > MAX_PHOTO_BYTES) {
      throw new Error('Photo exceeds the 10 MB upload size limit.');
    }

    const baseUrl = AuthService.getBackendUrl();

    if (AuthService.isAuthenticated()) {
      let uploadBlob: Blob = file;
      let filename = file.name || 'photo.jpg';
      if (E2eeService.status !== 'off' && E2eeService.isUnlocked) {
        const buffer = await file.arrayBuffer();
        const encrypted = await E2eeService.encryptPhotoBytes(new Uint8Array(buffer));
        uploadBlob = new Blob([encrypted as BlobPart], { type: 'application/octet-stream' });
        filename = 'photo.bin';
      }

      try {
        const formData = new FormData();
        formData.append('file', uploadBlob, filename);
        if (entryId) {
          formData.append('entry_id', entryId);
        }
        const res = await AuthService.authenticatedFetch(`${baseUrl}/media/photos`, {
          method: 'POST',
          body: formData,
        });
        if (res.ok) {
          const data = (await res.json()) as { id: string; download_url: string };
          return data.download_url;
        }
        if (res.status === 400 || res.status === 413 || res.status === 415) {
          throw new Error(`Photo upload rejected by server (HTTP ${res.status}).`);
        }
      } catch (err) {
        if (err instanceof Error && err.message.startsWith('Photo upload rejected')) {
          throw err;
        }
        // Network failure while offline: fall back to local data URL below
      }
    }

    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('Failed to read image file'));
      reader.readAsDataURL(file);
    });
  },

  /**
   * Validates, optionally PAW1-encrypts, and uploads a voice memo blob to
   * `POST /api/v1/media/audio`. Hard-gated when E2EE vault is locked!
   */
  async uploadAudio(
    blob: Blob,
    durationMs: number,
    entryId?: string,
  ): Promise<{ id: string; download_url: string; mime_type: string }> {
    if (E2eeService.status !== 'off' && !E2eeService.isUnlocked) {
      throw new Error('Vault is locked. Unlock your vault before uploading voice memos.');
    }
    if (blob.size <= 0) {
      throw new Error('Audio recording is empty.');
    }
    if (blob.size > MAX_AUDIO_BYTES) {
      throw new Error('Audio memo exceeds the 15 MB upload size limit.');
    }
    if (!AuthService.isAuthenticated()) {
      throw new Error('Sign in to upload voice memos.');
    }

    const originalMime = (blob.type || 'audio/webm').split(';')[0].trim() || 'audio/webm';
    let uploadBlob: Blob = blob;
    let filename = originalMime.includes('mp4')
      ? 'memo.m4a'
      : originalMime.includes('ogg')
        ? 'memo.ogg'
        : originalMime.includes('wav')
          ? 'memo.wav'
          : 'memo.webm';

    if (E2eeService.status !== 'off' && E2eeService.isUnlocked) {
      const buf = await blob.arrayBuffer();
      const encrypted = await E2eeService.encryptAudioBytes(new Uint8Array(buf));
      uploadBlob = new Blob([encrypted as BlobPart], { type: 'application/octet-stream' });
      filename = 'memo.bin';
    }

    const formData = new FormData();
    formData.append('file', uploadBlob, filename);
    if (entryId) formData.append('entry_id', entryId);
    formData.append('duration_ms', String(Math.max(0, Math.round(durationMs))));

    const res = await AuthService.authenticatedFetch(`${AuthService.getBackendUrl()}/media/audio`, {
      method: 'POST',
      body: formData,
    });
    if (!res.ok) {
      throw new Error(`Audio upload failed (HTTP ${res.status}).`);
    }
    const data = (await res.json()) as { id: string; download_url: string; mime_type?: string };
    return {
      id: data.id,
      download_url: data.download_url,
      mime_type: data.mime_type || originalMime,
    };
  },

  /** Soft-deletes a remote audio memo attachment (`DELETE /api/v1/media/audio/{id}`). */
  async deleteAudio(audioId: string): Promise<void> {
    if (!AuthService.isAuthenticated() || !audioId.trim()) return;
    const res = await AuthService.authenticatedFetch(
      `${AuthService.getBackendUrl()}/media/audio/${encodeURIComponent(audioId)}`,
      { method: 'DELETE' },
    );
    if (!res.ok && res.status !== 204 && res.status !== 404) {
      throw new Error(`Failed to delete audio memo (HTTP ${res.status}).`);
    }
  },

  async exportBackupJson(): Promise<string> {
    const entries = await LocalDatabase.getAllEntries(false);
    const categories = await LocalDatabase.getCategories(false);
    const tags = await LocalDatabase.getTags(false);
    const palettes = await LocalDatabase.getCustomPalettes(false);
    const reminders = await LocalDatabase.getReminders(false);
    const settings = await LocalDatabase.getSettings();

    const payload = {
      version: 2,
      exported_at: new Date().toISOString(),
      entries,
      categories,
      tags,
      custom_palettes: palettes,
      reminders,
      settings,
    };

    return JSON.stringify(payload, null, 2);
  },

  /**
   * Imports a Pawsitive JSON backup (v1 array or unified v2 object) with a 25 MB
   * size cap, explicit schema validation (no blind object spread), and preserves
   * `is_synced: false` so offline imports are never silently dropped on next sync.
   */
  async importBackupJson(jsonString: string): Promise<{
    entriesImported: number;
    tagsDeduplicated?: number;
    categoriesDeduplicated?: number;
    entriesCleaned?: number;
  }> {
    const byteLength = new TextEncoder().encode(jsonString).byteLength;
    if (byteLength > MAX_BACKUP_BYTES) {
      throw new Error('Backup file exceeds the 25 MB maximum size limit.');
    }

    const parsed = JSON.parse(jsonString) as unknown;
    let importedCount = 0;

    if (Array.isArray(parsed)) {
      const existingCats = await LocalDatabase.getCategories(false);
      const catByLower = new Map<string, TagCategory>();
      for (const c of existingCats) {
        catByLower.set(c.name.trim().toLowerCase(), c);
      }

      for (const item of parsed) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const rawItem = item as Record<string, unknown>;
        const rawDate = typeof rawItem.date === 'string' ? rawItem.date.trim() : '';
        const date = rawDate.length >= 10 ? rawDate.slice(0, 10) : '';
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;

        if (rawItem.is_encrypted && rawItem.payload && !E2eeService.isUnlocked) {
          throw new Error('Unlock the E2EE vault before importing an encrypted backup.');
        }

        const scores: number[] = Array.isArray(rawItem.scores)
          ? rawItem.scores
              .map(Number)
              .filter((n: number) => Number.isFinite(n) && n >= 1 && n <= 5)
          : [Math.min(5, Math.max(1, Number(rawItem.score) || 3))];
        const notes = typeof rawItem.notes === 'string' ? rawItem.notes : null;
        const tags: string[] = [];
        const emotions: string[] = [];

        if (Array.isArray(rawItem.tags)) {
          for (const tObj of rawItem.tags) {
            if (!tObj || typeof tObj !== 'object' || Array.isArray(tObj)) continue;
            const tMap = tObj as Record<string, unknown>;
            const typeName =
              typeof tMap.type === 'string' && tMap.type.trim()
                ? tMap.type.trim()
                : 'Activities';
            const typeLower = typeName.toLowerCase();
            const entriesList = sanitizeStringArray(tMap.entries);

            let cat = catByLower.get(typeLower);
            if (!cat) {
              const catId =
                typeLower === 'emotions'
                  ? 'cat_emotions'
                  : typeLower === 'activities'
                    ? 'cat_activities'
                    : crypto.randomUUID();
              const newCat: TagCategory = {
                id: catId,
                name: typeName,
                type: 'tag',
                description: '',
                is_default: typeLower === 'emotions' || typeLower === 'activities',
                sort_order: catByLower.size,
                created_at: Date.now(),
                updated_at: Date.now(),
                is_synced: false,
                is_deleted: false,
              };
              cat = await LocalDatabase.saveCategory(newCat);
              catByLower.set(typeLower, cat);
            }

            const targetCat = cat;
            for (const tagName of entriesList) {
              await LocalDatabase.saveTag({
                id: crypto.randomUUID(),
                category_id: targetCat.id,
                name: tagName,
                is_custom: true,
                created_at: Date.now(),
                updated_at: Date.now(),
                is_synced: false,
                is_deleted: false,
              });
            }

            if (typeLower === 'emotions') {
              emotions.push(...entriesList);
            } else {
              tags.push(...entriesList);
            }
          }
        }

        const habits = sanitizeNumberRecord(rawItem.habits);
        const images = sanitizeImportedImages(rawItem.images);
        const now = Date.now();

        await LocalDatabase.importEntry({
          id: crypto.randomUUID(),
          date,
          score: scores[scores.length - 1] ?? 3,
          scores: scores.length > 0 ? scores : [3],
          palette_id: 'classic',
          notes,
          tags: Array.from(new Set(tags)),
          emotions: Array.from(new Set(emotions)),
          habits,
          images,
          created_at: now,
          updated_at: now,
          is_synced: false,
          is_deleted: false,
        });
        importedCount++;
      }
    } else if (parsed && typeof parsed === 'object') {
      const v2 = parsed as Record<string, unknown>;
      const rawEntries = Array.isArray(v2.entries) ? v2.entries : [];

      const hasEncryptedEntries = rawEntries.some(
        (e) => Boolean(e && typeof e === 'object' && (e as Record<string, unknown>).is_encrypted),
      );
      if (hasEncryptedEntries && !E2eeService.isUnlocked) {
        throw new Error('Unlock the E2EE vault before importing an encrypted backup.');
      }

      for (const rawObj of rawEntries) {
        if (!rawObj || typeof rawObj !== 'object' || Array.isArray(rawObj)) continue;
        const rawEntry = rawObj as Record<string, unknown>;
        const rawDate = typeof rawEntry.date === 'string' ? rawEntry.date.trim() : '';
        const date = rawDate.length >= 10 ? rawDate.slice(0, 10) : '';
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;

        const now = Date.now();
        const id =
          typeof rawEntry.id === 'string' && rawEntry.id.trim()
            ? rawEntry.id.trim()
            : crypto.randomUUID();
        const createdAt =
          typeof rawEntry.created_at === 'number' && Number.isFinite(rawEntry.created_at)
            ? rawEntry.created_at
            : now;
        const updatedAt =
          typeof rawEntry.updated_at === 'number' && Number.isFinite(rawEntry.updated_at)
            ? rawEntry.updated_at
            : now;
        const isDeleted = Boolean(rawEntry.is_deleted);

        let entryToImport: DayEntry;
        if (rawEntry.is_encrypted && typeof rawEntry.payload === 'string') {
          const decryptedJournal = await E2eeService.decryptPayload<{
            score: number;
            scores: number[];
            score_timestamps?: number[];
            palette_id?: string;
            notes: string | null;
            tags: string[];
            emotions: string[];
            habits: Record<string, number>;
            images: string[];
            audio_notes?: AudioAttachment[];
            health_metrics?: HealthMetrics;
          }>(rawEntry.payload);
          const validScores = Array.isArray(decryptedJournal.scores)
            ? decryptedJournal.scores.filter((n) => typeof n === 'number' && n >= 1 && n <= 5)
            : [];
          const score =
            typeof decryptedJournal.score === 'number' &&
            decryptedJournal.score >= 1 &&
            decryptedJournal.score <= 5
              ? decryptedJournal.score
              : (validScores[validScores.length - 1] ?? 3);
          entryToImport = {
            id,
            date,
            score,
            scores: validScores.length > 0 ? validScores : [score],
            score_timestamps: sanitizeScoreTimestamps(decryptedJournal.score_timestamps),
            palette_id:
              typeof decryptedJournal.palette_id === 'string' && decryptedJournal.palette_id
                ? decryptedJournal.palette_id
                : 'classic',
            notes: typeof decryptedJournal.notes === 'string' ? decryptedJournal.notes : null,
            tags: sanitizeStringArray(decryptedJournal.tags),
            emotions: sanitizeStringArray(decryptedJournal.emotions),
            habits: sanitizeNumberRecord(decryptedJournal.habits),
            images: sanitizeImportedImages(decryptedJournal.images),
            audio_notes: sanitizeAudioNotes(decryptedJournal.audio_notes),
            health_metrics: sanitizeHealthMetrics(decryptedJournal.health_metrics),
            created_at: createdAt,
            updated_at: updatedAt,
            is_deleted: isDeleted,
            is_synced: false,
          };
        } else {
          const validScores = Array.isArray(rawEntry.scores)
            ? rawEntry.scores
                .map(Number)
                .filter((n) => Number.isFinite(n) && n >= 1 && n <= 5)
            : [];
          const rawScore = Number(rawEntry.score);
          const score =
            Number.isFinite(rawScore) && rawScore >= 1 && rawScore <= 5
              ? rawScore
              : (validScores[validScores.length - 1] ?? 3);
          entryToImport = {
            id,
            date,
            score,
            scores: validScores.length > 0 ? validScores : [score],
            score_timestamps: sanitizeScoreTimestamps(rawEntry.score_timestamps),
            palette_id:
              typeof rawEntry.palette_id === 'string' && rawEntry.palette_id.trim()
                ? rawEntry.palette_id.trim()
                : 'classic',
            notes: typeof rawEntry.notes === 'string' ? rawEntry.notes : null,
            tags: sanitizeStringArray(rawEntry.tags),
            emotions: sanitizeStringArray(rawEntry.emotions),
            habits: sanitizeNumberRecord(rawEntry.habits),
            images: sanitizeImportedImages(rawEntry.images),
            audio_notes: sanitizeAudioNotes(rawEntry.audio_notes),
            health_metrics: sanitizeHealthMetrics(rawEntry.health_metrics),
            created_at: createdAt,
            updated_at: updatedAt,
            is_deleted: isDeleted,
            is_synced: false,
          };
        }

        await LocalDatabase.importEntry(entryToImport);
        importedCount++;
      }

      const catIdMap = new Map<string, string>();
      if (Array.isArray(v2.categories)) {
        for (const rawCatObj of v2.categories) {
          if (!rawCatObj || typeof rawCatObj !== 'object' || Array.isArray(rawCatObj)) continue;
          const c = rawCatObj as Record<string, unknown>;
          const name = typeof c.name === 'string' ? c.name.trim() : '';
          if (!name) continue;
          const catId =
            typeof c.id === 'string' && c.id.trim() ? c.id.trim() : crypto.randomUUID();
          const rawType = c.type === 'tags' ? 'tag' : c.type;
          const type: TagCategory['type'] = isValidCategoryType(rawType) ? rawType : 'tag';
          const now = Date.now();
          const saved = await LocalDatabase.saveCategory({
            id: catId,
            name,
            description: typeof c.description === 'string' ? c.description : '',
            type,
            unit: type === 'counter' && typeof c.unit === 'string' ? c.unit : null,
            icon_code: typeof c.icon_code === 'number' ? c.icon_code : null,
            sort_order: typeof c.sort_order === 'number' ? c.sort_order : 0,
            goal_value:
              typeof c.goal_value === 'number' && Number.isFinite(c.goal_value) && c.goal_value > 0
                ? c.goal_value
                : null,
            goal_period: isValidGoalPeriod(c.goal_period) ? c.goal_period : null,
            is_default: Boolean(c.is_default),
            created_at: typeof c.created_at === 'number' ? c.created_at : now,
            updated_at: typeof c.updated_at === 'number' ? c.updated_at : now,
            is_synced: false,
            is_deleted: Boolean(c.is_deleted),
          });
          if (saved.id !== catId) {
            catIdMap.set(catId, saved.id);
          }
        }
      }

      if (Array.isArray(v2.tags)) {
        for (const rawTagObj of v2.tags) {
          if (!rawTagObj || typeof rawTagObj !== 'object' || Array.isArray(rawTagObj)) continue;
          const t = rawTagObj as Record<string, unknown>;
          const name = typeof t.name === 'string' ? t.name.trim() : '';
          const rawCatId = typeof t.category_id === 'string' ? t.category_id.trim() : '';
          if (!name || !rawCatId) continue;
          const now = Date.now();
          const catId = catIdMap.get(rawCatId) ?? rawCatId;
          await LocalDatabase.saveTag({
            id: typeof t.id === 'string' && t.id.trim() ? t.id.trim() : crypto.randomUUID(),
            name,
            category_id: catId,
            is_custom: t.is_custom !== false,
            created_at: typeof t.created_at === 'number' ? t.created_at : now,
            updated_at: typeof t.updated_at === 'number' ? t.updated_at : now,
            is_synced: false,
            is_deleted: Boolean(t.is_deleted),
          });
        }
      }

      if (Array.isArray(v2.custom_palettes)) {
        for (const rawPalObj of v2.custom_palettes) {
          if (!rawPalObj || typeof rawPalObj !== 'object' || Array.isArray(rawPalObj)) continue;
          const p = rawPalObj as Record<string, unknown>;
          const name = typeof p.name === 'string' ? p.name.trim() : '';
          const colors = Array.isArray(p.colors)
            ? p.colors.map(Number).filter((n) => Number.isFinite(n))
            : [];
          if (!name || colors.length !== 5) continue;
          const now = Date.now();
          const pal: MoodPalette = {
            id: typeof p.id === 'string' && p.id.trim() ? p.id.trim() : crypto.randomUUID(),
            name,
            colors,
            is_custom: true,
            created_at: typeof p.created_at === 'number' ? p.created_at : now,
            updated_at: typeof p.updated_at === 'number' ? p.updated_at : now,
            is_synced: false,
            is_deleted: Boolean(p.is_deleted),
          };
          await LocalDatabase.saveCustomPalette(pal);
        }
      }

      if (Array.isArray(v2.reminders)) {
        for (const rawRemObj of v2.reminders) {
          if (!rawRemObj || typeof rawRemObj !== 'object' || Array.isArray(rawRemObj)) continue;
          const r = rawRemObj as Record<string, unknown>;
          const now = Date.now();
          const time =
            typeof r.time === 'string' && /^\d{2}:\d{2}$/.test(r.time) ? r.time : '20:00';
          const days = Array.isArray(r.days)
            ? Array.from(
                new Set(r.days.map(Number).filter((d) => Number.isInteger(d) && d >= 1 && d <= 7)),
              ).sort((a, b) => a - b)
            : [1, 2, 3, 4, 5, 6, 7];
          const rem: Reminder = {
            id: typeof r.id === 'string' && r.id.trim() ? r.id.trim() : crypto.randomUUID(),
            title: typeof r.title === 'string' ? r.title : 'Daily Reminder',
            body:
              typeof r.body === 'string'
                ? r.body
                : typeof r.message === 'string'
                  ? r.message
                  : 'How was your day today?',
            time,
            days: days.length > 0 ? days : [1, 2, 3, 4, 5, 6, 7],
            skip_if_logged: Boolean(r.skip_if_logged ?? r.skipIfLogged),
            is_enabled: r.is_enabled !== false,
            created_at: typeof r.created_at === 'number' ? r.created_at : now,
            updated_at: typeof r.updated_at === 'number' ? r.updated_at : now,
            is_synced: false,
            is_deleted: Boolean(r.is_deleted),
          };
          await LocalDatabase.saveReminder(rem);
        }
      }

      if (v2.settings && typeof v2.settings === 'object' && !Array.isArray(v2.settings)) {
        const s = v2.settings as Record<string, unknown>;
        const partial: Partial<UserSettings> = {};
        if (isValidThemeMode(s.theme_mode)) partial.theme_mode = s.theme_mode;
        if (typeof s.is_amoled === 'boolean') partial.is_amoled = s.is_amoled;
        if (typeof s.active_palette_id === 'string' && s.active_palette_id.trim()) {
          partial.active_palette_id = s.active_palette_id.trim();
        }
        await LocalDatabase.saveSettings(partial, true);
      }
    } else {
      throw new Error('Invalid backup format: expected JSON object or array.');
    }

    const dedup = await LocalDatabase.deduplicateData();
    if (AuthService.isAuthenticated()) {
      await this.syncAll(true);
    }
    return {
      entriesImported: importedCount,
      tagsDeduplicated: dedup.tagsRemoved,
      categoriesDeduplicated: dedup.categoriesRemoved,
      entriesCleaned: dedup.entriesCleaned,
    };
  },

  /**
   * Checks server health, version, and SemVer / protocol compatibility.
   */
  async checkServerCompatibility(): Promise<ServerCompatibilityResult> {
    const baseUrl = AuthService.getBackendUrl();
    if (!baseUrl) {
      return {
        reachable: false,
        status: 'offline',
        details: 'No sync server configured',
      };
    }

    try {
      const urlObj = new URL(baseUrl);
      const healthUrl = `${urlObj.origin}/health`;
      const res = await fetch(healthUrl, { method: 'GET' });
      if (!res.ok) {
        return {
          reachable: false,
          status: 'offline',
          details: `Server returned HTTP ${res.status}`,
        };
      }

      const data = (await res.json()) as {
        status?: string;
        version?: string;
        protocol_version?: number;
        min_client_version?: string;
      };

      return evaluateServerCompatibility(CLIENT_VERSION, data);
    } catch (err) {
      return {
        reachable: false,
        status: 'offline',
        details: err instanceof Error ? err.message : 'Server unreachable',
      };
    }
  },
};
