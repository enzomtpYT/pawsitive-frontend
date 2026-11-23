import { Reminder } from '../types/models';

export type ExtendedNotificationPermission = NotificationPermission | 'unsupported';

class NotificationService {
  private schedulerInterval: number | null = null;
  private channel: BroadcastChannel | null = null;

  constructor() {
    if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
      try {
        this.channel = new BroadcastChannel('pawsitive_notifications');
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
   * afternoon nudge check, with localStorage persistence and multi-tab deduplication.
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

    const checkReminders = async () => {
      if (this.getPermission() !== 'granted') return;

      const now = new Date();
      const currentHours = now.getHours();
      const currentMinutes = now.getMinutes();
      const hoursStr = String(currentHours).padStart(2, '0');
      const minutesStr = String(currentMinutes).padStart(2, '0');
      const currentTime = `${hoursStr}:${minutesStr}`;

      const jsDay = now.getDay();
      const isoDay = jsDay === 0 ? 7 : jsDay;

      const y = now.getFullYear();
      const m = String(now.getMonth() + 1).padStart(2, '0');
      const d = String(now.getDate()).padStart(2, '0');
      const dateKey = `${y}-${m}-${d}`;

      // 1. "Did you forget?" nudge grace window: [12:00, 13:00), fires if
      // YESTERDAY was never logged. Deduped per missed day in localStorage.
      if (currentHours >= 12 && currentHours < 13 && hasEntryForDate) {
        const yesterday = new Date(now);
        yesterday.setDate(yesterday.getDate() - 1);
        const yKey = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`;
        const nudgeKey = `pawsitive_nudge_${yKey}`;
        if (!localStorage.getItem(nudgeKey)) {
          const hasEntry = await hasEntryForDate(yKey);
          if (!hasEntry) {
            localStorage.setItem(nudgeKey, 'fired');
            this.channel?.postMessage({ type: 'nudge_fired', dateKey: yKey });

            const notif = this.sendNotification('Did you forget? 🐾', {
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
        for (const rem of reminders) {
          if (!rem.is_enabled || rem.is_deleted) continue;

          const days = rem.days && rem.days.length > 0 ? rem.days : [1, 2, 3, 4, 5, 6, 7];
          if (rem.time === currentTime && days.includes(isoDay)) {
            const fireStorageKey = `pawsitive_rem_fired_${dateKey}_${rem.id}_${currentTime}`;
            if (localStorage.getItem(fireStorageKey)) continue;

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
