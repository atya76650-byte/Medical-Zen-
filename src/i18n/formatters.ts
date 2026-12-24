import { en, type TranslationKey } from './en.ts';
import { hi } from './hi.ts';
import { DEFAULT_LOCALE, SUPPORTED_LOCALES, type SupportedLocale } from './types.ts';

const DICTIONARIES: Record<SupportedLocale, Record<TranslationKey, string>> = {
  en,
  hi,
};

export function isSupportedLocale(value: unknown): value is SupportedLocale {
  return typeof value === 'string' && value in SUPPORTED_LOCALES;
}

export function resolveLocale(value: unknown): SupportedLocale {
  return isSupportedLocale(value) ? value : DEFAULT_LOCALE;
}

export function interpolate(
  template: string,
  vars?: Record<string, string | number | null | undefined>
): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (_match, key: string) => {
    const val = vars[key];
    return val === null || val === undefined ? '' : String(val);
  });
}

export function translate(
  locale: SupportedLocale,
  key: TranslationKey,
  vars?: Record<string, string | number | null | undefined>
): string {
  const dict = DICTIONARIES[locale] ?? DICTIONARIES[DEFAULT_LOCALE];
  const raw = dict[key] ?? DICTIONARIES[DEFAULT_LOCALE][key] ?? String(key);
  return interpolate(raw, vars);
}

/**
 * Formats a numeric quantity using Indian numbering grouping (e.g., 1,23,456).
 * Uses `en-IN` Latin digits consistently across counters for medicine dosage & billing accuracy
 * while supporting localized Intl formatting options.
 */
export function formatIndianNumber(
  value: number,
  options?: { minimumFractionDigits?: number; maximumFractionDigits?: number; locale?: SupportedLocale }
): string {
  const safeVal = Number.isFinite(value) ? value : 0;
  const intlLoc = options?.locale ? SUPPORTED_LOCALES[options.locale].intlLocale : 'en-IN';
  // Keep Latin numerals (`-u-nu-latn`) so billing/batch/MRP figures remain unambiguous at counters
  const numericLocale = `${intlLoc}-u-nu-latn`;
  return new Intl.NumberFormat(numericLocale, {
    minimumFractionDigits: options?.minimumFractionDigits ?? 0,
    maximumFractionDigits: options?.maximumFractionDigits ?? 2,
  }).format(safeVal);
}

/**
 * Formats integer paise in INR (₹1,23,456.00) using Indian number grouping.
 */
export function formatCurrencyINR(
  paise: number,
  options?: { includeSymbol?: boolean; locale?: SupportedLocale }
): string {
  const safePaise = Number.isFinite(paise) ? Math.round(paise) : 0;
  const isNeg = safePaise < 0;
  const rupees = Math.abs(safePaise) / 100;
  const formatted = formatIndianNumber(rupees, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
    locale: options?.locale,
  });
  const symbol = options?.includeSymbol === false ? '' : '₹';
  return `${isNeg ? '-' : ''}${symbol}${formatted}`;
}

export function formatDateIST(
  dateInput: string | number | Date | null | undefined,
  locale: SupportedLocale = DEFAULT_LOCALE
): string {
  if (!dateInput) return '—';
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (!Number.isFinite(d.getTime())) return '—';
  const intlLoc = `${SUPPORTED_LOCALES[locale].intlLocale}-u-nu-latn`;
  return d.toLocaleDateString(intlLoc, {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export function formatTimeIST(
  dateInput: string | number | Date | null | undefined,
  locale: SupportedLocale = DEFAULT_LOCALE
): string {
  if (!dateInput) return '—';
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (!Number.isFinite(d.getTime())) return '—';
  const intlLoc = `${SUPPORTED_LOCALES[locale].intlLocale}-u-nu-latn`;
  return d.toLocaleTimeString(intlLoc, {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatDateTimeIST(
  dateInput: string | number | Date | null | undefined,
  locale: SupportedLocale = DEFAULT_LOCALE
): string {
  if (!dateInput) return '—';
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (!Number.isFinite(d.getTime())) return '—';
  const intlLoc = `${SUPPORTED_LOCALES[locale].intlLocale}-u-nu-latn`;
  return d.toLocaleString(intlLoc, {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function getAllLocaleDictionaries(): Record<SupportedLocale, Record<TranslationKey, string>> {
  return DICTIONARIES;
}
