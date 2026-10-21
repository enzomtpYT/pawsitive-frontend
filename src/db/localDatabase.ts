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
const DB_VERSION = 1;

let dbPromise: Promise<IDBPDatabase<PawsitiveDB>> | null = null;
let _isDirty: boolean | null = null;

function getDB(): Promise<IDBPDatabase<PawsitiveDB>> {
  if (!dbPromise) {
    dbPromise = openDB<PawsitiveDB>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('entries')) {
          const entryStore = db.createObjectStore('entries', { keyPath: 'date' });
          entryStore.createIndex('by-date', 'date');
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

  async upsertSyncedTag(incoming: TagItem): Promise<boolean> {
    const db = await getDB();
    const local = await db.get('tags', incoming.id);
    if (!local || incoming.updated_at >= local.updated_at) {
      await db.put('tags', { ...incoming, is_synced: true });
      return true;
    }
    return false;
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
    const updated: Reminder = {
      ...rem,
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
      await db.put('reminders', { ...incoming, is_synced: true });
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
      await store.put({
        ...e,
        updated_at: now,
        is_synced: false,
      });
    }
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
