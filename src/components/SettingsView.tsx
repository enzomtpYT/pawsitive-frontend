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
  const [newPalName, setNewPalName] = useState('');
  const [newPalColors, setNewPalColors] = useState<string[]>([
    '#E53935',
    '#FB8C00',
    '#FDD835',
    '#7CB342',
    '#00897B',
  ]);

  const [newCatName, setNewCatName] = useState('');
  const [newCatType, setNewCatType] = useState<'tag' | 'counter' | 'duration'>(
    'tag',
  );
  const [newCatUnit, setNewCatUnit] = useState('');

  // Category inline editing and tag addition
  const [editingCatId, setEditingCatId] = useState<string | null>(null);
  const [editingUnit, setEditingUnit] = useState<string>('');
  const [editingName, setEditingName] = useState<string>('');
  const [addingTagCatId, setAddingTagCatId] = useState<string | null>(null);
  const [newTagName, setNewTagName] = useState<string>('');

  // Daily Reminders & Browser Notifications
  const [notifPermission, setNotifPermission] = useState<ExtendedNotificationPermission>(() =>
    NotificationServiceInstance.getPermission(),
  );
  const [newReminderTime, setNewReminderTime] = useState('20:00');
  const [newReminderMessage, setNewReminderMessage] = useState('How was your day today?');
  const [isAddingReminder, setIsAddingReminder] = useState(false);

  const handleRequestNotifPermission = async () => {
    const perm = await NotificationServiceInstance.requestPermission();
    setNotifPermission(perm);
    if (perm === 'granted') {
      NotificationServiceInstance.sendNotification('Pawsitive Notifications Enabled', {
        body: 'Daily reminders are active and will notify you at your scheduled times!',
      });
    }
  };

  const handleTestNotification = () => {
    NotificationServiceInstance.sendNotification('Daily Mood Check-in', {
      body: 'This is a test reminder from Pawsitive! Time to log your daily mood.',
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

    // F4: If the user is creating their first reminder but never granted
    // notification permission, ask right away — this is the natural moment.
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
    const orderedIds = newCategories.map((c) => c.id);
    await onReorderCategories(orderedIds);
  };

  const handleAddTagToCategory = async (cat: TagCategory) => {
    const name = newTagName.trim();
    if (!name) return;
    const now = Date.now();
    const newTag: TagItem = {
      id: `tag_${now}`,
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

  // Personal Access Tokens (PATs)
  const [tokens, setTokens] = useState<ApiTokenInfo[]>([]);
  const [tokenName, setTokenName] = useState('');
  const [tokenExpiryPreset, setTokenExpiryPreset] = useState<string>('30');
  const [tokenCustomDays, setTokenCustomDays] = useState<number>(60);
  const [refreshingTokenId, setRefreshingTokenId] = useState<string | null>(null);
  const [deletingTokenId, setDeletingTokenId] = useState<string | null>(null);
  const [selectedScopes, setSelectedScopes] = useState<string[]>([
    'sync:read',
    'sync:write',
  ]);
  const [createdRawToken, setCreatedRawToken] = useState<string | null>(null);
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
    checkCompat();
  }, []);


  // E2EE vault (and how it reacts after every enable/unlock/disable action)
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
      `${noticePrefix} Recovery kit "${fileName}" downloaded. Keep it somewhere safe — it is the only key back in if you ever forget the passphrase.`,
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
      await downloadRecoveryKit('Journal fully encrypted and synced.');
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
        setVaultNotice('Vault unlocked — catching up on encrypted days.');
        await onSyncNow(true);
      }
    } catch (err) {
      setVaultError(err instanceof Error ? err.message : 'Unlock failed');
    } finally {
      setVaultBusy(false);
    }
  };

  const handleDisableVault = async () => {
    if (!window.confirm(
      'Disable end-to-end encryption? Your journal will be re-synced to the server IN PLAINTEXT and wrapped key material will be deleted. Continue?',
    )) {
      return;
    }
    setVaultError(null);
    setVaultNotice(null);
    setVaultBusy(true);
    try {
      await SyncService.disableJournalEncryption();
      setVaultNotice('Encryption disabled. Your journal is now synced as plaintext again.');
    } catch (err) {
      setVaultError(err instanceof Error ? err.message : 'Failed to disable encryption');
    } finally {
      setVaultBusy(false);
    }
  };

  // Intent-based token scopes, consolidated for clarity and security.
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
          desc: 'Push live heart rate & battery data (Smartwatches, Gadgetbridge, BLE). Cannot read diary.',
        },
        {
          id: 'telemetry:read',
          label: 'Telemetry · Read',
          desc: 'Read real-time & historical heart rate, battery, and statistics (Watchfaces, dashboards, widgets).',
        },
        {
          id: 'telemetry:all',
          label: 'Telemetry · Full Bundle',
          desc: 'Full heart rate, battery, statistics, ingestion pause, and broadcast widget management.',
        },
      ],
    },
    {
      group: 'Diary & Health Journal',
      scopes: [
        {
          id: 'diary:read',
          label: 'Diary · Read Only',
          desc: 'Read entries, mood, tags, attachments & E2EE key slots (Statistics, AI analysis).',
        },
        {
          id: 'diary:sync',
          label: 'Diary · Full Sync',
          desc: 'Two-way sync for entries, photos, tags, palettes, settings & E2EE vault (Companion apps).',
        },
      ],
    },
    {
      group: 'Data Protection & Administration',
      scopes: [
        {
          id: 'backup:export',
          label: 'Backup · Export',
          desc: 'Export complete encrypted backups (Automated NAS backup scripts, cron).',
        },
        {
          id: '*',
          label: 'Full Account Access',
          desc: 'Unrestricted access to all data, sync, telemetry, and token creation/revocation.',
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

  useEffect(() => {
    AuthService.listApiTokens().then(setTokens).catch(() => {});
  }, []);

  const allPalettes = [...DEFAULT_PALETTES, ...customPalettes];

  const handleAddPalette = async () => {
    if (!newPalName.trim()) return;
    const now = Date.now();
    const p: MoodPalette = {
      id: `custom_${now}`,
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
  };

  const handleAddCategory = async () => {
    if (!newCatName.trim()) return;
    const now = Date.now();
    const cat: TagCategory = {
      id: `cat_${now}`,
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
      setTokenName('');
      setSelectedScopes(['sync:read', 'sync:write']);
      setTokenStatus(null);
      const updated = await AuthService.listApiTokens();
      setTokens(updated);
    } catch (err) {
      setTokenStatus(
        err instanceof Error ? err.message : 'Failed to create token',
      );
    }
  };

  const handleRevokeToken = async (id: string) => {
    try {
      setDeletingTokenId(id);
      setTokenStatus('Deleting token...');
      await AuthService.revokeApiToken(id);
      const updated = await AuthService.listApiTokens();
      setTokens(updated);
      setTokenStatus('Token deleted successfully.');
      setTimeout(() => setTokenStatus(null), 3000);
    } catch (err) {
      setTokenStatus(
        err instanceof Error ? err.message : 'Failed to delete token',
      );
    } finally {
      setDeletingTokenId(null);
    }
  };

  const handleRefreshToken = async (id: string) => {
    try {
      setRefreshingTokenId(id);
      setTokenStatus('Refreshing token...');
      const refreshed = await AuthService.refreshApiToken(id);
      setCreatedRawToken(refreshed.raw_token || null);
      const updated = await AuthService.listApiTokens();
      setTokens(updated);
      setTokenStatus('Token refreshed successfully. Copy the new secret above.');
    } catch (err) {
      setTokenStatus(
        err instanceof Error ? err.message : 'Failed to refresh token',
      );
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

  const [dedupStatus, setDedupStatus] = useState<string | null>(null);
  const [isDeduplicating, setIsDeduplicating] = useState(false);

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
          : 'All tracking categories, activities, and emotions are already clean and unique!';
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
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Account & Cloud Sync Card */}
      <div className="m3-card">
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 16,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
            <div
              style={{
                width: 48,
                height: 48,
                borderRadius: '50%',
                background: 'var(--md-sys-color-primary-container)',
                color: 'var(--md-sys-color-on-primary-container)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontWeight: 700,
                fontSize: 20,
              }}
            >
              {(user.username || user.email || 'U')[0].toUpperCase()}
            </div>
            <div>
              <h3 style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>
                {user.username || 'Pawsitive User'}
              </h3>
              <div
                style={{
                  fontSize: 13,
                  color: 'var(--md-sys-color-on-surface-variant)',
                }}
              >
                {user.email || user.id}
              </div>
              <div
                style={{
                  fontSize: 12,
                  color: 'var(--md-sys-color-outline)',
                  marginTop: 4,
                }}
              >
                Last synced:{' '}
                {lastSyncTs > 0
                  ? new Date(lastSyncTs).toLocaleString()
                  : 'Never'}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <button
              type="button"
              className="m3-btn-tonal"
              onClick={() => onSyncNow(false)}
            >
              <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                sync
              </span>
              Sync Now
            </button>
            <button
              type="button"
              className="m3-btn-outlined"
              onClick={() => onSyncNow(true)}
            >
              <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                cloud_download
              </span>
              Force Full Pull
            </button>
            <button
              type="button"
              className="m3-btn-outlined"
              onClick={onLogout}
              style={{ color: 'var(--md-sys-color-error)' }}
            >
              <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                logout
              </span>
              Sign Out
            </button>
          </div>
        </div>
      </div>

      {/* Appearance & Theme Mode */}
      <div className="m3-card">
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            marginBottom: 16,
          }}
        >
          <div>
            <h3 style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>
              Theme &amp; Mood Palettes
            </h3>
            <p
              style={{
                margin: '4px 0 0 0',
                fontSize: 13,
                color: 'var(--md-sys-color-on-surface-variant)',
              }}
            >
              Matches the Pawsitive Mobile App color palettes &amp; AMOLED mode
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
                    onUpdateSettings({
                      theme_mode: (opt.id === 'amoled'
                        ? 'dark'
                        : opt.id) as ThemeMode,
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

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
            gap: 12,
          }}
        >
          {allPalettes.map((p) => {
            const isSelected = p.id === settings.active_palette_id;
            return (
              <div
                key={p.id}
                onClick={() => onUpdateSettings({ active_palette_id: p.id })}
                style={{
                  padding: 14,
                  borderRadius: 16,
                  border: isSelected
                    ? '2px solid var(--md-sys-color-primary)'
                    : '1px solid rgba(255,255,255,0.08)',
                  background: isSelected
                    ? 'rgba(186, 195, 255, 0.1)'
                    : 'var(--md-sys-color-surface)',
                  cursor: 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                  }}
                >
                  <span style={{ fontWeight: 700, fontSize: 14 }}>{p.name}</span>
                  {p.is_custom && (
                    <button
                      type="button"
                      className="m3-icon-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteCustomPalette(p.id);
                      }}
                      style={{
                        width: 26,
                        height: 26,
                        color: 'var(--md-sys-color-error)',
                      }}
                    >
                      <span
                        className="material-symbols-rounded"
                        style={{ fontSize: 16 }}
                      >
                        delete
                      </span>
                    </button>
                  )}
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  {p.colors.map((argb, idx) => (
                    <div
                      key={idx}
                      style={{
                        flex: 1,
                        height: 22,
                        borderRadius: 6,
                        background: argbToHex(argb),
                      }}
                    />
                  ))}
                </div>
              </div>
            );
          })}
        </div>

        {/* Custom Palette Creator */}
        <div
          style={{
            marginTop: 16,
            paddingTop: 16,
            borderTop: '1px solid rgba(255,255,255,0.06)',
            display: 'flex',
            flexWrap: 'wrap',
            gap: 12,
            alignItems: 'center',
          }}
        >
          <input
            type="text"
            value={newPalName}
            onChange={(e) => setNewPalName(e.target.value)}
            placeholder="Custom palette name..."
            style={{
              padding: '9px 14px',
              borderRadius: 10,
              border: '1px solid rgba(255,255,255,0.12)',
              background: 'var(--md-sys-color-surface)',
              color: 'var(--md-sys-color-on-surface)',
              fontSize: 13,
              outline: 'none',
            }}
          />
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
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
                  width: 34,
                  height: 34,
                  border: 'none',
                  borderRadius: 8,
                  cursor: 'pointer',
                  background: 'transparent',
                }}
                title={`Score ${i + 1} color`}
              />
            ))}
          </div>
          <button
            type="button"
            className="m3-btn-tonal"
            onClick={handleAddPalette}
          >
            <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
              palette
            </span>
            Create Palette
          </button>
        </div>
      </div>

      {/* Template Categories & Custom Tags Manager */}
      <div className="m3-card">
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 10,
            marginBottom: 12,
          }}
        >
          <h3 style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>
            Tracking Categories &amp; Habits
          </h3>
          <button
            type="button"
            className="m3-btn-tonal"
            onClick={handleRunDeduplication}
            disabled={isDeduplicating}
            style={{ fontSize: 13, display: 'inline-flex', alignItems: 'center', gap: 6 }}
            title="Scan and merge duplicate activities, emotions, categories, and entries"
          >
            <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
              auto_fix_high
            </span>
            {isDeduplicating ? 'Deduplicating...' : 'Auto-Deduplicate'}
          </button>
        </div>
        {dedupStatus && (
          <div
            style={{
              padding: '8px 12px',
              borderRadius: 8,
              background: 'rgba(102, 187, 106, 0.12)',
              border: '1px solid rgba(102, 187, 106, 0.3)',
              color: 'var(--md-sys-color-primary)',
              fontSize: 12.5,
              fontWeight: 600,
              marginBottom: 12,
            }}
          >
            {dedupStatus}
          </div>
        )}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
            marginBottom: 16,
          }}
        >
          {categories.map((cat, idx) => {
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

            return (
              <div
                key={cat.id}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                  padding: '12px 16px',
                  borderRadius: 14,
                  background: 'var(--md-sys-color-surface)',
                  border: '1px solid rgba(255,255,255,0.06)',
                }}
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
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    <span
                      className="material-symbols-rounded"
                      style={{ color: 'var(--md-sys-color-primary)', fontSize: 22 }}
                    >
                      {cat.type === 'counter'
                        ? 'water_drop'
                        : cat.type === 'duration'
                          ? 'timer'
                          : 'sell'}
                    </span>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span style={{ fontWeight: 700, fontSize: 15 }}>
                          {cat.name}
                        </span>
                        {cat.type === 'counter' && cat.unit && (
                          <span
                            style={{
                              padding: '2px 8px',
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
                      <div
                        style={{
                          fontSize: 11,
                          color: 'var(--md-sys-color-outline)',
                          textTransform: 'uppercase',
                          marginTop: 2,
                        }}
                      >
                        {cat.type === 'counter'
                          ? 'Counter Habit'
                          : cat.type === 'duration'
                            ? 'Duration Habit'
                            : 'Tag Group'}
                      </div>
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    <button
                      type="button"
                      className="m3-icon-btn"
                      disabled={idx === 0}
                      onClick={() => handleMoveCategory(idx, 'up')}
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
                      onClick={() => handleMoveCategory(idx, 'down')}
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
                      title="Edit Category & Unit"
                    >
                      <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                        {isEditing ? 'close' : 'edit'}
                      </span>
                    </button>
                    {(cat.type === 'tag' ||
                      cat.type === 'sport' ||
                      cat.type === 'nested') && (
                      <button
                        type="button"
                        className="m3-icon-btn-tonal"
                        onClick={() =>
                          setAddingTagCatId(isAddingTag ? null : cat.id)
                        }
                        title="Add Tag to Group"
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
                        onClick={() => onDeleteCategory(cat.id)}
                        style={{ color: 'var(--md-sys-color-error)' }}
                        title="Delete Category"
                      >
                        <span
                          className="material-symbols-rounded"
                          style={{ fontSize: 18 }}
                        >
                          delete
                        </span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Inline Edit Form for Name & Unit */}
                {isEditing && (
                  <div
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      gap: 8,
                      padding: 10,
                      borderRadius: 10,
                      background: 'rgba(255,255,255,0.03)',
                      alignItems: 'center',
                    }}
                  >
                    <input
                      type="text"
                      value={editingName}
                      onChange={(e) => setEditingName(e.target.value)}
                      placeholder="Category name"
                      style={{
                        padding: '6px 12px',
                        borderRadius: 8,
                        border: '1px solid var(--md-sys-color-outline-variant)',
                        background: 'var(--md-sys-color-surface-container)',
                        color: 'var(--md-sys-color-on-surface)',
                        fontSize: 13,
                        outline: 'none',
                        flex: 1,
                        minWidth: 140,
                      }}
                    />
                    {cat.type === 'counter' && (
                      <input
                        type="text"
                        value={editingUnit}
                        onChange={(e) => setEditingUnit(e.target.value)}
                        placeholder="Unit (e.g. glasses, km, times)"
                        style={{
                          padding: '6px 12px',
                          borderRadius: 8,
                          border: '1px solid var(--md-sys-color-outline-variant)',
                          background: 'var(--md-sys-color-surface-container)',
                          color: 'var(--md-sys-color-on-surface)',
                          fontSize: 13,
                          outline: 'none',
                          width: 180,
                        }}
                      />
                    )}
                    <button
                      type="button"
                      className="m3-btn-filled"
                      onClick={() => handleSaveCatEdit(cat)}
                      style={{ padding: '6px 14px', fontSize: 12.5 }}
                    >
                      Save
                    </button>
                    <button
                      type="button"
                      className="m3-btn-outlined"
                      onClick={() => setEditingCatId(null)}
                      style={{ padding: '6px 12px', fontSize: 12.5 }}
                    >
                      Cancel
                    </button>
                  </div>
                )}

                {/* Add Tag to this category */}
                {isAddingTag && (
                  <div
                    style={{
                      display: 'flex',
                      gap: 8,
                      alignItems: 'center',
                      padding: 8,
                      borderRadius: 10,
                      background: 'rgba(255,255,255,0.03)',
                    }}
                  >
                    <input
                      type="text"
                      value={newTagName}
                      onChange={(e) => setNewTagName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleAddTagToCategory(cat);
                        }
                      }}
                      placeholder={`New tag name for ${cat.name}...`}
                      style={{
                        flex: 1,
                        padding: '6px 12px',
                        borderRadius: 8,
                        border: '1px solid var(--md-sys-color-outline-variant)',
                        background: 'var(--md-sys-color-surface-container)',
                        color: 'var(--md-sys-color-on-surface)',
                        fontSize: 13,
                        outline: 'none',
                      }}
                    />
                    <button
                      type="button"
                      className="m3-btn-tonal"
                      onClick={() => handleAddTagToCategory(cat)}
                      style={{ padding: '6px 14px', fontSize: 12.5 }}
                    >
                      Add Tag
                    </button>
                  </div>
                )}

                {/* Tags in group */}
                {(cat.type === 'tag' ||
                  cat.type === 'sport' ||
                  cat.type === 'nested') && (
                  <div>
                    {distinctCatTags.length > 0 ? (
                      <div className="chip-group">
                        {distinctCatTags.map((t) => (
                          <span
                            key={t.id}
                            className="tag-chip"
                            style={{ padding: '4px 10px', fontSize: 12 }}
                          >
                            {t.name}
                            <button
                              type="button"
                              onClick={() => onDeleteTag(t.id)}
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
                              <span
                                className="material-symbols-rounded"
                                style={{ fontSize: 14 }}
                              >
                                close
                              </span>
                            </button>
                          </span>
                        ))}
                      </div>
                    ) : (
                      <span
                        style={{
                          fontSize: 12,
                          color: 'var(--md-sys-color-outline)',
                          fontStyle: 'italic',
                        }}
                      >
                        No tags in this group yet. Click + to add tags.
                      </span>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Add New Category Bar with Unit Input */}
        <div
          style={{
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
            placeholder="New category or habit name..."
            style={{
              flex: 1,
              minWidth: 160,
              padding: '9px 14px',
              borderRadius: 10,
              border: '1px solid rgba(255,255,255,0.12)',
              background: 'var(--md-sys-color-surface)',
              color: 'var(--md-sys-color-on-surface)',
              fontSize: 13,
              outline: 'none',
            }}
          />
          <select
            value={newCatType}
            onChange={(e) =>
              setNewCatType(e.target.value as 'tag' | 'counter' | 'duration')
            }
            style={{
              padding: '9px 14px',
              borderRadius: 10,
              border: '1px solid rgba(255,255,255,0.12)',
              background: 'var(--md-sys-color-surface)',
              color: 'var(--md-sys-color-on-surface)',
              fontSize: 13,
              outline: 'none',
            }}
          >
            <option value="tag">Tag Group</option>
            <option value="counter">Counter Habit (+ / -)</option>
            <option value="duration">Duration Habit (Hours &amp; Minutes)</option>
          </select>
          {newCatType === 'counter' && (
            <input
              type="text"
              value={newCatUnit}
              onChange={(e) => setNewCatUnit(e.target.value)}
              placeholder="Unit (e.g. glasses, km, times)"
              style={{
                width: 140,
                padding: '9px 14px',
                borderRadius: 10,
                border: '1px solid rgba(255,255,255,0.12)',
                background: 'var(--md-sys-color-surface)',
                color: 'var(--md-sys-color-on-surface)',
                fontSize: 13,
                outline: 'none',
              }}
            />
          )}
          <button
            type="button"
            className="m3-btn-tonal"
            onClick={handleAddCategory}
          >
            <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
              add
            </span>
            Add Category
          </button>
        </div>
      </div>

      {/* Daily Reminders & Browser Notifications */}
      <div className="m3-card">
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 12,
            marginBottom: 12,
          }}
        >
          <div>
            <h3 style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>
              Daily Reminders &amp; Browser Notifications
            </h3>
            <p
              style={{
                margin: '4px 0 0 0',
                fontSize: 13,
                color: 'var(--md-sys-color-on-surface-variant)',
              }}
            >
              Get daily notifications in your browser reminding you to log your mood and habits.
            </p>
          </div>

          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            {notifPermission === 'granted' ? (
              <>
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '6px 12px',
                    borderRadius: 8,
                    background: 'rgba(102, 187, 106, 0.15)',
                    color: '#66bb6a',
                    fontSize: 12,
                    fontWeight: 700,
                  }}
                >
                  <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
                    notifications_active
                  </span>
                  Active
                </span>
                <button
                  type="button"
                  className="m3-btn-outlined"
                  onClick={handleTestNotification}
                  title="Send test notification"
                >
                  Test Notification
                </button>
              </>
            ) : notifPermission === 'denied' ? (
              <span
                title="Your browser has blocked notifications for this site. Click the lock icon in the address bar to allow them, then reload."
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '6px 12px',
                  borderRadius: 8,
                  background: 'rgba(239, 83, 80, 0.15)',
                  color: 'var(--md-sys-color-error)',
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'help',
                }}
              >
                <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
                  notifications_off
                </span>
                Blocked in Browser
              </span>
            ) : notifPermission === 'unsupported' ? (
              <span
                title="This browser (or context) cannot display notifications. On iOS/iPadOS, install Pawsitive as a home-screen app first."
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '6px 12px',
                  borderRadius: 8,
                  background: 'rgba(255, 179, 0, 0.15)',
                  color: 'var(--md-sys-color-on-surface-variant)',
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'help',
                }}
              >
                <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
                  notifications_paused
                </span>
                Not Supported Here
              </span>
            ) : (
              <button
                type="button"
                className="m3-btn-filled"
                onClick={handleRequestNotifPermission}
              >
                <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                  notifications
                </span>
                Enable Notifications
              </button>
            )}
          </div>
        </div>

        {/* Reminders List */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 16 }}>
          {reminders.filter((r) => !r.is_deleted).length === 0 ? (
            <p
              style={{
                fontSize: 13,
                color: 'var(--md-sys-color-outline)',
                margin: '8px 0',
              }}
            >
              No reminders scheduled. Add your first reminder below!
            </p>
          ) : (
            reminders
              .filter((r) => !r.is_deleted)
              .map((rem) => (
                <div
                  key={rem.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '10px 14px',
                    borderRadius: 12,
                    background: 'var(--md-sys-color-surface)',
                    border: '1px solid rgba(255,255,255,0.06)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    <input
                      type="time"
                      value={rem.time}
                      onChange={(e) =>
                        onSaveReminder({
                          ...rem,
                          time: e.target.value || rem.time,
                          updated_at: Date.now(),
                          is_synced: false,
                        })
                      }
                      style={{
                        background: 'transparent',
                        border: '1px solid rgba(255,255,255,0.14)',
                        borderRadius: 8,
                        color: 'var(--md-sys-color-on-surface)',
                        padding: '4px 8px',
                        fontSize: 14,
                        fontWeight: 700,
                        outline: 'none',
                      }}
                    />
                    <div>
                      <div style={{ fontSize: 14, fontWeight: 600 }}>{rem.body || rem.title}</div>
                      <div style={{ fontSize: 11, color: 'var(--md-sys-color-outline)' }}>
                        Daily ({rem.time})
                      </div>
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <button
                      type="button"
                      className={`tag-chip ${rem.is_enabled ? 'selected' : ''}`}
                      style={{ fontSize: 12, padding: '4px 10px' }}
                      onClick={() =>
                        onSaveReminder({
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
                      onClick={() => onDeleteReminder(rem.id)}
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

        {/* Add Reminder Form */}
        {isAddingReminder ? (
          <div
            style={{
              marginTop: 14,
              padding: 12,
              borderRadius: 12,
              background: 'var(--md-sys-color-surface)',
              border: '1px solid rgba(255,255,255,0.1)',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
              <input
                type="time"
                value={newReminderTime}
                onChange={(e) => setNewReminderTime(e.target.value)}
                style={{
                  padding: '8px 12px',
                  borderRadius: 8,
                  border: '1px solid rgba(255,255,255,0.14)',
                  background: 'var(--md-sys-color-surface)',
                  color: 'var(--md-sys-color-on-surface)',
                  fontSize: 14,
                  fontWeight: 700,
                  outline: 'none',
                }}
              />
              <input
                type="text"
                value={newReminderMessage}
                onChange={(e) => setNewReminderMessage(e.target.value)}
                placeholder="Reminder message..."
                style={{
                  flex: 1,
                  minWidth: 200,
                  padding: '8px 12px',
                  borderRadius: 8,
                  border: '1px solid rgba(255,255,255,0.14)',
                  background: 'var(--md-sys-color-surface)',
                  color: 'var(--md-sys-color-on-surface)',
                  fontSize: 13,
                  outline: 'none',
                }}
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
                onClick={handleCreateReminder}
              >
                Save Reminder
              </button>
            </div>
          </div>
        ) : (
          <div style={{ marginTop: 14 }}>
            <button
              type="button"
              className="m3-btn-tonal"
              onClick={() => setIsAddingReminder(true)}
            >
              <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                add_alarm
              </span>
              Add Reminder
            </button>
          </div>
        )}
      </div>

      {/* End-to-End Encryption (E2EE) vault */}
      <div className="m3-card">
        <h3 style={{ margin: '0 0 6px 0', fontSize: 17, fontWeight: 700 }}>
          End-to-End Encryption
        </h3>
        <p
          style={{
            margin: '0 0 14px 0',
            fontSize: 13,
            color: 'var(--md-sys-color-on-surface-variant)',
          }}
        >
          Lock your journal with a passphrase. Synced entries and reminders become
          ciphertext on the server — not even the backend can read them. Heart-rate
          telemetry stays in the clear for your wearable streams.
        </p>

        {vaultError && (
          <div
            style={{
              padding: 10,
              borderRadius: 10,
              background: 'rgba(239, 83, 80, 0.14)',
              color: 'var(--md-sys-color-error)',
              fontSize: 13,
              marginBottom: 10,
            }}
          >
            {vaultError}
          </div>
        )}
        {vaultNotice && (
          <div
            style={{
              padding: 10,
              borderRadius: 10,
              background: 'rgba(102, 187, 106, 0.14)',
              color: 'var(--md-sys-color-on-surface)',
              fontSize: 13,
              marginBottom: 10,
              wordBreak: 'break-word',
            }}
          >
            {vaultNotice}
          </div>
        )}

        {vaultStatus === 'off' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <input
                type="password"
                placeholder="Vault passphrase (min 8 chars)"
                value={vaultPass}
                onChange={(e) => setVaultPass(e.target.value)}
                style={{
                  flex: 1,
                  minWidth: 220,
                  padding: '9px 12px',
                  borderRadius: 10,
                  border: '1px solid rgba(255,255,255,0.14)',
                  background: 'var(--md-sys-color-surface)',
                  color: 'var(--md-sys-color-on-surface)',
                  fontSize: 13,
                }}
              />
              <input
                type="password"
                placeholder="Confirm passphrase"
                value={vaultConfirm}
                onChange={(e) => setVaultConfirm(e.target.value)}
                style={{
                  flex: 1,
                  minWidth: 220,
                  padding: '9px 12px',
                  borderRadius: 10,
                  border: '1px solid rgba(255,255,255,0.14)',
                  background: 'var(--md-sys-color-surface)',
                  color: 'var(--md-sys-color-on-surface)',
                  fontSize: 13,
                }}
              />
            </div>
            <button
              type="button"
              className="m3-btn-filled"
              onClick={handleEnableVault}
              disabled={vaultBusy}
            >
              <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                lock
              </span>
              {vaultBusy ? 'Encrypting journal…' : 'Enable Encryption'}
            </button>
            <p style={{ fontSize: 12, color: 'var(--md-sys-color-outline)', margin: 0 }}>
              A recovery kit file downloads immediately after enabling — store it outside
              this browser. Without it, a forgotten passphrase means permanently unreadable
              entries.
            </p>
          </div>
        )}

        {vaultStatus === 'locked' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '6px 12px',
                borderRadius: 8,
                fontSize: 12,
                fontWeight: 700,
                background: 'rgba(255, 179, 0, 0.15)',
                color: 'var(--md-sys-color-on-surface-variant)',
                alignSelf: 'flex-start',
              }}
            >
              <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
                lock
              </span>
              Vault locked — encrypted days are waiting
            </span>
            <input
              type="password"
              placeholder="Vault passphrase"
              value={vaultPass}
              onChange={(e) => setVaultPass(e.target.value)}
              style={{
                padding: '9px 12px',
                borderRadius: 10,
                border: '1px solid rgba(255,255,255,0.14)',
                background: 'var(--md-sys-color-surface)',
                color: 'var(--md-sys-color-on-surface)',
                fontSize: 13,
                maxWidth: 360,
              }}
            />
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="m3-btn-filled"
                onClick={handleUnlockVault}
                disabled={vaultBusy}
              >
                <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                  unlock
                </span>
                Unlock
              </button>
              <button
                type="button"
                className="m3-btn-outlined"
                onClick={handleDisableVault}
                disabled={vaultBusy}
                title="Disabling requires decrypting — unlock first"
              >
                Disable Encryption
              </button>
            </div>
          </div>
        )}

        {vaultStatus === 'unlocked' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '6px 12px',
                borderRadius: 8,
                fontSize: 12,
                fontWeight: 700,
                background: 'rgba(102, 187, 106, 0.15)',
                color: '#66bb6a',
                alignSelf: 'flex-start',
              }}
            >
              <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
                enhanced_encryption
              </span>
              Active — this journal syncs encrypted
            </span>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="m3-btn-outlined"
                onClick={() => downloadRecoveryKit('Fresh kit re-issued.')}
                disabled={vaultBusy}
              >
                <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                  download
                </span>
                Download Recovery Kit
              </button>
              <button
                type="button"
                className="m3-btn-outlined"
                onClick={handleDisableVault}
                disabled={vaultBusy}
              >
                <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                  lock_open
                </span>
                Disable Encryption
              </button>
            </div>
            <p style={{ fontSize: 12, color: 'var(--md-sys-color-outline)', margin: 0 }}>
              This device auto-unlocks after sign-in via its stored device key (it never
              leaves the browser).
            </p>
          </div>
        )}
      </div>

      {/* Personal Access Tokens (PATs) for Mobile App & Wearable Sync */}
      <div className="m3-card">
        <h3 style={{ margin: '0 0 6px 0', fontSize: 17, fontWeight: 700 }}>
          Personal Access Tokens (API Keys)
        </h3>
        <p
          style={{
            margin: '0 0 14px 0',
            fontSize: 13,
            color: 'var(--md-sys-color-on-surface-variant)',
          }}
        >
          Generate scoped personal access tokens (`paw_pat_...`) for the Android App, wearable
          streams, or external integrations. Grant only the scopes each client needs — tokens can read but
          never exceed your account.
        </p>

        {/* Fine-grained scope picker */}
        <div
          style={{
            margin: '0 0 14px 0',
            padding: 12,
            borderRadius: 12,
            border: '1px solid rgba(255,255,255,0.10)',
            background: 'var(--md-sys-color-surface)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--md-sys-color-on-surface)' }}>
            Token Scopes ({selectedScopes.length === 0 ? 'none selected' : selectedScopes.includes('*') ? 'full access' : selectedScopes.length})
          </div>
          {TOKEN_SCOPE_GROUPS.map((group) => (
            <div key={group.group}>
              <div
                style={{
                  fontSize: 11,
                  fontWeight: 700,
                  textTransform: 'uppercase',
                  letterSpacing: 0.5,
                  color: 'var(--md-sys-color-outline)',
                  margin: '2px 0',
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
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        padding: '6px 12px',
                        borderRadius: 8,
                        border: `1px solid ${checked ? 'var(--md-sys-color-primary)' : 'rgba(255,255,255,0.12)'}`,
                        background: checked ? 'rgba(25, 118, 210, 0.18)' : 'rgba(255,255,255,0.03)',
                        color: checked
                          ? 'var(--md-sys-color-primary)'
                          : 'var(--md-sys-color-on-surface)',
                        fontSize: 12,
                        cursor: 'pointer',
                        userSelect: 'none',
                        transition: 'all 0.15s ease',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => handleToggleScope(scope.id)}
                        style={{ accentColor: 'var(--md-sys-color-primary)', margin: 0 }}
                      />
                      <span style={{ fontWeight: 600 }}>{scope.label}</span>
                      <code style={{ fontSize: 10, opacity: 0.65 }}>({scope.id})</code>
                    </label>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        {createdRawToken && (
          <div
            style={{
              padding: 12,
              borderRadius: 12,
              background: 'rgba(102, 187, 106, 0.14)',
              border: '1px solid rgba(102, 187, 106, 0.4)',
              marginBottom: 14,
              fontSize: 13,
              wordBreak: 'break-all',
            }}
          >
            <strong>Copy your new token now (shown once):</strong>
            <div
              style={{
                marginTop: 6,
                fontFamily: 'monospace',
                padding: '8px 10px',
                background: 'rgba(0,0,0,0.3)',
                borderRadius: 8,
              }}
            >
              {createdRawToken}
            </div>
          </div>
        )}

        {tokenStatus && (
          <div
            style={{
              marginBottom: 10,
              fontSize: 12,
              color: 'var(--md-sys-color-primary)',
            }}
          >
            {tokenStatus}
          </div>
        )}

        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 10,
            marginBottom: 14,
            alignItems: 'center',
          }}
        >
          <input
            type="text"
            value={tokenName}
            onChange={(e) => setTokenName(e.target.value)}
            placeholder="Token label (e.g. Pixel 8 Pro, WatchApp)..."
            style={{
              flex: 2,
              minWidth: 180,
              padding: '9px 14px',
              borderRadius: 10,
              border: '1px solid rgba(255,255,255,0.12)',
              background: 'var(--md-sys-color-surface)',
              color: 'var(--md-sys-color-on-surface)',
              fontSize: 13,
              outline: 'none',
            }}
          />
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ fontSize: 12, color: 'var(--md-sys-color-outline)' }}>
              Expiry:
            </span>
            <select
              value={tokenExpiryPreset}
              onChange={(e) => setTokenExpiryPreset(e.target.value)}
              style={{
                padding: '9px 10px',
                borderRadius: 10,
                border: '1px solid rgba(255,255,255,0.12)',
                background: 'var(--md-sys-color-surface)',
                color: 'var(--md-sys-color-on-surface)',
                fontSize: 13,
                outline: 'none',
              }}
            >
              <option value="7">7 days</option>
              <option value="30">30 days (default)</option>
              <option value="90">90 days</option>
              <option value="365">1 year (365d)</option>
              <option value="custom">Custom days...</option>
              <option value="none">No Expiry</option>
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
                style={{
                  width: 70,
                  padding: '9px 8px',
                  borderRadius: 10,
                  border: '1px solid rgba(255,255,255,0.12)',
                  background: 'var(--md-sys-color-surface)',
                  color: 'var(--md-sys-color-on-surface)',
                  fontSize: 13,
                  outline: 'none',
                }}
              />
            )}
          </div>
          <button
            type="button"
            className="m3-btn-tonal"
            onClick={handleCreateToken}
          >
            <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
              key
            </span>
            Generate Token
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
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '10px 14px',
                    borderRadius: 12,
                    background: 'var(--md-sys-color-surface)',
                    opacity: isExpired ? 0.75 : 1,
                  }}
                >
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontWeight: 600, fontSize: 14 }}>{tok.name}</span>
                      {hasExpiry ? (
                        <span
                          style={{
                            display: 'inline-block',
                            padding: '1px 7px',
                            borderRadius: 999,
                            fontSize: 10,
                            fontWeight: 600,
                            border: '1px solid rgba(255,255,255,0.12)',
                            background: isExpired
                              ? 'rgba(239, 83, 80, 0.16)'
                              : daysLeft !== null && daysLeft <= 7
                                ? 'rgba(251, 140, 0, 0.16)'
                                : 'transparent',
                            color: isExpired
                              ? 'var(--md-sys-color-error)'
                              : daysLeft !== null && daysLeft <= 7
                                ? '#FB8C00'
                                : 'var(--md-sys-color-outline)',
                          }}
                        >
                          {isExpired
                            ? `Expired (${expiryDateStr})`
                            : `Expires in ${daysLeft}d (${expiryDateStr})`}
                        </span>
                      ) : (
                        <span
                          style={{
                            display: 'inline-block',
                            padding: '1px 7px',
                            borderRadius: 999,
                            fontSize: 10,
                            fontWeight: 600,
                            color: 'var(--md-sys-color-outline)',
                            border: '1px solid rgba(255,255,255,0.12)',
                          }}
                        >
                          No expiry
                        </span>
                      )}
                    </div>
                    <div
                      style={{
                        fontSize: 12,
                        color: 'var(--md-sys-color-outline)',
                        fontFamily: 'monospace',
                        marginTop: 2,
                      }}
                    >
                      {tok.token_prefix}...
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
                      {(tok.scopes && tok.scopes.length > 0 ? tok.scopes : ['*']).map((s) => (
                        <span
                          key={s}
                          style={{
                            display: 'inline-block',
                            padding: '1px 7px',
                            borderRadius: 999,
                            border: '1px solid rgba(255,255,255,0.12)',
                            background: s === '*' ? 'rgba(239, 83, 80, 0.14)' : 'transparent',
                            color:
                              s === '*'
                                ? 'var(--md-sys-color-error)'
                                : 'var(--md-sys-color-outline)',
                            fontSize: 10,
                            fontFamily: 'monospace',
                            fontWeight: 600,
                          }}
                        >
                          {s === '*' ? 'FULL ACCESS' : s}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <button
                      type="button"
                      className="m3-icon-btn"
                      onClick={() => handleRefreshToken(tok.id)}
                      disabled={refreshingTokenId === tok.id || deletingTokenId === tok.id}
                      style={{ color: 'var(--md-sys-color-primary)' }}
                      title="Refresh / Rotate Token (Roll secret & extend expiry)"
                    >
                      <span
                        className="material-symbols-rounded"
                        style={{ fontSize: 18 }}
                      >
                        {refreshingTokenId === tok.id ? 'hourglass_top' : 'sync'}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="m3-icon-btn"
                      onClick={() => handleRevokeToken(tok.id)}
                      disabled={deletingTokenId === tok.id || refreshingTokenId === tok.id}
                      style={{ color: 'var(--md-sys-color-error)' }}
                      title="Delete Token"
                    >
                      <span
                        className="material-symbols-rounded"
                        style={{ fontSize: 18 }}
                      >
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

      {/* Backup & Restore */}
      <div className="m3-card">
        <h3 style={{ margin: '0 0 8px 0', fontSize: 17, fontWeight: 700 }}>
          JSON Backup &amp; Restore
        </h3>
        <p
          style={{
            margin: '0 0 14px 0',
            fontSize: 13,
            color: 'var(--md-sys-color-on-surface-variant)',
          }}
        >
          Compatible with the Pawsitive Mobile App backup format.
        </p>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
          <button
            type="button"
            className="m3-btn-filled"
            onClick={handleExportBackup}
          >
            <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
              download
            </span>
            Export Backup (.json)
          </button>
          <label className="m3-btn-outlined" style={{ cursor: 'pointer' }}>
            <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
              upload_file
            </span>
            Import Backup (.json)
            <input
              type="file"
              accept="application/json"
              style={{ display: 'none' }}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) handleImportBackup(file);
              }}
            />
          </label>
          {backupStatus && (
            <p
              style={{
                width: '100%',
                margin: '8px 0 0 0',
                fontSize: 13,
                fontWeight: 600,
                color: backupStatus.startsWith('Error')
                  ? 'var(--md-sys-color-error)'
                  : 'var(--md-sys-color-primary)',
              }}
            >
              {backupStatus}
            </p>
          )}
        </div>
      </div>

      {/* Application Version & Server Compatibility Footer */}
      <div
        style={{
          marginTop: 8,
          marginBottom: 24,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 8,
          padding: '16px 12px',
          borderRadius: 16,
          background: 'rgba(255, 255, 255, 0.02)',
          border: '1px solid rgba(255, 255, 255, 0.05)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span
            style={{
              fontWeight: 700,
              fontSize: 13,
              letterSpacing: '0.02em',
              color: 'var(--md-sys-color-on-surface)',
            }}
          >
            Pawsitive Web v1.2.0
          </span>
          <span
            style={{
              display: 'inline-block',
              width: 4,
              height: 4,
              borderRadius: '50%',
              background: 'var(--md-sys-color-outline)',
              opacity: 0.5,
            }}
          />
          <span
            style={{
              fontSize: 12,
              color: 'var(--md-sys-color-on-surface-variant)',
            }}
          >
            Protocol v1
          </span>
        </div>

        {serverCompat && (
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '4px 10px',
              borderRadius: 999,
              fontSize: 11.5,
              fontWeight: 600,
              background:
                serverCompat.status === 'match'
                  ? 'rgba(102, 187, 106, 0.14)'
                  : serverCompat.status === 'compatible'
                    ? 'rgba(251, 140, 0, 0.14)'
                    : serverCompat.status === 'incompatible'
                      ? 'rgba(239, 83, 80, 0.16)'
                      : 'rgba(255, 255, 255, 0.06)',
              color:
                serverCompat.status === 'match'
                  ? '#66bb6a'
                  : serverCompat.status === 'compatible'
                    ? '#fb8c00'
                    : serverCompat.status === 'incompatible'
                      ? 'var(--md-sys-color-error)'
                      : 'var(--md-sys-color-outline)',
              border: `1px solid ${
                serverCompat.status === 'match'
                  ? 'rgba(102, 187, 106, 0.3)'
                  : serverCompat.status === 'compatible'
                    ? 'rgba(251, 140, 0, 0.3)'
                    : serverCompat.status === 'incompatible'
                      ? 'rgba(239, 83, 80, 0.3)'
                      : 'rgba(255, 255, 255, 0.1)'
              }`,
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
                        : 'Mismatched'
                  })`
                : 'Server Unreachable (Offline Mode)'}
            </span>
            <button
              type="button"
              onClick={checkCompat}
              disabled={isCheckingCompat}
              style={{
                background: 'transparent',
                border: 'none',
                color: 'inherit',
                cursor: 'pointer',
                padding: 0,
                display: 'inline-flex',
                alignItems: 'center',
                marginLeft: 4,
              }}
              title="Refresh compatibility status"
            >
              <span
                className="material-symbols-rounded"
                style={{
                  fontSize: 13,
                }}
              >
                refresh
              </span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
