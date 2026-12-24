import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DayEntry, ThemeMode } from '../types/models';
import { getMoodLabel } from '../theme/palettes';
import { useModalFocusTrap } from '../utils/focusTrap';
import type { NavTab } from '../utils/urlRouting';

export interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  entries: DayEntry[];
  todayStr: string;
  vaultUnlocked: boolean;
  onNavigateTab: (tab: NavTab) => void;
  onSelectDate: (date: string) => void;
  onQuickLogMood: (score: number) => void;
  onLockVault: () => void;
  onSwitchTheme: (mode: ThemeMode, isAmoled: boolean) => void;
  onSyncNow: () => void;
}

interface CommandItem {
  id: string;
  group: string;
  label: string;
  subtitle?: string;
  icon: string;
  shortcut?: string;
  keywords: string;
  onExecute: () => void;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  isOpen,
  onClose,
  entries,
  todayStr,
  vaultUnlocked,
  onNavigateTab,
  onSelectDate,
  onQuickLogMood,
  onLockVault,
  onSwitchTheme,
  onSyncNow,
}) => {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useModalFocusTrap(isOpen, dialogRef, onClose);

  useEffect(() => {
    if (isOpen) {
      setQuery('');
      setActiveIndex(0);
      window.setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [isOpen]);

  const commands = useMemo<CommandItem[]>(() => {
    const q = query.trim().toLowerCase();
    const items: CommandItem[] = [];

    // Direct YYYY-MM-DD date jump
    if (ISO_DATE_RE.test(q)) {
      items.push({
        id: `jump-date-${q}`,
        group: t('ui.commandPalette.groupJumpDate'),
        label: t('ui.commandPalette.openDate', { date: q }),
        subtitle: t('ui.commandPalette.openDateSubtitle'),
        icon: 'event',
        keywords: q,
        onExecute: () => {
          onSelectDate(q);
          onClose();
        },
      });
    }

    // Navigation commands
    const navCmds: CommandItem[] = [
      {
        id: 'nav-calendar',
        group: t('ui.commandPalette.groupNavigation'),
        label: t('ui.commandPalette.goCalendar'),
        icon: 'calendar_month',
        keywords: 'calendar month year pixels grid',
        onExecute: () => {
          onNavigateTab('calendar');
          onClose();
        },
      },
      {
        id: 'nav-diary',
        group: t('ui.commandPalette.groupNavigation'),
        label: t('ui.commandPalette.goDiary'),
        icon: 'menu_book',
        shortcut: '/',
        keywords: 'diary journal timeline notes search',
        onExecute: () => {
          onNavigateTab('diary');
          onClose();
        },
      },
      {
        id: 'nav-stats',
        group: t('ui.commandPalette.groupNavigation'),
        label: t('ui.commandPalette.goStats'),
        icon: 'monitoring',
        keywords: 'stats analytics charts trends drivers habits biometrics',
        onExecute: () => {
          onNavigateTab('stats');
          onClose();
        },
      },
      {
        id: 'nav-hr',
        group: t('ui.commandPalette.groupNavigation'),
        label: t('ui.commandPalette.goHeartRate'),
        icon: 'favorite',
        keywords: 'heart rate bpm wearable ble obs overlay widget',
        onExecute: () => {
          onNavigateTab('heart_rate');
          onClose();
        },
      },
      {
        id: 'nav-settings',
        group: t('ui.commandPalette.groupNavigation'),
        label: t('ui.commandPalette.goSettings'),
        icon: 'tune',
        keywords: 'settings preferences theme e2ee tokens backup',
        onExecute: () => {
          onNavigateTab('settings');
          onClose();
        },
      },
      {
        id: 'jump-today',
        group: t('ui.commandPalette.groupNavigation'),
        label: t('ui.commandPalette.jumpToday', { date: todayStr }),
        icon: 'today',
        keywords: `today now ${todayStr}`,
        onExecute: () => {
          onSelectDate(todayStr);
          onClose();
        },
      },
    ];

    // Quick mood 1..5
    const moodCmds: CommandItem[] = [5, 4, 3, 2, 1].map((score) => {
      const moodLabel = getMoodLabel(score, t);
      return {
        id: `quick-mood-${score}`,
        group: t('ui.commandPalette.groupQuickMood'),
        label: t('ui.commandPalette.logMood', { mood: moodLabel, score }),
        subtitle: t('ui.commandPalette.logMoodSubtitle'),
        icon: 'mood',
        shortcut: String(score),
        keywords: `mood log check-in ${score} ${moodLabel.toLowerCase()}`,
        onExecute: () => {
          onQuickLogMood(score);
          onClose();
        },
      };
    });

    // Actions & Themes
    const actionCmds: CommandItem[] = [
      {
        id: 'action-sync',
        group: t('ui.commandPalette.groupActions'),
        label: t('ui.commandPalette.syncNow'),
        icon: 'sync',
        keywords: 'sync cloud refresh pull push',
        onExecute: () => {
          onSyncNow();
          onClose();
        },
      },
      ...(vaultUnlocked
        ? [
            {
              id: 'action-lock-vault',
              group: t('ui.commandPalette.groupSecurity'),
              label: t('ui.commandPalette.lockVault'),
              subtitle: t('ui.commandPalette.lockVaultSubtitle'),
              icon: 'lock',
              keywords: 'lock vault security e2ee encrypt',
              onExecute: () => {
                onLockVault();
                onClose();
              },
            },
          ]
        : []),
      {
        id: 'theme-system',
        group: t('ui.commandPalette.groupTheme'),
        label: t('ui.commandPalette.themeSystem'),
        icon: 'brightness_auto',
        keywords: 'theme system auto match os',
        onExecute: () => {
          onSwitchTheme('system', false);
          onClose();
        },
      },
      {
        id: 'theme-light',
        group: t('ui.commandPalette.groupTheme'),
        label: t('ui.commandPalette.themeLight'),
        icon: 'light_mode',
        keywords: 'theme light bright day',
        onExecute: () => {
          onSwitchTheme('light', false);
          onClose();
        },
      },
      {
        id: 'theme-dark',
        group: t('ui.commandPalette.groupTheme'),
        label: t('ui.commandPalette.themeDark'),
        icon: 'dark_mode',
        keywords: 'theme dark night m3',
        onExecute: () => {
          onSwitchTheme('dark', false);
          onClose();
        },
      },
      {
        id: 'theme-amoled',
        group: t('ui.commandPalette.groupTheme'),
        label: t('ui.commandPalette.themeAmoled'),
        icon: 'contrast',
        keywords: 'theme amoled oled black',
        onExecute: () => {
          onSwitchTheme('dark', true);
          onClose();
        },
      },
    ];

    const staticMatches = [...navCmds, ...moodCmds, ...actionCmds].filter((cmd) => {
      if (!q) return true;
      return (
        cmd.label.toLowerCase().includes(q) ||
        (cmd.subtitle && cmd.subtitle.toLowerCase().includes(q)) ||
        cmd.keywords.toLowerCase().includes(q)
      );
    });
    items.push(...staticMatches);

    // Journal note/tag/emotion search when query is non-empty
    if (q.length >= 2) {
      const matchingEntries = entries
        .filter((e) => {
          if (e.is_deleted) return false;
          const inNotes = e.notes?.toLowerCase().includes(q);
          const inTags = e.tags?.some((t) => t.toLowerCase().includes(q));
          const inEmos = e.emotions?.some((em) => em.toLowerCase().includes(q));
          const inDate = e.date.includes(q);
          return Boolean(inNotes || inTags || inEmos || inDate);
        })
        .slice(0, 8);

      for (const e of matchingEntries) {
        const snippet = e.notes
          ? e.notes.replace(/\s+/g, ' ').slice(0, 72)
          : [...(e.emotions || []), ...(e.tags || [])].slice(0, 5).join(', ') ||
            t('ui.commandPalette.moodFallback', { score: e.score });
        items.push({
          id: `entry-${e.date}`,
          group: t('ui.commandPalette.groupEntries'),
          label: `${e.date} · ${getMoodLabel(e.score, t) || `${e.score}/5`}`,
          subtitle: snippet,
          icon: 'description',
          keywords: `${e.date} ${snippet}`,
          onExecute: () => {
            onSelectDate(e.date);
            onClose();
          },
        });
      }
    }

    return items;
  }, [
    query,
    entries,
    todayStr,
    vaultUnlocked,
    onNavigateTab,
    onSelectDate,
    onQuickLogMood,
    onLockVault,
    onSwitchTheme,
    onSyncNow,
    onClose,
    t,
  ]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  if (!isOpen) return null;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => (commands.length > 0 ? (prev + 1) % commands.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) =>
        commands.length > 0 ? (prev - 1 + commands.length) % commands.length : 0,
      );
    } else if (e.key === 'Enter' && commands[activeIndex]) {
      e.preventDefault();
      commands[activeIndex].onExecute();
    }
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 2500,
        background: 'rgba(0, 0, 0, 0.65)',
        backdropFilter: 'blur(4px)',
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'center',
        padding: '10vh 16px 16px',
      }}
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={t('ui.commandPalette.ariaLabel')}
        tabIndex={-1}
        className="m3-card-elevated"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
        style={{
          width: '100%',
          maxWidth: 560,
          padding: 0,
          overflow: 'hidden',
          background: 'var(--md-sys-color-surface-container-high)',
          border: '1px solid var(--md-sys-color-outline-variant)',
          boxShadow: '0 24px 60px rgba(0, 0, 0, 0.55)',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            padding: '14px 16px',
            borderBottom: '1px solid var(--md-sys-color-outline-variant)',
          }}
        >
          <span className="material-symbols-rounded" style={{ color: 'var(--md-sys-color-primary)' }}>
            search
          </span>
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('ui.commandPalette.placeholder')}
            aria-label={t('ui.commandPalette.searchAria')}
            style={{
              flex: 1,
              background: 'transparent',
              border: 'none',
              color: 'var(--md-sys-color-on-surface)',
              fontSize: 14.5,
              outline: 'none',
              fontFamily: 'inherit',
            }}
          />
            <kbd
            style={{
              fontSize: 11,
              padding: '2px 6px',
              borderRadius: 6,
              border: '1px solid var(--md-sys-color-outline-variant)',
              color: 'var(--md-sys-color-on-surface-variant)',
            }}
          >
            {t('ui.commandPalette.escKey')}
          </kbd>
        </div>

        <div
          role="listbox"
          aria-label={t('ui.commandPalette.commandsAria')}
          style={{ maxHeight: 380, overflowY: 'auto', padding: 8 }}
        >
          {commands.length === 0 ? (
            <div
              style={{
                padding: '24px 16px',
                textAlign: 'center',
                fontSize: 13,
                color: 'var(--md-sys-color-on-surface-variant)',
              }}
            >
              {t('ui.commandPalette.empty')}
            </div>
          ) : (
            commands.map((cmd, idx) => {
              const isSelected = idx === activeIndex;
              return (
                <button
                  key={cmd.id}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={cmd.onExecute}
                  style={{
                    width: '100%',
                    textAlign: 'left',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    padding: '10px 12px',
                    borderRadius: 10,
                    border: 'none',
                    cursor: 'pointer',
                    fontFamily: 'inherit',
                    background: isSelected
                      ? 'var(--md-sys-color-primary-container)'
                      : 'transparent',
                    color: isSelected
                      ? 'var(--md-sys-color-on-primary-container)'
                      : 'var(--md-sys-color-on-surface)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                    <span className="material-symbols-rounded" style={{ fontSize: 19, flexShrink: 0 }}>
                      {cmd.icon}
                    </span>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 13.5, fontWeight: 600 }}>{cmd.label}</div>
                      {cmd.subtitle && (
                        <div
                          style={{
                            fontSize: 11.5,
                            opacity: 0.78,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {cmd.subtitle}
                        </div>
                      )}
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                    <span style={{ fontSize: 10.5, opacity: 0.65 }}>{cmd.group}</span>
                    {cmd.shortcut && (
                      <kbd
                        style={{
                          fontSize: 11,
                          padding: '1px 6px',
                          borderRadius: 5,
                          border: '1px solid currentColor',
                          opacity: 0.75,
                        }}
                      >
                        {cmd.shortcut}
                      </kbd>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
