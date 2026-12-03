import { Reminder } from '../types/models';

export type ExtendedNotificationPermission = NotificationPermission | 'unsupported';

const STALE_KEY_MAX_AGE_DAYS = 14;
const REM_KEY_REGEX = /^pawsitive_rem_fired_(\d{4}-\d{2}-\d{2})_/;
const NUDGE_KEY_REGEX = /^pawsitive_nudge_(\d{4}-\d{2}-\d{2})$/;

/**
 * Prunes localStorage notification dedupe keys older than `maxAgeDays` so
 * long-running web sessions never accumulate unbounded storage keys.
 */
export function pruneStaleNotificationKeys(
  now: Date = new Date(),
  maxAgeDays: number = STALE_KEY_MAX_AGE_DAYS,
): number {
  if (typeof localStorage === 'undefined') return 0;
  const cutoffMs = now.getTime() - maxAgeDays * 86_400_000;
  const toRemove: string[] = [];

  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key) continue;
    const match = REM_KEY_REGEX.exec(key) || NUDGE_KEY_REGEX.exec(key);
    if (!match) continue;
    const keyDateMs = Date.parse(`${match[1]}T00:00:00Z`);
    if (Number.isFinite(keyDateMs) && keyDateMs < cutoffMs) {
      toRemove.push(key);
    }
  }

  for (const key of toRemove) {
    localStorage.removeItem(key);
  }
  return toRemove.length;
}

/**
 * Pure decision helper for whether a reminder should fire at `now`, honoring
 * enabled/deleted flags, HH:mm match, ISO weekday filter (1=Mon..7=Sun),
 * and `skip_if_logged`.
 */
export function shouldFireReminder(
  rem: Reminder,
  now: Date,
  todayLogged: boolean,
): boolean {
  if (!rem.is_enabled || rem.is_deleted) return false;
  if (rem.skip_if_logged && todayLogged) return false;
  const currentTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  if (rem.time !== currentTime) return false;
  const jsDay = now.getDay();
  const isoDay = jsDay === 0 ? 7 : jsDay;
  const days = rem.days && rem.days.length > 0 ? rem.days : [1, 2, 3, 4, 5, 6, 7];
  return days.includes(isoDay);
}

class NotificationService {
  private schedulerInterval: number | null = null;
  private channel: BroadcastChannel | null = null;
  private recentBroadcastKeys = new Set<string>();

