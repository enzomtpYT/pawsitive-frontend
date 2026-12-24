import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DayEntry, MoodPalette, TagCategory } from '../types/models';
import { MarkdownView } from './MarkdownView';
import { OnThisDayCard } from './OnThisDayCard';
import { getContrastTextColor, getMoodColorHex, getMoodLabel } from '../theme/palettes';
import { getLocalizedCategoryName } from '../utils/categoryI18n';
import { isDisplayablePhotoRef, usePhotoUrl } from '../utils/photoResolver';
import { formatHabitValue, triggerFileDownload } from '../utils/statsAnalytics';

interface DiaryViewProps {
  entries: DayEntry[];
  palette: MoodPalette;
  categories?: TagCategory[];
  selectedDate: string;
  onSelectDate: (dateStr: string) => void;
  onBulkTag?: (dates: string[], tagName: string) => Promise<void>;
  onBulkDelete?: (dates: string[]) => Promise<void>;
}

function formatDiaryDate(dateStr: string): string {
  const [y, m, d] = dateStr.split('-');
  return `${d}/${m}/${y}`;
}

const DiaryPhotoThumb: React.FC<{ img: string; alt: string }> = ({ img, alt }) => {
  const url = usePhotoUrl(img);
  const [errored, setErrored] = useState(false);

  if (!url || errored) {
    return (
      <div
        style={{
          width: 56,
          height: 56,
          borderRadius: 10,
          background: 'var(--md-sys-color-surface-container-high)',
          color: 'var(--md-sys-color-outline)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
        }}
      >
        <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
          {errored ? 'broken_image' : 'image'}
        </span>
      </div>
    );
  }

  return (
    <img
      src={url}
      alt={alt}
      loading="lazy"
      decoding="async"
      onError={() => setErrored(true)}
      style={{
        width: 56,
        height: 56,
        borderRadius: 10,
        objectFit: 'cover',
        flexShrink: 0,
        border: '1px solid rgba(255,255,255,0.08)',
      }}
    />
  );
};

