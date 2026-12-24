import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { getLocalizedCategoryName } from '../utils/categoryI18n';
import {
  ApiTokenInfo,
  AuthSessionInfo,
  GoalPeriod,
  MoodPalette,
  OAuthProviderInfo,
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

const SETTINGS_TABS: { id: SettingsSubTab; labelKey: string; icon: string }[] = [
  { id: 'general', labelKey: 'set.tabs.general', icon: 'tune' },
  { id: 'tracking', labelKey: 'set.tabs.tracking', icon: 'sell' },
  { id: 'wearables', labelKey: 'set.tabs.wearables', icon: 'watch' },
  { id: 'security', labelKey: 'set.tabs.security', icon: 'shield_lock' },
  { id: 'data', labelKey: 'set.tabs.data', icon: 'database' },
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
  onSessionTerminated?: () => Promise<void>;
  onDeduplicate?: () => Promise<{ tagsRemoved: number; categoriesRemoved: number; entriesCleaned: number }>;
}

const WEEKDAY_CHIPS: { isoDay: number; labelKey: string; fullKey: string }[] = [
  { isoDay: 1, labelKey: 'set.weekdays.monShort', fullKey: 'set.weekdays.monFull' },
  { isoDay: 2, labelKey: 'set.weekdays.tueShort', fullKey: 'set.weekdays.tueFull' },
  { isoDay: 3, labelKey: 'set.weekdays.wedShort', fullKey: 'set.weekdays.wedFull' },
  { isoDay: 4, labelKey: 'set.weekdays.thuShort', fullKey: 'set.weekdays.thuFull' },
  { isoDay: 5, labelKey: 'set.weekdays.friShort', fullKey: 'set.weekdays.friFull' },
  { isoDay: 6, labelKey: 'set.weekdays.satShort', fullKey: 'set.weekdays.satFull' },
  { isoDay: 7, labelKey: 'set.weekdays.sunShort', fullKey: 'set.weekdays.sunFull' },
];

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
  onSessionTerminated,
  onDeduplicate,
}) => {
  const { t, i18n } = useTranslation();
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
  const [newCatGoalValue, setNewCatGoalValue] = useState('');
  const [newCatGoalPeriod, setNewCatGoalPeriod] = useState<GoalPeriod | ''>('');
  const [editingCatId, setEditingCatId] = useState<string | null>(null);
  const [editingUnit, setEditingUnit] = useState<string>('');
  const [editingName, setEditingName] = useState<string>('');
  const [editingGoalValue, setEditingGoalValue] = useState<string>('');
  const [editingGoalPeriod, setEditingGoalPeriod] = useState<GoalPeriod | ''>('');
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
  const [newReminderMessage, setNewReminderMessage] = useState(() => t('set.reminders.defaultMessage'));
  const [newReminderDays, setNewReminderDays] = useState<number[]>([1, 2, 3, 4, 5, 6, 7]);
  const [newReminderSkipIfLogged, setNewReminderSkipIfLogged] = useState<boolean>(false);
  const [editingReminderId, setEditingReminderId] = useState<string | null>(null);
  const [editingReminderText, setEditingReminderText] = useState('');
  const [isAddingReminder, setIsAddingReminder] = useState(false);

  // Account Sessions, Providers & Deletion (Sprint 2 API)
  const [sessions, setSessions] = useState<AuthSessionInfo[]>([]);
  const [providers, setProviders] = useState<OAuthProviderInfo[]>([]);
  const [accountSecurityNotice, setAccountSecurityNotice] = useState<string | null>(null);
  const [accountSecurityBusy, setAccountSecurityBusy] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [showDeleteAccount, setShowDeleteAccount] = useState(false);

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
  const [backupStatus, setBackupStatus] = useState<{ text: string; isError: boolean } | null>(null);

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
    AuthService.listSessions().then(setSessions).catch(() => {});
    AuthService.listProviders().then(setProviders).catch(() => {});
  }, []);

  const autoLockMinutes = Number(settings.extra_prefs?.vault_auto_lock_minutes ?? 0);

  const handleUpdateAutoLock = async (minutes: number) => {
    const nextPrefs = { ...settings.extra_prefs, vault_auto_lock_minutes: minutes };
    await onUpdateSettings({ extra_prefs: nextPrefs });
  };

  const handleUnlockWithRecoveryKitFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setVaultError(null);
    setVaultNotice(null);
    if (!vaultPass.trim()) {
      setVaultError(t('set.e2ee.errRecoveryPassphraseFirst'));
      return;
    }
    setVaultBusy(true);
    try {
      const jsonText = await file.text();
      const ok = await E2eeService.unlockWithRecoveryKit(jsonText, vaultPass);
      if (!ok) {
        setVaultError(t('set.e2ee.errInvalidRecoveryKit'));
      } else {
        setVaultPass('');
        setVaultNotice(t('set.e2ee.noticeUnlockedViaKit'));
        await onSyncNow(true);
      }
    } catch (err) {
      setVaultError(err instanceof Error ? err.message : t('set.e2ee.errRecoveryKitFailed'));
    } finally {
      setVaultBusy(false);
    }
  };

  const handleRevokeAllSessions = async () => {
    if (!window.confirm(t('set.account.confirmRevokeAll'))) {
      return;
    }
    setAccountSecurityBusy(true);
    setAccountSecurityNotice(null);
    try {
      await AuthService.revokeAllSessions();
      if (onSessionTerminated) {
        await onSessionTerminated();
      } else {
        onLogout();
      }
    } catch (err) {
      setAccountSecurityNotice(err instanceof Error ? err.message : t('set.account.errRevokeFailed'));
    } finally {
      setAccountSecurityBusy(false);
    }
  };

  const handleUnlinkProvider = async (providerName: string) => {
    if (!window.confirm(t('set.account.confirmUnlink', { provider: providerName }))) return;
    setAccountSecurityBusy(true);
    setAccountSecurityNotice(null);
    try {
      await AuthService.unlinkProvider(providerName);
      const refreshed = await AuthService.listProviders();
      setProviders(refreshed);
      setAccountSecurityNotice(t('set.account.noticeUnlinked', { provider: providerName }));
    } catch (err) {
      setAccountSecurityNotice(err instanceof Error ? err.message : t('set.account.errUnlinkFailed'));
    } finally {
      setAccountSecurityBusy(false);
    }
  };

  const handleDeleteAccount = async () => {
    if (deleteConfirmText.trim() !== 'DELETE') return;
    setAccountSecurityBusy(true);
    setAccountSecurityNotice(null);
    try {
      await AuthService.deleteAccount();
      if (onSessionTerminated) {
        await onSessionTerminated();
      } else {
        onLogout();
      }
    } catch (err) {
      setAccountSecurityNotice(err instanceof Error ? err.message : t('set.account.errDeleteFailed'));
      setAccountSecurityBusy(false);
    }
  };

  const allPalettes = [...DEFAULT_PALETTES, ...customPalettes];
  const activeReminders = reminders.filter((r) => !r.is_deleted);

  const handleRequestNotifPermission = async () => {
    const perm = await NotificationServiceInstance.requestPermission();
    setNotifPermission(perm);
    if (perm === 'granted') {
      NotificationServiceInstance.sendNotification(t('set.reminders.notifEnabledTitle'), {
        body: t('set.reminders.notifEnabledBody'),
      });
    }
  };

  const handleTestNotification = () => {
    NotificationServiceInstance.sendNotification(t('set.reminders.testNotifTitle'), {
      body: t('set.reminders.testNotifBody'),
    });
  };

  const handleCreateReminder = async () => {
    const now = Date.now();
    const newRem: Reminder = {
      id: crypto.randomUUID(),
      title: t('set.reminders.defaultTitle'),
      body: newReminderMessage.trim() || t('set.reminders.defaultMessage'),
      time: newReminderTime || '20:00',
      days: newReminderDays.length > 0 ? [...newReminderDays].sort((a, b) => a - b) : [1, 2, 3, 4, 5, 6, 7],
      skip_if_logged: newReminderSkipIfLogged,
      is_enabled: true,
      created_at: now,
      updated_at: now,
      is_synced: false,
      is_deleted: false,
    };
    await onSaveReminder(newRem);
    setNewReminderDays([1, 2, 3, 4, 5, 6, 7]);
    setNewReminderSkipIfLogged(false);
    setIsAddingReminder(false);

    if (NotificationServiceInstance.getPermission() === 'default') {
      await handleRequestNotifPermission();
    }
  };

  const handleStartEditCat = (cat: TagCategory) => {
    setEditingCatId(cat.id);
    setEditingName(cat.name);
    setEditingUnit(cat.unit || '');
    setEditingGoalValue(
      typeof cat.goal_value === 'number' && cat.goal_value > 0 ? String(cat.goal_value) : '',
    );
    setEditingGoalPeriod(cat.goal_period ?? '');
  };

  const handleSaveCatEdit = async (cat: TagCategory) => {
    const isHabit = cat.type === 'counter' || cat.type === 'duration';
    const parsedGoal = Number(editingGoalValue);
    const hasValidGoal = isHabit && Number.isFinite(parsedGoal) && parsedGoal > 0;
    await onSaveCategory({
      ...cat,
      name: editingName.trim() || cat.name,
      unit: cat.type === 'counter' ? (editingUnit.trim() || null) : null,
      goal_value: hasValidGoal ? parsedGoal : null,
      goal_period: hasValidGoal ? (editingGoalPeriod || 'daily') : null,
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
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setVaultNotice(
      t('set.e2ee.noticeRecoveryKitDownloaded', { prefix: noticePrefix, fileName }),
    );
  };

  const handleEnableVault = async () => {
    setVaultError(null);
    setVaultNotice(null);
    if (!vaultPass.trim()) {
      setVaultError(t('set.e2ee.errPassphraseEmpty'));
      return;
    }
    if (vaultPass.length < 8) {
      setVaultError(t('set.e2ee.errPassphraseMinLength'));
      return;
    }
    if (vaultPass !== vaultConfirm) {
      setVaultError(t('set.e2ee.errPassphraseMismatch'));
      return;
    }
    setVaultBusy(true);
    try {
      await SyncService.enableJournalEncryption(vaultPass);
      await downloadRecoveryKit(t('set.e2ee.noticeEncryptedAndSynced'));
      setVaultPass('');
      setVaultConfirm('');
    } catch (err) {
      setVaultError(err instanceof Error ? err.message : t('set.e2ee.errEnableFailed'));
    } finally {
      setVaultBusy(false);
    }
  };

  const handleUnlockVault = async () => {
    setVaultError(null);
    setVaultNotice(null);
    if (!vaultPass.trim()) {
      setVaultError(t('set.e2ee.errEnterPassphrase'));
      return;
    }
    setVaultBusy(true);
    try {
      const ok = await E2eeService.unlockWithPassphrase(vaultPass);
      if (!ok) {
        setVaultError(t('set.e2ee.errWrongPassphrase'));
      } else {
        setVaultPass('');
        setVaultNotice(t('set.e2ee.noticeUnlocked'));
        await onSyncNow(true);
      }
    } catch (err) {
      setVaultError(err instanceof Error ? err.message : t('set.e2ee.errUnlockFailed'));
    } finally {
      setVaultBusy(false);
    }
  };

  const handleDisableVault = async () => {
    if (vaultStatus !== 'unlocked') {
      setVaultError(t('set.e2ee.errUnlockBeforeDisable'));
      return;
    }
    if (!window.confirm(t('set.e2ee.confirmDisable'))) {
      return;
    }
    setVaultError(null);
    setVaultNotice(null);
    setVaultBusy(true);
    try {
      await SyncService.disableJournalEncryption();
      setVaultNotice(t('set.e2ee.noticeDisabled'));
    } catch (err) {
      setVaultError(err instanceof Error ? err.message : t('set.e2ee.errDisableFailed'));
    } finally {
      setVaultBusy(false);
    }
  };

  const TOKEN_SCOPE_GROUPS: {
    group: string;
    scopes: { id: string; label: string; desc: string }[];
  }[] = [
    {
      group: t('set.tokens.groupWearable'),
      scopes: [
        {
          id: 'telemetry:write',
          label: t('set.tokens.scopeTelemetryWriteLabel'),
          desc: t('set.tokens.scopeTelemetryWriteDesc'),
        },
        {
          id: 'telemetry:read',
          label: t('set.tokens.scopeTelemetryReadLabel'),
          desc: t('set.tokens.scopeTelemetryReadDesc'),
        },
        {
          id: 'telemetry:all',
          label: t('set.tokens.scopeTelemetryAllLabel'),
          desc: t('set.tokens.scopeTelemetryAllDesc'),
        },
      ],
    },
    {
      group: t('set.tokens.groupDiary'),
      scopes: [
        {
          id: 'diary:read',
          label: t('set.tokens.scopeDiaryReadLabel'),
          desc: t('set.tokens.scopeDiaryReadDesc'),
        },
        {
          id: 'diary:sync',
          label: t('set.tokens.scopeDiarySyncLabel'),
          desc: t('set.tokens.scopeDiarySyncDesc'),
        },
      ],
    },
    {
      group: t('set.tokens.groupBackup'),
      scopes: [
        {
          id: 'backup:export',
          label: t('set.tokens.scopeBackupExportLabel'),
          desc: t('set.tokens.scopeBackupExportDesc'),
        },
        {
          id: '*',
          label: t('set.tokens.scopeFullLabel'),
          desc: t('set.tokens.scopeFullDesc'),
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
    const isHabit = newCatType === 'counter' || newCatType === 'duration';
    const parsedGoal = Number(newCatGoalValue);
    const hasValidGoal = isHabit && Number.isFinite(parsedGoal) && parsedGoal > 0;
    const cat: TagCategory = {
      id: crypto.randomUUID(),
      name: newCatName.trim(),
      description: '',
      type: newCatType,
      unit: newCatType === 'counter' ? (newCatUnit.trim() || null) : null,
      goal_value: hasValidGoal ? parsedGoal : null,
      goal_period: hasValidGoal ? (newCatGoalPeriod || 'daily') : null,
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
    setNewCatGoalValue('');
    setNewCatGoalPeriod('');
    setShowCategoryCreator(false);
  };

  const handleCreateToken = async () => {
    if (!tokenName.trim()) return;
    if (selectedScopes.length === 0) {
      setTokenStatus(t('set.tokens.errSelectScope'));
      return;
    }
    try {
      setTokenStatus(t('set.tokens.statusCreating'));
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
      setTokenStatus(err instanceof Error ? err.message : t('set.tokens.errCreateFailed'));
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
      setTokenStatus(t('set.tokens.statusDeleting'));
      await AuthService.revokeApiToken(id);
      const updated = await AuthService.listApiTokens();
      setTokens(updated);
      setTokenStatus(t('set.tokens.statusDeleted'));
      setTimeout(() => setTokenStatus(null), 3000);
    } catch (err) {
      setTokenStatus(err instanceof Error ? err.message : t('set.tokens.errDeleteFailed'));
    } finally {
      setDeletingTokenId(null);
    }
  };

  const handleRefreshToken = async (id: string) => {
    try {
      setRefreshingTokenId(id);
      setTokenStatus(t('set.tokens.statusRotating'));
      const refreshed = await AuthService.refreshApiToken(id);
      setCreatedRawToken(refreshed.raw_token || null);
      setCopiedToken(false);
      const updated = await AuthService.listApiTokens();
      setTokens(updated);
      setTokenStatus(t('set.tokens.statusRotated'));
    } catch (err) {
      setTokenStatus(err instanceof Error ? err.message : t('set.tokens.errRotateFailed'));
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
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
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
      if (res.tagsRemoved > 0) parts.push(t('set.tracking.dedupTags', { count: res.tagsRemoved }));
      if (res.categoriesRemoved > 0) parts.push(t('set.tracking.dedupCategories', { count: res.categoriesRemoved }));
      if (res.entriesCleaned > 0) parts.push(t('set.tracking.dedupEntries', { count: res.entriesCleaned }));
      const msg =
        parts.length > 0
          ? t('set.tracking.dedupComplete', { details: parts.join(', ') })
          : t('set.tracking.dedupUnique');
      setDedupStatus(msg);
      setTimeout(() => setDedupStatus(null), 5000);
    } catch (err) {
      setDedupStatus(t('set.tracking.dedupFailed', { error: err instanceof Error ? err.message : String(err) }));
      setTimeout(() => setDedupStatus(null), 5000);
    } finally {
      setIsDeduplicating(false);
    }
  };

  const handleImportBackup = async (file: File) => {
    try {
      setBackupStatus({ text: t('set.data.importing'), isError: false });
      const text = await file.text();
      const res = await SyncService.importBackupJson(text);
      // importBackupJson already runs deduplicateData() + syncAll(true); just refresh UI state
      await onSyncNow(false);
      const parts: string[] = [];
      if (res.entriesImported > 0) parts.push(t('set.data.importedEntries', { count: res.entriesImported }));
      if (res.tagsDeduplicated && res.tagsDeduplicated > 0) parts.push(t('set.data.importedTags', { count: res.tagsDeduplicated }));
      if (res.categoriesDeduplicated && res.categoriesDeduplicated > 0) parts.push(t('set.data.importedCategories', { count: res.categoriesDeduplicated }));
      setBackupStatus({
        text: parts.length > 0 ? t('set.data.importedDetails', { details: parts.join(', ') }) : t('set.data.importedSuccess'),
        isError: false,
      });
      setTimeout(() => setBackupStatus(null), 5000);
    } catch (err) {
      setBackupStatus({
        text: t('set.data.importError', { error: err instanceof Error ? err.message : t('set.data.invalidBackupJson') }),
        isError: true,
      });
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
                  {user.username || t('set.header.defaultUser')}
                </h2>
                <span style={{ fontSize: 12, color: 'var(--md-sys-color-on-surface-variant)' }}>
                  {user.email || user.id}
                </span>
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--md-sys-color-outline)', marginTop: 2 }}>
                {t('set.header.lastSynced', {
                  date: lastSyncTs > 0 ? new Date(lastSyncTs).toLocaleString(i18n.language) : t('set.header.never'),
                })}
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
              {t('set.header.syncNow')}
            </button>
            <button
              type="button"
              className="m3-btn-outlined"
              onClick={() => void onSyncNow(true)}
            >
              <span className="material-symbols-rounded" style={{ fontSize: 17 }}>
                cloud_download
              </span>
              {t('set.header.fullPull')}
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
              {t('set.header.signOut')}
            </button>
          </div>
        </div>
      </div>

      {/* Sub-tab Navigation Bar */}
      <div className="subtab-bar-wrap">
        <div className="subtab-scroll">
          <div className="segmented-group" role="tablist" aria-label={t('set.tabs.ariaLabel')}>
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
                {t(tab.labelKey)}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* TAB 1: GENERAL (Language, Theme, Palettes, Daily Reminders) */}
      {activeSubTab === 'general' && (
        <>
          <div className="m3-card">
            <div className="m3-section-header">
              <div>
                <h3 className="m3-section-title">
                  <span className="material-symbols-rounded" style={{ color: 'var(--md-sys-color-primary)', fontSize: 20 }}>
                    language
                  </span>
                  {t('settings.language')}
                </h3>
                <p className="m3-section-subtitle">
                  {t('settings.languageDescription')}
                </p>
              </div>

              <div className="segmented-group">
                {(
                  [
                    { id: 'system', label: t('settings.languageSystem') },
                    { id: 'en', label: t('settings.languageEn') },
                    { id: 'fr', label: t('settings.languageFr') },
                  ] as const
                ).map((opt) => {
                  const stored = localStorage.getItem('pawsitive_locale');
                  const isActive = opt.id === 'system' ? !stored : stored === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      className={`segmented-btn ${isActive ? 'active' : ''}`}
                      onClick={() => {
                        if (opt.id === 'system') {
                          localStorage.removeItem('pawsitive_locale');
                          const browserLang = navigator.language?.split('-')[0];
                          void i18n.changeLanguage(browserLang === 'fr' ? 'fr' : 'en');
                        } else {
                          void i18n.changeLanguage(opt.id);
                        }
                      }}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="m3-card">
            <div className="m3-section-header">
              <div>
                <h3 className="m3-section-title">
                  <span className="material-symbols-rounded" style={{ color: 'var(--md-sys-color-primary)', fontSize: 20 }}>
                    palette
                  </span>
                  {t('set.theme.title')}
                </h3>
                <p className="m3-section-subtitle">
                  {t('set.theme.subtitle')}
                </p>
              </div>

              <div className="segmented-group">
                {(
                  [
                    { id: 'system', label: t('set.theme.system'), amoled: false },
                    { id: 'light', label: t('set.theme.light'), amoled: false },
                    { id: 'dark', label: t('set.theme.dark'), amoled: false },
                    { id: 'amoled', label: t('set.theme.amoled'), amoled: true },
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
                          title={t('set.theme.deletePalette')}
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
                  {t('set.theme.newCustomPalette')}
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
                    placeholder={t('set.theme.paletteNamePlaceholder')}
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
                        title={t('set.theme.scoreColorTitle', { score: i + 1 })}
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
                      {t('set.theme.savePalette')}
                    </button>
                    <button
                      type="button"
                      className="m3-btn-outlined"
                      onClick={() => setShowPaletteCreator(false)}
                    >
                      {t('set.theme.cancel')}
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
                  {t('set.reminders.title')}
                </h3>
                <p className="m3-section-subtitle">
                  {t('set.reminders.subtitle')}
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
                      {t('set.reminders.active')}
                    </span>
                    <button
                      type="button"
                      className="m3-btn-outlined"
                      onClick={handleTestNotification}
                    >
                      {t('set.reminders.test')}
                    </button>
                  </>
                ) : notifPermission === 'denied' ? (
                  <span
                    className="m3-status-pill"
                    style={{ background: 'rgba(239, 83, 80, 0.15)', color: 'var(--md-sys-color-error)', cursor: 'help' }}
                    title={t('set.reminders.blockedTitle')}
                  >
                    <span className="material-symbols-rounded" style={{ fontSize: 15 }}>
                      notifications_off
                    </span>
                    {t('set.reminders.blocked')}
                  </span>
                ) : notifPermission === 'unsupported' ? (
                  <span
                    className="m3-status-pill"
                    style={{ background: 'var(--md-sys-color-surface-container)', color: 'var(--md-sys-color-outline)' }}
                  >
                    {t('set.reminders.notSupported')}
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
                    {t('set.reminders.enableNotifications')}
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
                  {t('set.reminders.empty')}
                </div>
              ) : (
                activeReminders.map((rem) => {
                  const remDays = rem.days && rem.days.length > 0 ? rem.days : [1, 2, 3, 4, 5, 6, 7];
                  const isEditingMsg = editingReminderId === rem.id;
                  return (
                    <div
                      key={rem.id}
                      className="m3-surface-inset"
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 10,
                        padding: '10px 14px',
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          flexWrap: 'wrap',
                          gap: 12,
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flex: 1, minWidth: 200 }}>
                          <input
                            type="time"
                            aria-label={t('set.reminders.timeAria', { name: rem.body || rem.title })}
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
                          {isEditingMsg ? (
                            <div style={{ display: 'flex', gap: 6, flex: 1, alignItems: 'center' }}>
                              <input
                                type="text"
                                value={editingReminderText}
                                onChange={(e) => setEditingReminderText(e.target.value)}
                                aria-label={t('set.reminders.editMessageAria')}
                                className="m3-input"
                                style={{ flex: 1, padding: '5px 10px', fontSize: 13 }}
                              />
                              <button
                                type="button"
                                className="m3-btn-filled"
                                style={{ padding: '5px 10px', fontSize: 12 }}
                                onClick={() => {
                                  void onSaveReminder({
                                    ...rem,
                                    body: editingReminderText.trim() || rem.body,
                                    updated_at: Date.now(),
                                    is_synced: false,
                                  });
                                  setEditingReminderId(null);
                                }}
                              >
                                {t('set.reminders.save')}
                              </button>
                              <button
                                type="button"
                                className="m3-btn-outlined"
                                style={{ padding: '5px 10px', fontSize: 12 }}
                                onClick={() => setEditingReminderId(null)}
                              >
                                {t('set.reminders.cancel')}
                              </button>
                            </div>
                          ) : (
                            <div>
                              <div style={{ fontSize: 14, fontWeight: 600 }}>{rem.body || rem.title}</div>
                              <div style={{ fontSize: 11.5, color: 'var(--md-sys-color-outline)' }}>
                                {remDays.length === 7
                                  ? t('set.reminders.everyDayAt', { time: rem.time })
                                  : t('set.reminders.daysPerWeek', { count: remDays.length, time: rem.time })}
                              </div>
                            </div>
                          )}
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          {!isEditingMsg && (
                            <button
                              type="button"
                              className="m3-icon-btn"
                              onClick={() => {
                                setEditingReminderId(rem.id);
                                setEditingReminderText(rem.body || rem.title || '');
                              }}
                              title={t('set.reminders.editMessageTitle')}
                              aria-label={t('set.reminders.editMessageAria')}
                            >
                              <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                                edit
                              </span>
                            </button>
                          )}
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
                            {rem.is_enabled ? t('set.reminders.enabled') : t('set.reminders.disabled')}
                          </button>
                          <button
                            type="button"
                            className="m3-icon-btn"
                            onClick={() => void onDeleteReminder(rem.id)}
                            style={{ color: 'var(--md-sys-color-error)' }}
                            title={t('set.reminders.deleteTitle')}
                            aria-label={t('set.reminders.deleteAria')}
                          >
                            <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                              delete
                            </span>
                          </button>
                        </div>
                      </div>

                      {/* Day-of-week selector (1=Mon..7=Sun) + Smart Skip Toggle */}
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          flexWrap: 'wrap',
                          gap: 8,
                        }}
                      >
                        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }} role="group" aria-label={t('set.reminders.daysOfWeekAria')}>
                          {WEEKDAY_CHIPS.map((d) => {
                            const active = remDays.includes(d.isoDay);
                            return (
                              <button
                                key={d.isoDay}
                                type="button"
                                aria-label={t(d.fullKey)}
                                aria-pressed={active}
                                className={`tag-chip ${active ? 'selected' : ''}`}
                                style={{ padding: '2px 8px', fontSize: 11, minWidth: 28, justifyContent: 'center' }}
                                onClick={() => {
                                  const nextDays = active
                                    ? remDays.filter((x) => x !== d.isoDay)
                                    : [...remDays, d.isoDay].sort((a, b) => a - b);
                                  if (nextDays.length === 0) return;
                                  void onSaveReminder({
                                    ...rem,
                                    days: nextDays,
                                    updated_at: Date.now(),
                                    is_synced: false,
                                  });
                                }}
                              >
                                {t(d.labelKey)}
                              </button>
                            );
                          })}
                        </div>
                        <button
                          type="button"
                          aria-pressed={Boolean(rem.skip_if_logged)}
                          className={`tag-chip ${rem.skip_if_logged ? 'selected' : ''}`}
                          style={{ padding: '2px 9px', fontSize: 11 }}
                          title={t('set.reminders.skipTooltip')}
                          onClick={() =>
                            void onSaveReminder({
                              ...rem,
                              skip_if_logged: !rem.skip_if_logged,
                              updated_at: Date.now(),
                              is_synced: false,
                            })
                          }
                        >
                          <span className="material-symbols-rounded" style={{ fontSize: 13 }}>
                            {rem.skip_if_logged ? 'check_circle' : 'event_busy'}
                          </span>
                          {t('set.reminders.skipIfLogged')}
                        </button>
                      </div>
                    </div>
                  );
                })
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
                    aria-label={t('set.reminders.newTimeAria')}
                    value={newReminderTime}
                    onChange={(e) => setNewReminderTime(e.target.value)}
                    className="m3-input"
                    style={{ width: 130, fontWeight: 700 }}
                  />
                  <input
                    type="text"
                    aria-label={t('set.reminders.newMessageAria')}
                    value={newReminderMessage}
                    onChange={(e) => setNewReminderMessage(e.target.value)}
                    placeholder={t('set.reminders.messagePlaceholder')}
                    className="m3-input"
                    style={{ flex: 1, minWidth: 200 }}
                  />
                </div>
                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' }}>
                  <span style={{ fontSize: 11.5, color: 'var(--md-sys-color-outline)', marginRight: 4 }}>{t('set.reminders.daysLabel')}</span>
                  {WEEKDAY_CHIPS.map((d) => {
                    const active = newReminderDays.includes(d.isoDay);
                    return (
                      <button
                        key={d.isoDay}
                        type="button"
                        aria-label={t(d.fullKey)}
                        aria-pressed={active}
                        className={`tag-chip ${active ? 'selected' : ''}`}
                        style={{ padding: '2px 8px', fontSize: 11, minWidth: 28, justifyContent: 'center' }}
                        onClick={() =>
                          setNewReminderDays((prev) => {
                            const next = prev.includes(d.isoDay)
                              ? prev.filter((x) => x !== d.isoDay)
                              : [...prev, d.isoDay].sort((a, b) => a - b);
                            return next.length > 0 ? next : prev;
                          })
                        }
                      >
                        {t(d.labelKey)}
                      </button>
                    );
                  })}
                </div>
                <label
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 8,
                    fontSize: 12.5,
                    color: 'var(--md-sys-color-on-surface-variant)',
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={newReminderSkipIfLogged}
                    onChange={(e) => setNewReminderSkipIfLogged(e.target.checked)}
                  />
                  {t('set.reminders.skipCheckboxLabel')}
                </label>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                  <button
                    type="button"
                    className="m3-btn-outlined"
                    onClick={() => setIsAddingReminder(false)}
                  >
                    {t('set.reminders.cancel')}
                  </button>
                  <button
                    type="button"
                    className="m3-btn-filled"
                    onClick={() => void handleCreateReminder()}
                  >
                    {t('set.reminders.saveReminder')}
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
                  {t('set.reminders.addReminder')}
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
                {t('set.tracking.title')}
              </h3>
              <p className="m3-section-subtitle">
                {t('set.tracking.subtitle')}
              </p>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="m3-btn-outlined"
                onClick={() => void handleRunDeduplication()}
                disabled={isDeduplicating}
                title={t('set.tracking.autoDeduplicateTitle')}
              >
                <span className="material-symbols-rounded" style={{ fontSize: 17 }}>
                  auto_fix_high
                </span>
                {isDeduplicating ? t('set.tracking.autoDeduplicating') : t('set.tracking.autoDeduplicate')}
              </button>
              <button
                type="button"
                className="m3-btn-filled"
                onClick={() => setShowCategoryCreator((v) => !v)}
              >
                <span className="material-symbols-rounded" style={{ fontSize: 17 }}>
                  {showCategoryCreator ? 'close' : 'add'}
                </span>
                {showCategoryCreator ? t('set.tracking.close') : t('set.tracking.addCategory')}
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
                placeholder={t('set.tracking.newCategoryPlaceholder')}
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
                <option value="tag">{t('set.tracking.typeTagGroup')}</option>
                <option value="counter">{t('set.tracking.typeCounter')}</option>
                <option value="duration">{t('set.tracking.typeDuration')}</option>
              </select>
              {newCatType === 'counter' && (
                <input
                  type="text"
                  value={newCatUnit}
                  onChange={(e) => setNewCatUnit(e.target.value)}
                  placeholder={t('set.tracking.unitPlaceholder')}
                  className="m3-input"
                  style={{ width: 160 }}
                />
              )}
              {(newCatType === 'counter' || newCatType === 'duration') && (
                <>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    value={newCatGoalValue}
                    onChange={(e) => setNewCatGoalValue(e.target.value)}
                    placeholder={
                      newCatType === 'duration' ? t('set.tracking.goalMinsPlaceholder') : t('set.tracking.goalTargetPlaceholder')
                    }
                    aria-label={t('set.tracking.goalTargetAria')}
                    className="m3-input"
                    style={{ width: 140 }}
                  />
                  <select
                    value={newCatGoalPeriod}
                    onChange={(e) => setNewCatGoalPeriod(e.target.value as GoalPeriod | '')}
                    aria-label={t('set.tracking.goalPeriodAria')}
                    className="m3-select"
                    style={{ width: 130 }}
                  >
                    <option value="">{t('set.tracking.noGoal')}</option>
                    <option value="daily">{t('set.tracking.perDay')}</option>
                    <option value="weekly">{t('set.tracking.perWeek')}</option>
                  </select>
                </>
              )}
              <button
                type="button"
                className="m3-btn-tonal"
                onClick={() => void handleAddCategory()}
                disabled={!newCatName.trim()}
              >
                {t('set.tracking.create')}
              </button>
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {categories.length === 0 ? (
              <div
                className="m3-surface-inset"
                style={{ fontSize: 13, color: 'var(--md-sys-color-outline)', textAlign: 'center' }}
              >
                {t('set.tracking.empty')}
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
                            <span style={{ fontWeight: 700, fontSize: 14.5 }}>{getLocalizedCategoryName(cat.name, t)}</span>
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
                                ? t('set.tracking.counterBadge')
                                : cat.type === 'duration'
                                  ? t('set.tracking.durationBadge')
                                  : t('set.tracking.tagCount', { count: distinctCatTags.length })}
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
                                {t('set.tracking.unitBadge', { unit: cat.unit })}
                              </span>
                            )}
                            {(cat.type === 'counter' || cat.type === 'duration') &&
                              typeof cat.goal_value === 'number' &&
                              cat.goal_value > 0 && (
                                <span
                                  style={{
                                    padding: '2px 7px',
                                    borderRadius: 6,
                                    background: 'rgba(102, 187, 106, 0.16)',
                                    color: '#81c784',
                                    fontSize: 11,
                                    fontWeight: 700,
                                  }}
                                >
                                  {t('set.tracking.goalBadge', {
                                    value: cat.goal_value,
                                    unit:
                                      cat.type === 'duration'
                                        ? 'm'
                                        : cat.unit
                                          ? ` ${cat.unit}`
                                          : '',
                                    period:
                                      cat.goal_period === 'weekly'
                                        ? t('set.tracking.periodWeek')
                                        : t('set.tracking.periodDay'),
                                  })}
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
                          title={t('set.tracking.moveUp')}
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
                          title={t('set.tracking.moveDown')}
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
                          title={t('set.tracking.editCategory')}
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
                            title={t('set.tracking.addTag')}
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
                            title={t('set.tracking.deleteCategory')}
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
                          placeholder={t('set.tracking.categoryNamePlaceholder')}
                          className="m3-input"
                          style={{ flex: 1, minWidth: 150 }}
                        />
                        {cat.type === 'counter' && (
                          <input
                            type="text"
                            value={editingUnit}
                            onChange={(e) => setEditingUnit(e.target.value)}
                            placeholder={t('set.tracking.unitPlaceholder')}
                            className="m3-input"
                            style={{ width: 170 }}
                          />
                        )}
                        {(cat.type === 'counter' || cat.type === 'duration') && (
                          <>
                            <input
                              type="number"
                              min="0"
                              step="any"
                              value={editingGoalValue}
                              onChange={(e) => setEditingGoalValue(e.target.value)}
                              placeholder={
                                cat.type === 'duration' ? t('set.tracking.goalMinsPlaceholder') : t('set.tracking.editGoalTargetPlaceholder')
                              }
                              aria-label={t('set.tracking.editGoalTargetAria')}
                              className="m3-input"
                              style={{ width: 130 }}
                            />
                            <select
                              value={editingGoalPeriod}
                              onChange={(e) =>
                                setEditingGoalPeriod(e.target.value as GoalPeriod | '')
                              }
                              aria-label={t('set.tracking.editGoalPeriodAria')}
                              className="m3-select"
                              style={{ width: 120 }}
                            >
                              <option value="">{t('set.tracking.noGoal')}</option>
                              <option value="daily">{t('set.tracking.perDay')}</option>
                              <option value="weekly">{t('set.tracking.perWeek')}</option>
                            </select>
                          </>
                        )}
                        <button
                          type="button"
                          className="m3-btn-filled"
                          onClick={() => void handleSaveCatEdit(cat)}
                          style={{ padding: '7px 14px', fontSize: 12.5 }}
                        >
                          {t('set.tracking.save')}
                        </button>
                        <button
                          type="button"
                          className="m3-btn-outlined"
                          onClick={() => setEditingCatId(null)}
                          style={{ padding: '7px 12px', fontSize: 12.5 }}
                        >
                          {t('set.tracking.cancel')}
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
                          placeholder={t('set.tracking.addTagPlaceholder', { category: getLocalizedCategoryName(cat.name, t) })}
                          className="m3-input"
                          style={{ flex: 1 }}
                        />
                        <button
                          type="button"
                          className="m3-btn-tonal"
                          onClick={() => void handleAddTagToCategory(cat)}
                          style={{ padding: '7px 14px', fontSize: 12.5 }}
                        >
                          {t('set.tracking.add')}
                        </button>
                      </div>
                    )}

                    {isTagCategory && (
                      <div>
                        {distinctCatTags.length > 0 ? (
                          <div className="chip-group" style={{ gap: 6 }}>
                            {visibleTags.map((tagItem) => (
                              <span
                                key={tagItem.id}
                                className="tag-chip"
                                style={{ padding: '4px 10px', fontSize: 12 }}
                              >
                                {tagItem.name}
                                <button
                                  type="button"
                                  onClick={() => void onDeleteTag(tagItem.id)}
                                  style={{
                                    background: 'none',
                                    border: 'none',
                                    color: 'inherit',
                                    cursor: 'pointer',
                                    padding: 0,
                                    display: 'inline-flex',
                                  }}
                                  title={t('set.tracking.deleteTag')}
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
                                  ? t('set.tracking.showLess')
                                  : t('set.tracking.showMore', { count: distinctCatTags.length - TAG_PREVIEW_LIMIT })}
                              </button>
                            )}
                          </div>
                        ) : (
                          <span style={{ fontSize: 12, color: 'var(--md-sys-color-outline)' }}>
                            {t('set.tracking.noTagsYet')}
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
                  {t('set.e2ee.title')}
                </h3>
                <p className="m3-section-subtitle">
                  {t('set.e2ee.subtitle')}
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
                {vaultStatus === 'unlocked'
                  ? t('set.e2ee.unlocked')
                  : vaultStatus === 'locked'
                    ? t('set.e2ee.locked')
                    : t('set.e2ee.off')}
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
                    <label className="m3-field-label">{t('set.e2ee.passphraseLabel')}</label>
                    <input
                      type="password"
                      placeholder={t('set.e2ee.passphrasePlaceholder')}
                      value={vaultPass}
                      onChange={(e) => setVaultPass(e.target.value)}
                      className="m3-input"
                    />
                  </div>
                  <div>
                    <label className="m3-field-label">{t('set.e2ee.confirmLabel')}</label>
                    <input
                      type="password"
                      placeholder={t('set.e2ee.confirmPlaceholder')}
                      value={vaultConfirm}
                      onChange={(e) => setVaultConfirm(e.target.value)}
                      className="m3-input"
                    />
                  </div>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                  <p style={{ fontSize: 12, color: 'var(--md-sys-color-outline)', margin: 0, maxWidth: 620 }}>
                    {t('set.e2ee.recoveryHint')}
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
                    {vaultBusy ? t('set.e2ee.encrypting') : t('set.e2ee.enableEncryption')}
                  </button>
                </div>
              </div>
            )}

            {vaultStatus === 'locked' && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
                <input
                  type="password"
                  placeholder={t('set.e2ee.unlockPassphrasePlaceholder')}
                  aria-label={t('set.e2ee.unlockPassphraseAria')}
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
                  {t('set.e2ee.unlockVault')}
                </button>
                <label className="m3-btn-tonal" style={{ cursor: 'pointer', display: 'inline-flex' }}>
                  <span className="material-symbols-rounded" style={{ fontSize: 17 }}>
                    upload_file
                  </span>
                  {t('set.e2ee.unlockWithRecoveryKit')}
                  <input
                    type="file"
                    accept="application/json,.json"
                    style={{ display: 'none' }}
                    onChange={(e) => void handleUnlockWithRecoveryKitFile(e)}
                  />
                </label>
                <button
                  type="button"
                  className="m3-btn-outlined"
                  onClick={() => void handleDisableVault()}
                  disabled
                  title={t('set.e2ee.disableRequiresUnlock')}
                >
                  {t('set.e2ee.disableEncryption')}
                </button>
              </div>
            )}

            {vaultStatus === 'unlocked' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                  <p style={{ fontSize: 12.5, color: 'var(--md-sys-color-on-surface-variant)', margin: 0 }}>
                    {t('set.e2ee.autoUnlockNote')}
                  </p>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="m3-btn-outlined"
                      onClick={() => {
                        E2eeService.lock();
                        setVaultNotice(t('set.e2ee.vaultLockedNotice'));
                      }}
                      disabled={vaultBusy}
                    >
                      <span className="material-symbols-rounded" style={{ fontSize: 17 }}>
                        lock
                      </span>
                      {t('set.e2ee.lockVault')}
                    </button>
                    <button
                      type="button"
                      className="m3-btn-tonal"
                      onClick={() => void downloadRecoveryKit(t('set.e2ee.recoveryKitReissued'))}
                      disabled={vaultBusy}
                    >
                      <span className="material-symbols-rounded" style={{ fontSize: 17 }}>
                        download
                      </span>
                      {t('set.e2ee.downloadRecoveryKit')}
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
                      {t('set.e2ee.disable')}
                    </button>
                  </div>
                </div>

                {/* Configurable Inactivity Auto-Lock Timer */}
                <div
                  className="m3-surface-inset"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 10,
                    padding: '10px 14px',
                  }}
                >
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 600 }}>{t('set.e2ee.autoLockTitle')}</div>
                    <div style={{ fontSize: 11.5, color: 'var(--md-sys-color-outline)' }}>
                      {t('set.e2ee.autoLockSubtitle')}
                    </div>
                  </div>
                  <select
                    aria-label={t('set.e2ee.autoLockAria')}
                    value={String(autoLockMinutes)}
                    onChange={(e) => void handleUpdateAutoLock(parseInt(e.target.value, 10) || 0)}
                    className="m3-select"
                    style={{ width: 150 }}
                  >
                    <option value="0">{t('set.e2ee.autoLockNever')}</option>
                    <option value="5">{t('set.e2ee.autoLockMinutes', { count: 5 })}</option>
                    <option value="15">{t('set.e2ee.autoLockMinutes', { count: 15 })}</option>
                    <option value="30">{t('set.e2ee.autoLockMinutes', { count: 30 })}</option>
                    <option value="60">{t('set.e2ee.autoLockMinutes', { count: 60 })}</option>
                  </select>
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
                  {t('set.tokens.title')}
                </h3>
                <p className="m3-section-subtitle">
                  <Trans
                    i18nKey="set.tokens.subtitle"
                    values={{ prefix: 'paw_pat_...' }}
                    components={{ code: <code /> }}
                  />
                </p>
              </div>
              <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--md-sys-color-on-surface-variant)' }}>
                {t('set.tokens.activeCount', { count: tokens.length })}
              </span>
            </div>

            {/* Scopes selector */}
            <div className="m3-surface-inset" style={{ marginBottom: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--md-sys-color-on-surface)' }}>
                  {t('set.tokens.scopesLabel', {
                    summary: selectedScopes.includes('*')
                      ? t('set.tokens.fullAccess')
                      : t('set.tokens.selectedCount', { count: selectedScopes.length }),
                  })}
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
                  <strong>{t('set.tokens.copyTokenBanner')}</strong>
                  <button
                    type="button"
                    className="m3-btn-tonal"
                    style={{ padding: '4px 10px', fontSize: 12 }}
                    onClick={() => void handleCopyCreatedToken()}
                  >
                    <span className="material-symbols-rounded" style={{ fontSize: 15 }}>
                      {copiedToken ? 'check' : 'content_copy'}
                    </span>
                    {copiedToken ? t('set.tokens.copied') : t('set.tokens.copy')}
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
                placeholder={t('set.tokens.labelPlaceholder')}
                className="m3-input"
                style={{ flex: '1 1 220px' }}
              />
              <select
                value={tokenExpiryPreset}
                onChange={(e) => setTokenExpiryPreset(e.target.value)}
                className="m3-select"
                style={{ width: 150 }}
                aria-label={t('set.tokens.expiryAria')}
              >
                <option value="7">{t('set.tokens.days7')}</option>
                <option value="30">{t('set.tokens.days30')}</option>
                <option value="90">{t('set.tokens.days90')}</option>
                <option value="365">{t('set.tokens.year1')}</option>
                <option value="custom">{t('set.tokens.custom')}</option>
                <option value="none">{t('set.tokens.noExpiry')}</option>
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
                {t('set.tokens.generate')}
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
                    ? new Date(tok.expires_at as number).toLocaleDateString(i18n.language)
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
                                ? t('set.tokens.expired', { date: expiryDateStr })
                                : t('set.tokens.daysLeft', { count: daysLeft ?? 0, date: expiryDateStr })
                              : t('set.tokens.noExpiry')}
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
                              {s === '*' ? t('set.tokens.fullAccessBadge') : s}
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
                          title={t('set.tokens.rotateTitle')}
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
                          title={t('set.tokens.revokeTitle')}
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

          {/* Active Sessions, Connected Providers & Account Deletion */}
          <div className="m3-card" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div className="m3-section-header" style={{ marginBottom: 0 }}>
              <div>
                <h3 className="m3-section-title">
                  <span className="material-symbols-rounded" style={{ color: 'var(--md-sys-color-primary)', fontSize: 20 }}>
                    devices
                  </span>
                  {t('set.account.title')}
                </h3>
                <p className="m3-section-subtitle">
                  {t('set.account.subtitle')}
                </p>
              </div>
              <button
                type="button"
                className="m3-btn-outlined"
                disabled={accountSecurityBusy}
                onClick={() => void handleRevokeAllSessions()}
                style={{ color: 'var(--md-sys-color-error)' }}
              >
                <span className="material-symbols-rounded" style={{ fontSize: 17 }}>
                  logout
                </span>
                {t('set.account.revokeAllSessions')}
              </button>
            </div>

            {accountSecurityNotice && (
              <div className="m3-banner m3-banner-info">
                <span className="material-symbols-rounded" style={{ fontSize: 17 }}>info</span>
                <span>{accountSecurityNotice}</span>
              </div>
            )}

            {/* Active Sessions */}
            <div>
              <div className="m3-field-label">{t('set.account.activeSessions', { count: sessions.length })}</div>
              {sessions.length === 0 ? (
                <div className="m3-surface-inset" style={{ fontSize: 12.5, color: 'var(--md-sys-color-outline)' }}>
                  {t('set.account.noSessions')}
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {sessions.map((s) => (
                    <div
                      key={s.id}
                      className="m3-surface-inset"
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        flexWrap: 'wrap',
                        gap: 8,
                        padding: '8px 12px',
                        fontSize: 12.5,
                      }}
                    >
                      <div>
                        <strong>{s.token_class || t('set.account.interactive')}</strong>
                        {s.client_id && (
                          <span style={{ marginLeft: 8, color: 'var(--md-sys-color-outline)' }}>
                            {t('set.account.clientLabel', { id: s.client_id })}
                          </span>
                        )}
                      </div>
                      <span style={{ color: 'var(--md-sys-color-outline)', fontSize: 11.5 }}>
                        {t('set.account.sessionDates', {
                          created: new Date(s.created_at).toLocaleDateString(i18n.language),
                          expires: new Date(s.expires_at).toLocaleDateString(i18n.language),
                        })}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Connected OAuth Providers */}
            <div>
              <div className="m3-field-label">{t('set.account.connectedProviders', { count: providers.length })}</div>
              {providers.length === 0 ? (
                <div className="m3-surface-inset" style={{ fontSize: 12.5, color: 'var(--md-sys-color-outline)' }}>
                  {t('set.account.noProviders')}
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {providers.map((p) => (
                    <div
                      key={p.provider}
                      className="m3-surface-inset"
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        flexWrap: 'wrap',
                        gap: 8,
                        padding: '8px 12px',
                      }}
                    >
                      <div style={{ fontSize: 13 }}>
                        <strong style={{ textTransform: 'capitalize' }}>{p.provider}</strong>
                        {(p.provider_username || p.provider_email) && (
                          <span style={{ marginLeft: 8, color: 'var(--md-sys-color-on-surface-variant)' }}>
                            {p.provider_username || p.provider_email}
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        className="m3-btn-outlined"
                        disabled={accountSecurityBusy || providers.length <= 1}
                        title={
                          providers.length <= 1
                            ? t('set.account.cannotUnlinkOnly')
                            : t('set.account.unlinkProviderTitle', { provider: p.provider })
                        }
                        onClick={() => void handleUnlinkProvider(p.provider)}
                        style={{ padding: '4px 10px', fontSize: 12 }}
                      >
                        {t('set.account.unlink')}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Danger Zone: Delete Account */}
            <div style={{ paddingTop: 12, borderTop: '1px solid var(--md-sys-color-outline-variant)' }}>
              {!showDeleteAccount ? (
                <button
                  type="button"
                  className="m3-btn-outlined"
                  onClick={() => setShowDeleteAccount(true)}
                  style={{ color: 'var(--md-sys-color-error)', borderColor: 'var(--md-sys-color-error)' }}
                >
                  <span className="material-symbols-rounded" style={{ fontSize: 17 }}>
                    delete_forever
                  </span>
                  {t('set.account.deleteAccountBtn')}
                </button>
              ) : (
                <div
                  className="m3-surface-inset"
                  style={{
                    border: '1px solid var(--md-sys-color-error)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
                  <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--md-sys-color-error)' }}>
                    {t('set.account.deleteAccountTitle')}
                  </div>
                  <p style={{ margin: 0, fontSize: 12.5, color: 'var(--md-sys-color-on-surface-variant)' }}>
                    <Trans
                      i18nKey="set.account.deleteAccountDesc"
                      components={{ code: <code /> }}
                    />
                  </p>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                    <input
                      type="text"
                      value={deleteConfirmText}
                      onChange={(e) => setDeleteConfirmText(e.target.value)}
                      placeholder={t('set.account.deletePlaceholder')}
                      aria-label={t('set.account.deleteAria')}
                      className="m3-input"
                      style={{ width: 180 }}
                    />
                    <button
                      type="button"
                      className="m3-btn-filled"
                      disabled={accountSecurityBusy || deleteConfirmText.trim() !== 'DELETE'}
                      onClick={() => void handleDeleteAccount()}
                      style={{
                        background: 'var(--md-sys-color-error)',
                        color: 'var(--md-sys-color-on-error)',
                      }}
                    >
                      {t('set.account.permanentlyDelete')}
                    </button>
                    <button
                      type="button"
                      className="m3-btn-outlined"
                      onClick={() => {
                        setShowDeleteAccount(false);
                        setDeleteConfirmText('');
                      }}
                    >
                      {t('set.account.cancel')}
                    </button>
                  </div>
                </div>
              )}
            </div>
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
                {t('set.data.exportTitle')}
              </h3>
              <p className="m3-section-subtitle">
                {t('set.data.exportSubtitle')}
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
                {t('set.data.exportBtn')}
              </button>
            </div>
          </div>

          <div className="m3-card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div>
              <h3 className="m3-section-title">
                <span className="material-symbols-rounded" style={{ color: 'var(--md-sys-color-primary)', fontSize: 20 }}>
                  upload_file
                </span>
                {t('set.data.importTitle')}
              </h3>
              <p className="m3-section-subtitle">
                {t('set.data.importSubtitle')}
              </p>
            </div>
            <div>
              <label className="m3-btn-tonal" style={{ cursor: 'pointer', display: 'inline-flex' }}>
                <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                  upload_file
                </span>
                {t('set.data.chooseFileBtn')}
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
              <div className={`m3-banner ${backupStatus.isError ? 'm3-banner-error' : 'm3-banner-success'}`}>
                <span className="material-symbols-rounded" style={{ fontSize: 17 }}>
                  {backupStatus.isError ? 'error' : 'check_circle'}
                </span>
                <span>{backupStatus.text}</span>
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
            {t('set.footer.appVersion', { version: '1.3.1' })}
          </span>
          <span style={{ fontSize: 12, color: 'var(--md-sys-color-outline)' }}>
            {t('set.footer.protocol', { version: 1 })}
          </span>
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
                ? t('set.footer.serverStatus', {
                    version: serverCompat.serverVersion,
                    status:
                      serverCompat.status === 'match'
                        ? t('set.footer.statusMatched')
                        : serverCompat.status === 'compatible'
                          ? t('set.footer.statusCompatible')
                          : t('set.footer.statusUpdateRequired'),
                  })
                : t('set.footer.offlineStandalone')}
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
              title={t('set.footer.refreshTitle')}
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
