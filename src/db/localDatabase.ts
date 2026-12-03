import { openDB, DBSchema, IDBPDatabase } from 'idb';
import {
  DayEntry,
  MoodPalette,
  Reminder,
  TagCategory,
  TagItem,
  UserSettings,
} from '../types/models';

interface PawsitiveDB extends DBSchema {
  entries: {
    key: string; // YYYY-MM-DD (or id)
    value: DayEntry;
    indexes: { 'by-date': string; 'by-synced': number };
  };
  categories: {
    key: string;
    value: TagCategory;
  };
  tags: {
    key: string;
    value: TagItem;
    indexes: { 'by-category': string };
  };
  palettes: {
    key: string;
    value: MoodPalette;
  };
  reminders: {
    key: string;
    value: Reminder;
  };
  kv: {
    key: string;
    value: unknown;
  };
}

const DB_NAME = 'pawsitive_web_db';
const DB_VERSION = 2;

let dbPromise: Promise<IDBPDatabase<PawsitiveDB>> | null = null;
let _isDirty: boolean | null = null;

function getDB(): Promise<IDBPDatabase<PawsitiveDB>> {
  if (!dbPromise) {
    dbPromise = openDB<PawsitiveDB>(DB_NAME, DB_VERSION, {
      upgrade(db, _oldVersion, _newVersion, tx) {
        if (!db.objectStoreNames.contains('entries')) {
          const entryStore = db.createObjectStore('entries', { keyPath: 'date' });
          entryStore.createIndex('by-date', 'date');
          entryStore.createIndex('by-synced', 'is_synced');
        } else {
          const entryStore = tx.objectStore('entries');
          if (!entryStore.indexNames.contains('by-synced')) {
            entryStore.createIndex('by-synced', 'is_synced');
          }
        }
        if (!db.objectStoreNames.contains('categories')) {
          db.createObjectStore('categories', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('tags')) {
          const tagStore = db.createObjectStore('tags', { keyPath: 'id' });
          tagStore.createIndex('by-category', 'category_id');
        }
        if (!db.objectStoreNames.contains('palettes')) {
          db.createObjectStore('palettes', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('reminders')) {
          db.createObjectStore('reminders', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('kv')) {
          db.createObjectStore('kv');
        }
      },
    });
  }
  return dbPromise;
}

const DEFAULT_SETTINGS: UserSettings = {
  theme_mode: 'dark',
  is_amoled: false,
  active_palette_id: 'classic',
  biometric_lock_enabled: false,
  extra_prefs: {},
  updated_at: 0,
  is_synced: true,
};

export const LocalDatabase = {
  async ensureSeeded(): Promise<void> {
    // Blank on start: do not auto-create starter categories, tags, or habits.
    // New accounts start completely blank and only receive their real synced items.
  },

  // --- Day Entries ---
  async getAllEntries(includeDeleted = false): Promise<DayEntry[]> {
    const db = await getDB();
    const all = await db.getAll('entries');
    const filtered = includeDeleted ? all : all.filter((e) => !e.is_deleted);
    return filtered.sort((a, b) => b.date.localeCompare(a.date));
  },

  async getEntryByDate(date: string): Promise<DayEntry | null> {
    const db = await getDB();
    const entry = await db.get('entries', date);
    if (!entry || entry.is_deleted) return null;
    return entry;
  },

  async saveEntry(entry: DayEntry): Promise<DayEntry> {
    const db = await getDB();
    const now = Date.now();
    const existing = await db.get('entries', entry.date);
    const updated: DayEntry = {
      ...entry,
      id: existing?.id || entry.id || crypto.randomUUID(),
      created_at: existing?.created_at || entry.created_at || now,
      updated_at: now,
      is_synced: false,
      is_deleted: false,
    };
    await db.put('entries', updated);
    _isDirty = true;
    return updated;
  },

  async softDeleteEntry(date: string): Promise<void> {
    const db = await getDB();
    const existing = await db.get('entries', date);
    if (!existing) return;
    existing.is_deleted = true;
    existing.updated_at = Date.now();
    existing.is_synced = false;
    await db.put('entries', existing);
    _isDirty = true;
  },

  async importEntry(incoming: DayEntry): Promise<void> {
    const db = await getDB();
    const local = await db.get('entries', incoming.date);
    if (!local || incoming.updated_at >= local.updated_at) {
      await db.put('entries', {
        ...incoming,
        scores:
          Array.isArray(incoming.scores) && incoming.scores.length > 0
            ? incoming.scores
            : [incoming.score],
        tags: Array.isArray(incoming.tags) ? incoming.tags : [],
        emotions: Array.isArray(incoming.emotions) ? incoming.emotions : [],
        images: Array.isArray(incoming.images) ? incoming.images : [],
        habits: incoming.habits && typeof incoming.habits === 'object' ? incoming.habits : {},
        is_synced: false,
      });
      _isDirty = true;
    }
  },

  async upsertSyncedEntry(incoming: DayEntry, force = false): Promise<boolean> {
    const db = await getDB();
    const local = await db.get('entries', incoming.date);
    const shouldApply =
      force ||
      !local ||
      incoming.updated_at >= local.updated_at ||
      local.is_synced;
    if (shouldApply) {
      await db.put('entries', {
        ...incoming,
        scores:
          Array.isArray(incoming.scores) && incoming.scores.length > 0
            ? incoming.scores
            : [incoming.score],
        tags: Array.isArray(incoming.tags) ? incoming.tags : [],
        emotions: Array.isArray(incoming.emotions) ? incoming.emotions : [],
        images: Array.isArray(incoming.images) ? incoming.images : [],
        habits: incoming.habits && typeof incoming.habits === 'object' ? incoming.habits : {},
        is_synced: true,
      });
      return true;
    }
    return false;
  },

  // --- Categories & Tags ---
  async getCategories(includeDeleted = false): Promise<TagCategory[]> {
    const db = await getDB();
    const all = await db.getAll('categories');
    const sanitized = all.map((c) =>
      c.type === 'duration' && c.unit ? { ...c, unit: null } : c,
    );
    const filtered = includeDeleted ? sanitized : sanitized.filter((c) => !c.is_deleted);
    return filtered.sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
  },

  async saveCategory(cat: TagCategory): Promise<TagCategory> {
    const db = await getDB();
    const all = await db.getAll('categories');
    const existing = all.find(
      (c) =>
        c.id !== cat.id &&
        !c.is_deleted &&
        (c.name || '').trim().toLowerCase() === (cat.name || '').trim().toLowerCase() &&
        (c.type === cat.type || (!c.type && !cat.type)),
    );
    if (existing) {
      return existing;
    }

    const maxSort = all.reduce((max, c) => Math.max(max, c.sort_order ?? 0), -1);
    const updated: TagCategory = {
      ...cat,
      unit: cat.type === 'counter' ? cat.unit : null,
      sort_order: cat.sort_order ?? maxSort + 1,
      updated_at: Date.now(),
      is_synced: false,
      is_deleted: false,
    };
    await db.put('categories', updated);
    _isDirty = true;
    return updated;
  },

  async reorderCategories(orderedIds: string[]): Promise<void> {
    const db = await getDB();
    const now = Date.now();
    for (let i = 0; i < orderedIds.length; i++) {
      const id = orderedIds[i];
      const existing = await db.get('categories', id);
      if (existing) {
        existing.sort_order = i;
        existing.updated_at = now;
        existing.is_synced = false;
        await db.put('categories', existing);
      }
    }
    _isDirty = true;
  },

  async deleteCategory(id: string): Promise<void> {
    const db = await getDB();
    const existing = await db.get('categories', id);
    if (!existing) return;
    existing.is_deleted = true;
    existing.updated_at = Date.now();
    existing.is_synced = false;
    await db.put('categories', existing);
    _isDirty = true;
  },

  async upsertSyncedCategory(incoming: TagCategory): Promise<boolean> {
    const db = await getDB();
    const local = await db.get('categories', incoming.id);
    if (!local || incoming.updated_at >= local.updated_at) {
      await db.put('categories', {
        ...incoming,
        sort_order: incoming.sort_order ?? local?.sort_order ?? 0,
        is_synced: true,
      });
      return true;
    }
    return false;
  },

  async getTags(includeDeleted = false): Promise<TagItem[]> {
    const db = await getDB();
    const all = await db.getAll('tags');
    return includeDeleted ? all : all.filter((t) => !t.is_deleted);
  },

  async saveTag(tag: TagItem): Promise<TagItem> {
    const db = await getDB();
    const all = await db.getAll('tags');
    const existing = all.find(
      (t) =>
        !t.is_deleted &&
        t.category_id === tag.category_id &&
        (t.name || '').trim().toLowerCase() === (tag.name || '').trim().toLowerCase(),
    );
    if (existing) {
      return existing;
    }

    const updated: TagItem = {
      ...tag,
      updated_at: Date.now(),
      is_synced: false,
      is_deleted: false,
    };
    await db.put('tags', updated);
    _isDirty = true;
    return updated;
  },

  async deleteTag(id: string): Promise<void> {
    const db = await getDB();
    const existing = await db.get('tags', id);
    if (!existing) return;
    existing.is_deleted = true;
    existing.updated_at = Date.now();
    existing.is_synced = false;
    await db.put('tags', existing);
    _isDirty = true;
  },

  /**
   * Deletes a tag by ID and marks any duplicate tags in the same category
   * with the same case-insensitive name as deleted, preventing ghost duplicates.
   */
  async deleteTagAndDuplicates(id: string): Promise<void> {
    const db = await getDB();
    const existing = await db.get('tags', id);
    if (!existing) return;
    const now = Date.now();
    existing.is_deleted = true;
    existing.updated_at = now;
    existing.is_synced = false;
    await db.put('tags', existing);

    const all = await db.getAll('tags');
    const nameLower = (existing.name || '').trim().toLowerCase();
    for (const other of all) {
      if (
        other.id !== id &&
        !other.is_deleted &&
        other.category_id === existing.category_id &&
        (other.name || '').trim().toLowerCase() === nameLower
      ) {
        other.is_deleted = true;
        other.updated_at = now;
        other.is_synced = false;
        await db.put('tags', other);
      }
    }
    _isDirty = true;
  },

  async upsertSyncedTag(incoming: TagItem): Promise<boolean> {
    const db = await getDB();
    const local = await db.get('tags', incoming.id);
    if (local && incoming.updated_at < local.updated_at) {
      return false;
    }
    if (!incoming.is_deleted) {
      const all = await db.getAll('tags');
      const dups = all.filter(
        (t) =>
          t.id !== incoming.id &&
          !t.is_deleted &&
          t.category_id === incoming.category_id &&
          (t.name || '').trim().toLowerCase() === (incoming.name || '').trim().toLowerCase(),
      );
      for (const d of dups) {
        d.is_deleted = true;
        d.updated_at = incoming.updated_at;
        d.is_synced = true;
        await db.put('tags', d);
      }
    }
    await db.put('tags', { ...incoming, is_synced: true });
    return true;
  },

  /**
   * Batched LWW upsert for pulled entries in a single IndexedDB readwrite transaction.
   */
  async upsertSyncedEntriesBatch(
    incomingList: DayEntry[],
    forceOverwrite = false,
  ): Promise<number> {
    if (incomingList.length === 0) return 0;
    const db = await getDB();
    const tx = db.transaction('entries', 'readwrite');
    const store = tx.objectStore('entries');
    const existingAll = await store.getAll();
    const byDate = new Map<string, DayEntry>();
    for (const e of existingAll) {
      byDate.set(e.date, e);
    }

    let applied = 0;
    for (const incoming of incomingList) {
      const local = byDate.get(incoming.date);
      if (forceOverwrite || !local || incoming.updated_at >= local.updated_at) {
        const merged: DayEntry = { ...incoming, is_synced: true };
        void store.put(merged);
        byDate.set(merged.date, merged);
        applied++;
      }
    }
    await tx.done;
    return applied;
  },

  /**
   * Batched LWW upsert for pulled tags in a single IndexedDB transaction (eliminates O(T^2) scans).
   */
  async upsertSyncedTagsBatch(incomingList: TagItem[]): Promise<void> {
    if (incomingList.length === 0) return;
    const db = await getDB();
    const tx = db.transaction('tags', 'readwrite');
    const store = tx.objectStore('tags');
    const allTags = await store.getAll();
    const byId = new Map<string, TagItem>();
    for (const t of allTags) {
      byId.set(t.id, t);
    }

    for (const incoming of incomingList) {
      const local = byId.get(incoming.id);
      if (local && incoming.updated_at < local.updated_at) {
        continue;
      }
      if (!incoming.is_deleted) {
        const normName = (incoming.name || '').trim().toLowerCase();
        for (const t of byId.values()) {
          if (
            t.id !== incoming.id &&
            !t.is_deleted &&
            t.category_id === incoming.category_id &&
            (t.name || '').trim().toLowerCase() === normName
          ) {
            const tomb: TagItem = {
              ...t,
              is_deleted: true,
              updated_at: incoming.updated_at,
              is_synced: true,
            };
            void store.put(tomb);
            byId.set(tomb.id, tomb);
          }
        }
      }
      const merged: TagItem = { ...incoming, is_synced: true };
      void store.put(merged);
      byId.set(merged.id, merged);
    }
    await tx.done;
  },

  /**
   * Auto-deduplicates categories, custom tags, and entry tags/emotions.
   * Merges duplicate items to a single canonical record and marks redundant
   * items as deleted to keep synchronization clean across devices.
   */
  async deduplicateData(): Promise<{
    tagsRemoved: number;
    categoriesRemoved: number;
    entriesCleaned: number;
  }> {
    const db = await getDB();
    let tagsRemoved = 0;
    let categoriesRemoved = 0;
    let entriesCleaned = 0;
    const now = Date.now();

    // 1. Deduplicate categories: group active categories by lower(trim(name))
    const allCats = await db.getAll('categories');
    const catGroups = new Map<string, TagCategory[]>();
    for (const c of allCats) {
      if (c.is_deleted) continue;
      const key = (c.name || '').trim().toLowerCase();
      if (!key) continue;
      const list = catGroups.get(key) || [];
      list.push(c);
      catGroups.set(key, list);
    }

    const catIdRemap = new Map<string, string>(); // oldCatId -> canonicalCatId
    for (const [, group] of catGroups) {
      if (group.length <= 1) continue;
      // Prefer standard IDs (e.g. 'cat_activities', 'cat_emotions'), then lowest sort_order
      group.sort((a, b) => {
        const aDefault = a.id.startsWith('cat_') ? 1 : 0;
        const bDefault = b.id.startsWith('cat_') ? 1 : 0;
        if (aDefault !== bDefault) return bDefault - aDefault;
        return (a.sort_order ?? 0) - (b.sort_order ?? 0);
      });
      const canonical = group[0];
      for (let i = 1; i < group.length; i++) {
        const dup = group[i];
        catIdRemap.set(dup.id, canonical.id);
        dup.is_deleted = true;
        dup.updated_at = now;
        dup.is_synced = false;
        await db.put('categories', dup);
        categoriesRemoved++;
      }
    }

    // 2. Remap tags pointing to merged categories, then deduplicate tags
    const allTags = await db.getAll('tags');
    for (const t of allTags) {
      if (catIdRemap.has(t.category_id)) {
        t.category_id = catIdRemap.get(t.category_id)!;
        t.updated_at = now;
        t.is_synced = false;
        await db.put('tags', t);
      }
    }

    const tagGroups = new Map<string, TagItem[]>();
    for (const t of allTags) {
      if (t.is_deleted) continue;
      const catKey = t.category_id || '';
      const nameKey = (t.name || '').trim().toLowerCase();
      if (!nameKey) continue;
      const key = `${catKey}:::${nameKey}`;
      const list = tagGroups.get(key) || [];
      list.push(t);
      tagGroups.set(key, list);
    }

    for (const [, group] of tagGroups) {
      if (group.length <= 1) continue;
      // Prefer already synced tag or oldest created
      group.sort((a, b) => {
        if (a.is_synced !== b.is_synced) return a.is_synced ? -1 : 1;
        return (a.created_at ?? 0) - (b.created_at ?? 0);
      });
      for (let i = 1; i < group.length; i++) {
        const dup = group[i];
        dup.is_deleted = true;
        dup.updated_at = now;
        dup.is_synced = false;
        await db.put('tags', dup);
        tagsRemoved++;
      }
    }

    // 3. Deduplicate tags and emotions in entries
    const allEntries = await db.getAll('entries');
    for (const entry of allEntries) {
      let modified = false;
      if (Array.isArray(entry.tags) && entry.tags.length > 1) {
        const unique = Array.from(new Set(entry.tags.map((s) => s.trim()).filter(Boolean)));
        if (unique.length !== entry.tags.length) {
          entry.tags = unique;
          modified = true;
        }
      }
      if (Array.isArray(entry.emotions) && entry.emotions.length > 1) {
        const unique = Array.from(new Set(entry.emotions.map((s) => s.trim()).filter(Boolean)));
        if (unique.length !== entry.emotions.length) {
          entry.emotions = unique;
          modified = true;
        }
      }
      if (modified) {
        entry.updated_at = now;
        entry.is_synced = false;
        await db.put('entries', entry);
        entriesCleaned++;
      }
    }

    _isDirty = true;
    return { tagsRemoved, categoriesRemoved, entriesCleaned };
  },

  // --- Custom Palettes ---
  async getCustomPalettes(includeDeleted = false): Promise<MoodPalette[]> {
    const db = await getDB();
    const all = await db.getAll('palettes');
    return includeDeleted ? all : all.filter((p) => !p.is_deleted);
  },

  async saveCustomPalette(palette: MoodPalette): Promise<MoodPalette> {
    const db = await getDB();
    const now = Date.now();
    const updated: MoodPalette = {
      ...palette,
      is_custom: true,
      created_at: palette.created_at || now,
      updated_at: now,
      is_synced: false,
      is_deleted: false,
    };
    await db.put('palettes', updated);
    _isDirty = true;
    return updated;
  },

  async deleteCustomPalette(id: string): Promise<void> {
    const db = await getDB();
    const existing = await db.get('palettes', id);
    if (!existing) return;
    existing.is_deleted = true;
    existing.updated_at = Date.now();
    existing.is_synced = false;
    await db.put('palettes', existing);
    _isDirty = true;
  },

  async upsertSyncedPalette(incoming: MoodPalette): Promise<boolean> {
    const db = await getDB();
    const local = await db.get('palettes', incoming.id);
    const incUpdated = incoming.updated_at ?? 0;
    const locUpdated = local?.updated_at ?? 0;
    if (!local || incUpdated >= locUpdated) {
      await db.put('palettes', {
        ...incoming,
        is_custom: true,
        is_synced: true,
      });
      return true;
    }
    return false;
  },

  // --- Reminders ---
  async getReminders(includeDeleted = false): Promise<Reminder[]> {
    const db = await getDB();
    const all = await db.getAll('reminders');
    return includeDeleted ? all : all.filter((r) => !r.is_deleted);
  },

  async saveReminder(rem: Reminder): Promise<Reminder> {
    const db = await getDB();
    const now = Date.now();
    const validDays = Array.from(
      new Set(
        (rem.days || []).filter((d) => Number.isInteger(d) && d >= 1 && d <= 7),
      ),
    ).sort((a, b) => a - b);
    const updated: Reminder = {
      ...rem,
      days: validDays.length > 0 ? validDays : [1, 2, 3, 4, 5, 6, 7],
      skip_if_logged: Boolean(rem.skip_if_logged),
      created_at: rem.created_at || now,
      updated_at: now,
      is_synced: false,
      is_deleted: false,
    };
    await db.put('reminders', updated);
    _isDirty = true;
    return updated;
  },

  async deleteReminder(id: string): Promise<void> {
    const db = await getDB();
    const existing = await db.get('reminders', id);
    if (!existing) return;
    existing.is_deleted = true;
    existing.updated_at = Date.now();
    existing.is_synced = false;
    await db.put('reminders', existing);
    _isDirty = true;
  },

  async upsertSyncedReminder(incoming: Reminder): Promise<boolean> {
    const db = await getDB();
    const local = await db.get('reminders', incoming.id);
    if (!local || incoming.updated_at >= local.updated_at) {
      const validDays = Array.from(
        new Set(
          (incoming.days || []).filter((d) => Number.isInteger(d) && d >= 1 && d <= 7),
        ),
      ).sort((a, b) => a - b);
      await db.put('reminders', {
        ...incoming,
        days: validDays.length > 0 ? validDays : [1, 2, 3, 4, 5, 6, 7],
        skip_if_logged: Boolean(incoming.skip_if_logged),
        is_synced: true,
      });
      return true;
    }
    return false;
  },

  // --- User Settings ---
  async getSettings(): Promise<UserSettings> {
    const db = await getDB();
    const saved = (await db.get('kv', 'user_settings')) as UserSettings | undefined;
    return saved ? { ...DEFAULT_SETTINGS, ...saved } : { ...DEFAULT_SETTINGS };
  },

  async saveSettings(partial: Partial<UserSettings>, markUnsynced = true): Promise<UserSettings> {
    const db = await getDB();
    const current = await this.getSettings();
    const next: UserSettings = {
      ...current,
      ...partial,
      updated_at: markUnsynced ? Date.now() : (partial.updated_at ?? current.updated_at),
      is_synced: !markUnsynced,
    };
    await db.put('kv', next, 'user_settings');
    if (markUnsynced) {
      _isDirty = true;
    }
    return next;
  },

  async upsertSyncedSettings(incoming: UserSettings): Promise<boolean> {
    const current = await this.getSettings();
    if (incoming.updated_at >= current.updated_at) {
      const db = await getDB();
      await db.put(
        'kv',
        {
          ...current,
          ...incoming,
          is_synced: true,
        },
        'user_settings',
      );
      return true;
    }
    return false;
  },

  // --- Sync Cursor & Dirty Tracking ---
  async getLastSyncTimestamp(): Promise<number> {
    const db = await getDB();
    return ((await db.get('kv', 'last_sync_timestamp')) as number | undefined) ?? 0;
  },

  async setLastSyncTimestamp(ts: number): Promise<void> {
    const db = await getDB();
    await db.put('kv', ts, 'last_sync_timestamp');
  },

  async hasUnsyncedChanges(): Promise<boolean> {
    if (_isDirty !== null) {
      return _isDirty;
    }
    const db = await getDB();
    for (const storeName of ['entries', 'categories', 'tags', 'palettes', 'reminders'] as const) {
      const all = await db.getAll(storeName);
      if (all.some((item) => !item.is_synced)) {
        _isDirty = true;
        return true;
      }
    }
    const settings = (await db.get('kv', 'user_settings')) as UserSettings | undefined;
    if (settings && settings.is_synced === false && settings.updated_at > 0) {
      _isDirty = true;
      return true;
    }
    _isDirty = false;
    return false;
  },

  markDirty(): void {
    _isDirty = true;
  },

  /**
   * Marks every journal entry as unsynced (bumps updated_at) so the next sync
   * re-pushes the whole journal. Used by the E2EE encrypt/decrypt migrations.
   */
  async markEntriesUnsynced(): Promise<void> {
    const db = await getDB();
    const tx = db.transaction('entries', 'readwrite');
    const store = tx.objectStore('entries');
    const all = await store.getAll();
    const now = Date.now();
    for (const e of all) {
      void store.put({
        ...e,
        updated_at: now,
        is_synced: false,
      });
    }
    await tx.done;
    _isDirty = true;
  },

  async markPushedSynced(pushed: {
    entryDates?: string[];
    categoryIds?: string[];
    tagIds?: string[];
    paletteIds?: string[];
    reminderIds?: string[];
    settingsSynced?: boolean;
  }): Promise<void> {
    const db = await getDB();
    const tx = db.transaction(
      ['entries', 'categories', 'tags', 'palettes', 'reminders', 'kv'],
      'readwrite',
    );

    if (pushed.entryDates && pushed.entryDates.length > 0) {
      const store = tx.objectStore('entries');
      for (const d of pushed.entryDates) {
        const item = await store.get(d);
        if (item && !item.is_synced) {
          item.is_synced = true;
          await store.put(item);
        }
      }
    }

    if (pushed.categoryIds && pushed.categoryIds.length > 0) {
      const store = tx.objectStore('categories');
      for (const id of pushed.categoryIds) {
        const item = await store.get(id);
        if (item && !item.is_synced) {
          item.is_synced = true;
          await store.put(item);
        }
      }
    }

    if (pushed.tagIds && pushed.tagIds.length > 0) {
      const store = tx.objectStore('tags');
      for (const id of pushed.tagIds) {
        const item = await store.get(id);
        if (item && !item.is_synced) {
          item.is_synced = true;
          await store.put(item);
        }
      }
    }

    if (pushed.paletteIds && pushed.paletteIds.length > 0) {
      const store = tx.objectStore('palettes');
      for (const id of pushed.paletteIds) {
        const item = await store.get(id);
        if (item && !item.is_synced) {
          item.is_synced = true;
          await store.put(item);
        }
      }
    }

    if (pushed.reminderIds && pushed.reminderIds.length > 0) {
      const store = tx.objectStore('reminders');
      for (const id of pushed.reminderIds) {
        const item = await store.get(id);
        if (item && !item.is_synced) {
          item.is_synced = true;
          await store.put(item);
        }
      }
    }

    if (pushed.settingsSynced) {
      const store = tx.objectStore('kv');
      const settings = (await store.get('user_settings')) as UserSettings | undefined;
      if (settings && !settings.is_synced) {
        settings.is_synced = true;
        await store.put(settings, 'user_settings');
      }
    }

    await tx.done;
    _isDirty = null;
  },

  async markAllSynced(): Promise<void> {
    const db = await getDB();
    const tx = db.transaction(
      ['entries', 'categories', 'tags', 'palettes', 'reminders', 'kv'],
      'readwrite',
    );
    for (const storeName of ['entries', 'categories', 'tags', 'palettes', 'reminders'] as const) {
      const store = tx.objectStore(storeName);
      const items = await store.getAll();
      for (const item of items) {
        if (!item.is_synced) {
          item.is_synced = true;
          await store.put(item);
        }
      }
    }
    const settings = (await tx.objectStore('kv').get('user_settings')) as UserSettings | undefined;
    if (settings && !settings.is_synced) {
      settings.is_synced = true;
      await tx.objectStore('kv').put(settings, 'user_settings');
    }
    await tx.done;
    _isDirty = false;
  },

  async clearAllData(): Promise<void> {
    const db = await getDB();
    const tx = db.transaction(
      ['entries', 'categories', 'tags', 'palettes', 'reminders', 'kv'],
      'readwrite',
    );
    await tx.objectStore('entries').clear();
    await tx.objectStore('categories').clear();
    await tx.objectStore('tags').clear();
    await tx.objectStore('palettes').clear();
    await tx.objectStore('reminders').clear();
    await tx.objectStore('kv').clear();
    await tx.done;
    _isDirty = false;
  },
};
