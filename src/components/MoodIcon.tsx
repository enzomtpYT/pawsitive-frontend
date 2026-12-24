import React from 'react';
import { useTranslation } from 'react-i18next';
import { MoodPalette } from '../types/models';
import { DEFAULT_PALETTES, getMoodColorHex, getMoodLabel } from '../theme/palettes';

interface MoodIconProps {
  score: number;
  palette?: MoodPalette;
  size?: number;
  color?: string;
  withBadge?: boolean;
  selected?: boolean;
}

export const MoodIcon: React.FC<MoodIconProps> = ({
  score,
  palette = DEFAULT_PALETTES[0],
  size = 28,
  color,
  withBadge = false,
  selected = false,
}) => {
  const { t } = useTranslation();
  const safeScore = Math.max(1, Math.min(5, Math.round(score || 3)));
  const colorHex = getMoodColorHex(palette, safeScore);
  const svgUrl = `/emojis/mood${safeScore}.svg`;

  const iconElement = (
    <span
      role="img"
      aria-label={getMoodLabel(safeScore, t)}
      style={{
        display: 'inline-block',
        width: size,
        height: size,
        backgroundColor: color ?? (withBadge ? 'rgba(0,0,0,0.42)' : colorHex),
        WebkitMaskImage: `url(${svgUrl})`,
        maskImage: `url(${svgUrl})`,
        WebkitMaskSize: 'contain',
        maskSize: 'contain',
        WebkitMaskRepeat: 'no-repeat',
        maskRepeat: 'no-repeat',
        WebkitMaskPosition: 'center',
        maskPosition: 'center',
        flexShrink: 0,
      }}
    />
  );

  if (!withBadge) {
    return iconElement;
  }

  const badgeSize = Math.round(size * 1.45);
  return (
    <div
      style={{
        width: badgeSize,
        height: badgeSize,
        borderRadius: '50%',
        backgroundColor: colorHex,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        boxShadow: selected
          ? `0 0 0 3px var(--md-sys-color-surface), 0 0 0 5px ${colorHex}`
          : '0 2px 6px rgba(0,0,0,0.2)',
        transition: 'transform 0.15s ease, box-shadow 0.15s ease',
        transform: selected ? 'scale(1.1)' : 'scale(1)',
        flexShrink: 0,
      }}
    >
      {iconElement}
    </div>
  );
};