  constructor() {
    if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
      try {
        this.channel = new BroadcastChannel('pawsitive_notifications');
        this.channel.onmessage = (event: MessageEvent) => {
          const data = event.data as
            | { type?: 'nudge_fired'; dateKey?: string }
            | { type?: 'reminder_fired'; fireKey?: string }
            | null;
          if (!data || typeof data !== 'object') return;
          if (data.type === 'nudge_fired' && typeof data.dateKey === 'string') {
            const key = `pawsitive_nudge_${data.dateKey}`;
            this.recentBroadcastKeys.add(key);
            localStorage.setItem(key, 'fired');
          } else if (data.type === 'reminder_fired' && typeof data.fireKey === 'string') {
            this.recentBroadcastKeys.add(data.fireKey);
            localStorage.setItem(data.fireKey, String(Date.now()));
          }
        };
      } catch {
        this.channel = null;
      }
    }
  }

  isSupported(): boolean {
    return typeof window !== 'undefined' && 'Notification' in window;
  }

  getPermission(): ExtendedNotificationPermission {
    if (!this.isSupported()) return 'unsupported';
    return Notification.permission;
  }

  async requestPermission(): Promise<ExtendedNotificationPermission> {
    if (!this.isSupported()) return 'unsupported';
    try {
      const permission = await Notification.requestPermission();
      return permission;
    } catch {
      return 'denied';
    }
  }

  sendNotification(title: string, options?: NotificationOptions): Notification | null {
    if (!this.isSupported() || this.getPermission() !== 'granted') {
      return null;
    }
    try {
      return new Notification(title, {
        icon: '/pawsitive_icon.png',
        badge: '/pawsitive_icon.png',
        ...options,
      });
    } catch {
      return null;
    }
  }

  /**
   * Starts a background scheduler checking every 30 seconds for active reminders
   * matching current local time (HH:mm) and day of week (1=Mon..7=Sun), plus
   * afternoon nudge check, with localStorage cleanup and multi-tab deduplication.
   */
  startScheduler(
    getReminders: () => Promise<Reminder[]>,
    onOpenDate: (dateKey: string) => void,
    hasEntryForDate?: (dateKey: string) => Promise<boolean>,
    onNudgeFired?: (dateKey: string) => void,
  ): () => void {
    if (this.schedulerInterval !== null) {
      window.clearInterval(this.schedulerInterval);
    }

    pruneStaleNotificationKeys();
    let lastPruneDay = '';

    const checkReminders = async () => {
      if (this.getPermission() !== 'granted') return;

      const now = new Date();
      const currentHours = now.getHours();
      const currentMinutes = now.getMinutes();
      const hoursStr = String(currentHours).padStart(2, '0');
      const minutesStr = String(currentMinutes).padStart(2, '0');
      const currentTime = `${hoursStr}:${minutesStr}`;

      const y = now.getFullYear();
      const m = String(now.getMonth() + 1).padStart(2, '0');
      const d = String(now.getDate()).padStart(2, '0');
      const dateKey = `${y}-${m}-${d}`;

      if (lastPruneDay !== dateKey) {
        lastPruneDay = dateKey;
        pruneStaleNotificationKeys(now);
      }

      // 1. "Did you forget?" nudge grace window: [12:00, 13:00), fires if
      // YESTERDAY was never logged. Deduped per missed day across tabs.
      if (currentHours >= 12 && currentHours < 13 && hasEntryForDate) {
        const yesterday = new Date(now);
        yesterday.setDate(yesterday.getDate() - 1);
        const yKey = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`;
        const nudgeKey = `pawsitive_nudge_${yKey}`;
        if (!this.recentBroadcastKeys.has(nudgeKey) && !localStorage.getItem(nudgeKey)) {
          const hasEntry = await hasEntryForDate(yKey);
          if (!hasEntry) {
            this.recentBroadcastKeys.add(nudgeKey);
            localStorage.setItem(nudgeKey, 'fired');
            this.channel?.postMessage({ type: 'nudge_fired', dateKey: yKey });

            const notif = this.sendNotification('Did you forget?', {
              body: 'Yesterday is still blank. Take a quick moment to backfill how you felt!',
              tag: `pawsitive-nudge-${yKey}`,
            });
            if (notif) {
              notif.onclick = () => {
                window.focus();
                onOpenDate(yKey);
                notif.close();
              };
            }
            onNudgeFired?.(yKey);
          }
        }
      }

      // 2. Scheduled custom reminders
      try {
        const reminders = await getReminders();
        let todayLoggedCache: boolean | null = null;
        for (const rem of reminders) {
          if (!rem.is_enabled || rem.is_deleted) continue;

          if (rem.skip_if_logged && hasEntryForDate) {
            if (todayLoggedCache === null) {
              todayLoggedCache = await hasEntryForDate(dateKey);
            }
          }

          if (shouldFireReminder(rem, now, todayLoggedCache === true)) {
            const fireStorageKey = `pawsitive_rem_fired_${dateKey}_${rem.id}_${currentTime}`;
            if (
              this.recentBroadcastKeys.has(fireStorageKey) ||
              localStorage.getItem(fireStorageKey)
            ) {
              continue;
            }

            this.recentBroadcastKeys.add(fireStorageKey);
            localStorage.setItem(fireStorageKey, String(Date.now()));
            this.channel?.postMessage({ type: 'reminder_fired', fireKey: fireStorageKey });

            const assignedDateKey = dateKey;
            const notif = this.sendNotification(rem.title || 'Daily Reminder', {
              body: rem.body || 'How was your day today? Log your mood in Pawsitive.',
              tag: `pawsitive-reminder-${rem.id}-${assignedDateKey}`,
            });

            if (notif) {
              notif.onclick = () => {
                window.focus();
                onOpenDate(assignedDateKey);
                notif.close();
              };
            }
          }
        }
      } catch {
        // Scheduler is silent and resilient
      }
    };

    void checkReminders();
    this.schedulerInterval = window.setInterval(checkReminders, 30_000);

    return () => {
      if (this.schedulerInterval !== null) {
        window.clearInterval(this.schedulerInterval);
        this.schedulerInterval = null;
      }
    };
  }
}

export const NotificationServiceInstance = new NotificationService();
