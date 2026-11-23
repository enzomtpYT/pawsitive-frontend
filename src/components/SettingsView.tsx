import React, { useEffect, useState, useSyncExternalStore } from 'react';
import {
  ApiTokenInfo,
  MoodPalette,
  Reminder,
  TagCategory,
  TagItem,
  ThemeMode,
  UserProfile,
  UserSettings,
} from '../types/models';
import {
  argbToHex,
  DEFAULT_PALETTES,
  hexToArgb,
} from '../theme/palettes';
import { AuthService } from '../services/authService';
import { E2eeService } from '../services/e2eeService';
import { SyncService } from '../services/syncService';
import { LocalDatabase } from '../db/localDatabase';
import { NotificationServiceInstance, ExtendedNotificationPermission } from '../services/notificationService';
import { WearableSettingsSection } from './WearableSettingsSection';

type SettingsSubTab = 'general' | 'tracking' | 'wearables' | 'security' | 'data';

const SETTINGS_TABS: { id: SettingsSubTab; label: string; icon: string }[] = [
  { id: 'general', label: 'General', icon: 'tune' },
  { id: 'tracking', label: 'Tracking', icon: 'sell' },
  { id: 'wearables', label: 'Wearables', icon: 'watch' },
  { id: 'security', label: 'Security & API', icon: 'shield_lock' },
  { id: 'data', label: 'Data', icon: 'database' },
];

const TAG_PREVIEW_LIMIT = 14;

