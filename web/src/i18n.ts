// The interface's language (Bible, decision log 2027-01-02). The English text in the code is the key; web/src/locales holds
// the other languages, which the admin can correct (src/server/locales.ts), and a text missing there shows in English. The language is loaded before the app (main.tsx), so texts
// made once, at the top of a file, are translated too; changing it loads the page again.
import { Fragment, cloneElement, createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { APP_LOCALES, isAppLocale, type AppLocale, type Dictionary } from '../../src/shared/app-locales.ts';


const KEPT = 'rs.locale';

/** What this page was asked to show; `current` stays English when its file could not be loaded. */
let wanted: AppLocale = 'en';
let current: AppLocale = 'en';
let words: Dictionary = { app: {}, server: {} };
let patterns: { at: RegExp; to: string }[] = [];
export const locale = (): AppLocale => current;
/** For numbers and dates. */
export const numberLocale = (): string => APP_LOCALES.find((l) => l.code === current)!.tag;

const keptLocale = (): string | null => { try { return localStorage.getItem(KEPT); } catch { return null; } };
/** The language this browser used last; before any choice, the browser's own when the app has it. */
export function startLocale(kept: string | null, browser: readonly string[]): AppLocale {
  if (isAppLocale(kept)) return kept;
  return browser.map((l) => l.slice(0, 2).toLowerCase()).find(isAppLocale) ?? 'en';
}
export async function loadLocale(): Promise<void> {
  const to = wanted = startLocale(keptLocale(), navigator.languages ?? [navigator.language]);
  try { const res = await fetch(`/app/locales/${to}.json`); if (res.ok) setLocale(to, await res.json() as Dictionary); } catch { /* not reachable: the English of the code */ }
  document.documentElement.lang = numberLocale();
}
export function setLocale(to: AppLocale, dictionary: Dictionary = { app: {}, server: {} }): void {
  current = to; words = dictionary;
  patterns = Object.entries(words.server).filter(([en]) => /\{\d\}/.test(en)).sort((a, b) => b[0].length - a[0].length).map(([en, to]) => {
    // A value that stands twice must be the same both times.
    const seen = new Set<string>();
    const source = en.split(/(\{\d\})/).map((p) => { const n = /^\{(\d)\}$/.exec(p)?.[1]; if (n === undefined) return p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); if (seen.has(n)) return `\\k<p${n}>`; seen.add(n); return `(?<p${n}>[\\s\\S]*?)`; }).join('');
    return { at: new RegExp(`^${source}$`), to };
  });
}
/** Changes the language and loads the page again. False: nothing to do, or this browser cannot keep it. */
export function switchLocale(to: AppLocale): boolean {
  try { localStorage.setItem(KEPT, to); } catch { return false; }
  if (to === wanted || keptLocale() !== to) return false;
  location.reload();
  return true;
}

/** `Open##undecided` is the text `Open` in the sense after the signs, for where another language needs two words. */
const said = (en: string): string => words.app[en] ?? en.replace(/##.*$/, '');
const fill = (text: string, params: readonly unknown[]) => text.replace(/\{(\d)\}/g, (_, n: string) => String(params[Number(n)] ?? ''));
/** A text in the interface's language; `{0}`, `{1}` … are replaced by what follows. */
export const tr = (en: string, ...params: unknown[]): string => fill(said(en), params);

/** The same with elements: `{0}` may be one, and `<0>words</0>` puts the words into one. */
export function trx(en: string, ...params: ReactNode[]): ReactNode {
  const parts = said(en).split(/(<\d>[\s\S]*?<\/\d>|\{\d\})/);
  return parts.map((p, i) => {
    const wrap = /^<(\d)>([\s\S]*)<\/\1>$/.exec(p), at = /^\{(\d)\}$/.exec(p);
    if (wrap) { const el = params[Number(wrap[1])]; return isValidElement(el) ? cloneElement(el as ReactElement, { key: i }, wrap[2]) : wrap[2]; }
    return at ? createElement(Fragment, { key: i }, params[Number(at[1])]) : p;
  });
}

/** A text that reaches the page from data: a name in src/shared, or a message of the server. What is not known stays as it is. */
export function trd(text: string): string {
  if (!text) return text;
  return words.server[text] ?? words.app[text] ?? matched(text) ?? text;
}
/** What a message was filled in with may be a message itself: the cue in `Move cue “…”`. */
function matched(text: string): string | undefined {
  for (const p of patterns) {
    const m = p.at.exec(text);
    if (m) return p.to.replace(/\{(\d)\}/g, (_, n: string) => { const v = m.groups?.[`p${n}`] ?? ''; return v === text ? v : words.server[v] ?? matched(v) ?? v; });
  }
  return undefined;
}
/** A scene's title, else its number. One never named is stored as "Scene 3". */
export function sceneTitle(label: string | null | undefined, position: number): string {
  const own = label?.trim(), no = /^Scene (\d+)$/.exec(own ?? '')?.[1];
  return own && !no ? own : tr('Scene {0}', no ?? position);
}
/** A label inside a sentence: small, except in German, where nouns keep their capital. */
export const inSentence = (s: string): string => (current === 'de' ? s : s.toLowerCase());
