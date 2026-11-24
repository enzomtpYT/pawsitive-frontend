import { LocalDatabase } from '../db/localDatabase';
import {
  DayEntry,
  MoodPalette,
  TagCategory,
  TagItem,
  UserSettings,
} from '../types/models';
import { AuthService } from './authService';
import { E2eeService } from './e2eeService';

/** Margin (ms) rewound past the oldest blocked encrypted row when the vault is locked. */
const SYNC_CURSOR_MARGIN = 70_000;

export interface SyncStatusResult {
  success: boolean;
  pushedEntries: number;
  pulledEntries: number;
  serverTimestamp: number;
  error?: string;
}

export const SyncService = {
  /**
   * Performs a bidirectional Last-Write-Wins (LWW) delta sync with the backend:
   * 1. Pushes any local unsynced mutations (`is_synced === false`) via `POST /api/v1/sync/push`
   * 2. Pulls remote delta changes since `last_sync_timestamp` via `GET /api/v1/sync/pull?since=...`
   */
  async syncAll(forceFullPull = false): Promise<SyncStatusResult> {
    const token = AuthService.getAccessToken();
    if (!token) {
      return {
        success: false,
        pushedEntries: 0,
        pulledEntries: 0,
        serverTimestamp: 0,
        error: 'Not authenticated',
      };
    }

    const baseUrl = AuthService.getBackendUrl();
    const headers = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    };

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

      // E2EE vault: when active, journal pushes go out as ciphertext-only
      // placeholders; while the vault exists but is locked, journal pushes with
      // plaintext content are withheld rather than leaking to the server.
      const vaultActive = E2eeService.status !== 'off';
      const outboundEntries =
        vaultActive && !E2eeService.isUnlocked ? [] : vaultActive
          ? await Promise.all(unsyncedEntries.map((e) => E2eeService.encryptEntry(e)))
          : unsyncedEntries;

      const hasDirtyRecords =
        outboundEntries.length > 0 ||
        unsyncedCategories.length > 0 ||
        unsyncedTags.length > 0 ||
        unsyncedPalettes.length > 0 ||
        unsyncedReminders.length > 0 ||
        unsyncedSettings !== null;

      if (hasDirtyRecords) {
        // Map category type from 'tag' to 'tags' for backend schema compatibility and encrypt name if vault unlocked
        const mappedCategories = await Promise.all(
          unsyncedCategories.map(async (c) => ({
            ...c,
            name:
              vaultActive && E2eeService.isUnlocked
                ? await E2eeService.encryptString(c.name)
                : c.name,
            type: c.type === 'tag' ? 'tags' : c.type,
            sort_order: c.sort_order ?? 0,
          }))
        );

        const mappedTags = await Promise.all(
          unsyncedTags.map(async (t) => ({
            ...t,
            name:
              vaultActive && E2eeService.isUnlocked
                ? await E2eeService.encryptString(t.name)
                : t.name,
          }))
        );

        // Map reminders time "HH:mm" to hour & minute (message encrypted under E2EE)
        const mappedReminders = await Promise.all(
          unsyncedReminders.map(async (r) => {
            const [h, m] = (r.time || '20:00').split(':').map((n) => parseInt(n, 10) || 0);
            const text = r.body || r.title || 'How was your day today?';
            return {
              id: r.id,
              hour: h,
              minute: m,
              message:
                vaultActive && E2eeService.isUnlocked
                  ? await E2eeService.encryptReminderMessage(text)
                  : text,
              is_enabled: r.is_enabled,
              updated_at: r.updated_at,
              is_deleted: r.is_deleted,
            };
          }),
        );

        const pushRes = await fetch(`${baseUrl}/sync/push`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            entries: vaultActive && !E2eeService.isUnlocked ? [] : outboundEntries,
            categories: mappedCategories,
            custom_tags: mappedTags,
            custom_palettes: unsyncedPalettes,
            reminders: mappedReminders,
            settings: unsyncedSettings,
          }),
        });

        if (!pushRes.ok) {
          const errDetail = await pushRes.text().catch(() => '');
          throw new Error(`Push failed with HTTP ${pushRes.status}: ${errDetail}`);
        }
        pushedEntriesCount = outboundEntries.length;
        await LocalDatabase.markPushedSynced({
          entryDates: outboundEntries.map((e) => e.date),
          categoryIds: unsyncedCategories.map((c) => c.id),
          tagIds: unsyncedTags.map((t) => t.id),
          paletteIds: unsyncedPalettes.map((p) => p.id),
          reminderIds: unsyncedReminders.map((r) => r.id),
          settingsSynced: unsyncedSettings !== null,
        });
      }

      // 2. Pull delta changes since lastSync
      const since = forceFullPull ? 0 : await LocalDatabase.getLastSyncTimestamp();
      const pullRes = await fetch(`${baseUrl}/sync/pull?since=${since}`, {
        method: 'GET',
        headers,
      });

      if (!pullRes.ok) {
        throw new Error(`Pull failed with HTTP ${pullRes.status}`);
      }

      const pullData = (await pullRes.json()) as {
        entries?: DayEntry[];
        categories?: TagCategory[];
        custom_tags?: TagItem[];
        custom_palettes?: MoodPalette[];
        reminders?: Array<{
          id: string;
          hour: number;
          minute: number;
          message: string;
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
                  palette_id?: string;
                  notes: string | null;
                  tags: string[];
                  emotions: string[];
                  habits: Record<string, number>;
                  images: string[];
                }>(entry.payload);
                const { is_encrypted: _enc, payload: _payload, ...meta } = entry;
                return {
                  ...meta,
                  score: decryptedJournal.score,
                  scores: decryptedJournal.scores,
                  palette_id: decryptedJournal.palette_id ?? 'classic',
                  notes: decryptedJournal.notes,
                  tags: decryptedJournal.tags,
                  emotions: decryptedJournal.emotions,
                  habits: decryptedJournal.habits,
                  images: decryptedJournal.images,
                };
              } catch (err) {
                console.error('Failed to decrypt journal entry', entry.date, err);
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

      // Self-healing check: if the server has fewer active entries than local IndexedDB,
      // push the full local entry history so a new or wiped server receives everything.
      // Skipped while the vault is locked: a plaintext full-push would be dropped by
      // the server policy anyway and just churn the wire.
      if (
        !forceFullPull &&
        E2eeService.isUnlocked &&
        typeof pullData.total_server_entries === 'number'
      ) {
        const activeLocalEntries = await LocalDatabase.getAllEntries(false);
        if (activeLocalEntries.length > pullData.total_server_entries) {
          const allLocalWithDeleted = await LocalDatabase.getAllEntries(true);
          // Under E2EE the heal must also ship ciphertext-only rows or the
          // server-side plaintext-drop policy would silently discard them.
          const healOutbound = E2eeService.status !== 'off' && E2eeService.isUnlocked
            ? await Promise.all(
                allLocalWithDeleted.map((e) => E2eeService.encryptEntry(e)),
              )
            : allLocalWithDeleted;
          const healRes = await fetch(`${baseUrl}/sync/push`, {
            method: 'POST',
            headers,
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
              continue; // Decryption failed or yielded another envelope, keep local
            }
          } catch {
            continue;
          }
        }
        await LocalDatabase.upsertSyncedCategory({
          ...cat,
          name,
          type: cat.type === ('tags' as any) ? 'tag' : cat.type,
          sort_order: cat.sort_order ?? 0,
        });
      }

      const decryptedTags = (
        await Promise.all(
          (pullData.custom_tags ?? []).map(async (tag): Promise<TagItem | null> => {
            let name = tag.name;
            if (name.startsWith(E2eeService.payloadPrefix())) {
              if (!E2eeService.isUnlocked) {
                return null; // Vault locked: keep pre-existing local tag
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
        const encrypted = E2eeService.status !== 'off' && rem.message.startsWith(E2eeService.payloadPrefix());
        if (encrypted && !E2eeService.isUnlocked) {
          continue; // Vault locked: keep the pre-existing local reminder untouched
        }
        let bodyText = rem.message;
        if (encrypted) {
          try {
            bodyText = await E2eeService.decryptReminderMessage(rem.message);
          } catch {
            continue;
          }
        }
        await LocalDatabase.upsertSyncedReminder({
          id: rem.id,
          title: 'Daily Reminder',
          body: bodyText,
          time: timeStr,
          days: [1, 2, 3, 4, 5, 6, 7],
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
        // Vault locked but encrypted rows arrived: rewind the cursor to before the
        // oldest blocked row so they are re-pulled (and decrypted) after unlock.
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
   * Interrupted migrations are safe: the vault state itself gates server policy.
   */
  async enableJournalEncryption(passphrase: string): Promise<void> {
    await E2eeService.createVault(passphrase);
    await LocalDatabase.markEntriesUnsynced();
    await this.syncAll(true);
  },

  /**
   * User-triggered E2EE disable: lifts the server plaintext-drop policy first,
   * re-pushes the whole journal as plaintext, then tears the vault down.
   */
  async disableJournalEncryption(): Promise<void> {
    await E2eeService.pushSlots([
      { slot: 'state', wrap_type: 'state', data: { enabled: false } },
    ]);
    await LocalDatabase.markEntriesUnsynced();
    E2eeService.setStatus('off');
    const syncRes = await this.syncAll(true);
    if (!syncRes.success) {
      E2eeService.setStatus('unlocked');
      throw new Error('Failed to sync plaintext entries to server prior to vault teardown');
    }
    await E2eeService.teardownVault();
  },

  /**
   * Checks whether any local records (entries, categories, tags, palettes, reminders, settings)
   * have unsynced changes that need to be pushed.
   */
  async hasLocalDirtyRecords(): Promise<boolean> {
    return await LocalDatabase.hasUnsyncedChanges();
  },

  /**
   * Lightweight server check: asks whether anything changed on the server since our last sync cursor.
   */
  async checkServerChanges(): Promise<{ hasChanges: boolean; totalEntries: number; serverTimestamp: number } | null> {
    const token = AuthService.getAccessToken();
    if (!token) return null;

    const baseUrl = AuthService.getBackendUrl();
    const since = await LocalDatabase.getLastSyncTimestamp();

    try {
      const res = await fetch(`${baseUrl}/sync/status?since=${since}`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
        },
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

  /**
   * Periodic check: checks local dirty records or remote changes, and executes syncAll only if needed.
   */
  async syncIfChanged(): Promise<{ ranSync: boolean; status?: SyncStatusResult }> {
    const isDirty = await this.hasLocalDirtyRecords();
    if (isDirty) {
      const res = await this.syncAll(false);
      return { ranSync: true, status: res };
    }

    const serverStatus = await this.checkServerChanges();
    if (serverStatus && serverStatus.hasChanges) {
      const res = await this.syncAll(false);
      return { ranSync: true, status: res };
    }

    return { ranSync: false };
  },

  /**
   * Uploads an image file to `/api/v1/media/photos` and returns the media download URL
   * (or falls back to a data URL if offline).
   */
  async uploadPhoto(file: File, entryId?: string): Promise<string> {
    const token = AuthService.getAccessToken();
    const baseUrl = AuthService.getBackendUrl();

    if (token) {
      try {
        let uploadBlob: Blob = file;
        let filename = file.name || 'photo.jpg';
        if (E2eeService.status !== 'off' && E2eeService.isUnlocked) {
          const buffer = await file.arrayBuffer();
          const encrypted = await E2eeService.encryptPhotoBytes(new Uint8Array(buffer));
          uploadBlob = new Blob([encrypted as any], { type: 'application/octet-stream' });
          filename = 'photo.bin';
        }
        const formData = new FormData();
        formData.append('file', uploadBlob, filename);
        if (entryId) {
          formData.append('entry_id', entryId);
        }
        const res = await fetch(`${baseUrl}/media/photos`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
          body: formData,
        });
        if (res.ok) {
          const data = (await res.json()) as { id: string; download_url: string };
          return data.download_url;
        }
      } catch {
        // Fallback to local base64 data URI below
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
   * Exports a Pawsitive-compatible JSON backup file from local IndexedDB.
   */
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
   * Imports a Pawsitive JSON backup (supports both mobile v1 and unified v2 formats)
   * into local IndexedDB and pushes to the backend. Automatically deduplicates
   * categories, custom tags, and entry tags/emotions.
   */
  async importBackupJson(jsonString: string): Promise<{
    entriesImported: number;
    tagsDeduplicated?: number;
    categoriesDeduplicated?: number;
    entriesCleaned?: number;
  }> {
    const parsed = JSON.parse(jsonString) as unknown;
    let importedCount = 0;

    if (Array.isArray(parsed)) {
      const existingCats = await LocalDatabase.getCategories(false);
      const catByLower = new Map<string, TagCategory>();
      for (const c of existingCats) {
        catByLower.set(c.name.trim().toLowerCase(), c);
      }

      for (const item of parsed) {
        if (!item || typeof item !== 'object') continue;
        const rawItem = item as Record<string, unknown>;
        const rawDate = String(rawItem.date || '').trim();
        if (!rawDate) continue;
        const date = rawDate.length === 10 ? rawDate : rawDate.slice(0, 10);

        if (rawItem.is_encrypted && rawItem.payload && !E2eeService.isUnlocked) {
          throw new Error('Unlock the E2EE vault before importing an encrypted backup.');
        }

        const scores: number[] = Array.isArray(rawItem.scores)
          ? rawItem.scores.map(Number).filter((n: number) => !isNaN(n))
          : [Number(rawItem.score) || 3];
        const notes = rawItem.notes ? String(rawItem.notes) : null;
        const tags: string[] = [];
        const emotions: string[] = [];

        if (Array.isArray(rawItem.tags)) {
          for (const tObj of rawItem.tags) {
            if (!tObj || typeof tObj !== 'object') continue;
            const tMap = tObj as Record<string, unknown>;
            const typeName = String(tMap.type || 'Activities').trim();
            const typeLower = typeName.toLowerCase();
            const entriesList: string[] = Array.isArray(tMap.entries)
              ? tMap.entries.map((s: unknown) => String(s).trim()).filter(Boolean)
              : [];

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

        const habits: Record<string, number> = {};
        if (rawItem.habits && typeof rawItem.habits === 'object') {
          for (const [k, v] of Object.entries(rawItem.habits as Record<string, unknown>)) {
            habits[k] = Number(v) || 0;
          }
        }

        const images: string[] = Array.isArray(rawItem.images)
          ? rawItem.images.map(String)
          : [];

        await LocalDatabase.upsertSyncedEntry({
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
          created_at: Date.now(),
          updated_at: Date.now(),
          is_synced: false,
          is_deleted: false,
        });
        importedCount++;
      }
    } else if (parsed && typeof parsed === 'object') {
      const v2 = parsed as Record<string, unknown>;
      const entries = (v2.entries as DayEntry[]) || [];

      const hasEncryptedEntries = entries.some((e) => e.is_encrypted);
      if (hasEncryptedEntries && !E2eeService.isUnlocked) {
        throw new Error('Unlock the E2EE vault before importing an encrypted backup.');
      }

      for (const rawEntry of entries) {
        const decryptedJournal =
          rawEntry.is_encrypted && rawEntry.payload
            ? await E2eeService.decryptPayload<{
                score: number;
                scores: number[];
                palette_id?: string;
                notes: string | null;
                tags: string[];
                emotions: string[];
                habits: Record<string, number>;
                images: string[];
              }>(rawEntry.payload)
            : null;

        const entryToUpsert: DayEntry = decryptedJournal
          ? {
              id: rawEntry.id,
              date: rawEntry.date,
              score: decryptedJournal.score,
              scores: decryptedJournal.scores,
              palette_id: decryptedJournal.palette_id ?? 'classic',
              notes: decryptedJournal.notes,
              tags: Array.from(new Set(decryptedJournal.tags ?? [])),
              emotions: Array.from(new Set(decryptedJournal.emotions ?? [])),
              habits: decryptedJournal.habits,
              images: decryptedJournal.images,
              created_at: rawEntry.created_at,
              updated_at: rawEntry.updated_at,
              is_deleted: rawEntry.is_deleted,
              is_synced: false,
            }
          : {
              ...rawEntry,
              tags: Array.isArray(rawEntry.tags) ? Array.from(new Set(rawEntry.tags)) : [],
              emotions: Array.isArray(rawEntry.emotions) ? Array.from(new Set(rawEntry.emotions)) : [],
              is_synced: false,
            };

        await LocalDatabase.upsertSyncedEntry(entryToUpsert);
        importedCount++;
      }

      const catIdMap = new Map<string, string>();
      if (Array.isArray(v2.categories)) {
        for (const cat of v2.categories as TagCategory[]) {
          const saved = await LocalDatabase.saveCategory({ ...cat, is_synced: false });
          if (saved.id !== cat.id) {
            catIdMap.set(cat.id, saved.id);
          }
        }
      }
      if (Array.isArray(v2.tags)) {
        for (const tag of v2.tags as TagItem[]) {
          const catId = catIdMap.get(tag.category_id) ?? tag.category_id;
          await LocalDatabase.saveTag({ ...tag, category_id: catId, is_synced: false });
        }
      }
      if (Array.isArray(v2.custom_palettes)) {
        for (const pal of v2.custom_palettes as MoodPalette[]) {
          await LocalDatabase.upsertSyncedPalette({ ...pal, is_synced: false });
        }
      }
      if (Array.isArray(v2.reminders)) {
        for (const rem of v2.reminders as Array<any>) {
          await LocalDatabase.upsertSyncedReminder({ ...rem, is_synced: false });
        }
      }
      if (v2.settings && typeof v2.settings === 'object') {
        await LocalDatabase.upsertSyncedSettings({
          ...(v2.settings as UserSettings),
          is_synced: false,
        });
      }
    }

    const dedup = await LocalDatabase.deduplicateData();
    await this.syncAll(true);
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
  async checkServerCompatibility(): Promise<{
    reachable: boolean;
    serverVersion?: string;
    protocolVersion?: number;
    minClientVersion?: string;
    status: 'match' | 'compatible' | 'incompatible' | 'offline';
    details: string;
  }> {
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

      const serverVersion = data.version || '1.2.0';
      const clientVersion = '1.2.0'; // Pawsitive Web Dashboard build version

      const cParts = clientVersion.split('.').map((p) => parseInt(p, 10) || 0);
      const sParts = serverVersion.split('.').map((p) => parseInt(p, 10) || 0);

      let status: 'match' | 'compatible' | 'incompatible' = 'compatible';
      let details = 'Compatible with server';

      if (serverVersion === clientVersion) {
        status = 'match';
        details = 'Exact version match';
      } else if (cParts[0] !== sParts[0]) {
        status = 'incompatible';
        details = `Major version mismatch (Client v${clientVersion} vs Server v${serverVersion})`;
      } else {
        status = 'compatible';
        details = `Minor/patch difference (Client v${clientVersion} vs Server v${serverVersion})`;
      }

      return {
        reachable: true,
        serverVersion,
        protocolVersion: data.protocol_version ?? 1,
        minClientVersion: data.min_client_version ?? '1.0.0',
        status,
        details,
      };
    } catch (err) {
      return {
        reachable: false,
        status: 'offline',
        details: err instanceof Error ? err.message : 'Server unreachable',
      };
    }
  },
};
