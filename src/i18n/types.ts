export type SupportedLocale = 'en' | 'hi';

export interface LocaleDefinition {
  code: SupportedLocale;
  intlLocale: string;
  nativeName: string;
  englishName: string;
  shortLabel: string;
  dir: 'ltr';
}

/**
 * Extensible registry for Indian languages.
 * Add additional languages (e.g., 'mr', 'ta', 'gu', 'bn', 'te', 'kn')
 * by registering their metadata here and providing a matching dictionary.
 */
export const SUPPORTED_LOCALES: Record<SupportedLocale, LocaleDefinition> = {
  en: {
    code: 'en',
    intlLocale: 'en-IN',
    nativeName: 'English',
    englishName: 'English (India)',
    shortLabel: 'EN',
    dir: 'ltr',
  },
  hi: {
    code: 'hi',
    intlLocale: 'hi-IN',
    nativeName: 'हिन्दी',
    englishName: 'Hindi (India)',
    shortLabel: 'हिं',
    dir: 'ltr',
  },
};

export const DEFAULT_LOCALE: SupportedLocale = 'en';