export const DiaryView: React.FC<DiaryViewProps> = ({
  entries,
  palette,
  categories = [],
  selectedDate,
  onSelectDate,
  onBulkTag,
  onBulkDelete,
}) => {
  const { t } = useTranslation();
  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [filterScore, setFilterScore] = useState<number | null>(null);
  const [filterTag, setFilterTag] = useState<string | null>(null);
  const [tagSearch, setTagSearch] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [visibleCount, setVisibleCount] = useState<number>(30);

  // Bulk selection state
  const [bulkMode, setBulkMode] = useState(false);
  const [selectedDates, setSelectedDates] = useState<Set<string>>(() => new Set());
  const [bulkTagInput, setBulkTagInput] = useState('');
  const [bulkBusy, setBulkBusy] = useState(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const onFocusSearch = () => {
      searchInputRef.current?.focus();
    };
    window.addEventListener('pawsitive:focus-diary-search', onFocusSearch);
    return () => window.removeEventListener('pawsitive:focus-diary-search', onFocusSearch);
  }, []);

  useEffect(() => {
    setVisibleCount(30);
  }, [deferredSearchQuery, filterScore, filterTag, fromDate, toDate]);

  const habitCategoryMap = useMemo(() => {
    const byKey = new Map<string, TagCategory>();
    for (const c of categories) {
      if (c.is_deleted || (c.type !== 'counter' && c.type !== 'duration')) continue;
      byKey.set(c.id, c);
      byKey.set(c.name, c);
      byKey.set(c.name.trim().toLowerCase(), c);
    }
    return byKey;
  }, [categories]);

  const allTags = useMemo(() => {
    const set = new Set<string>();
    entries.forEach((e) => {
      if (!e.is_deleted) {
        e.tags?.forEach((t) => set.add(t));
        e.emotions?.forEach((em) => set.add(em));
      }
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [entries]);

  const displayedTags = useMemo(() => {
    const q = tagSearch.trim().toLowerCase();
    if (!q) return allTags;
    return allTags.filter((t) => t.toLowerCase().includes(q));
  }, [allTags, tagSearch]);

  const sortedEntries = useMemo(() => {
    return entries
      .filter(
        (e) =>
          !e.is_deleted &&
          (e.score > 0 || (e.scores && e.scores.length > 0)),
      )
      .filter((e) => {
        if (filterScore !== null && e.score !== filterScore) return false;
        if (fromDate && e.date < fromDate) return false;
        if (toDate && e.date > toDate) return false;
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
  }, [entries, deferredSearchQuery, filterScore, filterTag, fromDate, toDate]);

  const visibleEntries = useMemo(
    () => sortedEntries.slice(0, visibleCount),
    [sortedEntries, visibleCount],
  );

  const toggleSelectDate = (date: string) => {
    setSelectedDates((prev) => {
      const next = new Set(prev);
      if (next.has(date)) next.delete(date);
      else next.add(date);
      return next;
    });
  };

  const handleToggleBulkMode = () => {
    setBulkMode((prev) => {
      if (prev) setSelectedDates(new Set());
      return !prev;
    });
  };

  const handleSelectAllFiltered = () => {
    if (selectedDates.size === sortedEntries.length) {
      setSelectedDates(new Set());
    } else {
      setSelectedDates(new Set(sortedEntries.map((e) => e.date)));
    }
  };

  const handleBulkExport = () => {
    const selected = sortedEntries.filter((e) => selectedDates.has(e.date));
    if (selected.length === 0) return;
    triggerFileDownload(
      `pawsitive-diary-selection-${new Date().toISOString().slice(0, 10)}.json`,
      JSON.stringify({ version: 2, exported_at: new Date().toISOString(), entries: selected }, null, 2),
      'application/json;charset=utf-8;',
    );
  };

  const handleApplyBulkTag = async () => {
    const tag = bulkTagInput.trim();
    if (!tag || selectedDates.size === 0 || !onBulkTag) return;
    setBulkBusy(true);
    try {
      await onBulkTag(Array.from(selectedDates), tag);
      setBulkTagInput('');
    } finally {
      setBulkBusy(false);
    }
  };

  const handleApplyBulkDelete = async () => {
    if (selectedDates.size === 0 || !onBulkDelete) return;
    if (
      !window.confirm(
        t('ui.diary.confirmBulkDelete', { count: selectedDates.size }),
      )
    ) {
      return;
    }
    setBulkBusy(true);
    try {
      await onBulkDelete(Array.from(selectedDates));
      setSelectedDates(new Set());
      setBulkMode(false);
    } finally {
      setBulkBusy(false);
    }
  };

  const hasActiveFilters = Boolean(
    searchQuery.trim() || filterScore !== null || filterTag || fromDate || toDate,
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* Search, Date Range, Mood & Full Tag Filters Card */}
      <div
        className="m3-card"
        style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
      >
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <div
            style={{
              flex: 1,
              minWidth: 200,
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              background: 'var(--md-sys-color-surface)',
              border: '1px solid rgba(255,255,255,0.08)',
              borderRadius: 999,
              padding: '8px 14px',
            }}
          >
            <span
              className="material-symbols-rounded"
              style={{ color: 'var(--md-sys-color-outline)' }}
            >
              search
            </span>
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t('ui.diary.searchPlaceholder')}
              aria-label={t('ui.diary.searchAria')}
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
                aria-label={t('ui.diary.clearSearch')}
                style={{ width: 28, height: 28 }}
              >
                <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                  close
                </span>
              </button>
            )}
          </div>

          <button
            type="button"
            className={bulkMode ? 'm3-btn-filled' : 'm3-btn-outlined'}
            onClick={handleToggleBulkMode}
            style={{ padding: '8px 14px', fontSize: 12.5 }}
          >
            <span className="material-symbols-rounded" style={{ fontSize: 17 }}>
              checklist
            </span>
            {bulkMode ? t('ui.diary.doneSelecting') : t('ui.diary.select')}
          </button>
        </div>

        {/* Date Range Filter */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--md-sys-color-on-surface-variant)' }}>
            {t('ui.diary.from')}
            <input
              type="date"
              aria-label={t('ui.diary.filterFromDate')}
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="m3-input"
              style={{ width: 'auto', padding: '4px 8px', fontSize: 12 }}
            />
          </label>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--md-sys-color-on-surface-variant)' }}>
            {t('ui.diary.to')}
            <input
              type="date"
              aria-label={t('ui.diary.filterToDate')}
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="m3-input"
              style={{ width: 'auto', padding: '4px 8px', fontSize: 12 }}
            />
          </label>
          {(fromDate || toDate) && (
            <button
              type="button"
              className="tag-chip"
              style={{ fontSize: 11.5, padding: '4px 10px' }}
              onClick={() => {
                setFromDate('');
                setToDate('');
              }}
            >
              {t('ui.diary.clearDates')}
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
            {t('ui.diary.allMoods')}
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
              {getMoodLabel(s, t)}
            </button>
          ))}
        </div>

        {/* Full Tag & Emotion Picker (uncapped) */}
        {allTags.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {allTags.length > 12 && (
              <input
                type="text"
                value={tagSearch}
                onChange={(e) => setTagSearch(e.target.value)}
                placeholder={t('ui.diary.filterTagsPlaceholder', { count: allTags.length })}
                aria-label={t('ui.diary.filterTagsAria')}
                className="m3-input"
                style={{ maxWidth: 260, padding: '5px 10px', fontSize: 12 }}
              />
            )}
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: 6,
                maxHeight: 120,
                overflowY: 'auto',
              }}
            >
              {displayedTags.map((tag) => (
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
          </div>
        )}

        {/* Bulk Actions Toolbar */}
        {bulkMode && (
          <div
            className="m3-surface-inset"
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: 8,
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '10px 12px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <button
                type="button"
                className="m3-btn-outlined"
                style={{ padding: '4px 10px', fontSize: 12 }}
                onClick={handleSelectAllFiltered}
              >
                {selectedDates.size === sortedEntries.length && sortedEntries.length > 0
                  ? t('ui.diary.deselectAll')
                  : t('ui.diary.selectAll', { count: sortedEntries.length })}
              </button>
              <span style={{ fontSize: 12.5, fontWeight: 600 }}>
                {t('ui.diary.selectedCount', { count: selectedDates.size })}
              </span>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
              {onBulkTag && (
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <input
                    type="text"
                    value={bulkTagInput}
                    onChange={(e) => setBulkTagInput(e.target.value)}
                    placeholder={t('ui.diary.bulkTagPlaceholder')}
                    aria-label={t('ui.diary.bulkTagAria')}
                    className="m3-input"
                    style={{ width: 140, padding: '5px 8px', fontSize: 12 }}
                  />
                  <button
                    type="button"
                    className="m3-btn-tonal"
                    disabled={bulkBusy || selectedDates.size === 0 || !bulkTagInput.trim()}
                    onClick={() => void handleApplyBulkTag()}
                    style={{ padding: '5px 10px', fontSize: 12 }}
                  >
                    {t('ui.diary.addTag')}
                  </button>
                </div>
              )}
              <button
                type="button"
                className="m3-btn-outlined"
                disabled={selectedDates.size === 0}
                onClick={handleBulkExport}
                style={{ padding: '5px 10px', fontSize: 12 }}
              >
                {t('ui.diary.exportSelected')}
              </button>
              {onBulkDelete && (
                <button
                  type="button"
                  className="m3-btn-outlined"
                  disabled={bulkBusy || selectedDates.size === 0}
                  onClick={() => void handleApplyBulkDelete()}
                  style={{ padding: '5px 10px', fontSize: 12, color: 'var(--md-sys-color-error)' }}
                >
                  {t('ui.diary.deleteSelected')}
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Timeline List */}
      {sortedEntries.length === 0 ? (
        <div className="m3-card" style={{ textAlign: 'center', padding: 48 }}>
          <span
            className="material-symbols-rounded"
            style={{ fontSize: 48, color: 'var(--md-sys-color-outline)' }}
          >
            history_edu
          </span>
          <h3 style={{ margin: '12px 0 4px 0' }}>{t('ui.diary.emptyTitle')}</h3>
          <p
            style={{
              margin: 0,
              color: 'var(--md-sys-color-on-surface-variant)',
            }}
          >
            {t('ui.diary.emptySubtitle')}
          </p>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {!hasActiveFilters && (
            <OnThisDayCard
              entries={entries}
              palette={palette}
              onSelectDate={onSelectDate}
            />
          )}
          {visibleEntries.map((entry) => {
            const scores =
              entry.scores && entry.scores.length > 0 ? entry.scores : [entry.score];
            const color = getMoodColorHex(palette, entry.score);
            const gradColors = scores.map((s) => getMoodColorHex(palette, s));
            const primaryBg =
              gradColors.length > 1
                ? gradColors[Math.floor(gradColors.length / 2)]
                : color;
            const avatarTextColor = getContrastTextColor(primaryBg);
            const avatarBg =
              gradColors.length > 1
                ? `linear-gradient(135deg, ${gradColors.join(', ')})`
                : color;
            const isSelected = selectedDate === entry.date;
            const isChecked = selectedDates.has(entry.date);

            const habitPills = Object.entries(entry.habits || {})
              .filter(([, val]) => typeof val === 'number' && val > 0)
              .map(([key, val]) => {
                const cat =
                  habitCategoryMap.get(key) ??
                  habitCategoryMap.get(key.trim().toLowerCase());
                const type: 'counter' | 'duration' =
                  cat?.type === 'duration' ? 'duration' : 'counter';
                const unit = cat?.unit?.trim() || (type === 'duration' ? 'min' : 'count');
                return {
                  key,
                  label: getLocalizedCategoryName(cat?.name || key, t),
                  formatted: formatHabitValue(val, type, unit),
                  icon: type === 'duration' ? 'timer' : 'water_drop',
                };
              });

            const displayablePhotos = (entry.images || []).filter((img) =>
              isDisplayablePhotoRef(img),
            );

            return (
              <div
                key={entry.date}
                className="m3-card"
                onClick={() => {
                  if (bulkMode) toggleSelectDate(entry.date);
                  else onSelectDate(entry.date);
                }}
                style={{
                  cursor: 'pointer',
                  padding: 16,
                  borderColor:
                    isChecked || isSelected
                      ? 'var(--md-sys-color-primary)'
                      : undefined,
                }}
              >
                {/* Header: Checkbox (bulk) + Gradient Mood Circle + Date + Intra-day Dots + Mood Pill */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 12,
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    {bulkMode && (
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() => toggleSelectDate(entry.date)}
                        onClick={(e) => e.stopPropagation()}
                        aria-label={t('ui.diary.selectEntryAria', { date: entry.date })}
                        style={{ accentColor: 'var(--md-sys-color-primary)', width: 16, height: 16 }}
                      />
                    )}
                    <div
                      style={{
                        width: 32,
                        height: 32,
                        borderRadius: '50%',
                        background: avatarBg,
                        color: avatarTextColor,
                        fontWeight: 700,
                        fontSize: 14,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                      }}
                    >
                      {entry.score}
                    </div>
                    <div>
                      <span style={{ fontWeight: 700, fontSize: 16 }}>
                        {formatDiaryDate(entry.date)}
                      </span>
                      {scores.length > 1 && (
                        <div
                          aria-label={t('ui.diary.intraDayAria', { scores: scores.join(', ') })}
                          style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 2 }}
                        >
                          {scores.map((s, idx) => (
                            <span
                              key={idx}
                              title={t('ui.diary.checkInTooltip', { index: idx + 1, mood: getMoodLabel(s, t) || s })}
                              style={{
                                width: 8,
                                height: 8,
                                borderRadius: '50%',
                                background: getMoodColorHex(palette, s),
                                display: 'inline-block',
                              }}
                            />
                          ))}
                        </div>
                      )}
                    </div>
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
                    {getMoodLabel(entry.score, t)}
                  </span>
                </div>

                {/* Notes */}
                {entry.notes && (
                  <div style={{ marginTop: 12 }}>
                    <MarkdownView content={entry.notes} />
                  </div>
                )}

                {/* Photo Memory Thumbnails */}
                {displayablePhotos.length > 0 && (
                  <div
                    style={{
                      display: 'flex',
                      gap: 8,
                      marginTop: 12,
                      overflowX: 'auto',
                    }}
                  >
                    {displayablePhotos.slice(0, 4).map((img, idx) => (
                      <DiaryPhotoThumb
                        key={`${entry.date}-img-${idx}`}
                        img={img}
                        alt={t('ui.diary.memoryAlt', { index: idx + 1, date: entry.date })}
                      />
                    ))}
                  </div>
                )}

                {/* Habit Summary Pills */}
                {habitPills.length > 0 && (
                  <div
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      gap: 8,
                      marginTop: 10,
                    }}
                  >
                    {habitPills.map((h) => (
                      <span
                        key={h.key}
                        style={{
                          padding: '3px 9px',
                          borderRadius: 8,
                          background: 'rgba(20, 184, 166, 0.12)',
                          border: '1px solid rgba(20, 184, 166, 0.25)',
                          fontSize: 11.5,
                          fontWeight: 600,
                          color: 'var(--md-sys-color-primary)',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                        }}
                      >
                        <span className="material-symbols-rounded" style={{ fontSize: 14 }}>
                          {h.icon}
                        </span>
                        {h.label}: {h.formatted}
                      </span>
                    ))}
                  </div>
                )}

                {/* Emotions */}
                {entry.emotions && entry.emotions.length > 0 && (
                  <div
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      gap: 8,
                      marginTop: 10,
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
                      marginTop: 8,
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
              {t('ui.diary.showMore', { count: sortedEntries.length - visibleCount })}
            </button>
          )}
        </div>
      )}
    </div>
  );
};
