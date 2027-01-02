/**
 * Every text of the web app, `tr('…')` and `trx('…')`, must be in each file of web/src/locales, with the same placeholders.
 * Used by test/i18n.test.ts; `npx tsx scripts/i18n-check.ts` lists what is missing and what no longer stands in the code.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TRANSLATED, type Dictionary } from '../src/shared/app-locales.ts';

const web = fileURLToPath(new URL('../web/src', import.meta.url));
const filesIn = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? filesIn(p) : /\.tsx?$/.test(f) ? [p] : []; });
const CALL = /\btrx?\(\s*(?:'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)")/g;
const plain = (s: string) => s.replace(/\\u([0-9a-fA-F]{4})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16))).replace(/\\n/g, '\n').replace(/\\(.)/g, '$1');

/** The texts written out in the code. Those put together from names (`Go to this ${kind}`) are not seen here. */
export function textsInCode(): Set<string> {
  const out = new Set<string>();
  for (const f of filesIn(web)) for (const m of readFileSync(f, 'utf8').matchAll(CALL)) out.add(plain(m[1] ?? m[2]!));
  return out;
}
export const dictionary = (l: string): Dictionary => JSON.parse(readFileSync(join(web, 'locales', `${l}.json`), 'utf8')) as Dictionary;
/** The order of the admin's table: view, panel, part, texts. */
export const areas = (): [string, string, 'app' | 'server', string[]][] => JSON.parse(readFileSync(join(web, 'locales', 'areas.json'), 'utf8'));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const code = textsInCode();
  for (const l of TRANSLATED) for (const t of code) if (!(t in dictionary(l).app)) console.log(`missing in ${l}: ${t}`);
  for (const t of Object.keys(dictionary('es').app)) if (!code.has(t)) console.log(`not found in the code as written: ${t}`);
}
