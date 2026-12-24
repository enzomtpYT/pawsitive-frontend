import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { format } from 'date-fns';
import { useTranslation } from 'react-i18next';

import {
  DayEntry,
  MoodPalette,
  Reminder,
  TagCategory,
  TagItem,
  UserProfile,
  UserSettings,
} from './types/models';
import { LocalDatabase } from './db/localDatabase';
import { AuthExpiredError, AuthService } from './services/authService';
import { E2eeService } from './services/e2eeService';
import { SyncService } from './services/syncService';
import { NotificationServiceInstance } from './services/notificationService';
import { resolvePalette } from './theme/palettes';
import { clearPhotoBlobCache } from './utils/photoResolver';
import { clearAudioBlobCache } from './utils/audioResolver';
import {
  buildRouteUrl,
  parseRouteFromLocation,
  type NavTab,
  type StatsSubTab,
} from './utils/urlRouting';
import type { StatsTimeRange } from './utils/statsAnalytics';
import { useModalFocusTrap } from './utils/focusTrap';
import { CalendarView } from './components/CalendarView';
import { CommandPalette } from './components/CommandPalette';
import { DayDetailPanel } from './components/DayDetailPanel';
import { StarterOnboardingCard } from './components/StarterOnboardingCard';

const AuthGate = lazy(() =>
  import('./components/AuthGate').then((m) => ({ default: m.AuthGate })),
);
const DiaryView = lazy(() =>
  import('./components/DiaryView').then((m) => ({ default: m.DiaryView })),
);
const HeartRateView = lazy(() =>
  import('./components/HeartRateView').then((m) => ({ default: m.HeartRateView })),
);
const StatsView = lazy(() =>
  import('./components/StatsView').then((m) => ({ default: m.StatsView })),
);
const SettingsView = lazy(() =>
  import('./components/SettingsView').then((m) => ({ default: m.SettingsView })),
);
const VaultUnlockModal = lazy(() =>
  import('./components/VaultUnlockModal').then((m) => ({ default: m.VaultUnlockModal })),
);

const TabLoadingFallback: React.FC<{ label?: string }> = ({ label }) => {
  const { t } = useTranslation();
  return (
    <div
      className="m3-card"
      style={{
        padding: 24,
        textAlign: 'center',
        fontSize: 13,
        color: 'var(--md-sys-color-on-surface-variant)',
      }}
    >
      {label ?? t('ui.app.loading')}
    </div>
  );
};

function shiftIsoDate(dateStr: string, deltaDays: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d + deltaDays);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

