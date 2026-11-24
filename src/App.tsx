import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { format } from 'date-fns';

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
import { AuthService } from './services/authService';
import { E2eeService } from './services/e2eeService';
import { SyncService } from './services/syncService';
import { NotificationServiceInstance } from './services/notificationService';
import { resolvePalette } from './theme/palettes';
import { clearPhotoBlobCache } from './utils/photoResolver';
import { CalendarView } from './components/CalendarView';
import { DayDetailPanel } from './components/DayDetailPanel';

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

const TabLoadingFallback: React.FC<{ label?: string }> = ({ label = 'Loading...' }) => (
  <div
    className="m3-card"
    style={{
      padding: 24,
      textAlign: 'center',
      fontSize: 13,
      color: 'var(--md-sys-color-on-surface-variant)',
    }}
  >
    {label}
  </div>
);

type NavTab = 'calendar' | 'diary' | 'stats' | 'heart_rate' | 'settings';

export const App: React.FC = () => {
  const pathname = window.location.pathname;
  const widgetMatch = pathname.startsWith('/widget/view/')
    ? pathname.replace(/^\/widget\/view\//, '').split('/')[0]
    : '';
  const isOAuthCallback = new URLSearchParams(window.location.search).has('code');
  const [user, setUser] = useState<UserProfile | null>(() =>
    AuthService.getStoredUser(),
  );
  const [isReady, setIsReady] = useState<boolean>(false);
  const [syncing, setSyncing] = useState<boolean>(false);
  const [activeTab, setActiveTab] = useState<NavTab>(() => {
    if (
      pathname.startsWith('/ui/integrations') ||
      pathname.startsWith('/ui/dashboard') ||
      pathname.startsWith('/ui/widgets')
    ) {
      return 'heart_rate';
    }
    return 'calendar';
  });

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
    showToast('Vault unlocked! All entries synchronized.');
  };

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    window.setTimeout(() => {
      setToastMessage((prev) => (prev === msg ? null : prev));
    }, 4000);
  }, []);

  const todayStr = useMemo(() => format(new Date(), 'yyyy-MM-dd'), []);
  const [selectedDate, setSelectedDate] = useState<string>(todayStr);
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

  // Apply Material 3 theme attribute to document root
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
    } else if (settings.theme_mode === 'light') {
      root.setAttribute('data-theme', 'light');
    } else {
      root.setAttribute('data-theme', 'dark');
    }
  }, [settings.theme_mode, settings.is_amoled, widgetMatch]);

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
      if (AuthService.isAuthenticated()) {
        try {
          const freshUser = await AuthService.fetchCurrentUser();
          setUser(freshUser);
          // E2EE vault: boot() performs single registry check + silent device auto-unlock
          await E2eeService.boot();
          setSyncing(true);
          await SyncService.syncAll(false);
          await reloadLocalState();
        } catch {
          setUser(null);
        } finally {
          setSyncing(false);
        }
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
            showToast('Cloud sync complete: entries updated');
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
        showToast('Cloud sync complete: entries updated');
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
      id: `tag_${now}`,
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

  const handleLogout = async () => {
    E2eeService.lock();
    clearPhotoBlobCache();
    localStorage.removeItem('pawsitive_vault_known_enabled');
    localStorage.removeItem('hp_hr_token');
    localStorage.removeItem('hp_hr_ws_url');
    sessionStorage.removeItem('hp_hr_token');
    AuthService.clearAuthSession();
    await LocalDatabase.clearAllData();
    setUser(null);
  };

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
    { id: 'calendar', label: 'Calendar', icon: 'calendar_month' },
    { id: 'diary', label: 'Diary', icon: 'menu_book' },
    { id: 'stats', label: 'Statistics', icon: 'monitoring' },
    { id: 'heart_rate', label: 'Heart Rate', icon: 'favorite' },
    { id: 'settings', label: 'Settings', icon: 'tune' },
  ];

  const showDetailDrawer =
    drawerOpen ||
    (isDesktopWidth && (activeTab === 'calendar' || activeTab === 'diary'));

  return (
    <div className="app-shell">
      {/* Desktop Navigation Drawer / Tablet Navigation Rail */}
      <aside className="m3-nav-sidebar">
        <div className="m3-brand-header">
          <div className="m3-brand-logo">P</div>
          <div className="m3-brand-text">
            <div className="m3-brand-title">Pawsitive</div>
            <div className="m3-brand-subtitle">Mood & Biometrics</div>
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
              {syncing ? 'Syncing delta...' : 'Cloud Synced'}
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <button
              type="button"
              className="m3-icon-btn"
              onClick={() => handleTriggerSync(false)}
              title="Sync with Backend"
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
              title="Sign Out"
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
                <div className="m3-linear-progress" role="progressbar" aria-label="Syncing" />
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
                      End-to-End Encryption is active on this account
                    </div>
                    <div
                      style={{
                        fontSize: 12,
                        color: 'var(--md-sys-color-on-surface-variant)',
                      }}
                    >
                      Your journal is locked on this browser. Unlock with your passphrase to decrypt and view all entries.
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  className="m3-btn-filled"
                  onClick={() => setShowUnlockModal(true)}
                  style={{ fontSize: 13, padding: '6px 14px' }}
                >
                  Unlock Vault
                </button>
              </div>
            )}

            {activeTab === 'calendar' && (
              <CalendarView
                entries={entries}
                palette={activePalette}
                selectedDate={selectedDate}
                onSelectDate={handleSelectDate}
                onRefresh={() => handleTriggerSync(false)}
              />
            )}

            {activeTab === 'diary' && (
              <Suspense fallback={<TabLoadingFallback label="Loading diary..." />}>
                <DiaryView
                  entries={entries}
                  palette={activePalette}
                  selectedDate={selectedDate}
                  onSelectDate={handleSelectDate}
                />
              </Suspense>
            )}

            {activeTab === 'stats' && (
              <Suspense fallback={<TabLoadingFallback label="Loading analytics studio..." />}>
                <StatsView
                  entries={entries}
                  palette={activePalette}
                  categories={categories}
                  tags={tags}
                  onSelectDate={handleSelectDate}
                />
              </Suspense>
            )}

            {activeTab === 'heart_rate' && (
              <Suspense fallback={<TabLoadingFallback label="Loading heart rate studio..." />}>
                <HeartRateView />
              </Suspense>
            )}

            {activeTab === 'settings' && (
              <Suspense fallback={<TabLoadingFallback label="Loading settings..." />}>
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
              entry={selectedEntry}
              palette={activePalette}
              categories={categories}
              tags={tags}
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
                {hasUnsyncedOnLogout ? 'Unsynced Data Warning' : 'Sign Out'}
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
                You have unsynced changes in your entries or settings that have not yet uploaded to the cloud. Signing out now will permanently erase your local unsynced changes!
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
                Are you sure you want to sign out? Your session will end and local cached data on this browser will be cleared.
              </p>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="m3-btn-outlined"
                onClick={() => setShowLogoutConfirm(false)}
              >
                Cancel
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
                  Sync & Sign Out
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
                {hasUnsyncedOnLogout ? 'Discard & Sign Out' : 'Sign Out'}
              </button>
            </div>
          </div>
        </div>
      )}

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
