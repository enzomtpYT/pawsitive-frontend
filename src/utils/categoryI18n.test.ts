import { describe, it, expect, beforeEach } from 'vitest';
import i18n from '../i18n';
import { getLocalizedCategoryName } from './categoryI18n';

describe('getLocalizedCategoryName', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('translates default category names to French when language is fr', async () => {
    await i18n.changeLanguage('fr');
    expect(getLocalizedCategoryName('Emotions', i18n.t)).toBe('Émotions');
    expect(getLocalizedCategoryName('Self-Care', i18n.t)).toBe('Bien-être');
    expect(getLocalizedCategoryName('Water Intake', i18n.t)).toBe('Hydratation');
    expect(getLocalizedCategoryName('Sleep', i18n.t)).toBe('Sommeil');
  });

  it('translates French default category names back to English when language is en', async () => {
    await i18n.changeLanguage('en');
    expect(getLocalizedCategoryName('Émotions', i18n.t)).toBe('Emotions');
    expect(getLocalizedCategoryName('Bien-être', i18n.t)).toBe('Self-Care');
  });

  it('preserves user-customized category names verbatim', async () => {
    await i18n.changeLanguage('fr');
    expect(getLocalizedCategoryName('My Custom Habit', i18n.t)).toBe('My Custom Habit');
  });
});
