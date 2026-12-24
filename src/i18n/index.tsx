import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { TranslationKey } from './en.ts';
import {
  formatCurrencyINR,
  formatDateIST,
  formatDateTimeIST,
  formatIndianNumber,
  formatTimeIST,
  isSupportedLocale,
  translate,
} from './formatters.ts';
import { DEFAULT_LOCALE, SUPPORTED_LOCALES, type SupportedLocale } from './types.ts';

const LOCALE_STORAGE_KEY = 'mz_ui_locale';

interface I18nContextValue {
  locale: SupportedLocale;
  setLocale: (next: SupportedLocale) => void;
  t: (key: TranslationKey, vars?: Record<string, string | number | null | undefined>) => string;
  formatMoney: (paise: number, includeSymbol?: boolean) => string;
  formatNumber: (value: number, maxDecimals?: number) => string;
  formatDate: (dateInput: string | number | Date | null | undefined) => string;
  formatTime: (dateInput: string | number | Date | null | undefined) => string;
  formatDateTime: (dateInput: string | number | Date | null | undefined) => string;
  availableLocales: Array<(typeof SUPPORTED_LOCALES)[SupportedLocale]>;
}

const I18nContext = createContext<I18nContextValue | null>(null);

function readInitialLocale(): SupportedLocale {
  try {
    const saved = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    if (isSupportedLocale(saved)) return saved;
  } catch {
    // Ignore storage unavailability
  }
  return DEFAULT_LOCALE;
}

export const I18nProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [locale, setLocaleState] = useState<SupportedLocale>(readInitialLocale);

  useEffect(() => {
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    } catch {
      // Ignore storage error
    }
    if (typeof document !== 'undefined') {
      document.documentElement.lang = SUPPORTED_LOCALES[locale].code;
    }
  }, [locale]);

  const setLocale = useCallback((next: SupportedLocale) => {
    setLocaleState(next);
  }, []);

  const t = useCallback(
    (key: TranslationKey, vars?: Record<string, string | number | null | undefined>) =>
      translate(locale, key, vars),
    [locale]
  );

  const formatMoney = useCallback(
    (paise: number, includeSymbol: boolean = true) =>
      formatCurrencyINR(paise, { includeSymbol, locale }),
    [locale]
  );

  const formatNumber = useCallback(
    (value: number, maxDecimals: number = 2) =>
      formatIndianNumber(value, { maximumFractionDigits: maxDecimals, locale }),
    [locale]
  );

  const formatDate = useCallback(
    (dateInput: string | number | Date | null | undefined) => formatDateIST(dateInput, locale),
    [locale]
  );

  const formatTime = useCallback(
    (dateInput: string | number | Date | null | undefined) => formatTimeIST(dateInput, locale),
    [locale]
  );

  const formatDateTime = useCallback(
    (dateInput: string | number | Date | null | undefined) => formatDateTimeIST(dateInput, locale),
    [locale]
  );

  const availableLocales = useMemo(() => Object.values(SUPPORTED_LOCALES), []);

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      setLocale,
      t,
      formatMoney,
      formatNumber,
      formatDate,
      formatTime,
      formatDateTime,
      availableLocales,
    }),
    [locale, setLocale, t, formatMoney, formatNumber, formatDate, formatTime, formatDateTime, availableLocales]
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
};

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    // Safe fallback if a component renders outside I18nProvider in isolation tests
    return {
      locale: DEFAULT_LOCALE,
      setLocale: () => undefined,
      t: (key, vars) => translate(DEFAULT_LOCALE, key, vars),
      formatMoney: (paise, includeSymbol = true) =>
        formatCurrencyINR(paise, { includeSymbol, locale: DEFAULT_LOCALE }),
      formatNumber: (value, maxDecimals = 2) =>
        formatIndianNumber(value, { maximumFractionDigits: maxDecimals, locale: DEFAULT_LOCALE }),
      formatDate: (d) => formatDateIST(d, DEFAULT_LOCALE),
      formatTime: (d) => formatTimeIST(d, DEFAULT_LOCALE),
      formatDateTime: (d) => formatDateTimeIST(d, DEFAULT_LOCALE),
      availableLocales: Object.values(SUPPORTED_LOCALES),
    };
  }
  return ctx;
}