interface SettingsViewProps {
  user: UserProfile;
  settings: UserSettings;
  customPalettes: MoodPalette[];
  categories: TagCategory[];
  tags: TagItem[];
  reminders: Reminder[];
  lastSyncTs: number;
  onUpdateSettings: (partial: Partial<UserSettings>) => Promise<void>;
  onSaveCustomPalette: (pal: MoodPalette) => Promise<void>;
  onDeleteCustomPalette: (id: string) => Promise<void>;
  onSaveCategory: (cat: TagCategory) => Promise<void>;
  onDeleteCategory: (id: string) => Promise<void>;
  onSaveTag?: (tag: TagItem) => Promise<void>;
  onDeleteTag: (id: string) => Promise<void>;
  onSaveReminder: (rem: Reminder) => Promise<void>;
  onDeleteReminder: (id: string) => Promise<void>;
  onReorderCategories: (orderedIds: string[]) => Promise<void>;
  onSyncNow: (forceFull?: boolean) => Promise<void>;
  onLogout: () => void;
  onDeduplicate?: () => Promise<{ tagsRemoved: number; categoriesRemoved: number; entriesCleaned: number }>;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  user,
  settings,
  customPalettes,
  categories,
  tags,
  reminders,
  lastSyncTs,
  onUpdateSettings,
  onSaveCustomPalette,
  onDeleteCustomPalette,
  onSaveCategory,
  onDeleteCategory,
  onSaveTag,
  onDeleteTag,
  onSaveReminder,
  onDeleteReminder,
  onReorderCategories,
  onSyncNow,
  onLogout,
  onDeduplicate,
}) => {
  const [activeSubTab, setActiveSubTab] = useState<SettingsSubTab>('general');

  // Custom palette drawer
  const [showPaletteCreator, setShowPaletteCreator] = useState(false);
  const [newPalName, setNewPalName] = useState('');
  const [newPalColors, setNewPalColors] = useState<string[]>([
    '#E53935',
    '#FB8C00',
    '#FDD835',
    '#7CB342',
    '#00897B',
  ]);

  // Categories & habits
  const [showCategoryCreator, setShowCategoryCreator] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  const [newCatType, setNewCatType] = useState<'tag' | 'counter' | 'duration'>('tag');
  const [newCatUnit, setNewCatUnit] = useState('');
  const [editingCatId, setEditingCatId] = useState<string | null>(null);
  const [editingUnit, setEditingUnit] = useState<string>('');
  const [editingName, setEditingName] = useState<string>('');
  const [addingTagCatId, setAddingTagCatId] = useState<string | null>(null);
  const [newTagName, setNewTagName] = useState<string>('');
  const [expandedTagCats, setExpandedTagCats] = useState<Record<string, boolean>>({});
  const [dedupStatus, setDedupStatus] = useState<string | null>(null);
  const [isDeduplicating, setIsDeduplicating] = useState(false);

  // Daily Reminders & Browser Notifications
  const [notifPermission, setNotifPermission] = useState<ExtendedNotificationPermission>(() =>
    NotificationServiceInstance.getPermission(),
  );
  const [newReminderTime, setNewReminderTime] = useState('20:00');
  const [newReminderMessage, setNewReminderMessage] = useState('How was your day today?');
  const [isAddingReminder, setIsAddingReminder] = useState(false);

  // Personal Access Tokens (PATs)
  const [tokens, setTokens] = useState<ApiTokenInfo[]>([]);
  const [tokenName, setTokenName] = useState('');
  const [tokenExpiryPreset, setTokenExpiryPreset] = useState<string>('30');
  const [tokenCustomDays, setTokenCustomDays] = useState<number>(60);
  const [refreshingTokenId, setRefreshingTokenId] = useState<string | null>(null);
  const [deletingTokenId, setDeletingTokenId] = useState<string | null>(null);
  const [selectedScopes, setSelectedScopes] = useState<string[]>(['diary:sync']);
  const [createdRawToken, setCreatedRawToken] = useState<string | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);
  const [tokenStatus, setTokenStatus] = useState<string | null>(null);
  const [backupStatus, setBackupStatus] = useState<string | null>(null);

  // Version & Server Compatibility
  const [serverCompat, setServerCompat] = useState<{
    reachable: boolean;
    serverVersion?: string;
    protocolVersion?: number;
    status: 'match' | 'compatible' | 'incompatible' | 'offline';
    details: string;
  } | null>(null);
  const [isCheckingCompat, setIsCheckingCompat] = useState(false);

  const checkCompat = async () => {
    setIsCheckingCompat(true);
    const res = await SyncService.checkServerCompatibility();
    setServerCompat(res);
    setIsCheckingCompat(false);
  };

  useEffect(() => {
    void checkCompat();
  }, []);

  // E2EE vault
  const vaultStatus = useSyncExternalStore(
    (cb) => E2eeService.subscribe(cb),
    () => E2eeService.status,
  );

  useEffect(() => {
    void E2eeService.boot();
  }, []);

  const [vaultPass, setVaultPass] = useState('');
  const [vaultConfirm, setVaultConfirm] = useState('');
  const [vaultBusy, setVaultBusy] = useState(false);
  const [vaultError, setVaultError] = useState<string | null>(null);
  const [vaultNotice, setVaultNotice] = useState<string | null>(null);

  useEffect(() => {
    AuthService.listApiTokens().then(setTokens).catch(() => {});
  }, []);

  const allPalettes = [...DEFAULT_PALETTES, ...customPalettes];
  const activeReminders = reminders.filter((r) => !r.is_deleted);

  const handleRequestNotifPermission = async () => {
    const perm = await NotificationServiceInstance.requestPermission();
    setNotifPermission(perm);
    if (perm === 'granted') {
      NotificationServiceInstance.sendNotification('Pawsitive Notifications Enabled', {
        body: 'Daily reminders are active and will notify you at your scheduled times.',
      });
    }
  };

  const handleTestNotification = () => {
    NotificationServiceInstance.sendNotification('Daily Mood Check-in', {
      body: 'This is a test reminder from Pawsitive.',
    });
  };

  const handleCreateReminder = async () => {
    const now = Date.now();
    const newRem: Reminder = {
      id: crypto.randomUUID(),
      title: 'Daily Reminder',
      body: newReminderMessage.trim() || 'How was your day today?',
      time: newReminderTime || '20:00',
      days: [1, 2, 3, 4, 5, 6, 7],
      is_enabled: true,
      created_at: now,
      updated_at: now,
      is_synced: false,
      is_deleted: false,
    };
    await onSaveReminder(newRem);
    setIsAddingReminder(false);

    if (NotificationServiceInstance.getPermission() === 'default') {
      await handleRequestNotifPermission();
    }
  };

  const handleStartEditCat = (cat: TagCategory) => {
    setEditingCatId(cat.id);
    setEditingName(cat.name);
    setEditingUnit(cat.unit || '');
  };

  const handleSaveCatEdit = async (cat: TagCategory) => {
    await onSaveCategory({
      ...cat,
      name: editingName.trim() || cat.name,
      unit: cat.type === 'counter' ? (editingUnit.trim() || null) : null,
      updated_at: Date.now(),
    });
    setEditingCatId(null);
  };

  const handleMoveCategory = async (index: number, direction: 'up' | 'down') => {
    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= categories.length) return;
    const newCategories = [...categories];
    const [moved] = newCategories.splice(index, 1);
    newCategories.splice(targetIndex, 0, moved);
    await onReorderCategories(newCategories.map((c) => c.id));
  };

  const handleAddTagToCategory = async (cat: TagCategory) => {
    const name = newTagName.trim();
    if (!name) return;
    const now = Date.now();
    const newTag: TagItem = {
      id: crypto.randomUUID(),
      name,
      category_id: cat.id,
      is_custom: true,
      created_at: now,
      updated_at: now,
      is_synced: false,
      is_deleted: false,
    };
    if (onSaveTag) {
      await onSaveTag(newTag);
    } else {
      await LocalDatabase.saveTag(newTag);
      await onSyncNow(false);
    }
    setNewTagName('');
    setAddingTagCatId(null);
  };

  const downloadRecoveryKit = async (noticePrefix: string) => {
    const kit = await E2eeService.buildRecoveryKit();
    const fileName = `pawsitive-recovery-kit-${new Date(kit.created_at)
      .toISOString()
      .slice(0, 10)}.json`;
    const blob = new Blob([JSON.stringify(kit, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);
    setVaultNotice(
      `${noticePrefix} Recovery kit "${fileName}" downloaded. Keep it outside this browser — without it, a forgotten passphrase cannot be recovered.`,
    );
  };

  const handleEnableVault = async () => {
    setVaultError(null);
    setVaultNotice(null);
    if (vaultPass.length < 8) {
      setVaultError('Passphrase must be at least 8 characters.');
      return;
    }
    if (vaultPass !== vaultConfirm) {
      setVaultError('Passphrase confirmation does not match.');
      return;
    }
    setVaultBusy(true);
    try {
      await SyncService.enableJournalEncryption(vaultPass);
      await downloadRecoveryKit('Journal encrypted and synced.');
      setVaultPass('');
      setVaultConfirm('');
    } catch (err) {
      setVaultError(err instanceof Error ? err.message : 'Failed to enable encryption');
    } finally {
      setVaultBusy(false);
    }
  };

  const handleUnlockVault = async () => {
    setVaultError(null);
    setVaultNotice(null);
    if (!vaultPass) {
      setVaultError('Enter your vault passphrase.');
      return;
    }
    setVaultBusy(true);
    try {
      const ok = await E2eeService.unlockWithPassphrase(vaultPass);
      if (!ok) {
        setVaultError('Wrong passphrase.');
      } else {
        setVaultPass('');
        setVaultNotice('Vault unlocked — syncing encrypted days.');
        await onSyncNow(true);
      }
    } catch (err) {
      setVaultError(err instanceof Error ? err.message : 'Unlock failed');
    } finally {
      setVaultBusy(false);
    }
  };

  const handleDisableVault = async () => {
    if (
      !window.confirm(
        'Disable end-to-end encryption? Your journal will be re-synced to the server IN PLAINTEXT and wrapped key material will be deleted. Continue?',
      )
    ) {
      return;
    }
    setVaultError(null);
    setVaultNotice(null);
    setVaultBusy(true);
    try {
      await SyncService.disableJournalEncryption();
      setVaultNotice('Encryption disabled. Journal is now synced as plaintext.');
    } catch (err) {
      setVaultError(err instanceof Error ? err.message : 'Failed to disable encryption');
    } finally {
      setVaultBusy(false);
    }
  };

  const TOKEN_SCOPE_GROUPS: {
    group: string;
    scopes: { id: string; label: string; desc: string }[];
  }[] = [
    {
      group: 'Wearable & Telemetry',
      scopes: [
        {
          id: 'telemetry:write',
          label: 'Telemetry · Ingest',
          desc: 'Push live heart rate & battery data (Smartwatches, BLE). Zero diary access.',
        },
        {
          id: 'telemetry:read',
          label: 'Telemetry · Read',
          desc: 'Read real-time & historical heart rate, battery, and statistics.',
        },
        {
          id: 'telemetry:all',
          label: 'Telemetry · Full',
          desc: 'Full telemetry read/write, ingestion pause, and overlay widget management.',
        },
      ],
    },
    {
      group: 'Diary & Journal',
      scopes: [
        {
          id: 'diary:read',
          label: 'Diary · Read Only',
          desc: 'Read entries, mood, tags, attachments & E2EE key slots.',
        },
        {
          id: 'diary:sync',
          label: 'Diary · Full Sync',
          desc: 'Two-way sync for entries, photos, tags, palettes, settings & E2EE vault.',
        },
      ],
    },
    {
      group: 'Backup & Admin',
      scopes: [
        {
          id: 'backup:export',
          label: 'Backup · Export',
          desc: 'Export complete encrypted account backup snapshots.',
        },
        {
          id: '*',
          label: 'Full Account Access',
          desc: 'Unrestricted administrative access including token management.',
        },
      ],
    },
  ];

  const handleToggleScope = (scopeId: string) => {
    setSelectedScopes((prev) => {
      if (scopeId === '*') return prev.includes('*') ? [] : ['*'];
      const withoutStar = prev.filter((s) => s !== '*');
      return withoutStar.includes(scopeId)
        ? withoutStar.filter((s) => s !== scopeId)
        : [...withoutStar, scopeId];
    });
  };

  const handleAddPalette = async () => {
    if (!newPalName.trim()) return;
    const now = Date.now();
    const p: MoodPalette = {
      id: crypto.randomUUID(),
      name: newPalName.trim(),
      colors: newPalColors.map((hex) => hexToArgb(hex)),
      is_custom: true,
      created_at: now,
      updated_at: now,
      is_synced: false,
      is_deleted: false,
    };
    await onSaveCustomPalette(p);
    await onUpdateSettings({ active_palette_id: p.id });
    setNewPalName('');
    setShowPaletteCreator(false);
  };

  const handleAddCategory = async () => {
    if (!newCatName.trim()) return;
    const now = Date.now();
    const cat: TagCategory = {
      id: crypto.randomUUID(),
      name: newCatName.trim(),
      description: '',
      type: newCatType,
      unit: newCatType === 'counter' ? (newCatUnit.trim() || null) : null,
      icon_code: null,
      is_default: false,
      created_at: now,
      updated_at: now,
      is_synced: false,
      is_deleted: false,
    };
    await onSaveCategory(cat);
    setNewCatName('');
    setNewCatUnit('');
    setShowCategoryCreator(false);
  };

  const handleCreateToken = async () => {
    if (!tokenName.trim()) return;
    if (selectedScopes.length === 0) {
      setTokenStatus('Select at least one scope for the token.');
      return;
    }
    try {
      setTokenStatus('Creating token...');
      let expiresInDays: number | null = null;
      if (tokenExpiryPreset === 'custom') {
        expiresInDays = Math.max(1, Math.min(3650, tokenCustomDays || 30));
      } else if (tokenExpiryPreset === 'none') {
        expiresInDays = null;
      } else {
        expiresInDays = parseInt(tokenExpiryPreset, 10) || 30;
      }

      const created = await AuthService.createApiToken(
        tokenName.trim(),
        selectedScopes,
        expiresInDays,
      );
      setCreatedRawToken(created.raw_token || null);
      setCopiedToken(false);
      setTokenName('');
      setSelectedScopes(['diary:sync']);
      setTokenStatus(null);
      const updated = await AuthService.listApiTokens();
      setTokens(updated);
    } catch (err) {
      setTokenStatus(err instanceof Error ? err.message : 'Failed to create token');
    }
  };

  const handleCopyCreatedToken = async () => {
    if (!createdRawToken) return;
    try {
      await navigator.clipboard.writeText(createdRawToken);
      setCopiedToken(true);
      setTimeout(() => setCopiedToken(false), 2500);
    } catch {
      // Fallback: token remains selectable
    }
  };

  const handleRevokeToken = async (id: string) => {
    try {
      setDeletingTokenId(id);
      setTokenStatus('Deleting token...');
      await AuthService.revokeApiToken(id);
      const updated = await AuthService.listApiTokens();
      setTokens(updated);
      setTokenStatus('Token deleted.');
      setTimeout(() => setTokenStatus(null), 3000);
    } catch (err) {
      setTokenStatus(err instanceof Error ? err.message : 'Failed to delete token');
    } finally {
      setDeletingTokenId(null);
    }
  };

  const handleRefreshToken = async (id: string) => {
    try {
      setRefreshingTokenId(id);
      setTokenStatus('Rotating token...');
      const refreshed = await AuthService.refreshApiToken(id);
      setCreatedRawToken(refreshed.raw_token || null);
      setCopiedToken(false);
      const updated = await AuthService.listApiTokens();
      setTokens(updated);
      setTokenStatus('Token rotated. Copy the new secret above.');
    } catch (err) {
      setTokenStatus(err instanceof Error ? err.message : 'Failed to rotate token');
    } finally {
      setRefreshingTokenId(null);
    }
  };

  const handleExportBackup = async () => {
    const entries = await LocalDatabase.getAllEntries(false);
    const cats = await LocalDatabase.getCategories(false);
    const allTags = await LocalDatabase.getTags(false);
    const pals = await LocalDatabase.getCustomPalettes(false);
    const rems = await LocalDatabase.getReminders(false);
    const curSettings = await LocalDatabase.getSettings();

    const payload = {
      version: 2,
      exported_at: new Date().toISOString(),
      entries,
      categories: cats,
      tags: allTags,
      custom_palettes: pals,
      reminders: rems,
      settings: curSettings,
    };

    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `pawsitive-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleRunDeduplication = async () => {
    setIsDeduplicating(true);
    try {
      const res = onDeduplicate
        ? await onDeduplicate()
        : await (async () => {
            const r = await LocalDatabase.deduplicateData();
            await onSyncNow(false);
            return r;
          })();
      const parts: string[] = [];
      if (res.tagsRemoved > 0) parts.push(`${res.tagsRemoved} duplicate tags merged`);
      if (res.categoriesRemoved > 0) parts.push(`${res.categoriesRemoved} duplicate categories merged`);
      if (res.entriesCleaned > 0) parts.push(`${res.entriesCleaned} entries cleaned`);
      const msg =
        parts.length > 0
          ? `Auto-deduplication complete: ${parts.join(', ')}.`
          : 'All tracking categories and tags are already unique.';
      setDedupStatus(msg);
      setTimeout(() => setDedupStatus(null), 5000);
    } catch (err) {
      setDedupStatus(`Deduplication failed: ${err instanceof Error ? err.message : String(err)}`);
      setTimeout(() => setDedupStatus(null), 5000);
    } finally {
      setIsDeduplicating(false);
    }
  };

  const handleImportBackup = async (file: File) => {
    try {
      setBackupStatus('Importing backup...');
      const text = await file.text();
      const res = await SyncService.importBackupJson(text);
      if (onDeduplicate) {
        await onDeduplicate();
      } else {
        await LocalDatabase.deduplicateData();
        await onSyncNow(false);
      }
      const parts: string[] = [];
      if (res.entriesImported > 0) parts.push(`${res.entriesImported} entries`);
      if (res.tagsDeduplicated && res.tagsDeduplicated > 0) parts.push(`${res.tagsDeduplicated} duplicate tags merged`);
      if (res.categoriesDeduplicated && res.categoriesDeduplicated > 0) parts.push(`${res.categoriesDeduplicated} categories merged`);
      setBackupStatus(parts.length > 0 ? `Backup imported: ${parts.join(', ')}.` : 'Backup imported successfully.');
      setTimeout(() => setBackupStatus(null), 5000);
    } catch (err) {
      setBackupStatus(`Error: ${err instanceof Error ? err.message : 'Invalid backup JSON file.'}`);
      setTimeout(() => setBackupStatus(null), 5000);
    }
  };

  return (
    <div className="settings-shell">
      {/* Persistent Compact Account & Sync Header */}
      <div className="m3-card" style={{ padding: '14px 18px' }}>
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 14,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div
              style={{
                width: 42,
                height: 42,
                borderRadius: '50%',
                background: 'var(--md-sys-color-primary-container)',
                color: 'var(--md-sys-color-on-primary-container)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontWeight: 700,
                fontSize: 18,
                flexShrink: 0,
              }}
            >
              {(user.username || user.email || 'U')[0].toUpperCase()}
            </div>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <h2 style={{ margin: 0, fontSize: 16, fontWeight: 700 }}>
                  {user.username || 'Pawsitive User'}
                </h2>
                <span style={{ fontSize: 12, color: 'var(--md-sys-color-on-surface-variant)' }}>
                  {user.email || user.id}
                </span>
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--md-sys-color-outline)', marginTop: 2 }}>
                Last synced: {lastSyncTs > 0 ? new Date(lastSyncTs).toLocaleString() : 'Never'}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <button
              type="button"
              className="m3-btn-tonal"
              onClick={() => void onSyncNow(false)}
            >
              <span className="material-symbols-rounded" style={{ fontSize: 17 }}>
                sync
              </span>
              Sync Now
            </button>
            <button
              type="button"
              className="m3-btn-outlined"
              onClick={() => void onSyncNow(true)}
            >
              <span className="material-symbols-rounded" style={{ fontSize: 17 }}>
                cloud_download
              </span>
              Full Pull
            </button>
            <button
              type="button"
              className="m3-btn-outlined"
              onClick={onLogout}
              style={{ color: 'var(--md-sys-color-error)' }}
            >
              <span className="material-symbols-rounded" style={{ fontSize: 17 }}>
                logout
              </span>
              Sign Out
            </button>
          </div>
        </div>
      </div>

      {/* Sub-tab Navigation Bar */}
      <div className="subtab-bar-wrap">
        <div className="subtab-scroll">
          <div className="segmented-group" role="tablist" aria-label="Settings sections">
            {SETTINGS_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeSubTab === tab.id}
                className={`segmented-btn ${activeSubTab === tab.id ? 'active' : ''}`}
                onClick={() => setActiveSubTab(tab.id)}
              >
                <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
                  {tab.icon}
                </span>
                {tab.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* TAB 1: GENERAL (Theme, Palettes, Daily Reminders) */}
      {activeSubTab === 'general' && (
        <>
          <div className="m3-card">
            <div className="m3-section-header">
              <div>
                <h3 className="m3-section-title">
                  <span className="material-symbols-rounded" style={{ color: 'var(--md-sys-color-primary)', fontSize: 20 }}>
                    palette
                  </span>
                  Theme &amp; Mood Palettes
                </h3>
                <p className="m3-section-subtitle">
                  Synced across web and mobile clients, including true-black AMOLED mode.
                </p>
              </div>

              <div className="segmented-group">
                {(
                  [
                    { id: 'dark', label: 'Dark M3', amoled: false },
                    { id: 'amoled', label: 'AMOLED', amoled: true },
                    { id: 'light', label: 'Light', amoled: false },
                  ] as const
                ).map((opt) => {
                  const active =
                    opt.id === 'amoled'
                      ? settings.is_amoled
                      : !settings.is_amoled && settings.theme_mode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      className={`segmented-btn ${active ? 'active' : ''}`}
                      onClick={() =>
                        void onUpdateSettings({
                          theme_mode: (opt.id === 'amoled' ? 'dark' : opt.id) as ThemeMode,
                          is_amoled: opt.amoled,
                        })
                      }
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="palette-grid">
              {allPalettes.map((p) => {
                const isSelected = p.id === settings.active_palette_id;
                return (
                  <div
                    key={p.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => void onUpdateSettings({ active_palette_id: p.id })}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        void onUpdateSettings({ active_palette_id: p.id });
                      }
                    }}
                    style={{
                      padding: 12,
                      borderRadius: 14,
                      border: isSelected
                        ? '2px solid var(--md-sys-color-primary)'
                        : '1px solid var(--md-sys-color-outline-variant)',
                      background: isSelected
                        ? 'rgba(186, 195, 255, 0.1)'
                        : 'var(--md-sys-color-surface)',
                      cursor: 'pointer',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                      transition: 'border-color 0.15s ease, background 0.15s ease',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 4,
                      }}
                    >
                      <span
                        style={{
                          fontWeight: 700,
                          fontSize: 13,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {p.name}
                      </span>
                      {p.is_custom && (
                        <button
                          type="button"
                          className="m3-icon-btn"
                          onClick={(e) => {
                            e.stopPropagation();
                            void onDeleteCustomPalette(p.id);
                          }}
                          style={{ width: 24, height: 24, color: 'var(--md-sys-color-error)' }}
                          title="Delete palette"
                        >
                          <span className="material-symbols-rounded" style={{ fontSize: 15 }}>
                            delete
                          </span>
                        </button>
                      )}
                    </div>
                    <div style={{ display: 'flex', gap: 4 }}>
                      {p.colors.map((argb, idx) => (
                        <div
                          key={idx}
                          style={{
                            flex: 1,
                            height: 18,
                            borderRadius: 5,
                            background: argbToHex(argb),
                          }}
                        />
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Collapsible Custom Palette Drawer */}
            <div style={{ marginTop: 14, paddingTop: 14, borderTop: '1px solid var(--md-sys-color-outline-variant)' }}>
              {!showPaletteCreator ? (
                <button
                  type="button"
                  className="m3-btn-tonal"
                  onClick={() => setShowPaletteCreator(true)}
                >
                  <span className="material-symbols-rounded" style={{ fontSize: 17 }}>
                    add
                  </span>
                  New Custom Palette
                </button>
              ) : (
                <div
                  className="m3-surface-inset"
                  style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center' }}
                >
                  <input
                    type="text"
                    value={newPalName}
                    onChange={(e) => setNewPalName(e.target.value)}
                    placeholder="Palette name..."
                    className="m3-input"
                    style={{ width: 220, flex: '1 1 180px' }}
                  />
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    {newPalColors.map((hex, i) => (
                      <input
                        key={i}
                        type="color"
                        value={hex}
                        onChange={(e) =>
                          setNewPalColors((prev) =>
                            prev.map((c, idx) => (idx === i ? e.target.value : c)),
                          )
                        }
                        style={{
                          width: 32,
                          height: 32,
                          border: 'none',
                          borderRadius: 8,
                          cursor: 'pointer',
                          background: 'transparent',
                        }}
                        title={`Score ${i + 1} color`}
                      />
                    ))}
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      type="button"
                      className="m3-btn-filled"
                      onClick={() => void handleAddPalette()}
                      disabled={!newPalName.trim()}
                    >
                      Save Palette
                    </button>
                    <button
                      type="button"
                      className="m3-btn-outlined"
                      onClick={() => setShowPaletteCreator(false)}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Daily Reminders & Browser Notifications */}
          <div className="m3-card">
            <div className="m3-section-header">
              <div>
                <h3 className="m3-section-title">
                  <span className="material-symbols-rounded" style={{ color: 'var(--md-sys-color-primary)', fontSize: 20 }}>
                    notifications
                  </span>
                  Daily Reminders &amp; Notifications
                </h3>
                <p className="m3-section-subtitle">
                  Schedule browser check-in reminders to log your daily mood and habits.
                </p>
              </div>

              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                {notifPermission === 'granted' ? (
                  <>
                    <span
                      className="m3-status-pill"
                      style={{ background: 'rgba(102, 187, 106, 0.15)', color: '#66bb6a' }}
                    >
                      <span className="material-symbols-rounded" style={{ fontSize: 15 }}>
                        notifications_active
                      </span>
                      Active
                    </span>
                    <button
                      type="button"
                      className="m3-btn-outlined"
                      onClick={handleTestNotification}
                    >
                      Test
                    </button>
                  </>
                ) : notifPermission === 'denied' ? (
                  <span
                    className="m3-status-pill"
                    style={{ background: 'rgba(239, 83, 80, 0.15)', color: 'var(--md-sys-color-error)', cursor: 'help' }}
                    title="Notifications are blocked in browser site settings."
                  >
                    <span className="material-symbols-rounded" style={{ fontSize: 15 }}>
                      notifications_off
                    </span>
                    Blocked
                  </span>
                ) : notifPermission === 'unsupported' ? (
                  <span
                    className="m3-status-pill"
                    style={{ background: 'var(--md-sys-color-surface-container)', color: 'var(--md-sys-color-outline)' }}
                  >
                    Not Supported
                  </span>
                ) : (
                  <button
                    type="button"
                    className="m3-btn-filled"
                    onClick={() => void handleRequestNotifPermission()}
                  >
                    <span className="material-symbols-rounded" style={{ fontSize: 17 }}>
                      notifications
                    </span>
                    Enable Notifications
                  </button>
                )}
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {activeReminders.length === 0 ? (
                <div
                  className="m3-surface-inset"
                  style={{ fontSize: 13, color: 'var(--md-sys-color-outline)', textAlign: 'center' }}
                >
                  No reminders scheduled yet.
                </div>
              ) : (
                activeReminders.map((rem) => (
                  <div
                    key={rem.id}
                    className="m3-surface-inset"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: 12,
                      padding: '10px 14px',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                      <input
                        type="time"
                        value={rem.time}
                        onChange={(e) =>
                          void onSaveReminder({
                            ...rem,
                            time: e.target.value || rem.time,
                            updated_at: Date.now(),
                            is_synced: false,
                          })
                        }
                        className="m3-input"
                        style={{ width: 'auto', padding: '5px 8px', fontWeight: 700 }}
                      />
                      <div>
                        <div style={{ fontSize: 14, fontWeight: 600 }}>{rem.body || rem.title}</div>
                        <div style={{ fontSize: 11.5, color: 'var(--md-sys-color-outline)' }}>
                          Daily at {rem.time}
                        </div>
                      </div>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <button
                        type="button"
                        className={`tag-chip ${rem.is_enabled ? 'selected' : ''}`}
                        style={{ fontSize: 12, padding: '4px 10px' }}
                        onClick={() =>
                          void onSaveReminder({
                            ...rem,
                            is_enabled: !rem.is_enabled,
                            updated_at: Date.now(),
                            is_synced: false,
                          })
                        }
                      >
                        {rem.is_enabled ? 'Enabled' : 'Disabled'}
                      </button>
                      <button
                        type="button"
                        className="m3-icon-btn"
                        onClick={() => void onDeleteReminder(rem.id)}
                        style={{ color: 'var(--md-sys-color-error)' }}
                        title="Delete reminder"
                      >
                        <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                          delete
                        </span>
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>

            {isAddingReminder ? (
              <div
                className="m3-surface-inset"
                style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 10 }}
              >
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                  <input
                    type="time"
                    value={newReminderTime}
                    onChange={(e) => setNewReminderTime(e.target.value)}
                    className="m3-input"
                    style={{ width: 130, fontWeight: 700 }}
                  />
                  <input
                    type="text"
                    value={newReminderMessage}
                    onChange={(e) => setNewReminderMessage(e.target.value)}
                    placeholder="Reminder message..."
                    className="m3-input"
                    style={{ flex: 1, minWidth: 200 }}
                  />
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                  <button
                    type="button"
                    className="m3-btn-outlined"
                    onClick={() => setIsAddingReminder(false)}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="m3-btn-filled"
                    onClick={() => void handleCreateReminder()}
                  >
                    Save Reminder
                  </button>
                </div>
              </div>
            ) : (
              <div style={{ marginTop: 12 }}>
                <button
                  type="button"
                  className="m3-btn-tonal"
                  onClick={() => setIsAddingReminder(true)}
                >
                  <span className="material-symbols-rounded" style={{ fontSize: 17 }}>
                    add_alarm
                  </span>
                  Add Reminder
                </button>
              </div>
            )}
          </div>
        </>
      )}

      {/* TAB 2: TRACKING (Categories, Tags, Habits) */}
      {activeSubTab === 'tracking' && (
        <div className="m3-card">
          <div className="m3-section-header">
            <div>
              <h3 className="m3-section-title">
                <span className="material-symbols-rounded" style={{ color: 'var(--md-sys-color-primary)', fontSize: 20 }}>
                  sell
                </span>
                Tracking Categories &amp; Habits
              </h3>
              <p className="m3-section-subtitle">
                Manage tag groups, counter habits, and duration trackers synced to your journal.
              </p>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="m3-btn-outlined"
                onClick={() => void handleRunDeduplication()}
                disabled={isDeduplicating}
                title="Scan and merge duplicate categories, tags, and entries"
              >
                <span className="material-symbols-rounded" style={{ fontSize: 17 }}>
                  auto_fix_high
                </span>
                {isDeduplicating ? 'Deduplicating...' : 'Auto-Deduplicate'}
              </button>
              <button
                type="button"
                className="m3-btn-filled"
                onClick={() => setShowCategoryCreator((v) => !v)}
              >
                <span className="material-symbols-rounded" style={{ fontSize: 17 }}>
                  {showCategoryCreator ? 'close' : 'add'}
                </span>
                {showCategoryCreator ? 'Close' : 'Add Category'}
              </button>
            </div>
          </div>

          {dedupStatus && (
            <div className="m3-banner m3-banner-success" style={{ marginBottom: 14 }}>
              <span className="material-symbols-rounded" style={{ fontSize: 17 }}>
                check_circle
              </span>
              <span>{dedupStatus}</span>
            </div>
          )}

          {/* Collapsible Add Category Drawer */}
          {showCategoryCreator && (
            <div
              className="m3-surface-inset"
              style={{
                marginBottom: 16,
                display: 'flex',
                flexWrap: 'wrap',
                gap: 10,
                alignItems: 'center',
              }}
            >
              <input
                type="text"
                value={newCatName}
                onChange={(e) => setNewCatName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && newCatName.trim()) {
                    e.preventDefault();
                    void handleAddCategory();
                  }
                }}
                placeholder="New category or habit name..."
                className="m3-input"
                style={{ flex: '1 1 200px' }}
              />
              <select
                value={newCatType}
                onChange={(e) =>
                  setNewCatType(e.target.value as 'tag' | 'counter' | 'duration')
                }
                className="m3-select"
                style={{ width: 200 }}
              >
                <option value="tag">Tag Group</option>
                <option value="counter">Counter Habit (+ / -)</option>
                <option value="duration">Duration Habit (H &amp; M)</option>
              </select>
              {newCatType === 'counter' && (
                <input
                  type="text"
                  value={newCatUnit}
                  onChange={(e) => setNewCatUnit(e.target.value)}
                  placeholder="Unit (e.g. glasses, km)"
                  className="m3-input"
                  style={{ width: 160 }}
                />
              )}
              <button
                type="button"
                className="m3-btn-tonal"
                onClick={() => void handleAddCategory()}
                disabled={!newCatName.trim()}
              >
                Create
              </button>
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {categories.length === 0 ? (
              <div
                className="m3-surface-inset"
                style={{ fontSize: 13, color: 'var(--md-sys-color-outline)', textAlign: 'center' }}
              >
                No categories configured yet. Click &quot;Add Category&quot; to create one.
              </div>
            ) : (
              categories.map((cat, idx) => {
                const catTags = tags.filter(
                  (t) =>
                    !t.is_deleted &&
                    (t.category_id === cat.id ||
                      t.category_id?.toLowerCase() === cat.name.toLowerCase() ||
                      t.category_id?.toLowerCase() === cat.id.toLowerCase()),
                );
                const seenTagNames = new Set<string>();
                const distinctCatTags = catTags.filter((t) => {
                  const key = (t.name || '').trim().toLowerCase();
                  if (!key || seenTagNames.has(key)) return false;
                  seenTagNames.add(key);
                  return true;
                });

                const isEditing = editingCatId === cat.id;
                const isAddingTag = addingTagCatId === cat.id;
                const isTagCategory =
                  cat.type === 'tag' || cat.type === 'sport' || cat.type === 'nested';
                const isExpanded = Boolean(expandedTagCats[cat.id]);
                const hasOverflow = distinctCatTags.length > TAG_PREVIEW_LIMIT;
                const visibleTags =
                  hasOverflow && !isExpanded
                    ? distinctCatTags.slice(0, TAG_PREVIEW_LIMIT)
                    : distinctCatTags;

                return (
                  <div
                    key={cat.id}
                    className="m3-surface-inset"
                    style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        flexWrap: 'wrap',
                        gap: 8,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <span
                          className="material-symbols-rounded"
                          style={{ color: 'var(--md-sys-color-primary)', fontSize: 20 }}
                        >
                          {cat.type === 'counter'
                            ? 'water_drop'
                            : cat.type === 'duration'
                              ? 'timer'
                              : 'sell'}
                        </span>
                        <div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            <span style={{ fontWeight: 700, fontSize: 14.5 }}>{cat.name}</span>
                            <span
                              style={{
                                padding: '2px 7px',
                                borderRadius: 6,
                                background: 'var(--md-sys-color-surface-container)',
                                color: 'var(--md-sys-color-on-surface-variant)',
                                fontSize: 11,
                                fontWeight: 600,
                              }}
                            >
                              {cat.type === 'counter'
                                ? 'Counter'
                                : cat.type === 'duration'
                                  ? 'Duration'
                                  : `${distinctCatTags.length} tags`}
                            </span>
                            {cat.type === 'counter' && cat.unit && (
                              <span
                                style={{
                                  padding: '2px 7px',
                                  borderRadius: 6,
                                  background: 'rgba(186, 195, 255, 0.14)',
                                  color: 'var(--md-sys-color-primary)',
                                  fontSize: 11,
                                  fontWeight: 700,
                                }}
                              >
                                Unit: {cat.unit}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                        <button
                          type="button"
                          className="m3-icon-btn"
                          disabled={idx === 0}
                          onClick={() => void handleMoveCategory(idx, 'up')}
                          title="Move Up"
                        >
                          <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                            arrow_upward
                          </span>
                        </button>
                        <button
                          type="button"
                          className="m3-icon-btn"
                          disabled={idx === categories.length - 1}
                          onClick={() => void handleMoveCategory(idx, 'down')}
                          title="Move Down"
                        >
                          <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                            arrow_downward
                          </span>
                        </button>
                        <button
                          type="button"
                          className="m3-icon-btn"
                          onClick={() =>
                            isEditing ? setEditingCatId(null) : handleStartEditCat(cat)
                          }
                          title="Edit Category"
                        >
                          <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                            {isEditing ? 'close' : 'edit'}
                          </span>
                        </button>
                        {isTagCategory && (
                          <button
                            type="button"
                            className="m3-icon-btn-tonal"
                            onClick={() => setAddingTagCatId(isAddingTag ? null : cat.id)}
                            title="Add Tag"
                          >
                            <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                              {isAddingTag ? 'close' : 'add'}
                            </span>
                          </button>
                        )}
                        {!cat.is_default && (
                          <button
                            type="button"
                            className="m3-icon-btn"
                            onClick={() => void onDeleteCategory(cat.id)}
                            style={{ color: 'var(--md-sys-color-error)' }}
                            title="Delete Category"
                          >
                            <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                              delete
                            </span>
                          </button>
                        )}
                      </div>
                    </div>

                    {isEditing && (
                      <div
                        style={{
                          display: 'flex',
                          flexWrap: 'wrap',
                          gap: 8,
                          padding: 10,
                          borderRadius: 10,
                          background: 'var(--md-sys-color-surface-container)',
                          alignItems: 'center',
                        }}
                      >
                        <input
                          type="text"
                          value={editingName}
                          onChange={(e) => setEditingName(e.target.value)}
                          placeholder="Category name"
                          className="m3-input"
                          style={{ flex: 1, minWidth: 150 }}
                        />
                        {cat.type === 'counter' && (
                          <input
                            type="text"
                            value={editingUnit}
                            onChange={(e) => setEditingUnit(e.target.value)}
                            placeholder="Unit (e.g. glasses, km)"
                            className="m3-input"
                            style={{ width: 170 }}
                          />
                        )}
                        <button
                          type="button"
                          className="m3-btn-filled"
                          onClick={() => void handleSaveCatEdit(cat)}
                          style={{ padding: '7px 14px', fontSize: 12.5 }}
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          className="m3-btn-outlined"
                          onClick={() => setEditingCatId(null)}
                          style={{ padding: '7px 12px', fontSize: 12.5 }}
                        >
                          Cancel
                        </button>
                      </div>
                    )}

                    {isAddingTag && (
                      <div
                        style={{
                          display: 'flex',
                          gap: 8,
                          alignItems: 'center',
                          padding: 8,
                          borderRadius: 10,
                          background: 'var(--md-sys-color-surface-container)',
                        }}
                      >
                        <input
                          type="text"
                          value={newTagName}
                          onChange={(e) => setNewTagName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void handleAddTagToCategory(cat);
                            }
                          }}
                          placeholder={`Add tag to ${cat.name}...`}
                          className="m3-input"
                          style={{ flex: 1 }}
                        />
                        <button
                          type="button"
                          className="m3-btn-tonal"
                          onClick={() => void handleAddTagToCategory(cat)}
                          style={{ padding: '7px 14px', fontSize: 12.5 }}
                        >
                          Add
                        </button>
                      </div>
                    )}

                    {isTagCategory && (
                      <div>
                        {distinctCatTags.length > 0 ? (
                          <div className="chip-group" style={{ gap: 6 }}>
                            {visibleTags.map((t) => (
                              <span
                                key={t.id}
                                className="tag-chip"
                                style={{ padding: '4px 10px', fontSize: 12 }}
                              >
                                {t.name}
                                <button
                                  type="button"
                                  onClick={() => void onDeleteTag(t.id)}
                                  style={{
                                    background: 'none',
                                    border: 'none',
                                    color: 'inherit',
                                    cursor: 'pointer',
                                    padding: 0,
                                    display: 'inline-flex',
                                  }}
                                  title="Delete Tag"
                                >
                                  <span className="material-symbols-rounded" style={{ fontSize: 14 }}>
                                    close
                                  </span>
                                </button>
                              </span>
                            ))}
                            {hasOverflow && (
                              <button
                                type="button"
                                className="m3-chip"
                                style={{ padding: '4px 10px', fontSize: 12 }}
                                onClick={() =>
                                  setExpandedTagCats((prev) => ({
                                    ...prev,
                                    [cat.id]: !isExpanded,
                                  }))
                                }
                              >
                                {isExpanded
                                  ? 'Show less'
                                  : `+${distinctCatTags.length - TAG_PREVIEW_LIMIT} more`}
                              </button>
                            )}
                          </div>
                        ) : (
                          <span style={{ fontSize: 12, color: 'var(--md-sys-color-outline)' }}>
                            No tags yet. Click + to add one.
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* TAB 3: WEARABLES (Wear OS Pairing, Session Bridge, Manual Stream Config) */}
      {activeSubTab === 'wearables' && <WearableSettingsSection />}

      {/* TAB 4: SECURITY & API (E2EE Vault + Personal Access Tokens) */}
      {activeSubTab === 'security' && (
        <>
          {/* End-to-End Encryption Vault */}
          <div className="m3-card">
            <div className="m3-section-header">
              <div>
                <h3 className="m3-section-title">
                  <span className="material-symbols-rounded" style={{ color: 'var(--md-sys-color-primary)', fontSize: 20 }}>
                    enhanced_encryption
                  </span>
                  End-to-End Encryption
                </h3>
                <p className="m3-section-subtitle">
                  Encrypt synced journal entries and reminders client-side with AES-256-GCM. Heart-rate telemetry stays unencrypted for wearable streams.
                </p>
              </div>
              <span
                className="m3-status-pill"
                style={{
                  background:
                    vaultStatus === 'unlocked'
                      ? 'rgba(102, 187, 106, 0.15)'
                      : vaultStatus === 'locked'
                        ? 'rgba(255, 179, 0, 0.16)'
                        : 'var(--md-sys-color-surface-container)',
                  color:
                    vaultStatus === 'unlocked'
                      ? '#66bb6a'
                      : vaultStatus === 'locked'
                        ? '#ffb300'
                        : 'var(--md-sys-color-outline)',
                }}
              >
                <span className="material-symbols-rounded" style={{ fontSize: 15 }}>
                  {vaultStatus === 'unlocked' ? 'verified_user' : vaultStatus === 'locked' ? 'lock' : 'lock_open'}
                </span>
                {vaultStatus === 'unlocked' ? 'Encrypted & Unlocked' : vaultStatus === 'locked' ? 'Locked' : 'Off'}
              </span>
            </div>

            {vaultError && (
              <div className="m3-banner m3-banner-error" style={{ marginBottom: 12 }}>
                <span className="material-symbols-rounded" style={{ fontSize: 17 }}>error</span>
                <span>{vaultError}</span>
              </div>
            )}
            {vaultNotice && (
              <div className="m3-banner m3-banner-success" style={{ marginBottom: 12 }}>
                <span className="material-symbols-rounded" style={{ fontSize: 17 }}>check_circle</span>
                <span>{vaultNotice}</span>
              </div>
            )}

            {vaultStatus === 'off' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div className="two-col-grid">
                  <div>
                    <label className="m3-field-label">Vault Passphrase</label>
                    <input
                      type="password"
                      placeholder="Minimum 8 characters"
                      value={vaultPass}
                      onChange={(e) => setVaultPass(e.target.value)}
                      className="m3-input"
                    />
                  </div>
                  <div>
                    <label className="m3-field-label">Confirm Passphrase</label>
                    <input
                      type="password"
                      placeholder="Re-enter passphrase"
                      value={vaultConfirm}
                      onChange={(e) => setVaultConfirm(e.target.value)}
                      className="m3-input"
                    />
                  </div>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                  <p style={{ fontSize: 12, color: 'var(--md-sys-color-outline)', margin: 0, maxWidth: 620 }}>
                    A recovery kit downloads immediately after enabling — store it outside this browser.
                  </p>
                  <button
                    type="button"
                    className="m3-btn-filled"
                    onClick={() => void handleEnableVault()}
                    disabled={vaultBusy}
                  >
                    <span className="material-symbols-rounded" style={{ fontSize: 17 }}>
                      lock
                    </span>
                    {vaultBusy ? 'Encrypting...' : 'Enable Encryption'}
                  </button>
                </div>
              </div>
            )}

            {vaultStatus === 'locked' && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
                <input
                  type="password"
                  placeholder="Enter vault passphrase"
                  value={vaultPass}
                  onChange={(e) => setVaultPass(e.target.value)}
                  className="m3-input"
                  style={{ maxWidth: 320 }}
                />
                <button
                  type="button"
                  className="m3-btn-filled"
                  onClick={() => void handleUnlockVault()}
                  disabled={vaultBusy}
                >
                  <span className="material-symbols-rounded" style={{ fontSize: 17 }}>
                    lock_open
                  </span>
                  Unlock Vault
                </button>
                <button
                  type="button"
                  className="m3-btn-outlined"
                  onClick={() => void handleDisableVault()}
                  disabled={vaultBusy}
                  title="Disabling requires unlocking first"
                >
                  Disable Encryption
                </button>
              </div>
            )}

            {vaultStatus === 'unlocked' && (
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <p style={{ fontSize: 12.5, color: 'var(--md-sys-color-on-surface-variant)', margin: 0 }}>
                  This browser auto-unlocks via its local device key.
                </p>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="m3-btn-tonal"
                    onClick={() => void downloadRecoveryKit('Recovery kit re-issued.')}
                    disabled={vaultBusy}
                  >
                    <span className="material-symbols-rounded" style={{ fontSize: 17 }}>
                      download
                    </span>
                    Download Recovery Kit
                  </button>
                  <button
                    type="button"
                    className="m3-btn-outlined"
                    onClick={() => void handleDisableVault()}
                    disabled={vaultBusy}
                    style={{ color: 'var(--md-sys-color-error)' }}
                  >
                    <span className="material-symbols-rounded" style={{ fontSize: 17 }}>
                      lock_open
                    </span>
                    Disable
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Personal Access Tokens (PATs) */}
          <div className="m3-card">
            <div className="m3-section-header">
              <div>
                <h3 className="m3-section-title">
                  <span className="material-symbols-rounded" style={{ color: 'var(--md-sys-color-primary)', fontSize: 20 }}>
                    key
                  </span>
                  Personal Access Tokens
                </h3>
                <p className="m3-section-subtitle">
                  Mint scoped <code>paw_pat_...</code> keys for mobile sync, wearable streams, or automated backups.
                </p>
              </div>
              <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--md-sys-color-on-surface-variant)' }}>
                {tokens.length} active
              </span>
            </div>

            {/* Scopes selector */}
            <div className="m3-surface-inset" style={{ marginBottom: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--md-sys-color-on-surface)' }}>
                  Scopes ({selectedScopes.includes('*') ? 'Full access' : `${selectedScopes.length} selected`})
                </span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {TOKEN_SCOPE_GROUPS.map((group) => (
                  <div key={group.group}>
                    <div
                      style={{
                        fontSize: 11,
                        fontWeight: 700,
                        textTransform: 'uppercase',
                        letterSpacing: 0.4,
                        color: 'var(--md-sys-color-outline)',
                        marginBottom: 6,
                      }}
                    >
                      {group.group}
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      {group.scopes.map((scope) => {
                        const checked = selectedScopes.includes(scope.id);
                        return (
                          <label
                            key={scope.id}
                            title={scope.desc}
                            className={`tag-chip ${checked ? 'selected' : ''}`}
                            style={{ padding: '5px 10px', fontSize: 12 }}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => handleToggleScope(scope.id)}
                              style={{ accentColor: 'var(--md-sys-color-primary)', margin: 0 }}
                            />
                            <span>{scope.label}</span>
                            <code style={{ fontSize: 10.5, opacity: 0.7 }}>{scope.id}</code>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {createdRawToken && (
              <div
                className="m3-banner m3-banner-success"
                style={{ flexDirection: 'column', alignItems: 'stretch', marginBottom: 14, gap: 8 }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <strong>Copy your new token now (shown once)</strong>
                  <button
                    type="button"
                    className="m3-btn-tonal"
                    style={{ padding: '4px 10px', fontSize: 12 }}
                    onClick={() => void handleCopyCreatedToken()}
                  >
                    <span className="material-symbols-rounded" style={{ fontSize: 15 }}>
                      {copiedToken ? 'check' : 'content_copy'}
                    </span>
                    {copiedToken ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <div
                  style={{
                    fontFamily: 'monospace',
                    fontSize: 12.5,
                    padding: '8px 10px',
                    background: 'rgba(0,0,0,0.28)',
                    borderRadius: 8,
                    userSelect: 'all',
                  }}
                >
                  {createdRawToken}
                </div>
              </div>
            )}

            {tokenStatus && (
              <div className="m3-banner m3-banner-info" style={{ marginBottom: 12 }}>
                <span className="material-symbols-rounded" style={{ fontSize: 17 }}>info</span>
                <span>{tokenStatus}</span>
              </div>
            )}

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', marginBottom: tokens.length > 0 ? 16 : 0 }}>
              <input
                type="text"
                value={tokenName}
                onChange={(e) => setTokenName(e.target.value)}
                placeholder="Token label (e.g. Phone, Watch, NAS Backup)"
                className="m3-input"
                style={{ flex: '1 1 220px' }}
              />
              <select
                value={tokenExpiryPreset}
                onChange={(e) => setTokenExpiryPreset(e.target.value)}
                className="m3-select"
                style={{ width: 150 }}
                aria-label="Token expiry"
              >
                <option value="7">7 days</option>
                <option value="30">30 days</option>
                <option value="90">90 days</option>
                <option value="365">1 year</option>
                <option value="custom">Custom...</option>
                <option value="none">No expiry</option>
              </select>
              {tokenExpiryPreset === 'custom' && (
                <input
                  type="number"
                  min={1}
                  max={3650}
                  value={tokenCustomDays}
                  onChange={(e) =>
                    setTokenCustomDays(Math.max(1, parseInt(e.target.value, 10) || 1))
                  }
                  className="m3-input"
                  style={{ width: 78 }}
                />
              )}
              <button
                type="button"
                className="m3-btn-filled"
                onClick={() => void handleCreateToken()}
                disabled={!tokenName.trim()}
              >
                <span className="material-symbols-rounded" style={{ fontSize: 17 }}>
                  key
                </span>
                Generate
              </button>
            </div>

            {tokens.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {tokens.map((tok) => {
                  const now = Date.now();
                  const hasExpiry = tok.expires_at !== null && tok.expires_at !== undefined;
                  const isExpired = hasExpiry && (tok.expires_at as number) <= now;
                  const daysLeft = hasExpiry
                    ? Math.ceil(((tok.expires_at as number) - now) / (86400 * 1000))
                    : null;
                  const expiryDateStr = hasExpiry
                    ? new Date(tok.expires_at as number).toLocaleDateString()
                    : null;

                  return (
                    <div
                      key={tok.id}
                      className="m3-surface-inset"
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 12,
                        padding: '10px 14px',
                        opacity: isExpired ? 0.72 : 1,
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <span style={{ fontWeight: 700, fontSize: 14 }}>{tok.name}</span>
                          <code style={{ fontSize: 11.5, color: 'var(--md-sys-color-outline)' }}>
                            {tok.token_prefix}...
                          </code>
                          <span
                            style={{
                              padding: '1px 8px',
                              borderRadius: 999,
                              fontSize: 10.5,
                              fontWeight: 600,
                              border: '1px solid var(--md-sys-color-outline-variant)',
                              color: isExpired
                                ? 'var(--md-sys-color-error)'
                                : daysLeft !== null && daysLeft <= 7
                                  ? '#FB8C00'
                                  : 'var(--md-sys-color-outline)',
                            }}
                          >
                            {hasExpiry
                              ? isExpired
                                ? `Expired (${expiryDateStr})`
                                : `${daysLeft}d left (${expiryDateStr})`
                              : 'No expiry'}
                          </span>
                        </div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
                          {(tok.scopes && tok.scopes.length > 0 ? tok.scopes : ['*']).map((s) => (
                            <span
                              key={s}
                              style={{
                                padding: '1px 7px',
                                borderRadius: 6,
                                background:
                                  s === '*'
                                    ? 'rgba(239, 83, 80, 0.14)'
                                    : 'var(--md-sys-color-surface-container)',
                                color:
                                  s === '*'
                                    ? 'var(--md-sys-color-error)'
                                    : 'var(--md-sys-color-on-surface-variant)',
                                fontSize: 10.5,
                                fontFamily: 'monospace',
                                fontWeight: 600,
                              }}
                            >
                              {s === '*' ? 'FULL ACCESS' : s}
                            </span>
                          ))}
                        </div>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                        <button
                          type="button"
                          className="m3-icon-btn"
                          onClick={() => void handleRefreshToken(tok.id)}
                          disabled={refreshingTokenId === tok.id || deletingTokenId === tok.id}
                          style={{ color: 'var(--md-sys-color-primary)' }}
                          title="Rotate token secret & extend expiry"
                        >
                          <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                            {refreshingTokenId === tok.id ? 'hourglass_top' : 'sync'}
                          </span>
                        </button>
                        <button
                          type="button"
                          className="m3-icon-btn"
                          onClick={() => void handleRevokeToken(tok.id)}
                          disabled={deletingTokenId === tok.id || refreshingTokenId === tok.id}
                          style={{ color: 'var(--md-sys-color-error)' }}
                          title="Revoke token"
                        >
                          <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                            {deletingTokenId === tok.id ? 'hourglass_top' : 'delete'}
                          </span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}

      {/* TAB 5: DATA (Backup & Restore) */}
      {activeSubTab === 'data' && (
        <div className="two-col-grid">
          <div className="m3-card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div>
              <h3 className="m3-section-title">
                <span className="material-symbols-rounded" style={{ color: 'var(--md-sys-color-primary)', fontSize: 20 }}>
                  download
                </span>
                Export Backup
              </h3>
              <p className="m3-section-subtitle">
                Download all entries, tags, categories, custom palettes, reminders, and settings as a portable JSON snapshot compatible with the mobile app.
              </p>
            </div>
            <div>
              <button
                type="button"
                className="m3-btn-filled"
                onClick={() => void handleExportBackup()}
              >
                <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                  download
                </span>
                Export JSON Backup
              </button>
            </div>
          </div>

          <div className="m3-card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div>
              <h3 className="m3-section-title">
                <span className="material-symbols-rounded" style={{ color: 'var(--md-sys-color-primary)', fontSize: 20 }}>
                  upload_file
                </span>
                Import Backup
              </h3>
              <p className="m3-section-subtitle">
                Restore from a v2 Pawsitive JSON snapshot or legacy mobile export. Duplicate tags and categories are merged automatically.
              </p>
            </div>
            <div>
              <label className="m3-btn-tonal" style={{ cursor: 'pointer', display: 'inline-flex' }}>
                <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                  upload_file
                </span>
                Choose Backup File (.json)
                <input
                  type="file"
                  accept="application/json"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void handleImportBackup(file);
                  }}
                />
              </label>
            </div>
            {backupStatus && (
              <div className={`m3-banner ${backupStatus.startsWith('Error') ? 'm3-banner-error' : 'm3-banner-success'}`}>
                <span className="material-symbols-rounded" style={{ fontSize: 17 }}>
                  {backupStatus.startsWith('Error') ? 'error' : 'check_circle'}
                </span>
                <span>{backupStatus}</span>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Persistent Application Version & Server Compatibility Footer */}
      <div
        style={{
          marginTop: 4,
          marginBottom: 20,
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          padding: '12px 16px',
          borderRadius: 14,
          background: 'var(--md-sys-color-surface-container-low)',
          border: 'var(--card-border)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontWeight: 700, fontSize: 13, color: 'var(--md-sys-color-on-surface)' }}>
            Pawsitive Web v1.2.0
          </span>
          <span style={{ fontSize: 12, color: 'var(--md-sys-color-outline)' }}>· Protocol v1</span>
        </div>

        {serverCompat && (
          <div
            className="m3-status-pill"
            style={{
              background:
                serverCompat.status === 'match'
                  ? 'rgba(102, 187, 106, 0.14)'
                  : serverCompat.status === 'compatible'
                    ? 'rgba(251, 140, 0, 0.14)'
                    : serverCompat.status === 'incompatible'
                      ? 'rgba(239, 83, 80, 0.16)'
                      : 'var(--md-sys-color-surface-container)',
              color:
                serverCompat.status === 'match'
                  ? '#66bb6a'
                  : serverCompat.status === 'compatible'
                    ? '#fb8c00'
                    : serverCompat.status === 'incompatible'
                      ? 'var(--md-sys-color-error)'
                      : 'var(--md-sys-color-outline)',
            }}
            title={serverCompat.details}
          >
            <span className="material-symbols-rounded" style={{ fontSize: 14 }}>
              {serverCompat.status === 'match'
                ? 'check_circle'
                : serverCompat.status === 'compatible'
                  ? 'sync_problem'
                  : serverCompat.status === 'incompatible'
                    ? 'cancel'
                    : 'cloud_off'}
            </span>
            <span>
              {serverCompat.reachable
                ? `Server v${serverCompat.serverVersion} (${
                    serverCompat.status === 'match'
                      ? 'Matched'
                      : serverCompat.status === 'compatible'
                        ? 'Compatible'
                        : 'Update Required'
                  })`
                : 'Offline / Standalone'}
            </span>
            <button
              type="button"
              onClick={() => void checkCompat()}
              disabled={isCheckingCompat}
              style={{
                background: 'transparent',
                border: 'none',
                color: 'inherit',
                cursor: 'pointer',
                padding: 0,
                display: 'inline-flex',
                alignItems: 'center',
                marginLeft: 2,
              }}
              title="Refresh compatibility status"
            >
              <span className="material-symbols-rounded" style={{ fontSize: 14 }}>
                refresh
              </span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
