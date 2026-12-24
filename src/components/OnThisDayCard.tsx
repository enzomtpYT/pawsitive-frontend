import React, { useMemo, useState } from 'react';
import { format } from 'date-fns';
import { useTranslation } from 'react-i18next';
import { DayEntry, MoodPalette } from '../types/models';
import { getMoodColorHex, getMoodLabel } from '../theme/palettes';
import { isDisplayablePhotoRef, usePhotoUrl } from '../utils/photoResolver';
import { findOnThisDayMemories } from '../utils/statsAnalytics';
import { MoodIcon } from './MoodIcon';

interface OnThisDayCardProps {
  entries: DayEntry[];
  palette: MoodPalette;
  todayStr?: string;
  onSelectDate: (date: string) => void;
}

const FlashbackPhotoThumb: React.FC<{ img: string; alt: string }> = ({ img, alt }) => {
  const url = usePhotoUrl(img);
  const [errored, setErrored] = useState(false);

  if (!url || errored) {
    return (
      <div
        style={{
          width: 48,
          height: 48,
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
        width: 48,
        height: 48,
        borderRadius: 10,
        objectFit: 'cover',
        flexShrink: 0,
        border: '1px solid rgba(255,255,255,0.1)',
      }}
    />
  );
};

export const OnThisDayCard: React.FC<OnThisDayCardProps> = ({
  entries,
  palette,
  todayStr,
  onSelectDate,
}) => {
  const { t } = useTranslation();
  const effectiveToday = todayStr || format(new Date(), 'yyyy-MM-dd');
  const memories = useMemo(
    () => findOnThisDayMemories(entries, effectiveToday),
    [entries, effectiveToday],
  );

  if (memories.length === 0) return null;

  return (
    <section
      aria-label={t('ui.onThisDay.ariaLabel')}
      className="m3-card"
      style={{
        padding: '14px 16px',
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
        borderLeft: '3px solid var(--md-sys-color-primary)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span
            className="material-symbols-rounded"
            style={{ fontSize: 20, color: 'var(--md-sys-color-primary)' }}
          >
            history_edu
          </span>
          <div>
            <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700 }}>{t('ui.onThisDay.title')}</h3>
            <div style={{ fontSize: 11.5, color: 'var(--md-sys-color-on-surface-variant)' }}>
              {t('ui.onThisDay.flashbackCount', { count: memories.length })}
            </div>
          </div>
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {memories.map(({ yearsAgo, entry }) => {
          const moodColor = getMoodColorHex(palette, entry.score);
          const displayablePhotos = (entry.images || [])
            .filter((img) => isDisplayablePhotoRef(img))
            .slice(0, 3);
          const snippet = (entry.notes || '').replace(/\s+/g, ' ').trim();
          const yearLabel = t('ui.onThisDay.yearsAgo', { count: yearsAgo });

          return (
            <button
              key={entry.id}
              type="button"
              onClick={() => onSelectDate(entry.date)}
              className="m3-surface-inset"
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                justifyContent: 'space-between',
                gap: 12,
                textAlign: 'left',
                cursor: 'pointer',
                border: '1px solid var(--md-sys-color-outline-variant)',
                width: '100%',
                color: 'inherit',
                font: 'inherit',
              }}
            >
              <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span
                    className="m3-status-pill"
                    style={{
                      background: `${moodColor}26`,
                      color: moodColor,
                      fontWeight: 700,
                    }}
                  >
                    {yearLabel} · {entry.date}
                  </span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, fontWeight: 700 }}>
                    <MoodIcon score={entry.score} palette={palette} size={16} withBadge />
                    {getMoodLabel(entry.score, t) || `${entry.score}/5`}
                  </span>
                </div>

                {snippet && (
                  <p
                    style={{
                      margin: 0,
                      fontSize: 13,
                      lineHeight: 1.45,
                      color: 'var(--md-sys-color-on-surface)',
                      display: '-webkit-box',
                      WebkitLineClamp: 2,
                      WebkitBoxOrient: 'vertical',
                      overflow: 'hidden',
                    }}
                  >
                    {snippet}
                  </p>
                )}

                {(entry.tags.length > 0 || entry.emotions.length > 0) && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                    {[...entry.emotions, ...entry.tags].slice(0, 5).map((label) => (
                      <span
                        key={label}
                        className="tag-chip"
                        style={{ fontSize: 11, padding: '2px 8px' }}
                      >
                        {label}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {displayablePhotos.length > 0 && (
                <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                  {displayablePhotos.map((img, idx) => (
                    <FlashbackPhotoThumb
                      key={idx}
                      img={img}
                      alt={t('ui.onThisDay.memoryAlt', { date: entry.date })}
                    />
                  ))}
                </div>
              )}
            </button>
          );
        })}
      </div>
    </section>
  );
};
