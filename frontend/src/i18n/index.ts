import { de } from './locales/de';
import { enGB } from './locales/en-GB';
import { enUS } from './locales/en-US';
import { es } from './locales/es';
import { fr } from './locales/fr';
import { ja } from './locales/ja';
import { ko } from './locales/ko';
import { ptBR } from './locales/pt-BR';
import type { LocaleCode, TranslationDict } from './types';

export type { LocaleCode, TranslationDict };

export const LOCALE_MAP: Record<LocaleCode, TranslationDict> = {
  'en-US': enUS,
  'en-GB': enGB,
  es,
  fr,
  ja,
  de,
  'pt-BR': ptBR,
  ko,
};

export const LOCALE_LIST: TranslationDict[] = [enUS, enGB, es, fr, ja, de, ptBR, ko];

/**
 * Formats an ISO date string like '2026-12-12' according to clinical regional standard.
 * Null-safe: returns '—' for missing/null/empty dates so a resident note or face-sheet
 * with a blank timestamp never throws a render error.
 */
export function formatClinicalDate(isoDate: string | null | undefined, locale: LocaleCode): string {
  if (!isoDate) return '—';
  // Strip any ISO timestamp / space-delimited time portion before splitting YYYY-MM-DD.
  const dateOnly = String(isoDate).trim().split(/[T ]/)[0];
  const parts = dateOnly.split('-');
  if (parts.length !== 3) return isoDate;
  const [y, m, d] = parts;
  switch (locale) {
    case 'en-US':
      return `${m}/${d}/${y}`;
    case 'en-GB':
    case 'es':
    case 'fr':
    case 'pt-BR':
      return `${d}/${m}/${y}`;
    case 'de':
      return `${d}.${m}.${y}`;
    case 'ja':
    case 'ko':
      return `${y}.${m}.${d}`;
  }
}

/**
 * Formats a 24h 'HH:MM' clinical time string with optional 12h US mode.
 * Null-safe: returns '—' for missing/null/empty times.
 */
export function formatClinicalTime(hhmm: string | null | undefined, locale: LocaleCode, use24h: boolean): string {
  if (!hhmm) return '—';
  const match = hhmm.match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return hhmm;
  const h = Number(match[1]);
  const m = match[2];
  if (use24h || locale !== 'en-US') {
    return `${String(h).padStart(2, '0')}:${m}`;
  }
  const suffix = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${m} ${suffix}`;
}

/**
 * Adapts drug nomenclature for regional clinical standards (e.g., Acetaminophen -> Paracetamol in UK/EU).
 */
export function localizeMedName(name: string, locale: LocaleCode): string {
  if (name.includes('Acetaminophen')) {
    if (locale === 'en-GB') return name.replace('Acetaminophen', 'Paracetamol');
    if (locale === 'es') return name.replace('Acetaminophen', 'Paracetamol');
    if (locale === 'fr') return name.replace('Acetaminophen', 'Paracétamol');
    if (locale === 'de') return name.replace('Acetaminophen', 'Paracetamol');
    if (locale === 'ja') return name.replace('Acetaminophen', 'アセトアミノフェン');
    if (locale === 'pt-BR') return name.replace('Acetaminophen', 'Paracetamol');
    if (locale === 'ko') return name.replace('Acetaminophen', '아세트아미노펜');
  }
  return name;
}
