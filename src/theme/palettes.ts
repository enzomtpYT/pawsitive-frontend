import { MoodPalette } from '../types/models';

export const MOOD_LABELS: Record<number, string> = {
  1: 'Very Bad',
  2: 'Bad',
  3: 'Neutral',
  4: 'Good',
  5: 'Very Good',
};

export function argbToHex(argb: number): string {
  const rgb = argb & 0xffffff;
  return `#${rgb.toString(16).padStart(6, '0').toUpperCase()}`;
}

export function hexToArgb(hex: string): number {
  const cleaned = hex.replace('#', '').trim();
  const rgb = parseInt(cleaned.slice(0, 6), 16);
  if (Number.isNaN(rgb)) return 0xff00bcd4;
  return (0xff000000 | rgb) >>> 0;
}

export function getMoodColorHex(palette: MoodPalette, score: number): string {
  if (score < 1 || score > 5) return '#94A3B8';
  const argb = palette.colors[score - 1] ?? 0xff00bcd4;
  return argbToHex(argb);
}

export const DEFAULT_PALETTES: MoodPalette[] = [
  {
    id: 'classic',
    name: 'Classic',
    colors: [0xff7e57c2, 0xff5c6bc0, 0xff00bcd4, 0xff9ccc65, 0xff4caf50],
    is_custom: false,
  },
  {
    id: 'sunset',
    name: 'Sunset Vibes',
    colors: [0xff4a154b, 0xffc2185b, 0xffff7043, 0xffffb74d, 0xffffee58],
    is_custom: false,
  },
  {
    id: 'ocean',
    name: 'Ocean Breeze',
    colors: [0xff0a192f, 0xff1e3a8a, 0xff0284c7, 0xff38bdf8, 0xff2dd4bf],
    is_custom: false,
  },
  {
    id: 'forest',
    name: 'Forest Mist',
    colors: [0xff1b3b2b, 0xff386641, 0xff6a994e, 0xffa7c957, 0xffbced09],
    is_custom: false,
  },
  {
    id: 'lavender',
    name: 'Lavender Dream',
    colors: [0xff311b92, 0xff673ab7, 0xff9575cd, 0xffb39ddb, 0xfff48fb1],
    is_custom: false,
  },
  {
    id: 'autumn',
    name: 'Warm Autumn',
    colors: [0xff4a0e17, 0xff8b263e, 0xffd97706, 0xfff59e0b, 0xfffcd34d],
    is_custom: false,
  },
  {
    id: 'slate',
    name: 'Slate Minimal',
    colors: [0xff1e293b, 0xff475569, 0xff64748b, 0xff94a3b8, 0xffe2e8f0],
    is_custom: false,
  },
  {
    id: 'pastel',
    name: 'Pastel Dreams',
    colors: [0xffb0bec5, 0xff90caf9, 0xffa5d6a7, 0xfffff59d, 0xffffab91],
    is_custom: false,
  },
  {
    id: 'neon',
    name: 'Cyber Neon',
    colors: [0xff4a4e69, 0xff00b4d8, 0xff06d6a0, 0xffffd166, 0xffef476f],
    is_custom: false,
  },
  {
    id: 'earth',
    name: 'Earth & Clay',
    colors: [0xff583101, 0xff8c5831, 0xffa47e3b, 0xffc6ac8f, 0xffe0a96d],
    is_custom: false,
  },
];

export function resolvePalette(
  paletteId: string,
  customPalettes: MoodPalette[] = [],
): MoodPalette {
  const custom = customPalettes.find((p) => p.id === paletteId && !p.is_deleted);
  if (custom) return custom;
  return DEFAULT_PALETTES.find((p) => p.id === paletteId) ?? DEFAULT_PALETTES[0];
}