export const App: React.FC = () => {
  const { t } = useTranslation();
  const pathname = window.location.pathname;
  const widgetMatch = pathname.startsWith('/widget/view/')
    ? pathname.replace(/^\/widget\/view\//, '').split('/')[0]
    : '';
  const isOAuthCallback = new URLSearchParams(window.location.search).has('code');
  const initialRoute = useMemo(
    () => parseRouteFromLocation(window.location.pathname, window.location.search),
    [],
  );
  const [user, setUser] = useState<UserProfile | null>(() =>
    AuthService.getStoredUser(),
  );
  const [isReady, setIsReady] = useState<boolean>(false);
  const [syncing, setSyncing] = useState<boolean>(false);
  const [activeTab, setActiveTab] = useState<NavTab>(initialRoute.tab);
  const [statsSubTab, setStatsSubTab] = useState<StatsSubTab>(
    initialRoute.statsTab ?? 'overview',
  );
  const [statsTimeRange, setStatsTimeRange] = useState<StatsTimeRange>(
    initialRoute.statsRange ?? '90d',
  );
  const [showCommandPalette, setShowCommandPalette] = useState<boolean>(false);
  const [onboardingDismissed, setOnboardingDismissed] = useState<boolean>(
    () => localStorage.getItem('pawsitive_onboarding_dismissed') === 'true',
  );
  const logoutDialogRef = useRef<HTMLDivElement | null>(null);

  const [entries, setEntries] = useState<DayEntry[]>([]);
  const [categories, setCategories] = useState<TagCategory[]>([]);
  const [tags, setTags] = useState<TagItem[]>([]);
  const [customPalettes, setCustomPalettes] = useState<MoodPalette[]>([]);
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [settings, setSettings] = useState<UserSettings>({
    theme_mode: 'dark',
    is_amoled: false,
    active_palette_id: 'classic',
    biometric_lock_enabled: false,
    extra_prefs: {},
    updated_at: 0,
  });
  const [lastSyncTs, setLastSyncTs] = useState<number>(0);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [showLogoutConfirm, setShowLogoutConfirm] = useState<boolean>(false);
  const [hasUnsyncedOnLogout, setHasUnsyncedOnLogout] = useState<boolean>(false);
  const [showUnlockModal, setShowUnlockModal] = useState<boolean>(false);
  const mainScrollRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (mainScrollRef.current) {
      mainScrollRef.current.scrollTop = 0;
    }
    window.scrollTo(0, 0);
  }, [activeTab]);
  const vaultStatus = useSyncExternalStore(
    (cb) => E2eeService.subscribe(cb),
    () => E2eeService.status,
  );

  useEffect(() => {
    if (vaultStatus === 'locked' && !sessionStorage.getItem('pawsitive_vault_dismissed')) {
      setShowUnlockModal(true);
    } else if (vaultStatus !== 'locked') {
      setShowUnlockModal(false);
    }
  }, [vaultStatus]);

  const handleVaultUnlocked = async () => {
    sessionStorage.removeItem('pawsitive_vault_dismissed');
    await handleTriggerSync(true);
    await reloadLocalState();
    showToast(t('ui.app.toastVaultUnlocked'));
  };

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    window.setTimeout(() => {
      setToastMessage((prev) => (prev === msg ? null : prev));
    }, 4000);
  }, []);

  const [todayStr, setTodayStr] = useState<string>(() => format(new Date(), 'yyyy-MM-dd'));
  const [selectedDate, setSelectedDate] = useState<string>(initialRoute.date ?? todayStr);

  useEffect(() => {
    const syncToday = () => {
      const next = format(new Date(), 'yyyy-MM-dd');
      setTodayStr((prev) => {
        if (prev !== next) {
          setSelectedDate((sel) => (sel === prev ? next : sel));
          return next;
        }
        return prev;
      });
    };
    const intervalId = window.setInterval(syncToday, 60_000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') syncToday();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);
  const [drawerOpen, setDrawerOpen] = useState<boolean>(false);
  const [isDesktopWidth, setIsDesktopWidth] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth > 1024 : true,
  );

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(min-width: 1025px)');
    const onChange = (e: MediaQueryListEvent) => setIsDesktopWidth(e.matches);
    setIsDesktopWidth(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const reloadLocalState = useCallback(async () => {
    await LocalDatabase.ensureSeeded();
    const [allEntries, allCats, allTags, allPals, curSettings, syncTs, allReminders] =
      await Promise.all([
        LocalDatabase.getAllEntries(false),
        LocalDatabase.getCategories(false),
        LocalDatabase.getTags(false),
        LocalDatabase.getCustomPalettes(false),
        LocalDatabase.getSettings(),
        LocalDatabase.getLastSyncTimestamp(),
        LocalDatabase.getReminders(false),
      ]);
    setEntries(allEntries);
    setCategories(allCats);
    setTags(allTags);
    setCustomPalettes(allPals);
    setSettings(curSettings);
    setLastSyncTs(syncTs);
    setReminders(allReminders);
  }, []);

  // Apply Material 3 theme attribute to document root (with `system` OS theme support)
  useEffect(() => {
    if (widgetMatch) {
      document.documentElement.classList.add('widget-overlay-mode');
      document.body.classList.add('widget-overlay-mode');
      const root = document.getElementById('root');
      if (root) root.classList.add('widget-overlay-mode');
      return () => {
        document.documentElement.classList.remove('widget-overlay-mode');
        document.body.classList.remove('widget-overlay-mode');
        if (root) root.classList.remove('widget-overlay-mode');
      };
    }
    const root = document.documentElement;
    if (settings.is_amoled || settings.theme_mode === 'amoled') {
      root.setAttribute('data-theme', 'amoled');
      return;
    }
    if (settings.theme_mode === 'light') {
      root.setAttribute('data-theme', 'light');
      return;
    }
    if (settings.theme_mode === 'system' && typeof window !== 'undefined' && window.matchMedia) {
      const mq = window.matchMedia('(prefers-color-scheme: light)');
      const applySystem = () => root.setAttribute('data-theme', mq.matches ? 'light' : 'dark');
      applySystem();
      mq.addEventListener('change', applySystem);
      return () => mq.removeEventListener('change', applySystem);
    }
    root.setAttribute('data-theme', 'dark');
  }, [settings.theme_mode, settings.is_amoled, widgetMatch]);

  // URL Deep-Linking: pushState + popstate Back/Forward sync
  useEffect(() => {
    if (widgetMatch || isOAuthCallback || !user) return;
    const nextUrl = buildRouteUrl({
      tab: activeTab,
      date: selectedDate !== todayStr ? selectedDate : undefined,
      statsTab: statsSubTab,
      statsRange: statsTimeRange,
    });
    const currentUrl = `${window.location.pathname}${window.location.search}`;
    if (nextUrl !== currentUrl) {
      window.history.pushState({}, '', nextUrl);
    }
  }, [widgetMatch, isOAuthCallback, user, activeTab, selectedDate, todayStr, statsSubTab, statsTimeRange]);

  useEffect(() => {
    if (widgetMatch) return;
    const onPopState = () => {
      const parsed = parseRouteFromLocation(window.location.pathname, window.location.search);
      setActiveTab(parsed.tab);
      if (parsed.date) setSelectedDate(parsed.date);
      if (parsed.statsTab) setStatsSubTab(parsed.statsTab);
      if (parsed.statsRange) setStatsTimeRange(parsed.statsRange);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [widgetMatch]);

  // Configurable E2EE Inactivity Auto-Lock Timer
  useEffect(() => {
    const idleMinutes = Number(settings.extra_prefs?.vault_auto_lock_minutes ?? 0);
    if (widgetMatch || !user || vaultStatus !== 'unlocked' || !Number.isFinite(idleMinutes) || idleMinutes <= 0) {
      return;
    }
    let timeoutId: number | null = null;
    const resetTimer = () => {
      if (timeoutId !== null) window.clearTimeout(timeoutId);
      timeoutId = window.setTimeout(() => {
        E2eeService.lock();
        showToast(t('ui.app.toastVaultAutoLocked'));
      }, idleMinutes * 60_000);
    };
    resetTimer();
    const events: Array<keyof WindowEventMap> = ['pointerdown', 'keydown', 'scroll'];
    for (const ev of events) {
      window.addEventListener(ev, resetTimer, { passive: true });
    }
    return () => {
      if (timeoutId !== null) window.clearTimeout(timeoutId);
      for (const ev of events) {
        window.removeEventListener(ev, resetTimer);
      }
    };
  }, [widgetMatch, user, vaultStatus, settings.extra_prefs, showToast]);

  // Initial session validation & delta downsync
  useEffect(() => {
    if (widgetMatch) return;
    const params = new URLSearchParams(window.location.search);
    if (params.has('code')) {
      // Let AuthGate handle the OIDC callback exchange
      setIsReady(true);
      return;
    }

    (async () => {
      await reloadLocalState();
      await AuthService.migrateLegacySessionIfNeeded();
      if (AuthService.isAuthenticated()) {
        try {
          const freshUser = await AuthService.fetchCurrentUser();
          setUser(freshUser);
          // E2EE vault: boot() performs single registry check + silent device auto-unlock
          await E2eeService.boot();
          setSyncing(true);
          await SyncService.syncAll(false);
          await reloadLocalState();
        } catch (err) {
          if (err instanceof AuthExpiredError) {
            setUser(null);
          } else {
            // Offline or transient server error: keep cached user for local-first access,
            // and still run E2EE boot fail-closed check.
            await E2eeService.boot();
          }
        } finally {
          setSyncing(false);
        }
      } else if (!AuthService.getStoredUser()) {
        setUser(null);
      }
      setIsReady(true);
    })();
  }, [reloadLocalState, widgetMatch]);

  // Periodic Auto-Sync (Every 30s when visible & online + debounced Tab Visibility / Focus)
  useEffect(() => {
    if (widgetMatch || !user || isOAuthCallback) return;

    let inFlight = false;
    let lastAttemptAt = 0;
    const runAutoSync = async (minGapMs = 0) => {
      if (inFlight) return;
      if (document.visibilityState === 'hidden') return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const now = Date.now();
      if (minGapMs > 0 && now - lastAttemptAt < minGapMs) return;
      lastAttemptAt = now;
      inFlight = true;
      try {
        const res = await SyncService.syncIfChanged();
        if (res.ranSync && res.status?.success) {
          await reloadLocalState();
          if (res.status.pushedEntries > 0 || res.status.pulledEntries > 0) {
            showToast(t('ui.app.toastSyncComplete'));
          }
        }
      } finally {
        inFlight = false;
      }
    };

    // 1. Periodic 30-second interval (skips hidden/offline tabs)
    const intervalId = window.setInterval(() => {
      void runAutoSync();
    }, 30_000);

    // 2. On tab visibility change or window focus (3s cooldown prevents back-to-back calls)
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void runAutoSync(3_000);
      }
    };
    const handleFocus = () => {
      void runAutoSync(3_000);
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('focus', handleFocus);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('focus', handleFocus);
    };
  }, [widgetMatch, user, isOAuthCallback, reloadLocalState, showToast]);

  const activePalette = useMemo(
    () => resolvePalette(settings.active_palette_id, customPalettes),
    [settings.active_palette_id, customPalettes],
  );

  const selectedEntry = useMemo(
    () => entries.find((e) => e.date === selectedDate && !e.is_deleted) || null,
    [entries, selectedDate],
  );

  const handleTriggerSync = async (forceFull = false) => {
    setSyncing(true);
    try {
      const res = await SyncService.syncAll(forceFull);
      await reloadLocalState();
      if (res && (res.pushedEntries > 0 || res.pulledEntries > 0)) {
        showToast(t('ui.app.toastSyncComplete'));
      }
    } finally {
      setSyncing(false);
    }
  };

  const handleSaveReminder = async (item: Reminder) => {
    await LocalDatabase.saveReminder(item);
    await reloadLocalState();
    await handleTriggerSync(false);
  };

  const handleDeleteReminder = async (id: string) => {
    await LocalDatabase.deleteReminder(id);
    await reloadLocalState();
    await handleTriggerSync(false);
  };

  const handleSaveEntry = async (entry: DayEntry) => {
    await LocalDatabase.saveEntry(entry);
    await reloadLocalState();
    await handleTriggerSync(false);
  };

  const handleDeleteEntry = async (date: string) => {
    await LocalDatabase.softDeleteEntry(date);
    await reloadLocalState();
    setDrawerOpen(false);
    await handleTriggerSync(false);
  };

  const handleCreateTag = async (categoryId: string, tagName: string) => {
    const now = Date.now();
    const newTag: TagItem = {
      id: crypto.randomUUID(),
      name: tagName,
      category_id: categoryId,
      is_custom: true,
      created_at: now,
      updated_at: now,
      is_synced: false,
      is_deleted: false,
    };
    await LocalDatabase.saveTag(newTag);
    await reloadLocalState();
    await handleTriggerSync(false);
  };

  const handleUpdateSettings = async (partial: Partial<UserSettings>) => {
    await LocalDatabase.saveSettings(partial, true);
    await reloadLocalState();
    await handleTriggerSync(false);
  };

  /** F5: when the noon "Did you forget?" nudge fires, record it in synced settings
   * so other devices skip the same missed day. */
  const handleNudgeFired = useCallback(
    async (dateKey: string) => {
      const current = await LocalDatabase.getSettings();
      const prefs = { ...current.extra_prefs };
      const nudges = prefs.nudges_fired as Record<string, number> | undefined;
      if (nudges && nudges[dateKey]) return;
      prefs.nudges_fired = nudges
        ? { ...nudges, [dateKey]: Date.now() }
        : { [dateKey]: Date.now() };
      await LocalDatabase.saveSettings({ ...current, extra_prefs: prefs }, true);
      await reloadLocalState();
      try {
        await SyncService.syncIfChanged();
      } catch {
        // Sync retries on the next interval if offline
      }
    },
    [reloadLocalState],
  );

  // Background Browser Notification Scheduler for Reminders
  useEffect(() => {
    if (widgetMatch || !user) return;
    const stopScheduler = NotificationServiceInstance.startScheduler(
      async () => LocalDatabase.getReminders(false),
      (dateKey) => {
        setSelectedDate(dateKey);
        setDrawerOpen(true);
      },
      async (dateKey) => {
        const entry = await LocalDatabase.getEntryByDate(dateKey);
        return !!entry;
      },
      (dateKey) => {
        void handleNudgeFired(dateKey);
      },
    );
    return () => {
      stopScheduler();
    };
  }, [widgetMatch, user, handleNudgeFired]);

  /** Consume synced nudge-fires into local dedupe keys (cross-device guard). */
  useEffect(() => {
    const fired = settings.extra_prefs?.nudges_fired as Record<string, number> | undefined;
    if (!fired) return;
    for (const dateKey of Object.keys(fired)) {
      localStorage.setItem(`pawsitive_nudge_${dateKey}`, 'synced');
    }
  }, [settings]);

  const handleSelectDate = useCallback((date: string) => {
    setSelectedDate(date);
    setDrawerOpen(true);
  }, []);

  const handleInitiateLogout = async () => {
    const dirty = await LocalDatabase.hasUnsyncedChanges();
    setHasUnsyncedOnLogout(dirty);
    setShowLogoutConfirm(true);
  };

  const handleLogout = useCallback(async () => {
    E2eeService.lock();
    clearPhotoBlobCache();
    clearAudioBlobCache();
    await E2eeService.clearDeviceKeyStore();
    localStorage.removeItem('hp_hr_token');
    localStorage.removeItem('hp_hr_ws_url');
    sessionStorage.removeItem('hp_hr_token');
    await AuthService.logout();
    await LocalDatabase.clearAllData();
    setUser(null);
  }, []);

  const handleSessionTerminated = useCallback(async () => {
    E2eeService.lock();
    clearPhotoBlobCache();
    clearAudioBlobCache();
    await E2eeService.clearDeviceKeyStore();
    localStorage.removeItem('hp_hr_token');
    localStorage.removeItem('hp_hr_ws_url');
    sessionStorage.removeItem('hp_hr_token');
    AuthService.clearAuthSession();
    await LocalDatabase.clearAllData();
    setUser(null);
  }, []);

  const handleQuickLogMood = useCallback(
    async (score: number) => {
      if (vaultStatus === 'locked') return;
      const existing = entries.find((e) => e.date === selectedDate && !e.is_deleted) || null;
      const prevScores = existing
        ? existing.scores && existing.scores.length > 0
          ? existing.scores
          : [existing.score]
        : [];
      const nextScores = [...prevScores, score];
      const avgScore = Math.round(nextScores.reduce((a, b) => a + b, 0) / nextScores.length);
      const now = Date.now();
      const prevTs = Array.isArray(existing?.score_timestamps) ? [...existing.score_timestamps] : [];
      while (prevTs.length < prevScores.length) prevTs.push(0);
      const nextTimestamps = [...prevTs.slice(0, prevScores.length), now];
      const updated: DayEntry = {
        id: existing?.id || crypto.randomUUID(),
        user_id: existing?.user_id || null,
        date: selectedDate,
        score: avgScore,
        scores: nextScores,
        score_timestamps: nextTimestamps,
        palette_id: existing?.palette_id || activePalette.id,
        notes: existing?.notes ?? null,
        tags: existing?.tags ?? [],
        emotions: existing?.emotions ?? [],
        images: existing?.images ?? [],
        audio_notes: existing?.audio_notes ?? [],
        health_metrics: existing?.health_metrics,
        habits: existing?.habits ?? {},
        created_at: existing?.created_at || now,
        updated_at: now,
        is_synced: false,
        is_deleted: false,
      };
      await LocalDatabase.saveEntry(updated);
      await reloadLocalState();
      showToast(t('ui.app.toastLoggedMood', { score, date: selectedDate }));
      void handleTriggerSync(false);
    },
    [vaultStatus, entries, selectedDate, activePalette.id, reloadLocalState, showToast, t],
  );

  const handleBulkTagEntries = useCallback(
    async (dates: string[], tagName: string) => {
      for (const d of dates) {
        const existing = await LocalDatabase.getEntryByDate(d);
        if (!existing) continue;
        const nextTags = Array.from(new Set([...(existing.tags || []), tagName]));
        await LocalDatabase.saveEntry({ ...existing, tags: nextTags });
      }
      await reloadLocalState();
      showToast(t('ui.app.toastAddedTag', { tag: tagName, count: dates.length }));
      void handleTriggerSync(false);
    },
    [reloadLocalState, showToast, t],
  );

  const handleBulkDeleteEntries = useCallback(
    async (dates: string[]) => {
      for (const d of dates) {
        await LocalDatabase.softDeleteEntry(d);
      }
      await reloadLocalState();
      showToast(t('ui.app.toastDeletedEntries', { count: dates.length }));
      void handleTriggerSync(false);
    },
    [reloadLocalState, showToast, t],
  );

  const handleApplyStarterTemplate = useCallback(
    async (cats: TagCategory[], newTags: TagItem[]) => {
      for (const c of cats) {
        await LocalDatabase.saveCategory(c);
      }
      for (const newTag of newTags) {
        await LocalDatabase.saveTag(newTag);
      }
      localStorage.setItem('pawsitive_onboarding_dismissed', 'true');
      setOnboardingDismissed(true);
      await reloadLocalState();
      showToast(t('ui.app.toastStarterAdded'));
      void handleTriggerSync(false);
    },
    [reloadLocalState, showToast, t],
  );

  const handleStatsRouteChange = useCallback((subTab: StatsSubTab, range: StatsTimeRange) => {
    setStatsSubTab(subTab);
    setStatsTimeRange(range);
  }, []);

  useModalFocusTrap(showLogoutConfirm, logoutDialogRef, () => setShowLogoutConfirm(false));

  // Global Keyboard Shortcuts (Cmd/Ctrl+K, Cmd/Ctrl+S, 1-5, [/], /, Esc)
  useEffect(() => {
    if (widgetMatch || !user || isOAuthCallback) return;

    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditable = Boolean(
        target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'SELECT' ||
            target.isContentEditable),
      );

      // Cmd/Ctrl+K: Command Palette
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setShowCommandPalette((v) => !v);
        return;
      }

      // Cmd/Ctrl+S: Save current DayDetailPanel draft
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        window.dispatchEvent(new Event('pawsitive:save-day'));
        return;
      }

      if (showCommandPalette || showLogoutConfirm || showUnlockModal) return;

      if (e.key === 'Escape') {
        if (drawerOpen) {
          setDrawerOpen(false);
        }
        return;
      }

      if (isEditable || e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === '[') {
        e.preventDefault();
        setSelectedDate((d) => shiftIsoDate(d, -1));
      } else if (e.key === ']') {
        e.preventDefault();
        setSelectedDate((d) => shiftIsoDate(d, 1));
      } else if (e.key === '/') {
        e.preventDefault();
        setActiveTab('diary');
        window.setTimeout(() => {
          window.dispatchEvent(new Event('pawsitive:focus-diary-search'));
        }, 50);
      } else if (/^[1-5]$/.test(e.key) && vaultStatus !== 'locked') {
        e.preventDefault();
        void handleQuickLogMood(Number(e.key));
      }
    };

    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [
    widgetMatch,
    user,
    isOAuthCallback,
    showCommandPalette,
    showLogoutConfirm,
    showUnlockModal,
    drawerOpen,
    vaultStatus,
    handleQuickLogMood,
  ]);

  // If already authenticated and returning from an OAuth2 consent/device redirect, jump back immediately
  useEffect(() => {
    if (!user || isOAuthCallback) return;
    const rawNext = new URLSearchParams(window.location.search).get('next');
    if (
      rawNext &&
      rawNext.length <= 2048 &&
      !rawNext.startsWith('//') &&
      !rawNext.includes('\\') &&
      (rawNext.startsWith('/oauth2/authorize') || rawNext.startsWith('/oauth2/device'))
    ) {
      sessionStorage.removeItem('pawsitive_post_auth_redirect');
      window.location.replace(rawNext);
    }
  }, [user, isOAuthCallback]);

  // Locked Gate: require VoidAuth / token login before showing any dashboard screen
  if (!isReady) {
    return null;
  }

  if (!user || isOAuthCallback) {
    return (
      <Suspense fallback={null}>
        <AuthGate
          onAuthenticated={async (loggedInUser) => {
            setUser(loggedInUser);
            await E2eeService.boot();
            await reloadLocalState();
          }}
        />
      </Suspense>
    );
  }

  const navItems: { id: NavTab; label: string; icon: string }[] = [
    { id: 'calendar', label: t('nav.calendar'), icon: 'calendar_month' },
    { id: 'diary', label: t('nav.diary'), icon: 'menu_book' },
    { id: 'stats', label: t('nav.stats'), icon: 'monitoring' },
    { id: 'heart_rate', label: t('nav.heartRate'), icon: 'favorite' },
    { id: 'settings', label: t('nav.settings'), icon: 'tune' },
  ];

  const isVaultLocked = vaultStatus === 'locked';
  const visibleEntries = isVaultLocked ? [] : entries;
  const visibleCategories = isVaultLocked ? [] : categories;
  const visibleTags = isVaultLocked ? [] : tags;
  const visibleSelectedEntry = isVaultLocked ? null : selectedEntry;

  const showDetailDrawer =
    !isVaultLocked &&
    (drawerOpen ||
      (isDesktopWidth && (activeTab === 'calendar' || activeTab === 'diary')));

  return (
    <div className="app-shell">
      {/* Desktop Navigation Drawer / Tablet Navigation Rail */}
      <aside className="m3-nav-sidebar">
        <div className="m3-brand-header">
          <div className="m3-brand-logo">
            <img src="/logo.svg" alt="Pawsitive" style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
          </div>
          <div className="m3-brand-text">
            <div className="m3-brand-title">{t('appTitle')}</div>
            <div className="m3-brand-subtitle">{t('ui.app.brandSubtitle')}</div>
          </div>
        </div>

        <nav className="m3-nav-list">
          {navItems.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                className={`m3-nav-item ${active ? 'active' : ''}`}
                onClick={() => setActiveTab(item.id)}
                title={item.label}
              >
                <span
                  className={`material-symbols-rounded ${active ? 'filled' : ''}`}
                >
                  {item.icon}
                </span>
                <span className="m3-nav-label">{item.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Cloud Sync Status Pill in Sidebar Footer */}
        <div
          style={{
            marginTop: 'auto',
            paddingTop: 12,
            borderTop: 'var(--card-border)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
          }}
        >
          <div
            className="m3-sidebar-footer-text"
            style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}
          >
            <div
              style={{
                fontSize: 12.5,
                fontWeight: 700,
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
            >
              {user.username}
            </div>
            <div
              style={{
                fontSize: 11,
                color: syncing
                  ? 'var(--md-sys-color-primary)'
                  : 'var(--md-sys-color-on-surface-variant)',
              }}
            >
              {syncing ? t('ui.app.syncingDelta') : t('ui.app.cloudSynced')}
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <button
              type="button"
              className="m3-icon-btn"
              onClick={() => setShowCommandPalette(true)}
              title={t('ui.app.commandPaletteTitle')}
              aria-label={t('ui.app.commandPaletteAria')}
            >
              <span className="material-symbols-rounded">search</span>
            </button>
            <button
              type="button"
              className="m3-icon-btn"
              onClick={() => handleTriggerSync(false)}
              title={t('ui.app.syncWithBackendTitle')}
              aria-label={t('ui.app.syncWithBackendAria')}
              disabled={syncing}
            >
              <span className={`material-symbols-rounded ${syncing ? 'spin-anim' : ''}`}>
                sync
              </span>
            </button>
            <button
              type="button"
              className="m3-icon-btn"
              onClick={handleInitiateLogout}
              title={t('ui.app.signOutTitle')}
              aria-label={t('ui.app.signOutAria')}
            >
              <span className="material-symbols-rounded">logout</span>
            </button>
          </div>
        </div>
      </aside>

      {/* Main Workspace + Side-by-Side / Slide-Over Day Detail Editor */}
      <div className="app-workspace">
        <main ref={mainScrollRef} className="app-main-scroll">
          <div className="app-main-container">
            {syncing && (
              <div style={{ marginBottom: 12 }}>
                <div className="m3-linear-progress" role="progressbar" aria-label={t('ui.app.syncingAria')} />
              </div>
            )}

            {vaultStatus === 'locked' && (
              <div
                style={{
                  background: 'rgba(255, 179, 0, 0.12)',
                  border: '1px solid rgba(255, 179, 0, 0.35)',
                  borderRadius: 14,
                  padding: '12px 16px',
                  marginBottom: 16,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <span
                    className="material-symbols-rounded"
                    style={{ color: '#ffb300', fontSize: 24 }}
                  >
                    lock
                  </span>
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 13.5 }}>
                      {t('ui.app.e2eeActiveTitle')}
                    </div>
                    <div
                      style={{
                        fontSize: 12,
                        color: 'var(--md-sys-color-on-surface-variant)',
                      }}
                    >
                      {t('ui.app.e2eeActiveSubtitle')}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  className="m3-btn-filled"
                  onClick={() => setShowUnlockModal(true)}
                  style={{ fontSize: 13, padding: '6px 14px' }}
                >
                  {t('ui.app.unlockVault')}
                </button>
              </div>
            )}

            {!isVaultLocked &&
              !onboardingDismissed &&
              entries.length === 0 &&
              categories.length === 0 &&
              (activeTab === 'calendar' || activeTab === 'diary') && (
                <StarterOnboardingCard
                  onApplyTemplate={handleApplyStarterTemplate}
                  onDismiss={() => {
                    localStorage.setItem('pawsitive_onboarding_dismissed', 'true');
                    setOnboardingDismissed(true);
                  }}
                />
              )}

            {activeTab === 'calendar' && (
              <CalendarView
                entries={visibleEntries}
                palette={activePalette}
                selectedDate={selectedDate}
                onSelectDate={handleSelectDate}
                onRefresh={() => handleTriggerSync(false)}
              />
            )}

            {activeTab === 'diary' && (
              <Suspense fallback={<TabLoadingFallback label={t('ui.app.loadingDiary')} />}>
                <DiaryView
                  entries={visibleEntries}
                  palette={activePalette}
                  categories={visibleCategories}
                  selectedDate={selectedDate}
                  onSelectDate={handleSelectDate}
                  onBulkTag={handleBulkTagEntries}
                  onBulkDelete={handleBulkDeleteEntries}
                />
              </Suspense>
            )}

            {activeTab === 'stats' && (
              <Suspense fallback={<TabLoadingFallback label={t('ui.app.loadingStats')} />}>
                <StatsView
                  entries={visibleEntries}
                  palette={activePalette}
                  categories={visibleCategories}
                  tags={visibleTags}
                  onSelectDate={handleSelectDate}
                  initialSubTab={statsSubTab}
                  initialTimeRange={statsTimeRange}
                  onRouteStateChange={handleStatsRouteChange}
                />
              </Suspense>
            )}

            {activeTab === 'heart_rate' && (
              <Suspense fallback={<TabLoadingFallback label={t('ui.app.loadingHeartRate')} />}>
                <HeartRateView />
              </Suspense>
            )}

            {activeTab === 'settings' && (
              <Suspense fallback={<TabLoadingFallback label={t('ui.app.loadingSettings')} />}>
                <SettingsView
                user={user}
                settings={settings}
                customPalettes={customPalettes}
                categories={categories}
                tags={tags}
                reminders={reminders}
                lastSyncTs={lastSyncTs}
                onUpdateSettings={handleUpdateSettings}
                onSaveCustomPalette={async (pal) => {
                  await LocalDatabase.saveCustomPalette(pal);
                  await reloadLocalState();
                  await handleTriggerSync(false);
                }}
                onDeleteCustomPalette={async (id) => {
                  await LocalDatabase.deleteCustomPalette(id);
                  await reloadLocalState();
                  await handleTriggerSync(false);
                }}
                onSaveCategory={async (cat) => {
                  await LocalDatabase.saveCategory(cat);
                  await reloadLocalState();
                  await handleTriggerSync(false);
                }}
                onDeleteCategory={async (id) => {
                  await LocalDatabase.deleteCategory(id);
                  await reloadLocalState();
                  await handleTriggerSync(false);
                }}
                onSaveTag={async (tag) => {
                  await LocalDatabase.saveTag(tag);
                  await reloadLocalState();
                  await handleTriggerSync(false);
                }}
                onDeleteTag={async (id) => {
                  await LocalDatabase.deleteTagAndDuplicates(id);
                  await reloadLocalState();
                  await handleTriggerSync(false);
                }}
                onDeduplicate={async () => {
                  const res = await LocalDatabase.deduplicateData();
                  await reloadLocalState();
                  await handleTriggerSync(false);
                  return res;
                }}
                onSaveReminder={handleSaveReminder}
                onDeleteReminder={handleDeleteReminder}
                onReorderCategories={async (orderedIds) => {
                  await LocalDatabase.reorderCategories(orderedIds);
                  await reloadLocalState();
                  await handleTriggerSync(false);
                }}
                onSyncNow={handleTriggerSync}
                onLogout={handleInitiateLogout}
                onSessionTerminated={handleSessionTerminated}
              />
              </Suspense>
            )}
          </div>
        </main>

        {/* Day Entry Detail Drawer (Persistent on Desktop Calendar/Diary, Slide-Over on Mobile/Tablet) */}
        {showDetailDrawer && (
          <aside className="app-detail-drawer">
            <DayDetailPanel
              date={selectedDate}
              entry={visibleSelectedEntry}
              allEntries={visibleEntries}
              palette={activePalette}
              categories={visibleCategories}
              tags={visibleTags}
              onSave={handleSaveEntry}
              onDelete={handleDeleteEntry}
              onCreateTag={handleCreateTag}
              onClose={() => setDrawerOpen(false)}
              onNavigateDate={handleSelectDate}
            />
          </aside>
        )}
      </div>

      {/* Mobile Bottom Navigation Bar */}
      <nav className="m3-bottom-nav">
        {navItems.map((item) => {
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              className={`m3-bottom-nav-item ${active ? 'active' : ''}`}
              onClick={() => {
                setActiveTab(item.id);
                setDrawerOpen(false);
                if (mainScrollRef.current) {
                  mainScrollRef.current.scrollTop = 0;
                }
                window.scrollTo(0, 0);
              }}
            >
              <div className="m3-bottom-nav-pill">
                <span
                  className={`material-symbols-rounded ${active ? 'filled' : ''}`}
                >
                  {item.icon}
                </span>
              </div>
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Sign Out Confirmation Modal */}
      {showLogoutConfirm && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0, 0, 0, 0.65)',
            zIndex: 1100,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
          onClick={() => setShowLogoutConfirm(false)}
        >
          <div
            ref={logoutDialogRef}
            role="dialog"
            aria-modal="true"
            aria-label={hasUnsyncedOnLogout ? t('ui.app.unsyncedWarningTitle') : t('ui.app.signOutTitle')}
            tabIndex={-1}
            className="m3-card-elevated"
            style={{
              maxWidth: 420,
              width: '100%',
              background: 'var(--md-sys-color-surface-container-high)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12 }}>
              <span
                className="material-symbols-rounded"
                style={{
                  fontSize: 28,
                  color: hasUnsyncedOnLogout
                    ? 'var(--md-sys-color-error)'
                    : 'var(--md-sys-color-primary)',
                }}
              >
                {hasUnsyncedOnLogout ? 'warning' : 'logout'}
              </span>
              <h3 style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>
                {hasUnsyncedOnLogout ? t('ui.app.unsyncedWarningTitle') : t('ui.app.signOutTitle')}
              </h3>
            </div>
            {hasUnsyncedOnLogout ? (
              <p
                style={{
                  margin: '0 0 20px 0',
                  fontSize: 14,
                  color: 'var(--md-sys-color-on-surface-variant)',
                  lineHeight: 1.5,
                }}
              >
                {t('ui.app.unsyncedWarningBody')}
              </p>
            ) : (
              <p
                style={{
                  margin: '0 0 20px 0',
                  fontSize: 14,
                  color: 'var(--md-sys-color-on-surface-variant)',
                  lineHeight: 1.5,
                }}
              >
                {t('ui.app.signOutConfirmBody')}
              </p>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="m3-btn-outlined"
                onClick={() => setShowLogoutConfirm(false)}
              >
                {t('common.cancel')}
              </button>
              {hasUnsyncedOnLogout && (
                <button
                  type="button"
                  className="m3-btn-filled"
                  style={{
                    background: 'var(--md-sys-color-primary)',
                    color: 'var(--md-sys-color-on-primary)',
                  }}
                  onClick={async () => {
                    setShowLogoutConfirm(false);
                    await handleTriggerSync(false);
                    await handleLogout();
                  }}
                >
                  {t('ui.app.syncAndSignOut')}
                </button>
              )}
              <button
                type="button"
                className="m3-btn-filled"
                style={{
                  background: 'var(--md-sys-color-error)',
                  color: 'var(--md-sys-color-on-error)',
                }}
                onClick={async () => {
                  setShowLogoutConfirm(false);
                  await handleLogout();
                }}
              >
                {hasUnsyncedOnLogout ? t('ui.app.discardAndSignOut') : t('ui.app.signOutTitle')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Command Palette (Cmd/Ctrl+K) */}
      <CommandPalette
        isOpen={showCommandPalette}
        onClose={() => setShowCommandPalette(false)}
        entries={visibleEntries}
        todayStr={todayStr}
        vaultUnlocked={vaultStatus === 'unlocked'}
        onNavigateTab={setActiveTab}
        onSelectDate={handleSelectDate}
        onQuickLogMood={(s) => void handleQuickLogMood(s)}
        onLockVault={() => {
          E2eeService.lock();
          showToast(t('ui.app.toastVaultLocked'));
        }}
        onSwitchTheme={(mode, isAmoled) =>
          void handleUpdateSettings({ theme_mode: mode, is_amoled: isAmoled })
        }
        onSyncNow={() => void handleTriggerSync(false)}
      />

      {/* Vault Unlock Popup Modal */}
      {showUnlockModal && (
        <Suspense fallback={null}>
          <VaultUnlockModal
            isOpen={showUnlockModal}
            onClose={() => {
              sessionStorage.setItem('pawsitive_vault_dismissed', 'true');
              setShowUnlockModal(false);
            }}
            onUnlocked={handleVaultUnlocked}
          />
        </Suspense>
      )}

      {/* Floating In-App Toast */}
      {toastMessage && (
        <div className="m3-toast-container">
          <div className="m3-toast">
            <span
              className="material-symbols-rounded"
              style={{ fontSize: 20, color: 'var(--md-sys-color-primary)' }}
            >
              cloud_done
            </span>
            <span>{toastMessage}</span>
          </div>
        </div>
      )}
    </div>
  );
};
