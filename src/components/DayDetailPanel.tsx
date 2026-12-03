import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { endOfISOWeek, format, parseISO, startOfISOWeek } from 'date-fns';
import {
  AudioAttachment,
  DayEntry,
  GoalPeriod,
  HealthMetrics,
  MoodPalette,
  TagCategory,
  TagItem,
} from '../types/models';
import { MoodIcon } from './MoodIcon';
import { MarkdownView } from './MarkdownView';
import { VoiceMemosCard } from './VoiceMemosCard';
import { getMoodColorHex, MOOD_LABELS } from '../theme/palettes';
import { isDisplayablePhotoRef, usePhotoUrl } from '../utils/photoResolver';
import { SyncService } from '../services/syncService';

export type MarkdownFormatAction =
  | 'bold'
  | 'italic'
  | 'strike'
  | 'bullet'
  | 'numbered'
  | 'link';

/**
 * Pure Markdown formatting helper used by the DayDetailPanel notes toolbar.
 */
export function applyMarkdownFormat(
  text: string,
  selectionStart: number,
  selectionEnd: number,
  action: MarkdownFormatAction,
): { nextText: string; nextCursorStart: number; nextCursorEnd: number } {
  const start = Math.max(0, Math.min(selectionStart, text.length));
  const end = Math.max(start, Math.min(selectionEnd, text.length));
  const before = text.slice(0, start);
  const selected = text.slice(start, end);
  const after = text.slice(end);

  const wrapInline = (prefix: string, suffix: string, placeholder: string) => {
    const inner = selected || placeholder;
    const inserted = `${prefix}${inner}${suffix}`;
    return {
      nextText: `${before}${inserted}${after}`,
      nextCursorStart: start + prefix.length,
      nextCursorEnd: start + prefix.length + inner.length,
    };
  };

  switch (action) {
    case 'bold':
      return wrapInline('**', '**', 'bold text');
    case 'italic':
      return wrapInline('*', '*', 'italic text');
    case 'strike':
      return wrapInline('~~', '~~', 'strikethrough');
    case 'link': {
      const label = selected || 'link text';
      const urlPlaceholder = 'https://';
      const inserted = `[${label}](${urlPlaceholder})`;
      const urlStart = start + label.length + 3;
      return {
        nextText: `${before}${inserted}${after}`,
        nextCursorStart: urlStart,
        nextCursorEnd: urlStart + urlPlaceholder.length,
      };
    }
    case 'bullet': {
      const target = selected || 'List item';
      const formatted = target
        .split('\n')
        .map((line) => (line.startsWith('- ') ? line : `- ${line}`))
        .join('\n');
      const needsNewline = before.length > 0 && !before.endsWith('\n') ? '\n' : '';
      return {
        nextText: `${before}${needsNewline}${formatted}${after}`,
        nextCursorStart: start + needsNewline.length,
        nextCursorEnd: start + needsNewline.length + formatted.length,
      };
    }
    case 'numbered': {
      const target = selected || 'List item';
      const formatted = target
        .split('\n')
        .map((line, i) => `${i + 1}. ${line.replace(/^\d+\.\s+/, '')}`)
        .join('\n');
      const needsNewline = before.length > 0 && !before.endsWith('\n') ? '\n' : '';
      return {
        nextText: `${before}${needsNewline}${formatted}${after}`,
        nextCursorStart: start + needsNewline.length,
        nextCursorEnd: start + needsNewline.length + formatted.length,
      };
    }
  }
}

interface DayDetailPanelProps {
  date: string;
  entry: DayEntry | null;
  allEntries?: DayEntry[];
  palette: MoodPalette;
  categories: TagCategory[];
  tags: TagItem[];
  onSave: (entry: DayEntry) => Promise<void>;
  onDelete: (date: string) => Promise<void>;
  onCreateTag: (categoryId: string, tagName: string) => Promise<void>;
  onClose: () => void;
  onNavigateDate?: (date: string) => void;
}

export interface HabitGoalProgress {
  current: number;
  target: number;
  pct: number;
  period: GoalPeriod;
  achieved: boolean;
}

function readHabitFromRecord(
  habits: Record<string, number> | undefined,
  cat: TagCategory,
): number {
  if (!habits) return 0;
  const raw =
    habits[cat.name] ??
    habits[cat.name.toLowerCase()] ??
    habits[cat.id] ??
    0;
  return Number.isFinite(raw) && raw > 0 ? raw : 0;
}

/**
 * Computes daily or ISO-week (Mon-Sun) goal progress for a counter or duration habit.
 */
export function computeHabitGoalProgress(
  cat: TagCategory,
  currentDayValue: number,
  dateStr: string,
  allEntries: DayEntry[] = [],
): HabitGoalProgress | null {
  if (cat.type !== 'counter' && cat.type !== 'duration') return null;
  const target = cat.goal_value;
  if (typeof target !== 'number' || !Number.isFinite(target) || target <= 0) {
    return null;
  }
  const period: GoalPeriod = cat.goal_period === 'weekly' ? 'weekly' : 'daily';
  const safeDayVal = Number.isFinite(currentDayValue) && currentDayValue > 0 ? currentDayValue : 0;

  let current = safeDayVal;
  if (period === 'weekly') {
    const dt = parseISO(dateStr);
    if (!Number.isNaN(dt.getTime())) {
      const weekStart = format(startOfISOWeek(dt), 'yyyy-MM-dd');
      const weekEnd = format(endOfISOWeek(dt), 'yyyy-MM-dd');
      let sum = safeDayVal;
      for (const e of allEntries) {
        if (e.is_deleted || e.date === dateStr) continue;
        if (e.date >= weekStart && e.date <= weekEnd) {
          sum += readHabitFromRecord(e.habits, cat);
        }
      }
      current = sum;
    }
  }

  const pct = Math.min(100, Math.round((current / target) * 100));
  return {
    current,
    target,
    pct,
    period,
    achieved: current >= target,
  };
}

