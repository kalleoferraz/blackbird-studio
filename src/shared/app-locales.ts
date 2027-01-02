/** The languages of the app's own interface (Bible, decision log 2027-01-02). The script's languages are in languages.ts. */
export const APP_LOCALES = [
  { code: 'en', name: 'English', flag: '🇺🇸', tag: 'en-US' },
  { code: 'es', name: 'Español', flag: '🇪🇸', tag: 'es-ES' },
  { code: 'de', name: 'Deutsch', flag: '🇩🇪', tag: 'de-DE' },
  { code: 'pt', name: 'Português (Brasil)', flag: '🇧🇷', tag: 'pt-BR' },
] as const;
export type AppLocale = (typeof APP_LOCALES)[number]['code'];
export const isAppLocale = (v: unknown): v is AppLocale => APP_LOCALES.some((l) => l.code === v);

/** Those translated in web/src/locales: English stands in the code. */
export type TranslatedLocale = Exclude<AppLocale, 'en'>;
export const TRANSLATED: readonly TranslatedLocale[] = ['es', 'de', 'pt'];

/** A file of texts, by their English. `app`: texts of the web app. `server`: messages the server sends in English; `{0}` stands for what it filled in. */
export interface Dictionary { app: Record<string, string>; server: Record<string, string> }
/** The English text as it stands in the code; `##…` tells two senses of one text apart. */
export const inCode = (key: string): string => key.replace(/##.*$/, '');
/** The signs a translation must keep: `{0}`, and `<0>…</0>` around words. */
export const placeholders = (s: string): string => [...new Set(s.match(/\{\d\}|<\/?\d>/g) ?? [])].sort().join(' ');
