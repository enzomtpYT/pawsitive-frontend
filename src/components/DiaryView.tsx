import React, { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { DayEntry, MoodPalette } from '../types/models';
import { MarkdownView } from './MarkdownView';
import { getMoodColorHex, MOOD_LABELS } from '../theme/palettes';

interface DiaryViewProps {
  entries: DayEntry[];
  palette: MoodPalette;
  selectedDate: string;
  onSelectDate: (dateStr: string) => void;
}

function formatDiaryDate(dateStr: string): string {
  const [y, m, d] = dateStr.split('-');
  return `${d}/${m}/${y}`;
}

export const DiaryView: React.FC<DiaryViewProps> = ({
  entries,
  palette,
  selectedDate,
  onSelectDate,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [filterScore, setFilterScore] = useState<number | null>(null);
  const [filterTag, setFilterTag] = useState<string | null>(null);
  const [visibleCount, setVisibleCount] = useState<number>(30);

  useEffect(() => {
    setVisibleCount(30);
  }, [deferredSearchQuery, filterScore, filterTag]);

  const allTags = useMemo(() => {
    const set = new Set<string>();
    entries.forEach((e) => {
      if (!e.is_deleted) {
        e.tags?.forEach((t) => set.add(t));
        e.emotions?.forEach((em) => set.add(em));
      }
    });
    return Array.from(set).sort();
  }, [entries]);

  const sortedEntries = useMemo(() => {
    return entries
      .filter(
        (e) =>
          !e.is_deleted &&
          (e.score > 0 || (e.scores && e.scores.length > 0)),
      )
      .filter((e) => {
        if (filterScore !== null && e.score !== filterScore) return false;
        if (
          filterTag !== null &&
          !e.tags?.includes(filterTag) &&
          !e.emotions?.includes(filterTag)
        ) {
          return false;
        }
        if (deferredSearchQuery.trim() !== '') {
          const q = deferredSearchQuery.toLowerCase();
          const inNotes = e.notes?.toLowerCase().includes(q);
          const inTags = e.tags?.some((t) => t.toLowerCase().includes(q));
          const inEmotions = e.emotions?.some((em) => em.toLowerCase().includes(q));
          const inDate = e.date.includes(q);
          return Boolean(inNotes || inTags || inEmotions || inDate);
        }
        return true;
      })
      .sort((a, b) => b.date.localeCompare(a.date));
  }, [entries, deferredSearchQuery, filterScore, filterTag]);

  const visibleEntries = useMemo(
    () => sortedEntries.slice(0, visibleCount),
    [sortedEntries, visibleCount],
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* Search & Filters Card */}
      <div
        className="m3-card"
        style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            background: 'var(--md-sys-color-surface)',
            border: '1px solid rgba(255,255,255,0.08)',
            borderRadius: 999,
            padding: '10px 16px',
          }}
        >
          <span
            className="material-symbols-rounded"
            style={{ color: 'var(--md-sys-color-outline)' }}
          >
            search
          </span>
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search notes, tags, or dates..."
            style={{
              flex: 1,
              background: 'transparent',
              border: 'none',
              color: 'var(--md-sys-color-on-surface)',
              fontSize: 14,
              outline: 'none',
            }}
          />
          {searchQuery && (
            <button
              type="button"
              className="m3-icon-btn"
              onClick={() => setSearchQuery('')}
              style={{ width: 28, height: 28 }}
            >
              <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                close
              </span>
            </button>
          )}
        </div>

        {/* Mood Filters */}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 8,
            alignItems: 'center',
          }}
        >
          <button
            type="button"
            className={`tag-chip ${filterScore === null ? 'selected' : ''}`}
            onClick={() => setFilterScore(null)}
          >
            All Moods
          </button>
          {[5, 4, 3, 2, 1].map((s) => (
            <button
              key={s}
              type="button"
              className={`tag-chip ${filterScore === s ? 'selected' : ''}`}
              onClick={() => setFilterScore(filterScore === s ? null : s)}
            >
              <span
                style={{
                  width: 10,
                  height: 10,
                  borderRadius: '50%',
                  background: getMoodColorHex(palette, s),
                  display: 'inline-block',
                }}
              />
              {MOOD_LABELS[s]}
            </button>
          ))}
        </div>

        {allTags.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {allTags.slice(0, 12).map((tag) => (
              <button
                key={tag}
                type="button"
                className={`tag-chip ${filterTag === tag ? 'selected' : ''}`}
                style={{ fontSize: 12, padding: '4px 10px' }}
                onClick={() => setFilterTag(filterTag === tag ? null : tag)}
              >
                #{tag}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Timeline List matching App/lib/features/diary/presentation/screens/diary_screen.dart */}
      {sortedEntries.length === 0 ? (
        <div className="m3-card" style={{ textAlign: 'center', padding: 48 }}>
          <span
            className="material-symbols-rounded"
            style={{ fontSize: 48, color: 'var(--md-sys-color-outline)' }}
          >
            history_edu
          </span>
          <h3 style={{ margin: '12px 0 4px 0' }}>No entries yet!</h3>
          <p
            style={{
              margin: 0,
              color: 'var(--md-sys-color-on-surface-variant)',
            }}
          >
            Log your daily mood on the calendar to build your diary.
          </p>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {visibleEntries.map((entry) => {
            const color = getMoodColorHex(palette, entry.score);
            const isSelected = selectedDate === entry.date;

            return (
              <div
                key={entry.date}
                className="m3-card"
                onClick={() => onSelectDate(entry.date)}
                style={{
                  cursor: 'pointer',
                  padding: 16,
                  borderColor: isSelected
                    ? 'var(--md-sys-color-primary)'
                    : undefined,
                }}
              >
                {/* Header: Colored Circle Avatar with Score + Date + Mood Pill */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 12,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    <div
                      style={{
                        width: 32,
                        height: 32,
                        borderRadius: '50%',
                        background: color,
                        color: '#fff',
                        fontWeight: 700,
                        fontSize: 14,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      {entry.score}
                    </div>
                    <span style={{ fontWeight: 700, fontSize: 16 }}>
                      {formatDiaryDate(entry.date)}
                    </span>
                  </div>

                  <span
                    style={{
                      padding: '4px 10px',
                      borderRadius: 12,
                      background: `${color}33`,
                      color: color,
                      fontWeight: 600,
                      fontSize: 12,
                    }}
                  >
                    {MOOD_LABELS[entry.score]}
                  </span>
                </div>

                {/* Notes */}
                {entry.notes && (
                  <div style={{ marginTop: 12 }}>
                    <MarkdownView content={entry.notes} />
                  </div>
                )}

                {/* Emotions */}
                {entry.emotions && entry.emotions.length > 0 && (
                  <div
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      gap: 8,
                      marginTop: 12,
                    }}
                  >
                    {entry.emotions.map((emotion) => (
                      <span
                        key={emotion}
                        style={{
                          padding: '4px 10px',
                          borderRadius: 8,
                          background: 'rgba(255,255,255,0.06)',
                          border: '1px solid rgba(255,255,255,0.12)',
                          fontSize: 12,
                          color: 'var(--md-sys-color-primary)',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                        }}
                      >
                        <span
                          className="material-symbols-rounded"
                          style={{ fontSize: 14 }}
                        >
                          sentiment_satisfied
                        </span>
                        {emotion}
                      </span>
                    ))}
                  </div>
                )}

                {/* Tags */}
                {entry.tags && entry.tags.length > 0 && (
                  <div
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      gap: 8,
                      marginTop: entry.emotions && entry.emotions.length > 0 ? 8 : 12,
                    }}
                  >
                    {entry.tags.map((tag) => (
                      <span
                        key={tag}
                        style={{
                          padding: '4px 10px',
                          borderRadius: 8,
                          background: 'rgba(255,255,255,0.06)',
                          border: '1px solid rgba(255,255,255,0.1)',
                          fontSize: 12,
                          color: 'var(--md-sys-color-on-surface-variant)',
                        }}
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
          {visibleCount < sortedEntries.length && (
            <button
              type="button"
              className="m3-btn-tonal"
              onClick={() => setVisibleCount((c) => c + 30)}
              style={{ alignSelf: 'center', marginTop: 4 }}
            >
              Show more ({sortedEntries.length - visibleCount} remaining)
            </button>
          )}
        </div>
      )}
    </div>
  );
};