function formatTimestampHHMM(ts: number | undefined): string {
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return '';
  const dt = new Date(ts);
  if (Number.isNaN(dt.getTime())) return '';
  return `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
}

function applyHHMMToDateMs(dateStr: string, hhmm: string): number {
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return 0;
  const [y, mo, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, (mo || 1) - 1, d || 1, Number(m[1]), Number(m[2]), 0, 0);
  return Number.isNaN(dt.getTime()) ? 0 : dt.getTime();
}

function formatDurationMinutes(mins: number): string {
  const rounded = Math.round(mins);
  const hrs = Math.floor(rounded / 60);
  const rem = rounded % 60;
  if (hrs > 0) return rem > 0 ? `${hrs}h ${rem}m` : `${hrs}h`;
  return `${rounded}m`;
}

function hasAnyHealthMetrics(metrics: HealthMetrics | undefined): boolean {
  if (!metrics) return false;
  return (
    metrics.sleep_minutes != null ||
    metrics.deep_sleep_min != null ||
    metrics.rem_sleep_min != null ||
    metrics.steps != null ||
    metrics.active_kcal != null ||
    metrics.hrv_rmssd_ms != null ||
    metrics.resting_hr != null
  );
}

const MONTH_SHORT = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];
const DOW_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function formatPhoneDateHeader(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return `${MONTH_SHORT[m - 1]} ${d}, ${y} ${DOW_SHORT[dt.getDay()]}`;
}

function shiftDate(dateStr: string, deltaDays: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d + deltaDays);
  const ny = dt.getFullYear();
  const nm = String(dt.getMonth() + 1).padStart(2, '0');
  const nd = String(dt.getDate()).padStart(2, '0');
  return `${ny}-${nm}-${nd}`;
}

const SafePhotoImage: React.FC<{
  img: string;
  alt?: string;
  style?: React.CSSProperties;
}> = ({ img, alt = '', style }) => {
  const photoUrl = usePhotoUrl(img);
  const [errored, setErrored] = useState(false);

  useEffect(() => {
    setErrored(false);
  }, [photoUrl, img]);

  if (!photoUrl || errored) {
    return (
      <div
        style={{
          ...style,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'var(--md-sys-color-surface-container)',
          color: 'var(--md-sys-color-outline)',
        }}
      >
        <span className="material-symbols-rounded" style={{ fontSize: 20 }}>
          {errored ? 'broken_image' : 'image'}
        </span>
      </div>
    );
  }

  return (
    <img
      src={photoUrl}
      alt={alt}
      loading="lazy"
      decoding="async"
      style={style}
      onError={() => setErrored(true)}
    />
  );
};

export const DayDetailPanel: React.FC<DayDetailPanelProps> = ({
  date,
  entry,
  allEntries = [],
  palette,
  categories,
  tags,
  onSave,
  onDelete,
  onCreateTag,
  onClose,
  onNavigateDate,
}) => {
  const [scores, setScores] = useState<number[]>(
    entry?.scores && entry.scores.length > 0
      ? entry.scores
      : entry?.score
        ? [entry.score]
        : [],
  );
  const [scoreTimestamps, setScoreTimestamps] = useState<number[]>(
    entry?.score_timestamps || [],
  );
  const [selectedTags, setSelectedTags] = useState<string[]>(entry?.tags || []);
  const [selectedEmotions, setSelectedEmotions] = useState<string[]>(entry?.emotions || []);
  const [habits, setHabits] = useState<Record<string, number>>(entry?.habits || {});
  const [notes, setNotes] = useState<string>(entry?.notes || '');
  const [images, setImages] = useState<string[]>(entry?.images || []);
  const [audioNotes, setAudioNotes] = useState<AudioAttachment[]>(entry?.audio_notes || []);
  const [notesPreview, setNotesPreview] = useState(true);
  const [newTagInputs, setNewTagInputs] = useState<Record<string, string>>({});
  const [openAddTagCat, setOpenAddTagCat] = useState<string | null>(null);
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [autoSaveState, setAutoSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const notesTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  const savedSnapshot = useMemo(
    () =>
      JSON.stringify({
        scores:
          entry?.scores && entry.scores.length > 0
            ? entry.scores
            : entry?.score
              ? [entry.score]
              : [],
        scoreTimestamps: entry?.score_timestamps || [],
        tags: entry?.tags || [],
        emotions: entry?.emotions || [],
        habits: entry?.habits || {},
        notes: entry?.notes || '',
        images: entry?.images || [],
        audioNotes: entry?.audio_notes || [],
      }),
    [entry],
  );

  const draftSnapshot = useMemo(
    () =>
      JSON.stringify({
        scores,
        scoreTimestamps,
        tags: selectedTags,
        emotions: selectedEmotions,
        habits,
        notes,
        images,
        audioNotes,
      }),
    [scores, scoreTimestamps, selectedTags, selectedEmotions, habits, notes, images, audioNotes],
  );

  const hasContent =
    scores.length > 0 ||
    notes.trim().length > 0 ||
    selectedTags.length > 0 ||
    selectedEmotions.length > 0 ||
    images.length > 0 ||
    audioNotes.length > 0 ||
    Object.values(habits).some((v) => v > 0);

  const isDirty = draftSnapshot !== savedSnapshot && (entry !== null || hasContent);

  useEffect(() => {
    setScores(
      entry?.scores && entry.scores.length > 0
        ? entry.scores
        : entry?.score
          ? [entry.score]
          : [],
    );
    setScoreTimestamps(entry?.score_timestamps || []);
    setSelectedTags(entry?.tags || []);
    setSelectedEmotions(entry?.emotions || []);
    setHabits(entry?.habits || {});
    setNotes(entry?.notes || '');
    setImages(entry?.images || []);
    setAudioNotes(entry?.audio_notes || []);
    setNotesPreview(true);
    setAutoSaveState('idle');
  }, [date, entry]);

  // Warn before unloading tab with unsaved changes
  useEffect(() => {
    if (!isDirty) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [isDirty]);

  // Window key listener for enlarged photo viewer (Escape, ArrowLeft, ArrowRight)
  useEffect(() => {
    if (previewIndex === null) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPreviewIndex(null);
      } else if (e.key === 'ArrowLeft') {
        setPreviewIndex((prev) => (prev !== null && prev > 0 ? prev - 1 : prev));
      } else if (e.key === 'ArrowRight') {
        setPreviewIndex((prev) =>
          prev !== null && prev < images.length - 1 ? prev + 1 : prev,
        );
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [previewIndex, images.length]);

  const isEmotionCategory = (cat: TagCategory): boolean => {
    return (
      cat.id === 'cat_emotions' ||
      cat.name.trim().toLowerCase() === 'emotions' ||
      cat.name.trim().toLowerCase() === 'emotion'
    );
  };

  // Deduplicate categories by normalized name + type so starter categories and phone-synced categories never double-render
  const uniqueCategories = useMemo(() => {
    const map = new Map<string, TagCategory>();
    for (const c of categories) {
      if (c.is_deleted) continue;
      const normType = c.type === 'tag' || c.type === 'nested' || c.type === 'sport' ? 'tag' : c.type;
      const key = `${normType}:${c.name.trim().toLowerCase()}`;
      const existing = map.get(key);
      // Prefer synced/non-default categories from the phone over starter defaults
      if (!existing || (existing.is_default && !c.is_default)) {
        map.set(key, c);
      }
    }
    return Array.from(map.values()).sort(
      (a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0),
    );
  }, [categories]);

  const getHabitValue = (cat: TagCategory): number => {
    return (
      habits[cat.name] ??
      habits[cat.name.toLowerCase()] ??
      habits[cat.id] ??
      0
    );
  };

  const handleSetHabitValue = (cat: TagCategory, val: number) => {
    const nextVal = Math.max(0, val);
    setHabits((prev) => {
      const copy = { ...prev };
      delete copy[cat.id];
      delete copy[cat.name.toLowerCase()];
      copy[cat.name] = nextVal;
      return copy;
    });
  };

  const handleAddScore = (score: number) => {
    const now = Date.now();
    setScores((prev) => [...prev, score]);
    setScoreTimestamps((prev) => {
      const padded = [...prev];
      while (padded.length < scores.length) padded.push(0);
      return [...padded.slice(0, scores.length), now];
    });
  };

  const handleUpdateScore = (index: number, delta: number) => {
    setScores((prev) => {
      const next = [...prev];
      const updated = Math.min(5, Math.max(1, next[index] + delta));
      next[index] = updated;
      return next;
    });
  };

  const handleUpdateScoreTime = (index: number, hhmm: string) => {
    const nextMs = hhmm ? applyHHMMToDateMs(date, hhmm) : 0;
    setScoreTimestamps((prev) => {
      const padded = [...prev];
      while (padded.length < scores.length) padded.push(0);
      padded[index] = nextMs;
      return padded;
    });
  };

  const handleRemoveScore = (index: number) => {
    setScores((prev) => prev.filter((_, i) => i !== index));
    setScoreTimestamps((prev) => prev.filter((_, i) => i !== index));
  };

  const handleToggleTag = (cat: TagCategory, tagName: string) => {
    if (isEmotionCategory(cat)) {
      setSelectedEmotions((prev) =>
        prev.includes(tagName) ? prev.filter((t) => t !== tagName) : [...prev, tagName],
      );
    } else {
      setSelectedTags((prev) =>
        prev.includes(tagName) ? prev.filter((t) => t !== tagName) : [...prev, tagName],
      );
    }
  };

  const handleCreateCustomTag = async (cat: TagCategory) => {
    const name = (newTagInputs[cat.id] || '').trim();
    if (!name) return;
    await onCreateTag(cat.id, name);
    if (isEmotionCategory(cat)) {
      if (!selectedEmotions.includes(name)) {
        setSelectedEmotions((prev) => [...prev, name]);
      }
    } else {
      if (!selectedTags.includes(name)) {
        setSelectedTags((prev) => [...prev, name]);
      }
    }
    setNewTagInputs((prev) => ({ ...prev, [cat.id]: '' }));
    setOpenAddTagCat(null);
  };

  const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    setUploadError(null);
    const remaining = 4 - images.length;
    const filesToUpload = Array.from(files).slice(0, remaining);
    e.target.value = '';

    filesToUpload.forEach((file) => {
      SyncService.uploadPhoto(file, entry?.id)
        .then((url) => {
          setImages((prev) => [...prev, url].slice(0, 4));
        })
        .catch((err) => {
          setUploadError(
            err instanceof Error ? err.message : 'Failed to upload photo.',
          );
        });
    });
  };

  const handleSave = useCallback(async () => {
    setSaving(true);
    setAutoSaveState('saving');
    try {
      const finalScores = scores.length > 0 ? scores : [3];
      const avgScore = Math.round(
        finalScores.reduce((a, b) => a + b, 0) / finalScores.length,
      );
      const now = Date.now();

      const normalizedTimestamps =
        scoreTimestamps.length > 0
          ? finalScores.map((_, idx) => scoreTimestamps[idx] ?? 0)
          : undefined;

      const updatedEntry: DayEntry = {
        id: entry?.id || crypto.randomUUID(),
        user_id: entry?.user_id || null,
        date,
        score: avgScore,
        scores: finalScores,
        score_timestamps: normalizedTimestamps,
        palette_id: palette.id,
        notes: notes.trim() ? notes : null,
        tags: selectedTags,
        emotions: selectedEmotions,
        images,
        audio_notes: audioNotes,
        health_metrics: entry?.health_metrics,
        habits,
        created_at: entry?.created_at || now,
        updated_at: now,
        is_synced: false,
        is_deleted: false,
      };
      await onSave(updatedEntry);
      setAutoSaveState('saved');
    } finally {
      setSaving(false);
    }
  }, [
    scores,
    scoreTimestamps,
    entry,
    date,
    palette.id,
    notes,
    selectedTags,
    selectedEmotions,
    images,
    audioNotes,
    habits,
    onSave,
  ]);

  // Listen for Cmd/Ctrl+S global save event
  useEffect(() => {
    const onGlobalSave = () => {
      if (!saving && (isDirty || hasContent)) {
        void handleSave();
      }
    };
    window.addEventListener('pawsitive:save-day', onGlobalSave);
    return () => window.removeEventListener('pawsitive:save-day', onGlobalSave);
  }, [handleSave, saving, isDirty, hasContent]);

  // Debounced auto-save after 2.5s of idle editing when mood score is set
  useEffect(() => {
    if (!isDirty || saving || scores.length === 0) return;
    const timer = window.setTimeout(() => {
      void handleSave();
    }, 2500);
    return () => window.clearTimeout(timer);
  }, [isDirty, saving, scores.length, draftSnapshot, handleSave]);

  const guardedNavigateDate = (targetDate: string) => {
    if (!onNavigateDate) return;
    if (isDirty && !window.confirm('You have unsaved changes on this day. Leave without saving?')) {
      return;
    }
    onNavigateDate(targetDate);
  };

  const guardedClose = () => {
    if (isDirty && !window.confirm('You have unsaved changes on this day. Discard and close?')) {
      return;
    }
    onClose();
  };

  const handleApplyMarkdown = (action: MarkdownFormatAction) => {
    const textarea = notesTextareaRef.current;
    const selStart = textarea ? textarea.selectionStart : notes.length;
    const selEnd = textarea ? textarea.selectionEnd : notes.length;
    const { nextText, nextCursorStart, nextCursorEnd } = applyMarkdownFormat(
      notes,
      selStart,
      selEnd,
      action,
    );
    setNotes(nextText);
    window.requestAnimationFrame(() => {
      if (notesTextareaRef.current) {
        notesTextareaRef.current.focus();
        notesTextareaRef.current.setSelectionRange(nextCursorStart, nextCursorEnd);
      }
    });
  };

  // Compute EmotionEvolutionTrack SVG geometry matching emotion_evolution_track.dart
  const trackData = useMemo(() => {
    const W = 400;
    const H = 115;
    if (scores.length === 0) return null;

    const pts = scores.map((s, i) => {
      const x =
        scores.length === 1 ? W / 2 : (W / (scores.length + 1)) * (i + 1);
      const normalizedScore = (s - 1) / 4.0;
      const y = H * 0.72 - normalizedScore * (H * 0.44);
      return { x, y, score: s, color: getMoodColorHex(palette, s) };
    });

    let pathD = '';
    if (pts.length > 1) {
      pathD = `M ${pts[0].x} ${pts[0].y}`;
      for (let i = 0; i < pts.length - 1; i++) {
        const p0 = pts[i];
        const p1 = pts[i + 1];
        const cx1 = p0.x + (p1.x - p0.x) / 2;
        const cy1 = p0.y;
        const cx2 = p0.x + (p1.x - p0.x) / 2;
        const cy2 = p1.y;
        pathD += ` C ${cx1} ${cy1}, ${cx2} ${cy2}, ${p1.x} ${p1.y}`;
      }
    }

    const avgColor =
      pts.length > 0
        ? pts[Math.floor(pts.length / 2)].color
        : getMoodColorHex(palette, 3);

    return { W, H, pts, pathD, avgColor };
  }, [scores, palette]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      {/* Phone UI Top Bar: Back + Date + Prev/Next + Delete */}
      <div
        style={{
          padding: '12px 16px',
          borderBottom: '1px solid rgba(255,255,255,0.06)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          background: 'var(--md-sys-color-surface)',
          position: 'sticky',
          top: 0,
          zIndex: 10,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            className="m3-icon-btn"
            onClick={guardedClose}
            title="Close"
            aria-label="Close day detail panel"
          >
            <span className="material-symbols-rounded">arrow_back</span>
          </button>
          <span style={{ fontSize: 18, fontWeight: 600 }}>
            {formatPhoneDateHeader(date)}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
          {onNavigateDate && (
            <>
              <button
                type="button"
                className="m3-icon-btn"
                onClick={() => guardedNavigateDate(shiftDate(date, -1))}
                title="Previous Day ([)"
                aria-label="Previous day"
              >
                <span className="material-symbols-rounded">chevron_left</span>
              </button>
              <button
                type="button"
                className="m3-icon-btn"
                onClick={() => guardedNavigateDate(shiftDate(date, 1))}
                title="Next Day (])"
                aria-label="Next day"
              >
                <span className="material-symbols-rounded">chevron_right</span>
              </button>
            </>
          )}
          {entry && (
            <button
              type="button"
              className="m3-icon-btn"
              onClick={() => onDelete(date)}
              title="Delete Entry"
              aria-label="Delete entry"
              style={{ color: 'var(--md-sys-color-error)' }}
            >
              <span className="material-symbols-rounded">delete</span>
            </button>
          )}
        </div>
      </div>

      {/* Scrollable Editor Content matching day_detail_screen.dart */}
      <div
        style={{
          padding: '16px',
          overflowY: 'auto',
          flex: 1,
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
        }}
      >
        {/* 1. EmotionEvolutionTrack (115px wavy spline with radial glow) */}
        <div
          className="evolution-track-box"
          style={{
            background: trackData
              ? `radial-gradient(circle at 50% 50%, ${trackData.avgColor}38 0%, rgba(26,26,33,0.4) 85%)`
              : 'rgba(26,26,33,0.5)',
          }}
        >
          {!trackData ? (
            <span
              style={{
                color: 'rgba(255,255,255,0.5)',
                fontSize: 14,
                fontWeight: 500,
              }}
            >
              Tap a mood below to start your day's timeline
            </span>
          ) : (
            <div style={{ position: 'relative', width: '100%', height: 115 }}>
              {trackData.pts.length > 1 && (
                <svg
                  viewBox={`0 0 ${trackData.W} ${trackData.H}`}
                  preserveAspectRatio="none"
                  style={{
                    position: 'absolute',
                    inset: 0,
                    width: '100%',
                    height: '100%',
                  }}
                >
                  <defs>
                    <linearGradient id="evoGrad" x1="0%" y1="0%" x2="100%" y2="0%">
                      {trackData.pts.map((pt, idx) => (
                        <stop
                          key={idx}
                          offset={`${(idx / (trackData.pts.length - 1)) * 100}%`}
                          stopColor={pt.color}
                        />
                      ))}
                    </linearGradient>
                  </defs>
                  {/* Glow stroke */}
                  <path
                    d={trackData.pathD}
                    fill="none"
                    stroke="url(#evoGrad)"
                    strokeWidth="14"
                    strokeLinecap="round"
                    opacity="0.3"
                  />
                  {/* Crisp spline stroke */}
                  <path
                    d={trackData.pathD}
                    fill="none"
                    stroke="url(#evoGrad)"
                    strokeWidth="7"
                    strokeLinecap="round"
                  />
                </svg>
              )}

              {/* Mood Avatars placed along the spline */}
              {trackData.pts.map((pt, idx) => {
                const leftPct = (pt.x / trackData.W) * 100;
                const topPx = pt.y;
                return (
                  <div
                    key={idx}
                    style={{
                      position: 'absolute',
                      left: `${leftPct}%`,
                      top: `${topPx}px`,
                      transform: 'translate(-50%, -50%)',
                      width: 42,
                      height: 42,
                      borderRadius: '50%',
                      background: pt.color,
                      boxShadow: `0 4px 10px ${pt.color}80`,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                    title={`Check-in #${idx + 1}: ${MOOD_LABELS[pt.score]}`}
                  >
                    <MoodIcon score={pt.score} size={28} color="rgba(0,0,0,0.42)" />
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* 2. EmotionTimelineCard (Vertical check-in rows + 5 quick-add mood buttons) */}
        <div className="m3-card" style={{ padding: '14px 16px' }}>
          {scores.length > 0 && (
            <>
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                {scores.map((score, i) => {
                  const color = getMoodColorHex(palette, score);
                  const hhmm = formatTimestampHHMM(scoreTimestamps[i]);

                  return (
                    <div key={i} className="timeline-row">
                      <div
                        style={{
                          flex: 1,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'flex-start',
                        }}
                      >
                        <input
                          type="time"
                          value={hhmm}
                          onChange={(e) => handleUpdateScoreTime(i, e.target.value)}
                          aria-label={`Check-in ${i + 1} time`}
                          title="Check-in time (HH:mm)"
                          style={{
                            background: 'var(--md-sys-color-surface-container)',
                            color: hhmm
                              ? 'var(--md-sys-color-on-surface-variant)'
                              : 'var(--md-sys-color-outline)',
                            border: '1px solid var(--md-sys-color-outline-variant)',
                            borderRadius: 999,
                            padding: '2px 8px',
                            fontSize: 11.5,
                            fontWeight: 600,
                            fontFamily: 'inherit',
                            width: 84,
                          }}
                        />
                      </div>

                      {/* Decrement Button (—) */}
                      <button
                        type="button"
                        className="m3-icon-btn"
                        disabled={score <= 1}
                        onClick={() => handleUpdateScore(i, -1)}
                        style={{ width: 32, height: 32 }}
                        title="Decrease mood"
                        aria-label={`Decrease check-in ${i + 1} mood`}
                      >
                        <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                          remove
                        </span>
                      </button>

                      {/* Vertical Timeline Column + Mood Circle */}
                      <div
                        style={{
                          width: 48,
                          height: 48,
                          position: 'relative',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                      >
                        {/* Connecting vertical bar passing through the avatar (matching Flutter emotion_timeline_card) */}
                        <div
                          style={{
                            position: 'absolute',
                            top: i === 0 ? 12 : 0,
                            bottom: i === scores.length - 1 ? 12 : 0,
                            width: 4,
                            background: `${color}a6`, // color with alpha ~0.65
                            borderRadius: 2,
                            zIndex: 1,
                          }}
                        />
                        <div
                          style={{
                            width: 32,
                            height: 32,
                            borderRadius: '50%',
                            background: color,
                            zIndex: 2,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            boxShadow: `0 3px 8px ${color}55`,
                          }}
                        >
                          <MoodIcon score={score} size={22} color="rgba(0,0,0,0.42)" />
                        </div>
                      </div>

                      {/* Increment Button (+) */}
                      <button
                        type="button"
                        className="m3-icon-btn"
                        disabled={score >= 5}
                        onClick={() => handleUpdateScore(i, 1)}
                        style={{ width: 32, height: 32 }}
                        title="Increase mood"
                        aria-label={`Increase check-in ${i + 1} mood`}
                      >
                        <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                          add
                        </span>
                      </button>

                      {/* Right side delete button (✕) */}
                      <div
                        style={{
                          flex: 1,
                          display: 'flex',
                          justifyContent: 'flex-end',
                        }}
                      >
                        <button
                          type="button"
                          className="m3-icon-btn"
                          onClick={() => handleRemoveScore(i)}
                          style={{
                            width: 32,
                            height: 32,
                            color: 'rgba(255,255,255,0.45)',
                          }}
                          title="Remove check-in"
                          aria-label={`Remove check-in ${i + 1}`}
                        >
                          <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                            close
                          </span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div
                style={{
                  height: 1,
                  background: 'rgba(255,255,255,0.08)',
                  margin: '10px 0 12px 0',
                }}
              />
            </>
          )}

          {/* 5 Quick-Add Mood Circles (1..5) */}
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-evenly',
              alignItems: 'center',
              padding: '4px 0',
            }}
          >
            {[1, 2, 3, 4, 5].map((s) => {
              const color = getMoodColorHex(palette, s);
              return (
                <button
                  key={s}
                  type="button"
                  className="mood-quick-btn"
                  style={{ background: color }}
                  onClick={() => handleAddScore(s)}
                  title={`Add ${MOOD_LABELS[s]} (${s})`}
                >
                  <MoodIcon score={s} size={28} color="rgba(0,0,0,0.42)" />
                </button>
              );
            })}
          </div>
        </div>

        {/* Categories (Interleaved in User's Custom Sort Order: Tags, Counters, Duration Habits) */}
        {uniqueCategories.map((cat) => {
          if (cat.type === 'counter') {
            const val = Math.round(getHabitValue(cat));
            const goal = computeHabitGoalProgress(cat, val, date, allEntries);
            return (
              <div
                key={cat.id}
                className="m3-card"
                style={{
                  padding: '12px 16px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <span
                      className="material-symbols-rounded"
                      style={{ fontSize: 20, color: 'var(--md-sys-color-primary)' }}
                    >
                      water_drop
                    </span>
                    <div>
                      <span style={{ fontSize: 16, fontWeight: 700 }}>{cat.name}</span>
                      {cat.unit && (
                        <span
                          style={{
                            marginLeft: 8,
                            fontSize: 12,
                            color: 'var(--md-sys-color-outline)',
                            fontWeight: 600,
                          }}
                        >
                          ({cat.unit})
                        </span>
                      )}
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    <button
                      type="button"
                      className="m3-icon-btn-tonal"
                      onClick={() => handleSetHabitValue(cat, val - 1)}
                      disabled={val <= 0}
                      aria-label={`Decrease ${cat.name}`}
                    >
                      <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                        remove
                      </span>
                    </button>
                    <div style={{ display: 'flex', alignItems: 'baseline', gap: 4, minWidth: 32, justifyContent: 'center' }}>
                      <span
                        style={{
                          fontSize: 18,
                          fontWeight: 700,
                          textAlign: 'center',
                        }}
                      >
                        {val}
                      </span>
                      {cat.unit && (
                        <span style={{ fontSize: 11, color: 'var(--md-sys-color-on-surface-variant)', fontWeight: 600 }}>
                          {cat.unit}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      className="m3-icon-btn-tonal"
                      onClick={() => handleSetHabitValue(cat, val + 1)}
                      aria-label={`Increase ${cat.name}`}
                    >
                      <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                        add
                      </span>
                    </button>
                  </div>
                </div>

                {goal && (
                  <div
                    aria-label={`${cat.name} ${goal.period} goal progress`}
                    style={{ display: 'flex', flexDirection: 'column', gap: 5 }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        fontSize: 11.5,
                        fontWeight: 600,
                        color: goal.achieved ? '#66bb6a' : 'var(--md-sys-color-on-surface-variant)',
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        {goal.achieved && (
                          <span className="material-symbols-rounded" style={{ fontSize: 15 }}>
                            check_circle
                          </span>
                        )}
                        {goal.period === 'weekly' ? 'Weekly goal' : 'Daily goal'}:{' '}
                        {goal.current}/{goal.target}
                        {cat.unit ? ` ${cat.unit}` : ''}
                      </span>
                      <span>{goal.pct}%</span>
                    </div>
                    <div
                      role="progressbar"
                      aria-valuenow={goal.pct}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      style={{
                        height: 6,
                        borderRadius: 999,
                        background: 'var(--md-sys-color-surface-container-highest)',
                        overflow: 'hidden',
                      }}
                    >
                      <div
                        style={{
                          width: `${goal.pct}%`,
                          height: '100%',
                          borderRadius: 999,
                          background: goal.achieved ? '#66bb6a' : 'var(--md-sys-color-primary)',
                          transition: 'width 0.2s ease',
                        }}
                      />
                    </div>
                  </div>
                )}
              </div>
            );
          }

          if (cat.type === 'duration') {
            const mins = Math.round(getHabitValue(cat));
            const goal = computeHabitGoalProgress(cat, mins, date, allEntries);
            const hrs = Math.floor(mins / 60);
            const remMins = mins % 60;
            const formatted =
              hrs > 0
                ? `${hrs}h ${remMins > 0 ? `${remMins}m` : ''}`.trim()
                : `${mins}m`;

            return (
              <div key={cat.id} className="m3-card" style={{ padding: '14px 16px' }}>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    marginBottom: 10,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <span
                      className="material-symbols-rounded"
                      style={{ fontSize: 20, color: 'var(--md-sys-color-primary)' }}
                    >
                      timer
                    </span>
                    <span style={{ fontSize: 16, fontWeight: 700 }}>{cat.name}</span>
                  </div>
                  <span
                    style={{
                      fontSize: 16,
                      fontWeight: 700,
                      color: 'var(--md-sys-color-primary)',
                    }}
                  >
                    {formatted}
                  </span>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="m3-icon-btn-tonal"
                    style={{ borderRadius: 10, padding: '6px 10px', height: 34, width: 'auto' }}
                    onClick={() => handleSetHabitValue(cat, Math.max(0, mins - 1))}
                    disabled={mins <= 0}
                    title="Decrease by 1 minute"
                  >
                    <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
                      remove
                    </span>
                    <span style={{ fontSize: 12, fontWeight: 700, marginLeft: 2 }}>1m</span>
                  </button>

                  <div className="duration-timebox">
                    <input
                      type="number"
                      min="0"
                      value={hrs === 0 && remMins === 0 ? '' : hrs}
                      placeholder="0"
                      onChange={(e) => {
                        const newHrs = Math.max(0, parseInt(e.target.value, 10) || 0);
                        handleSetHabitValue(cat, newHrs * 60 + remMins);
                      }}
                      title="Hours"
                    />
                    <span className="duration-timebox-label">h</span>
                    <span className="duration-timebox-sep">:</span>
                    <input
                      type="number"
                      min="0"
                      max="59"
                      value={hrs === 0 && remMins === 0 ? '' : remMins}
                      placeholder="0"
                      onChange={(e) => {
                        const newMins = Math.max(0, parseInt(e.target.value, 10) || 0);
                        handleSetHabitValue(cat, hrs * 60 + newMins);
                      }}
                      title="Minutes"
                    />
                    <span className="duration-timebox-label">m</span>
                  </div>

                  <button
                    type="button"
                    className="m3-icon-btn-tonal"
                    style={{ borderRadius: 10, padding: '6px 10px', height: 34, width: 'auto' }}
                    onClick={() => handleSetHabitValue(cat, mins + 1)}
                    title="Increase by 1 minute"
                  >
                    <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
                      add
                    </span>
                    <span style={{ fontSize: 12, fontWeight: 700, marginLeft: 2 }}>1m</span>
                  </button>

                  {mins > 0 && (
                    <button
                      type="button"
                      className="tag-chip"
                      style={{ color: 'var(--md-sys-color-error)', marginLeft: 'auto' }}
                      onClick={() => handleSetHabitValue(cat, 0)}
                      title="Reset duration"
                    >
                      Reset
                    </button>
                  )}
                </div>

                {goal && (
                  <div
                    aria-label={`${cat.name} ${goal.period} goal progress`}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 5,
                      marginTop: 10,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        fontSize: 11.5,
                        fontWeight: 600,
                        color: goal.achieved ? '#66bb6a' : 'var(--md-sys-color-on-surface-variant)',
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        {goal.achieved && (
                          <span className="material-symbols-rounded" style={{ fontSize: 15 }}>
                            check_circle
                          </span>
                        )}
                        {goal.period === 'weekly' ? 'Weekly goal' : 'Daily goal'}:{' '}
                        {formatDurationMinutes(goal.current)} / {formatDurationMinutes(goal.target)}
                      </span>
                      <span>{goal.pct}%</span>
                    </div>
                    <div
                      role="progressbar"
                      aria-valuenow={goal.pct}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      style={{
                        height: 6,
                        borderRadius: 999,
                        background: 'var(--md-sys-color-surface-container-highest)',
                        overflow: 'hidden',
                      }}
                    >
                      <div
                        style={{
                          width: `${goal.pct}%`,
                          height: '100%',
                          borderRadius: 999,
                          background: goal.achieved ? '#66bb6a' : 'var(--md-sys-color-primary)',
                          transition: 'width 0.2s ease',
                        }}
                      />
                    </div>
                  </div>
                )}
              </div>
            );
          }

          // Otherwise: Tag group category (Emotions, Activities, Custom Tag Groups)
          const isEmotion = isEmotionCategory(cat);
          const currentSelected = isEmotion ? selectedEmotions : selectedTags;

          // Match tags belonging to this category ID or matching starter category name
          const matchingCatIds = categories
            .filter(
              (c) =>
                !c.is_deleted &&
                (c.id === cat.id ||
                  c.name.trim().toLowerCase() === cat.name.trim().toLowerCase()),
            )
            .map((c) => c.id);
          const catTags = tags.filter(
            (t) => !t.is_deleted && matchingCatIds.includes(t.category_id),
          );
          const isAdding = openAddTagCat === cat.id;

          // Extra selected items that might not be in the tags table (e.g. legacy/synced)
          const existingNames = new Set(catTags.map((t) => t.name));
          const orphanSelected = currentSelected.filter((n) => !existingNames.has(n));

          return (
            <div key={cat.id} className="m3-card" style={{ padding: '14px 16px' }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom:
                    catTags.length > 0 || orphanSelected.length > 0 || isAdding
                      ? 10
                      : 0,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <span
                    className="material-symbols-rounded"
                    style={{ fontSize: 20, color: 'var(--md-sys-color-primary)' }}
                  >
                    {isEmotion ? 'sentiment_satisfied' : 'sell'}
                  </span>
                  <span style={{ fontSize: 16, fontWeight: 700 }}>{cat.name}</span>
                </div>
                <button
                  type="button"
                  className="m3-icon-btn-tonal"
                  onClick={() => setOpenAddTagCat(isAdding ? null : cat.id)}
                  title={`Add tag to ${cat.name}`}
                  aria-label={`Add tag to ${cat.name}`}
                >
                  <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                    {isAdding ? 'close' : 'add'}
                  </span>
                </button>
              </div>

              {isAdding && (
                <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
                  <input
                    type="text"
                    value={newTagInputs[cat.id] || ''}
                    onChange={(e) =>
                      setNewTagInputs((prev) => ({
                        ...prev,
                        [cat.id]: e.target.value,
                      }))
                    }
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleCreateCustomTag(cat);
                      }
                    }}
                    placeholder={`New ${cat.name.toLowerCase()} tag...`}
                    style={{
                      flex: 1,
                      background: 'var(--md-sys-color-surface)',
                      color: 'var(--md-sys-color-on-surface)',
                      border: '1px solid var(--md-sys-color-outline)',
                      borderRadius: 10,
                      padding: '6px 12px',
                      fontSize: 13,
                      outline: 'none',
                    }}
                  />
                  <button
                    type="button"
                    className="m3-btn-tonal"
                    onClick={() => handleCreateCustomTag(cat)}
                    style={{ padding: '6px 14px', fontSize: 13 }}
                  >
                    Add
                  </button>
                </div>
              )}

              {(catTags.length > 0 || orphanSelected.length > 0) && (
                <div className="chip-group">
                  {catTags.map((tag) => {
                    const active = currentSelected.includes(tag.name);
                    return (
                      <button
                        key={tag.id}
                        type="button"
                        className={`tag-chip ${active ? 'selected' : ''}`}
                        onClick={() => handleToggleTag(cat, tag.name)}
                      >
                        {active && (
                          <span
                            className="material-symbols-rounded"
                            style={{ fontSize: 15 }}
                          >
                            check
                          </span>
                        )}
                        {tag.name}
                      </button>
                    );
                  })}
                  {orphanSelected.map((orphanName) => (
                    <button
                      key={`orphan-${orphanName}`}
                      type="button"
                      className="tag-chip selected"
                      onClick={() => handleToggleTag(cat, orphanName)}
                    >
                      <span
                        className="material-symbols-rounded"
                        style={{ fontSize: 15 }}
                      >
                        check
                      </span>
                      {orphanName}
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}

        {/* Fallback Emotions Card if no emotion category exists in DB but entry has emotions */}
        {!uniqueCategories.some(isEmotionCategory) && selectedEmotions.length > 0 && (
          <div className="m3-card" style={{ padding: '14px 16px' }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                marginBottom: 10,
              }}
            >
              <span
                className="material-symbols-rounded"
                style={{ fontSize: 20, color: 'var(--md-sys-color-primary)' }}
              >
                sentiment_satisfied
              </span>
              <span style={{ fontSize: 16, fontWeight: 700 }}>Emotions</span>
            </div>
            <div className="chip-group">
              {selectedEmotions.map((emotion) => (
                <button
                  key={emotion}
                  type="button"
                  className="tag-chip selected"
                  onClick={() =>
                    setSelectedEmotions((prev) => prev.filter((e) => e !== emotion))
                  }
                >
                  <span
                    className="material-symbols-rounded"
                    style={{ fontSize: 15 }}
                  >
                    check
                  </span>
                  {emotion}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* 6. Photo Memories Card (0/4) */}
        <div className="m3-card" style={{ padding: '14px 16px' }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              marginBottom: 12,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span
                className="material-symbols-rounded"
                style={{ fontSize: 20, color: 'var(--md-sys-color-primary)' }}
              >
                photo_library
              </span>
              <span style={{ fontSize: 16, fontWeight: 700 }}>Photo Memories</span>
            </div>
            <span style={{ fontSize: 12, color: 'var(--md-sys-color-outline)' }}>
              {images.length}/4
            </span>
          </div>

          {uploadError && (
            <div
              role="alert"
              style={{
                marginBottom: 10,
                padding: '8px 12px',
                borderRadius: 10,
                background: 'var(--md-sys-color-error-container)',
                color: 'var(--md-sys-color-on-error-container)',
                fontSize: 12,
                fontWeight: 600,
              }}
            >
              {uploadError}
            </div>
          )}

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(76px, 1fr))',
              gap: 8,
            }}
          >
            {images.map((img, i) => {
              const displayable = isDisplayablePhotoRef(img);
              return (
                <div
                  key={i}
                  style={{
                    position: 'relative',
                    aspectRatio: '1',
                    borderRadius: 12,
                    overflow: 'hidden',
                    background: 'var(--md-sys-color-surface-container-high)',
                  }}
                >
                  {displayable ? (
                    <div
                      role="button"
                      tabIndex={0}
                      onClick={() => setPreviewIndex(i)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setPreviewIndex(i);
                        }
                      }}
                      title="Click to enlarge"
                      style={{
                        width: '100%',
                        height: '100%',
                        cursor: 'pointer',
                        position: 'relative',
                      }}
                    >
                      <SafePhotoImage
                        img={img}
                        alt={`Memory ${i + 1}`}
                        style={{
                          width: '100%',
                          height: '100%',
                          objectFit: 'cover',
                          display: 'block',
                          transition: 'transform 0.15s ease',
                        }}
                      />
                    </div>
                  ) : (
                    <div
                      style={{
                        width: '100%',
                        height: '100%',
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        padding: 4,
                        textAlign: 'center',
                        fontSize: 10,
                        color: 'var(--md-sys-color-outline)',
                      }}
                    >
                      <span
                        className="material-symbols-rounded"
                        style={{ fontSize: 22, marginBottom: 2 }}
                      >
                        phone_android
                      </span>
                      <span>Device photo</span>
                    </div>
                  )}
                  <button
                    type="button"
                    aria-label={`Remove photo ${i + 1}`}
                    onClick={() =>
                      setImages((prev) => prev.filter((_, idx) => idx !== i))
                    }
                    style={{
                      position: 'absolute',
                      top: 4,
                      right: 4,
                      width: 22,
                      height: 22,
                      borderRadius: '50%',
                      border: 'none',
                      background: 'rgba(0,0,0,0.65)',
                      color: '#fff',
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <span className="material-symbols-rounded" style={{ fontSize: 14 }}>
                      close
                    </span>
                  </button>
                </div>
              );
            })}
            {images.length < 4 && (
              <label
                style={{
                  height: 76,
                  borderRadius: 12,
                  border: '1px dashed rgba(255,255,255,0.18)',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                  color: 'var(--md-sys-color-on-surface-variant)',
                  gap: 4,
                }}
              >
                <span className="material-symbols-rounded" style={{ fontSize: 22 }}>
                  add_a_photo
                </span>
                <span style={{ fontSize: 11 }}>Add Photo</span>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif,image/avif,image/heic,image/heif"
                  multiple
                  style={{ display: 'none' }}
                  onChange={handleImageUpload}
                />
              </label>
            )}
          </div>
        </div>

        {/* 6.5. Synced Health & Biometrics Card (when present on entry) */}
        {hasAnyHealthMetrics(entry?.health_metrics) && entry?.health_metrics && (
          <div className="m3-card" style={{ padding: '14px 16px' }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                marginBottom: 10,
              }}
            >
              <span
                className="material-symbols-rounded"
                style={{ fontSize: 20, color: 'var(--md-sys-color-primary)' }}
              >
                monitor_heart
              </span>
              <span style={{ fontSize: 16, fontWeight: 700 }}>Health &amp; Biometrics</span>
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(118px, 1fr))',
                gap: 8,
              }}
            >
              {entry.health_metrics.sleep_minutes != null && (
                <div
                  style={{
                    padding: '8px 10px',
                    borderRadius: 10,
                    background: 'var(--md-sys-color-surface-container)',
                  }}
                >
                  <div style={{ fontSize: 11, color: 'var(--md-sys-color-outline)', fontWeight: 600 }}>
                    Sleep
                  </div>
                  <div style={{ fontSize: 15, fontWeight: 700 }}>
                    {formatDurationMinutes(entry.health_metrics.sleep_minutes)}
                  </div>
                  {(entry.health_metrics.deep_sleep_min != null ||
                    entry.health_metrics.rem_sleep_min != null) && (
                    <div style={{ fontSize: 10.5, color: 'var(--md-sys-color-on-surface-variant)' }}>
                      {entry.health_metrics.deep_sleep_min != null
                        ? `Deep ${formatDurationMinutes(entry.health_metrics.deep_sleep_min)}`
                        : ''}
                      {entry.health_metrics.deep_sleep_min != null &&
                      entry.health_metrics.rem_sleep_min != null
                        ? ' · '
                        : ''}
                      {entry.health_metrics.rem_sleep_min != null
                        ? `REM ${formatDurationMinutes(entry.health_metrics.rem_sleep_min)}`
                        : ''}
                    </div>
                  )}
                </div>
              )}

              {entry.health_metrics.steps != null && (
                <div
                  style={{
                    padding: '8px 10px',
                    borderRadius: 10,
                    background: 'var(--md-sys-color-surface-container)',
                  }}
                >
                  <div style={{ fontSize: 11, color: 'var(--md-sys-color-outline)', fontWeight: 600 }}>
                    Steps
                  </div>
                  <div style={{ fontSize: 15, fontWeight: 700 }}>
                    {Math.round(entry.health_metrics.steps).toLocaleString()}
                  </div>
                </div>
              )}

              {entry.health_metrics.active_kcal != null && (
                <div
                  style={{
                    padding: '8px 10px',
                    borderRadius: 10,
                    background: 'var(--md-sys-color-surface-container)',
                  }}
                >
                  <div style={{ fontSize: 11, color: 'var(--md-sys-color-outline)', fontWeight: 600 }}>
                    Active Energy
                  </div>
                  <div style={{ fontSize: 15, fontWeight: 700 }}>
                    {Math.round(entry.health_metrics.active_kcal)} kcal
                  </div>
                </div>
              )}

              {entry.health_metrics.hrv_rmssd_ms != null && (
                <div
                  style={{
                    padding: '8px 10px',
                    borderRadius: 10,
                    background: 'var(--md-sys-color-surface-container)',
                  }}
                >
                  <div style={{ fontSize: 11, color: 'var(--md-sys-color-outline)', fontWeight: 600 }}>
                    HRV (RMSSD)
                  </div>
                  <div style={{ fontSize: 15, fontWeight: 700 }}>
                    {Math.round(entry.health_metrics.hrv_rmssd_ms)} ms
                  </div>
                </div>
              )}

              {entry.health_metrics.resting_hr != null && (
                <div
                  style={{
                    padding: '8px 10px',
                    borderRadius: 10,
                    background: 'var(--md-sys-color-surface-container)',
                  }}
                >
                  <div style={{ fontSize: 11, color: 'var(--md-sys-color-outline)', fontWeight: 600 }}>
                    Resting HR
                  </div>
                  <div style={{ fontSize: 15, fontWeight: 700 }}>
                    {Math.round(entry.health_metrics.resting_hr)} bpm
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* 6.75. Voice Memos & Dictation Card */}
        <VoiceMemosCard
          entryId={entry?.id}
          audioNotes={audioNotes}
          onChangeAudioNotes={setAudioNotes}
          onAppendDictationToNotes={(spoken) => {
            setNotes((prev) => (prev.trim() ? `${prev.trim()}\n${spoken}` : spoken));
            setNotesPreview(false);
          }}
        />

        {/* 7. Daily Notes Card (Edit / Preview) */}
        <div className="m3-card" style={{ padding: '14px 16px' }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              marginBottom: 10,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span
                className="material-symbols-rounded"
                style={{ fontSize: 20, color: 'var(--md-sys-color-primary)' }}
              >
                edit_note
              </span>
              <span style={{ fontSize: 16, fontWeight: 700 }}>Notes</span>
            </div>
            <div className="segmented-group">
              <button
                type="button"
                className={`segmented-btn ${!notesPreview ? 'active' : ''}`}
                onClick={() => setNotesPreview(false)}
                style={{ padding: '4px 10px', fontSize: 12 }}
              >
                Edit
              </button>
              <button
                type="button"
                className={`segmented-btn ${notesPreview ? 'active' : ''}`}
                onClick={() => setNotesPreview(true)}
                style={{ padding: '4px 10px', fontSize: 12 }}
              >
                Preview
              </button>
            </div>
          </div>

          {!notesPreview ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div
                role="toolbar"
                aria-label="Markdown formatting toolbar"
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: 4,
                  padding: '4px 6px',
                  borderRadius: 10,
                  background: 'var(--md-sys-color-surface-container)',
                  border: '1px solid var(--md-sys-color-outline-variant)',
                }}
              >
                {(
                  [
                    { action: 'bold', icon: 'format_bold', label: 'Bold' },
                    { action: 'italic', icon: 'format_italic', label: 'Italic' },
                    { action: 'strike', icon: 'format_strikethrough', label: 'Strikethrough' },
                    { action: 'bullet', icon: 'format_list_bulleted', label: 'Bullet list' },
                    { action: 'numbered', icon: 'format_list_numbered', label: 'Numbered list' },
                    { action: 'link', icon: 'link', label: 'Insert link' },
                  ] as const
                ).map((tool) => (
                  <button
                    key={tool.action}
                    type="button"
                    className="m3-icon-btn"
                    onClick={() => handleApplyMarkdown(tool.action)}
                    title={tool.label}
                    aria-label={tool.label}
                    style={{ width: 30, height: 30 }}
                  >
                    <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                      {tool.icon}
                    </span>
                  </button>
                ))}
              </div>
              <textarea
                ref={notesTextareaRef}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                rows={4}
                placeholder="Write your thoughts... (Markdown supported)"
                style={{
                  width: '100%',
                  background: 'var(--md-sys-color-surface)',
                  color: 'var(--md-sys-color-on-surface)',
                  border: '1px solid rgba(255,255,255,0.1)',
                  borderRadius: 12,
                  padding: 12,
                  fontFamily: 'inherit',
                  fontSize: 14,
                  resize: 'vertical',
                  outline: 'none',
                }}
              />
            </div>
          ) : (
            <div
              style={{
                minHeight: 90,
                padding: 12,
                borderRadius: 12,
                background: 'var(--md-sys-color-surface)',
                fontSize: 14,
                lineHeight: 1.6,
              }}
            >
              {notes.trim() ? (
                <MarkdownView content={notes} />
              ) : (
                <span style={{ color: 'var(--md-sys-color-outline)' }}>
                  No notes written yet. Tap Edit above to write with Markdown.
                </span>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Sticky Bottom Save Action */}
      <div
        style={{
          padding: '12px 16px',
          borderTop: '1px solid rgba(255,255,255,0.06)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          background: 'var(--md-sys-color-surface)',
        }}
      >
        <div
          aria-live="polite"
          style={{
            fontSize: 11.5,
            fontWeight: 600,
            color: isDirty
              ? '#ffb300'
              : autoSaveState === 'saved'
                ? '#66bb6a'
                : 'var(--md-sys-color-outline)',
          }}
        >
          {saving
            ? 'Saving...'
            : isDirty
              ? 'Unsaved changes'
              : autoSaveState === 'saved'
                ? 'Saved'
                : ''}
        </div>
        <div style={{ display: 'flex', gap: 10 }}>
          <button type="button" className="m3-btn-outlined" onClick={guardedClose}>
            Cancel
          </button>
          <button
            type="button"
            className="m3-btn-filled"
            onClick={() => void handleSave()}
            disabled={saving}
          >
            <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
              check
            </span>
            {saving ? 'Saving...' : 'Save Entry'}
          </button>
        </div>
      </div>
      {/* Fullscreen / Enlarged Photo Viewer Modal */}
      {previewIndex !== null && images[previewIndex] && (
        <div
          role="dialog"
          aria-modal="true"
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0, 0, 0, 0.92)',
            zIndex: 2000,
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            alignItems: 'center',
            padding: '16px',
            backdropFilter: 'blur(8px)',
          }}
          onClick={() => setPreviewIndex(null)}
          tabIndex={0}
          ref={(node) => node?.focus()}
        >
          {/* Top Bar: Counter, Title, Delete & Close */}
          <div
            style={{
              width: '100%',
              maxWidth: 960,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              color: '#fff',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <span className="material-symbols-rounded" style={{ fontSize: 24, color: 'var(--md-sys-color-primary)' }}>
                photo_camera_back
              </span>
              <span style={{ fontSize: 16, fontWeight: 600 }}>
                {previewIndex + 1} / {images.length}
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <button
                type="button"
                className="m3-icon-btn"
                style={{ color: 'var(--md-sys-color-error)', width: 40, height: 40 }}
                title="Delete Photo"
                onClick={() => {
                  const idxToRemove = previewIndex;
                  setImages((prev) => prev.filter((_, idx) => idx !== idxToRemove));
                  if (images.length <= 1) {
                    setPreviewIndex(null);
                  } else if (previewIndex >= images.length - 1) {
                    setPreviewIndex(images.length - 2);
                  }
                }}
              >
                <span className="material-symbols-rounded">delete_outline</span>
              </button>
              <button
                type="button"
                className="m3-icon-btn"
                style={{ color: '#fff', width: 40, height: 40 }}
                title="Close"
                onClick={() => setPreviewIndex(null)}
              >
                <span className="material-symbols-rounded">close</span>
              </button>
            </div>
          </div>

          {/* Main Enlarge Content Area with Prev/Next Navigation */}
          <div
            style={{
              flex: 1,
              width: '100%',
              maxWidth: 1080,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              position: 'relative',
              overflow: 'hidden',
              padding: '12px 0',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {previewIndex > 0 && (
              <button
                type="button"
                onClick={() => setPreviewIndex((prev) => (prev !== null && prev > 0 ? prev - 1 : prev))}
                style={{
                  position: 'absolute',
                  left: 8,
                  zIndex: 10,
                  width: 48,
                  height: 48,
                  borderRadius: '50%',
                  border: 'none',
                  background: 'rgba(255, 255, 255, 0.16)',
                  color: '#fff',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  backdropFilter: 'blur(4px)',
                  transition: 'background 0.2s',
                }}
                title="Previous photo"
              >
                <span className="material-symbols-rounded" style={{ fontSize: 28 }}>
                  chevron_left
                </span>
              </button>
            )}

            <SafePhotoImage
              img={images[previewIndex]}
              alt={`Enlarged Memory ${previewIndex + 1}`}
              style={{
                maxWidth: '100%',
                maxHeight: 'calc(100vh - 140px)',
                objectFit: 'contain',
                borderRadius: 12,
                boxShadow: '0 20px 40px rgba(0,0,0,0.6)',
                userSelect: 'none',
              }}
            />

            {previewIndex < images.length - 1 && (
              <button
                type="button"
                onClick={() => setPreviewIndex((prev) => (prev !== null && prev < images.length - 1 ? prev + 1 : prev))}
                style={{
                  position: 'absolute',
                  right: 8,
                  zIndex: 10,
                  width: 48,
                  height: 48,
                  borderRadius: '50%',
                  border: 'none',
                  background: 'rgba(255, 255, 255, 0.16)',
                  color: '#fff',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  backdropFilter: 'blur(4px)',
                  transition: 'background 0.2s',
                }}
                title="Next photo"
              >
                <span className="material-symbols-rounded" style={{ fontSize: 28 }}>
                  chevron_right
                </span>
              </button>
            )}
          </div>

          {/* Bottom Thumbnails Strip (if multiple images) */}
          {images.length > 1 && (
            <div
              style={{
                display: 'flex',
                gap: 8,
                padding: '8px 12px',
                borderRadius: 999,
                background: 'rgba(255, 255, 255, 0.08)',
                backdropFilter: 'blur(4px)',
              }}
              onClick={(e) => e.stopPropagation()}
            >
              {images.map((img, idx) => (
                <div
                  key={idx}
                  role="button"
                  tabIndex={0}
                  onClick={() => setPreviewIndex(idx)}
                  style={{
                    width: 44,
                    height: 44,
                    borderRadius: 8,
                    overflow: 'hidden',
                    cursor: 'pointer',
                    outline: idx === previewIndex ? '2px solid var(--md-sys-color-primary)' : 'none',
                    opacity: idx === previewIndex ? 1 : 0.6,
                    transition: 'opacity 0.2s, outline 0.2s',
                  }}
                >
                  <SafePhotoImage
                    img={img}
                    alt=""
                    style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                  />
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
