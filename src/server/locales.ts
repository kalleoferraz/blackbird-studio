import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { libraryRoot } from '../db/reset.js';
import { APP_LOCALES, TRANSLATED, inCode, isAppLocale, placeholders, type AppLocale, type Dictionary } from '../shared/app-locales.js';
import { authenticate, requireAdmin } from './auth-routes.js';
import { asBody, badRequest, notFound } from './http.js';

/**
 * The interface's texts in other languages (Bible, decision log 2027-01-02). Each language is one static file, which the
 * app loads from /app/locales. The build brings one; what the admin changes is kept next to the projects' files, where a
 * deploy does not reach it, and makes a new file: the build's texts with the changes put in. It is made again at each
 * start, so the texts of a new version are in it too. English, whose texts stand in the code, can be changed the same way;
 * the translations of a changed English text are then to review, until the admin edits or confirms them.
 */

const builtFolder = fileURLToPath(new URL('../../public/app/locales/', import.meta.url));
const ownFolder = () => path.join(libraryRoot(), 'locales');
const changesFile = (l: AppLocale) => path.join(ownFolder(), `${l}.changes.json`);
const madeFile = (l: AppLocale) => path.join(ownFolder(), `${l}.json`);
const PARTS = ['app', 'server'] as const;
type Part = (typeof PARTS)[number];

/** Where a text is seen: the view, the panel in it, the part of the dictionary, and the English texts. */
type Area = [view: string, panel: string, part: Part, texts: string[]];
/** `en`: the key. `english`: the English text now; `before`, on a translation to review, the one it was made for. `built`: the build's text. */
export interface TranslationRow { en: string; english: string; built: string; text: string; before?: string }
export interface TranslationPanel { view: string; panel: string; part: Part; rows: TranslationRow[] }
/** `toReview`: how many translations are to review in each language. */
export interface TranslationsView { locale: AppLocale; savedAt: string | null; toReview: Partial<Record<AppLocale, number>>; panels: TranslationPanel[] }
/** What the admin changed. `checked`: the English text a translation was last saved or confirmed for, when it is not the one in the code. */
interface Changes extends Dictionary { checked: Dictionary }

const readJson = async <T>(file: string): Promise<T> => JSON.parse(await readFile(file, 'utf8')) as T;
const none = (): Dictionary => ({ app: {}, server: {} });
async function changesOf(l: AppLocale): Promise<Changes> {
  try { return { checked: none(), ...await readJson<Partial<Changes> & Dictionary>(changesFile(l)) }; } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { ...none(), checked: none() }; throw e; }
}
/** The texts that come with this version; for English, those in the code, by the keys of a translation. */
async function builtOf(l: AppLocale): Promise<Dictionary> {
  if (l !== 'en') return readJson<Dictionary>(`${builtFolder}${l}.json`);
  const keys = await readJson<Dictionary>(`${builtFolder}${TRANSLATED[0]}.json`), same = (d: Record<string, string>) => Object.fromEntries(Object.keys(d).map((k) => [k, inCode(k)]));
  return { app: same(keys.app), server: same(keys.server) };
}
const textsOf = async (l: AppLocale) => merged(await builtOf(l), await changesOf(l));
/** The English text a translation was made for, if it is not the one of now. */
function outdated(english: Dictionary, checked: Dictionary, part: Part, key: string): string | undefined {
  const was = Object.hasOwn(checked[part], key) ? checked[part][key]! : inCode(key);
  return was === english[part][key] ? undefined : was;
}
/** Written whole or not at all: the app may be reading it. */
async function put(file: string, data: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(`${file}.new`, JSON.stringify(data));
  await rename(`${file}.new`, file);
}

/** The build's texts with the admin's in their place. A change to a text that is no longer in the app is passed over. */
export function merged(built: Dictionary, changes: Dictionary): Dictionary {
  const out = { app: { ...built.app }, server: { ...built.server } };
  for (const part of PARTS) for (const [en, text] of Object.entries(changes[part])) if (Object.hasOwn(out[part], en) && placeholders(en) === placeholders(text)) out[part][en] = text;
  return out;
}

async function make(l: AppLocale, changes: Dictionary): Promise<void> {
  if (PARTS.every((p) => !Object.keys(changes[p]).length)) return rm(madeFile(l), { force: true });
  await put(madeFile(l), merged(await builtOf(l), changes));
}
/** At the start: a new version may have brought new texts. */
export async function makeLocaleFiles(log: { info(m: string): void; error(e: unknown, m: string): void }): Promise<void> {
  for (const { code: l } of APP_LOCALES) {
    try { await make(l, await changesOf(l)); } catch (e) { log.error(e, `The ${l} texts could not be made; the app shows those of the build.`); }
  }
}

