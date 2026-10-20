import { Reminder } from '../types/models';

class NotificationService {
  private schedulerInterval: number | null = null;
  private lastFiredKey: string = '';

  isSupported(): boolean {
    return typeof window !== 'undefined' && 'Notification' in window;
  }

  getPermission(): NotificationPermission {
    if (!this.isSupported()) return 'denied';
    return Notification.permission;
  }

  async requestPermission(): Promise<NotificationPermission> {
    if (!this.isSupported()) return 'denied';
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
   * matching current local time (HH:mm) and day of week (1=Mon..7=Sun).
   */
  startScheduler(
    getReminders: () => Promise<Reminder[]>,
    onOpenToday: () => void,
  ): () => void {
    if (this.schedulerInterval !== null) {
      window.clearInterval(this.schedulerInterval);
    }

    const checkReminders = async () => {
      if (this.getPermission() !== 'granted') return;

      const now = new Date();
      const hours = String(now.getHours()).padStart(2, '0');
      const minutes = String(now.getMinutes()).padStart(2, '0');
      const currentTime = `${hours}:${minutes}`;

      // Convert JS getDay() (0=Sun, 1=Mon, ..., 6=Sat) to 1..7 (Mon=1, ..., Sun=7)
      const jsDay = now.getDay();
      const isoDay = jsDay === 0 ? 7 : jsDay;

      const y = now.getFullYear();
      const m = String(now.getMonth() + 1).padStart(2, '0');
      const d = String(now.getDate()).padStart(2, '0');
      const dateKey = `${y}-${m}-${d}`;

      try {
        const reminders = await getReminders();
        for (const rem of reminders) {
          if (!rem.is_enabled || rem.is_deleted) continue;

          // Check time and day
          const days = rem.days && rem.days.length > 0 ? rem.days : [1, 2, 3, 4, 5, 6, 7];
          if (rem.time === currentTime && days.includes(isoDay)) {
            const fireKey = `${rem.id}:${dateKey}:${currentTime}`;
            if (this.lastFiredKey === fireKey) continue;
            this.lastFiredKey = fireKey;

            const notif = this.sendNotification(rem.title || 'Daily Reminder', {
              body: rem.body || 'How was your day today? Log your mood in Pawsitive.',
              tag: `pawsitive-reminder-${rem.id}`,
            });

            if (notif) {
              notif.onclick = () => {
                window.focus();
                onOpenToday();
                notif.close();
              };
            }
          }
        }
      } catch {
        // Scheduler is silent and resilient
      }
    };

    // Initial check + repeat every 30 seconds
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
