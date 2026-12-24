import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';
import en from './locales/en.json';
import fr from './locales/fr.json';

const LOCALE_STORAGE_KEY = 'pawsitive_locale';

type Dict = Record<string, unknown>;

function deepMerge(target: Dict, source: Dict): Dict {
  for (const [k, v] of Object.entries(source)) {
    const cur = target[k];
    if (v && typeof v === 'object' && !Array.isArray(v) && cur && typeof cur === 'object') {
      deepMerge(cur as Dict, v as Dict);
    } else {
      target[k] = v;
    }
  }
  return target;
}

function mergeFragments(base: Dict, mods: Record<string, { default: Dict }>): Dict {
  const out = structuredClone(base);
  for (const key of Object.keys(mods).sort()) deepMerge(out, mods[key].default);
  return out;
}

const enFragments = import.meta.glob<{ default: Dict }>('./locales/fragments/*.en.json', {
  eager: true,
});
const frFragments = import.meta.glob<{ default: Dict }>('./locales/fragments/*.fr.json', {
  eager: true,
});

i18n
  .use(LanguageDetector)
  .use(initReactI18next)
  .init({
    resources: {
      en: { translation: mergeFragments(en as Dict, enFragments) },
      fr: { translation: mergeFragments(fr as Dict, frFragments) },
    },
    supportedLngs: ['en', 'fr'],
    fallbackLng: 'en',
    detection: {
      order: ['localStorage', 'navigator'],
      lookupLocalStorage: LOCALE_STORAGE_KEY,
      caches: ['localStorage'],
    },
    interpolation: {
      escapeValue: false,
    },
  });

export default i18n;