async function view(l: AppLocale): Promise<TranslationsView> {
  const built = await builtOf(l), changes = await changesOf(l), now = merged(built, changes), english = l === 'en' ? now : await textsOf('en');
  const savedAt = await stat(changesFile(l)).then((s) => s.mtime.toISOString(), () => null), toReview: TranslationsView['toReview'] = {};
  for (const t of TRANSLATED) {
    const { checked } = await changesOf(t), n = PARTS.reduce((sum, part) => sum + Object.keys(english[part]).filter((key) => outdated(english, checked, part, key) !== undefined).length, 0);
    if (n) toReview[t] = n;
  }
  return {
    locale: l, savedAt, toReview,
    panels: (await readJson<Area[]>(`${builtFolder}areas.json`)).map(([v, panel, part, texts]) => ({ view: v, panel, part, rows: texts.map((en) => {
      const before = l === 'en' ? undefined : outdated(english, changes.checked, part, en);
      return { en, english: english[part][en]!, built: built[part][en]!, text: now[part][en]!, ...(before === undefined ? {} : { before }) };
    }) })),
  };
}

export function registerLocaleRoutes(app: FastifyInstance): void {
  app.get('/app/locales/:name', async (request, reply) => {
    const l = /^(\w+)\.json$/.exec((request.params as { name: string }).name)?.[1];
    if (!isAppLocale(l)) return reply.code(404).send({ error: 'not_found' });
    const data = await readFile(madeFile(l)).catch(() => (l === 'en' ? Buffer.from(JSON.stringify(none())) : readFile(`${builtFolder}${l}.json`))).catch(() => null);
    if (!data) return reply.code(404).send({ error: 'not_found' });
    const tag = `"${createHash('sha256').update(data).digest('hex').slice(0, 20)}"`;
    reply.header('etag', tag).header('cache-control', 'no-cache').header('x-content-type-options', 'nosniff');
    // A proxy that packs the file marks the tag as weak.
    if (request.headers['if-none-match']?.replace(/^W\//, '') === tag) return reply.code(304).send();
    return reply.type('application/json; charset=utf-8').send(data);
  });

  const admin = { preHandler: [authenticate(), requireAdmin] };
  const asked = (params: unknown): AppLocale => { const l = (params as { locale: string }).locale; if (!isAppLocale(l)) throw notFound(); return l; };
  app.get('/api/admin/locales/:locale', admin, async (request) => view(asked(request.params)));

  // Only the texts that were edited or confirmed are sent; `null` takes the build's text back. Saves follow one another, so none is lost.
  let last: Promise<unknown> = Promise.resolve();
  app.put('/api/admin/locales/:locale', { ...admin, bodyLimit: 4 * 1024 * 1024 }, async (request) => {
    const l = asked(request.params), sent = asBody(request.body).texts;
    if (!Array.isArray(sent)) throw badRequest('invalid_texts', 'The translations were not understood.');
    const save = async () => {
      const built = await builtOf(l), changes = await changesOf(l), english = l === 'en' ? null : await textsOf('en');
      for (const t of sent as { part?: unknown; en?: unknown; text?: unknown }[]) {
        const part = PARTS.find((p) => p === t?.part), { en, text } = t ?? {};
        if (!part || typeof en !== 'string' || !Object.hasOwn(built[part], en) || !(text === null || (typeof text === 'string' && text.length <= 5000))) throw badRequest('invalid_texts', 'The translations were not understood.');
        // Sending a translation also says that it fits the English text of now.
        if (english) { if (english[part][en] === inCode(en)) delete changes.checked[part][en]; else changes.checked[part][en] = english[part][en]!; }
        if (text === null || text === built[part][en]) { delete changes[part][en]; continue; }
        if (!text.trim()) throw badRequest('empty_translation', 'A translation cannot be empty.');
        if (placeholders(text) !== placeholders(en)) throw badRequest('invalid_placeholders', `The translation must have the same signs as the English text: ${placeholders(en) || '–'}`);
        changes[part][en] = text;
      }
      await make(l, changes);
      await put(changesFile(l), changes);
      return view(l);
    };
    const mine = last.then(save, save);
    last = mine.catch(() => {});
    return mine;
  });
}
