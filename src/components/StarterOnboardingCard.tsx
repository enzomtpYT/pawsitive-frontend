import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { TagCategory, TagItem } from '../types/models';

interface StarterTemplatePreset {
  id: string;
  title: string;
  description: string;
  icon: string;
  categories: Array<{
    name: string;
    type: TagCategory['type'];
    unit?: string | null;
    tags?: string[];
  }>;
}

const STARTER_TEMPLATES: StarterTemplatePreset[] = [
  {
    id: 'mindfulness',
    title: 'Daily Mindfulness',
    description: 'Emotions, daily activities, and gratitude/meditation minutes.',
    icon: 'self_improvement',
    categories: [
      {
        name: 'Emotions',
        type: 'tag',
        tags: ['Calm', 'Grateful', 'Energized', 'Anxious', 'Tired'],
      },
      {
        name: 'Activities',
        type: 'tag',
        tags: ['Reading', 'Walk', 'Social', 'Work', 'Rest'],
      },
      {
        name: 'Meditation',
        type: 'duration',
      },
    ],
  },
  {
    id: 'fitness',
    title: 'Fitness & Hydration',
    description: 'Workout tags, water cups counter, and active minutes tracker.',
    icon: 'fitness_center',
    categories: [
      {
        name: 'Emotions',
        type: 'tag',
        tags: ['Motivated', 'Focused', 'Sore', 'Refreshed'],
      },
      {
        name: 'Workouts',
        type: 'tag',
        tags: ['Running', 'Gym', 'Cycling', 'Stretching'],
      },
      {
        name: 'Water Intake',
        type: 'counter',
        unit: 'cups',
      },
      {
        name: 'Exercise',
        type: 'duration',
      },
    ],
  },
  {
    id: 'minimal',
    title: 'Minimal Mood & Sleep',
    description: 'Lightweight essentials: core feelings and sleep duration.',
    icon: 'bedtime',
    categories: [
      {
        name: 'Emotions',
        type: 'tag',
        tags: ['Happy', 'Peaceful', 'Stressed', 'Low'],
      },
      {
        name: 'Sleep',
        type: 'duration',
      },
    ],
  },
];

interface StarterOnboardingCardProps {
  onApplyTemplate: (categories: TagCategory[], tags: TagItem[]) => Promise<void>;
  onDismiss: () => void;
}

export const StarterOnboardingCard: React.FC<StarterOnboardingCardProps> = ({
  onApplyTemplate,
  onDismiss,
}) => {
  const { t } = useTranslation();
  const [applyingId, setApplyingId] = useState<string | null>(null);

  const handleApply = async (preset: StarterTemplatePreset) => {
    setApplyingId(preset.id);
    try {
      const now = Date.now();
      const cats: TagCategory[] = [];
      const items: TagItem[] = [];

      preset.categories.forEach((c, idx) => {
        const catId =
          c.name.toLowerCase() === 'emotions'
            ? 'cat_emotions'
            : c.name.toLowerCase() === 'activities'
              ? 'cat_activities'
              : crypto.randomUUID();
        cats.push({
          id: catId,
          name: c.name,
          description: '',
          type: c.type,
          unit: c.type === 'counter' ? (c.unit ?? null) : null,
          sort_order: idx,
          is_default: false,
          created_at: now,
          updated_at: now,
          is_synced: false,
          is_deleted: false,
        });
        for (const tagName of c.tags ?? []) {
          items.push({
            id: crypto.randomUUID(),
            name: tagName,
            category_id: catId,
            is_custom: true,
            created_at: now,
            updated_at: now,
            is_synced: false,
            is_deleted: false,
          });
        }
      });

      await onApplyTemplate(cats, items);
    } finally {
      setApplyingId(null);
    }
  };

  return (
    <div
      className="m3-card"
      style={{
        marginBottom: 16,
        border: '1px solid var(--md-sys-color-primary)',
        display: 'flex',
        flexDirection: 'column',
        gap: 14,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
        <div>
          <h3 style={{ margin: '0 0 4px', fontSize: 16, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className="material-symbols-rounded" style={{ color: 'var(--md-sys-color-primary)', fontSize: 20 }}>
              auto_awesome
            </span>
            {t('ui.starter.title')}
          </h3>
          <p style={{ margin: 0, fontSize: 13, color: 'var(--md-sys-color-on-surface-variant)' }}>
            {t('ui.starter.subtitle')}
          </p>
        </div>
        <button
          type="button"
          className="m3-icon-btn"
          onClick={onDismiss}
          aria-label={t('ui.starter.dismissAria')}
          title={t('ui.starter.dismissTitle')}
        >
          <span className="material-symbols-rounded">close</span>
        </button>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
          gap: 10,
        }}
      >
        {STARTER_TEMPLATES.map((preset) => (
          <div
            key={preset.id}
            className="m3-surface-inset"
            style={{
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
              gap: 10,
              padding: 12,
            }}
          >
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, fontSize: 14 }}>
                <span className="material-symbols-rounded" style={{ fontSize: 18, color: 'var(--md-sys-color-primary)' }}>
                  {preset.icon}
                </span>
                {t(`ui.starter.templates.${preset.id}.title`, preset.title)}
              </div>
              <p style={{ margin: '6px 0 0', fontSize: 12, color: 'var(--md-sys-color-on-surface-variant)' }}>
                {t(`ui.starter.templates.${preset.id}.description`, preset.description)}
              </p>
            </div>
            <button
              type="button"
              className="m3-btn-tonal"
              disabled={applyingId !== null}
              onClick={() => void handleApply(preset)}
              style={{ fontSize: 12, padding: '6px 12px', alignSelf: 'flex-start' }}
            >
              {applyingId === preset.id ? t('ui.starter.applying') : t('ui.starter.useTemplate')}
            </button>
          </div>
        ))}
      </div>
    </div>
  );
};
