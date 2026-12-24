import type { TFunction } from 'i18next';

const CANONICAL_CATEGORY_KEYS: Record<string, string> = {
  emotions: 'defaultCategories.emotions',
  'émotions': 'defaultCategories.emotions',
  activities: 'defaultCategories.activities',
  'activités': 'defaultCategories.activities',
  'self-care': 'defaultCategories.selfCare',
  'bien-être': 'defaultCategories.selfCare',
  meditation: 'defaultCategories.meditation',
  'méditation': 'defaultCategories.meditation',
  workouts: 'defaultCategories.workouts',
  'entraînements': 'defaultCategories.workouts',
  'water intake': 'defaultCategories.waterIntake',
  hydratation: 'defaultCategories.waterIntake',
  exercise: 'defaultCategories.exercise',
  exercice: 'defaultCategories.exercise',
  sleep: 'defaultCategories.sleep',
  sommeil: 'defaultCategories.sleep',
};

/**
 * Translates known default/starter category names dynamically into the active
 * locale while preserving any user-customized category names verbatim.
 */
export function getLocalizedCategoryName(rawName: string, t: TFunction): string {
  const key = CANONICAL_CATEGORY_KEYS[rawName.trim().toLowerCase()];
  return key ? t(key) : rawName;
}
